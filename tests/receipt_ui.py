"""Lose HTTP replies, not the submitted turns. Both adapters are local fixtures."""
import sys
from playwright.sync_api import sync_playwright, expect
from native_ui import fixture


def exercise(page, base, command, web):
    page.set_default_timeout(9000)
    expect.set_options(timeout=10000)
    errors=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.add_init_script("""(()=>{
      const original=window.fetch.bind(window)
      window.probe={posts:0,checks:0,drop:true,offline:true}
      window.fetch=async (url,opts)=>{
        const s=window.probe
        if (String(url).endsWith('/api/turns')) {
          s.posts++
          if(s.never)throw new TypeError('lost before sending')
          const result=await original(url,opts)
          if(s.drop) {
            s.drop=false
            if(s.malformed)return new Response('{')
            throw new TypeError('response lost')
          }
          return result
        }
        if(String(url).endsWith('/api/turns/receipt')){
          s.checks++
          if(s.offline)throw new TypeError('offline')
        }
        return original(url,opts)
      }
    })()""")
    page.goto(base+('#open='+command('invite')['ticket'] if web else ''))
    left,right=[page.locator('.pane.'+a) for a in ('codex','claude')]
    lbox,rbox=[p.locator('textarea') for p in [left,right]]
    expect(left.locator('.answer')).to_be_visible()
    expect(right.locator('.answer')).to_be_visible()
    lbox.fill('只发一次左栏')
    lbox.press('Enter')
    notice=left.locator('.delivery-notice')
    expect(notice).to_be_visible()
    assert command('status')==['codex']
    rbox.fill('右侧不受影响')
    rbox.press('Enter')
    expect(rbox).to_have_value('')
    assert command('status')==['claude','codex']
    command('finish claude')
    command('finish codex')
    expect(left.locator('.answer').last).to_contain_text('只发一次左栏')
    lbox.fill('这是下一条，不能清空')
    lbox.press('Enter')
    assert page.evaluate('probe.posts')==2
    page.evaluate("probe.offline=false;window.dispatchEvent(new Event('online'))")
    expect(notice).to_have_count(0)
    expect(lbox).to_have_value('这是下一条，不能清空')
    expect(right.locator('.answer').last).to_contain_text('右侧不受影响')
    assert page.evaluate('probe.posts===2 && probe.checks>=2')
    # Truncated JSON on a brand new session. Keep the file for manual recovery.
    page.get_by_label('新建 Codex 会话', exact=True).click()
    expect(left.locator('.session-picker')).to_have_text('新会话')
    page.evaluate('probe.drop=true;probe.malformed=true')
    left.locator('input[type=file]').first.set_input_files(dict(name='附件.abc',mimeType='text/plain',buffer=b'xyz'))
    expect(left.locator('.upload-chip')).to_have_count(1)
    lbox.fill('请求成功，回执损坏')
    lbox.press('Enter')
    expect(lbox).to_have_value('')
    expect(left.locator('.upload-chip')).to_have_count(0)
    command('fail codex NETWORK')
    left.get_by_role('button',name='恢复消息和附件').click()
    expect(lbox).to_have_value('请求成功，回执损坏')
    expect(left.locator('.upload-chip')).to_have_count(1)
    assert page.evaluate('probe.posts===3')
    # A turn lost before reaching the server should never be resent on its own.
    page.evaluate('probe.never=true')
    rbox.fill('没有送达')
    rbox.press('Enter')
    expect(page.locator('.sync-notice')).to_contain_text('未能确认发送状态')
    expect(rbox).to_have_value('没有送达')
    assert page.evaluate('probe.posts===4')
    assert command('status')==[]
    page.evaluate('probe.offline=true')
    rbox.press('Enter')
    right.get_by_text('结束核对并保留输入').click()
    expect(right.locator('.delivery-notice')).to_have_count(0)
    expect(rbox).to_have_value('没有送达')
    assert page.evaluate('probe.posts===5')
    assert not errors, errors
    print('PASS', 'web' if web else 'desktop', 'lost response, concurrent sends, offline verification, edited draft, truncated JSON, attachment recovery, missing request, cancel')


if __name__=='__main__':
    web='--web' in sys.argv
    with fixture(*(['--web'] if web else [])) as (base,project,command),sync_playwright() as pw:
        browser=pw.chromium.launch(channel='chrome' if web else 'msedge',headless=True)
        try:
            exercise(browser.new_page(viewport=dict(width=1440,height=910),locale='zh-CN'),base,command,web)
        finally:
            browser.close()
