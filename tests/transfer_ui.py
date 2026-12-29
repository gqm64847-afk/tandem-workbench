"""Chunk-level fault injection against the local upload API. No real Agent runs."""
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from native_ui import fixture
from playwright.sync_api import expect, sync_playwright


def probe(page, base, command, work, web):
    faults, receipts, turns = [], [], []
    page.set_default_timeout(15000)
    page.on('pageerror',lambda e:faults.append(str(e)))
    page.on("request",lambda r:turns.append(r.post_data_json) if r.url.endswith("/api/turns") else None)
    page.on("response",lambda r:receipts.append(r.status) if r.url.endswith("/api/uploads/status") else None)
    page.add_init_script("""(()=>{
      const original=fetch.bind(window)
      const state=window.transferProbe={sent:[],attempt:0,hold:true}
      window.fetch=async (url,opts)=>{
        if (!String(url).startsWith('/api/uploads/chunk?'))return original(url,opts)
        const params=new URL(url,location.href).searchParams
        const here=[Number(params.get('index')),Number(params.get('offset')),opts.body.size]
        state.attempt++
        if (state.attempt===2)throw new TypeError('not delivered')
        const response=await original(url,opts)
        state.sent.push(here)
        if (state.hold){
          document.documentElement.dataset.held='true'
          await new Promise(ok=>state.release=ok)
          state.hold=false
          delete document.documentElement.dataset.held
        }
        if (state.cancelTest)return response
        if (state.attempt===1 || here[0]===1)throw new TypeError('lost ack')
        if (here[1]===8388608)return new Response('{')
        return response
      }
    })()""")
    page.goto(base+('#open='+command('invite')['ticket'] if web else ''))
    expect(page.locator('.pane.codex .answer')).to_be_visible()
    pane=page.locator('.pane.codex')
    box=pane.locator('textarea')
    second=page.locator('#input-claude')
    files=pane.locator('input[type=file]').first
    primary=work/'数据.unknown'
    with primary.open('wb') as out:
        out.truncate(8*1024*1024+123)
    empty=work/'empty'
    empty.touch()
    files.set_input_files([str(primary),str(empty)])
    box.fill('只提交完整批次')
    box.press('Enter')
    expect(page.locator('html')).to_have_attribute('data-held','true')
    pane.get_by_label('暂停传输').click()
    page.evaluate('transferProbe.release()')
    expect(pane.get_by_label('继续传输')).to_be_visible()
    expect(pane.locator('.transfer-row')).to_contain_text('4.00 MB')
    second.fill('不影响另一栏')
    page.wait_for_timeout(400)
    assert page.evaluate('transferProbe.attempt')==1 and not turns
    expect(pane.locator('.thinking')).to_have_count(0)
    page.set_viewport_size(dict(width=360,height=760))
    page.locator('.switch-agent button.codex').click()
    t=pane.locator('.transfer-row')
    expect(t).to_be_visible()
    assert t.evaluate("el=>el.scrollWidth<=el.clientWidth")
    page.screenshot(path=Path('.tmp')/'transfer-paused.png')
    if '--expiry' in sys.argv:
        page.wait_for_timeout(12 * 60_000)
        assert page.evaluate('transferProbe.attempt')==1 and not turns
        expect(pane.get_by_label('继续传输')).to_be_visible()
        print('12 minutes paused with no submission',flush=True)
    pane.get_by_label('继续传输').click()
    expect(box).to_have_value('')
    expect(t).to_have_count(0)
    assert len(turns)==1 and turns[0]['text']=='只提交完整批次'
    assert page.evaluate('transferProbe.sent')==[[0,0,4194304],[0,4194304,4194304],[0,8388608,123],[1,0,0]]
    assert receipts==[200]*4,receipts
    assert command('finish codex')==[]
    expect(pane.locator('.answer').last).to_contain_text('只提交完整批次')
    page.set_viewport_size(dict(width=1400,height=900))
    expect(second).to_have_value('不影响另一栏')
    page.evaluate("Object.assign(transferProbe,{cancelTest:true,hold:true})")
    files.set_input_files(str(primary))
    box.fill('暂停后取消')
    box.press('Enter')
    expect(page.locator('html')).to_have_attribute('data-held','true')
    pane.get_by_label('暂停传输').click()
    page.evaluate('transferProbe.release()')
    expect(pane.locator('.transfer-row')).to_contain_text('4.00 MB')
    if '--expiry' in sys.argv:
        expect(page.locator('.sync-notice')).to_contain_text('暂停已达 20 分钟', timeout=21*60000)
        expect(pane.locator('.transfer-row')).to_have_count(0)
        assert command('status')==[]
        print('Actual 20-minute expiry observed, no additional turn',flush=True)
    else:
        with page.expect_response("**/api/uploads/cancel"):
            pane.get_by_text('取消传输',exact=True).click()
    expect(box).to_have_value('暂停后取消')
    expect(pane.locator('.upload-chip')).to_have_count(1)
    assert len(turns)==1 and not faults,faults
    print('PASS','web' if web else 'desktop','pause, resume, lost acknowledgements, zero-byte file, cancel and narrow layout')


if __name__=='__main__':
    web='--web' in sys.argv
    expect.set_options(timeout=15000)
    with TemporaryDirectory(prefix="tandem-transfer-") as files,fixture(*(['--web'] if web else [])) as (base,project,command),sync_playwright() as pw:
        browser=pw.chromium.launch(channel='chrome' if web else 'msedge',headless=True)
        try:
            probe(browser.new_page(viewport=dict(width=1440,height=870),locale='zh-CN'),base,command,Path(files),web)
        finally:
            browser.close()
