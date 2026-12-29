"""Run two independent editors against the same isolated encrypted archive.
Revisit, edit after idle, save during a delayed reply and alternate conflict choices.
"""
import argparse
import json
from time import monotonic
from playwright.sync_api import expect, sync_playwright
from native_ui import fixture


def check(context, base, invite, minutes, interval):
    issues = []
    def observe(r):
        if not r.url.startswith(base) or r.url.endswith('/api/turns'):
            issues.append("Unexpected network call")
    context.on("request", observe)
    context.on("page", lambda p: p.on("pageerror", lambda e: issues.append(str(e))))
    def tab(url):
        p = context.new_page()
        p.add_init_script("""(()=>{
          const fetchOriginal = window.fetch.bind(window)
          window.delayOnce = 0
          window.fetch = async (url,opts)=>{
            const response=await fetchOriginal(url,opts)
            if (window.delayOnce && String(url).endsWith('/web/state') && opts?.method==='POST'){
              const delay=window.delayOnce
              window.delayOnce=0
              await new Promise(done=>setTimeout(done,delay))
            }
            return response
          }
        })()""")
        p.goto(url)
        expect(p.locator('#input-codex')).to_be_visible()
        return p
    def box(page,agent):
        return page.locator('#input-'+agent)
    def fill(page, agent, value):
        def done(r):
            return (r.url.endswith('/api/web/state') and r.request.method=='POST'
                    and value in (r.request.post_data or ''))
        with page.expect_response(done) as update:
            box(page, agent).fill(value)
        assert update.value.json()["saving"]
    def inspect(page):
        assert not issues, issues
        assert not page.evaluate("JSON.stringify([localStorage,sessionStorage,history.state]).includes('稿件')")

    a=tab(base+'#open='+invite)
    b=tab(base)
    count=0
    cas=0
    expected=dict(codex='',claude='')
    start=monotonic()
    while count==0 or monotonic()-start < minutes*60:
        tick=monotonic()
        # Vary the agent, project visibility, active tab and size of the draft.
        x,y=(a,b) if count%4 < 2 else (b,a)
        main,other=('codex','claude') if count%2 else ('claude','codex')
        x.reload()
        for p in (x,y):
            for agent,text in expected.items():
                expect(box(p,agent)).to_have_value(text)
        stamp='稿件 · '+str(count)+' · '+main+' 字' * (4000 if count % 11 == 8 else 3)
        remote='甲'+stamp
        local='乙'+stamp
        fill(x, main, remote)
        y.evaluate('(n)=>window.delayOnce=n', 220 + count%5 * 80)
        fill(y, main, local)
        local+='续写'
        box(y,main).fill(local)
        expected[other]='独立更新 '+str(count)
        fill(y,other,expected[other])
        warning=y.locator('.draft-warning')
        expect(warning).to_be_visible()
        warning.get_by_role('button').click()
        dialog=y.locator('.draft-compare')
        expect(dialog.locator('.draft-text').first).to_have_text(local)
        expect(dialog.locator('.draft-text').last).to_have_text(remote)
        if count%5==1:
            remote+='第三次'
            fill(x,main,remote)
            dialog.get_by_text('使用已保存版本',exact=True).click()
            expect(dialog.locator('.draft-problem')).to_be_visible()
            expect(dialog.locator('.draft-text').last).to_have_text(remote)
            cas+=1
        if count%3==0:
            expected[main]=local
            dialog.get_by_text('保留当前页',exact=True).click()
        elif count%3==1:
            expected[main]=remote
            dialog.get_by_text('使用已保存版本',exact=True).click()
        else:
            expected[main]=remote+'\n\n'+local
            dialog.get_by_text('合并编辑',exact=True).click()
            dialog.get_by_text('保存合并结果',exact=True).click()
        expect(warning).to_have_count(0)
        expect(box(y,main)).to_have_value(expected[main])
        inspect(y)
        x.reload()
        for agent,text in expected.items():
            expect(box(x,agent)).to_have_value(text)
        inspect(x)
        count+=1
        if count==1 or count%10==0:
            print(json.dumps(dict(rounds=count, seconds=round(monotonic()-start), concurrent=cas)),flush=True)
        if count%4==0:
            y.set_viewport_size(dict(width=1180+count%5*110,height=735))
        wait=min(start+minutes*60,tick+interval)-monotonic()
        if wait>0:
            y.wait_for_timeout(wait*1000)
    print("PASS",count,"two-tab conflicts,",cas,"concurrent third edits,",round(monotonic()-start),"seconds")
    context.close()


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--minutes',type=float,default=1)
    parser.add_argument('--interval',type=float,default=5)
    parser.add_argument('--channel',default='msedge')
    options=parser.parse_args()
    expect.set_options(timeout=10000)
    with fixture('--web') as (base, project, command),sync_playwright() as pw:
        client=pw.chromium.launch(channel=options.channel,headless=True)
        try:
            check(client.new_context(viewport=dict(width=1440,height=880),locale='zh-CN'),base,
                  command("invite")["ticket"],options.minutes,options.interval)
        finally:
            client.close()
