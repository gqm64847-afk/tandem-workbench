"""Only the synthetic backend receives these requests."""
import json
import subprocess
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

root=Path(__file__).resolve().parents[1]
out=root/'.tmp'
out.mkdir(exist_ok=True)

def test(p,server):
    url='http://127.0.0.1:'+str(json.loads(server.stdout.readline())['port'])
    errors=[]
    p.on('pageerror', lambda e:errors.append(str(e)))
    p.set_default_timeout(5000)
    p.add_init_script("""(()=>{
        window.transitions=[]
        const start=document.startViewTransition.bind(document)
        document.startViewTransition=(f)=>{
            const t=start(f)
            t.ready.then(()=>window.transitions.push('ok'),()=>window.transitions.push('skipped'))
            return t
        }
    })()""")
    p.goto(url)
    p.evaluate('document.fonts.ready')
    left=p.locator('.pane.codex')
    right=p.locator('.pane.claude')
    model=left.locator('.model')
    level=left.locator('.effort-button')
    expect(model).to_have_text('GPT-6.3-Astra')
    expect(level).to_have_text('中')
    expect(p.locator('.usage-button')).to_have_count(5)
    usage=p.locator('.usage-button.codex')
    expect(usage).to_contain_text('73%')
    usage.click()
    expect(p.locator('.limit-row')).to_have_count(2)
    p.wait_for_timeout(240)
    p.screenshot(path=out/'quota.png')
    p.keyboard.press('Escape')
    expect(p.locator('.control-pop')).to_have_count(0)
    model.click()
    expect(p.get_by_role('menuitemradio')).to_have_count(10)
    p.wait_for_timeout(260)
    p.screenshot(path=out/'models.png')
    p.get_by_label('搜索模型').fill('Luna')
    expect(p.get_by_role('menuitemradio')).to_have_count(2)
    p.keyboard.press('Enter')
    expect(model).to_have_text('GPT-6-Luna')
    level.click()
    p.wait_for_timeout(240)
    p.screenshot(path=out/'effort.png')
    p.get_by_role('menuitemradio',name='超高',exact=True).click()
    expect(level).to_have_text('超高')
    expect(right.locator('.effort-button')).to_have_text('中')
    model.click()
    p.get_by_role('menuitemradio',name='GPT-6.2-Astra',exact=True).click()
    expect(level).to_have_text('中')
    level.click()
    expect(p.get_by_role('menuitemradio')).to_have_count(2)
    p.get_by_role('menuitemradio',name='低',exact=True).click()
    left.locator('textarea').fill('模型与推理强度合成测试')
    left.locator('textarea').press('Enter')
    expect(left.locator('.activity-log.working li')).to_have_count(3)
    expect(left.locator('.activity-log.working')).to_contain_text('codex-model-1 / low')
    expect(right.locator('.activity-log.working')).to_have_count(0)
    p.wait_for_timeout(240)
    p.screenshot(path=out/'progress.png')
    p.get_by_role('button',name='单栏',exact=True).click()
    expect(p.locator('.panes.solo')).to_be_visible()
    p.wait_for_timeout(380)
    p.get_by_role('button',name='分屏',exact=True).click()
    expect(p.locator('.divider')).to_be_visible()
    p.wait_for_timeout(380)
    assert p.evaluate('window.transitions')==['ok','ok'],p.evaluate('window.transitions')
    p.emulate_media(reduced_motion='reduce')
    p.get_by_role('button',name='单栏',exact=True).click()
    expect(p.locator('.panes.solo')).to_be_visible()
    p.get_by_role('button',name='分屏',exact=True).click()
    expect(p.locator('.divider')).to_be_visible()
    assert p.evaluate('window.transitions.length')==2
    expect(level).to_have_text('低')
    server.stdin.write('finish codex\n')
    server.stdin.flush()
    server.stdout.readline()
    expect(left.locator('.activity-log.working')).to_have_count(0)
    for w,h in [(1175,708),(865,720),(390,844),(325,667)]:
        p.set_viewport_size(dict(width=w,height=h))
        p.wait_for_timeout(160)
        model.click()
        box=p.locator('.control-pop').bounding_box()
        assert box['x']>=0 and box['y']>=0 and box['x']+box['width']<=w and box['y']+box['height']<=h
        p.keyboard.press('Escape')
        assert p.locator('.composer-row:visible').evaluate_all('els=>els.every(e=>e.scrollWidth<=e.clientWidth+1)')
        assert p.evaluate('document.documentElement.scrollHeight<=innerHeight')
    assert not errors,errors
    print('Model discovery, search, effort routing, scoped progress, quota, transitions, reduced motion, responsive controls: OK')

if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='chrome',headless=True)
        p=browser.new_page(viewport={'width':1366,'height':810},locale='zh-CN')
        with subprocess.Popen(['node','tests/native_fixture.mjs'],cwd=root,encoding='utf-8',
                              stdin=subprocess.PIPE,stdout=subprocess.PIPE) as server:
            try: test(p,server)
            finally:
                browser.close()
                server.terminate()
                server.wait(timeout=10)
