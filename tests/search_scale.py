"""Repeatable local performance probe for several thousand conversations."""
from pathlib import Path
from statistics import median
import argparse
import json
from playwright.sync_api import sync_playwright, expect

parser = argparse.ArgumentParser()
parser.add_argument("--path", type=Path, default=Path("dist/index.html"))
parser.add_argument("--count", type=int, default=4000)
parser.add_argument("--rounds", type=int, default=5)
parser.add_argument("--before", action="store_true")
parser.add_argument("--channel", default="chrome")
args = parser.parse_args()


def probe(page, n):
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(args.path.resolve(strict=True).as_uri())
    page.evaluate("""n => {
      const chats = Array.from({length:n}, (_, i) => ({
        id:'chat'+i, agent:i%2?'claude':'codex', title:'工作记录 '+i, updated:n-i, model:'test',
        messages:[{role:'user', text:'检索用例 '+i+' · '.repeat(i % 4), id:'question'+i,time:'08:00'}],
        draft:i%10===2?'记录更多细节':'', files:[]
      }))
      const project = {id:'scale',name:'规模测试',chats,active:{codex:'chat0',claude:'chat1'},branch:'main'}
      localStorage.setItem('tandem.workspace.v1',JSON.stringify({projects:[project],projectId:'scale'}))
    }""", n)
    page.reload()
    expect(page.locator('.pane.codex .session-picker')).to_have_text('工作记录 0')
    page.evaluate('document.fonts.ready')
    page.set_default_timeout(20000)
    times = []
    for i in range(args.rounds):
        result = page.evaluate("""async n=>{
          const frames=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())))
          const t=performance.now()
          document.dispatchEvent(new KeyboardEvent('keydown',{key:'k',code:'KeyK',ctrlKey:true,bubbles:true}))
          await frames()
          const start = performance.now()
          const count = document.querySelectorAll('.search-results button').length
          const field=document.querySelector('.search-dialog input')
          const change=q=>{
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,q)
            field.dispatchEvent(new Event('input',{bubbles:true}))
          }
          change('检索用例')
          await frames()
          const mid = performance.now()
          const bodies=document.querySelectorAll('.match-body').length
          change('检索用例 '+(n-1))
          await frames()
          return [Math.round(start-t),Math.round(mid-start), Math.round(performance.now()-mid), count, bodies]
        }""", n)
        times.append(result)
        expect(page.locator('.search-results button')).to_have_count(1)
        expect(page.locator('.search-results button')).to_contain_text('工作记录 '+str(n-1))
        page.keyboard.press('Escape')
        expect(page.locator('.search-dialog')).to_have_count(0)
    print('search-scale',args.channel, n, json.dumps({'median_open_query_narrow_ms':list(map(median,zip(*times)))[:3],
        'mounted':max(t[3] for t in times), 'body_matches_mounted':max(t[4] for t in times),'samples':times}), flush=True)
    if not args.before:
        assert max(t[3] for t in times) <= 44
        assert max(t[4] for t in times) <= 44
        for trigger in (page.locator('.agent-history.codex .history-more'),page.get_by_label('切换 Codex 会话',exact=True)):
            trigger.click()
            expect(page.get_by_role('combobox')).to_be_focused()
            here=page.get_by_role('button',name='当前项目',exact=True)
            expect(here).to_have_attribute('aria-pressed','true')
            expect(page.locator('.search-agents button.codex')).to_have_attribute('aria-pressed','true')
            expect(page.locator('.search-results [aria-selected="true"]')).to_have_attribute('aria-setsize',str(n//2))
            page.get_by_role('button',name='草稿',exact=True).click()
            expect(here).to_have_attribute('aria-pressed','true')
            expect(page.locator('.search-results [aria-selected="true"]')).to_have_attribute('aria-setsize',str(n//10))
            page.keyboard.press('Escape')
        page.keyboard.press("Control+k")
        box = page.get_by_role("combobox")
        rows = page.locator(".search-results")
        selected = page.locator('.search-results [aria-selected="true"]')
        expect(selected).to_have_attribute("aria-setsize",str(n))
        for term in ['','检索用例','工作记录']:
            box.fill(term)
            box.press("ArrowUp")
            expect(selected).to_have_attribute('aria-posinset',str(n))
            expect(selected).to_be_in_viewport()
            box.press("ArrowDown")
            expect(selected).to_have_attribute('aria-posinset','1')
            expect(selected).to_be_in_viewport()
            for frac in [0.92,0.24,0.67,1.0]:
                rows.evaluate("(el,f)=>el.scrollTop=f*el.scrollHeight", frac)
                page.wait_for_timeout(75)
                assert rows.evaluate("""el=>{
                  const b=el.getBoundingClientRect()
                  return [60,66].some(y=>document.elementFromPoint(b.left+45,b.top+y)?.closest('[role=option]'))
                }"""), (term, frac, rows.evaluate("el=>[el.scrollTop,el.clientHeight,el.scrollHeight, ...[...el.querySelectorAll('[role=option]')].map(r=>[r.id,r.getBoundingClientRect().top])]"))
            expect(page.locator('#match-'+str(n-1))).to_be_in_viewport()
        box.fill("检索用例")
        box.press('ArrowUp')
        box.press('Enter')
        expect(page.locator('.pane.claude .session-picker')).to_have_text('工作记录 '+str(n-1))
        expect(page.locator('.pane.claude .search-arrival')).to_have_attribute('data-message-id','question'+str(n-1))
    assert not errors,errors


with sync_playwright() as pw:
    browser = pw.chromium.launch(channel=args.channel,headless=True)
    try:
        probe(browser.new_page(viewport=dict(width=1440,height=900),locale='zh-CN'),args.count)
    finally:
        browser.close()
