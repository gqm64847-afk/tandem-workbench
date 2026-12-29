"""End-to-end Agent relay tests with synthetic sessions. No real CLI runs."""
import json
from playwright.sync_api import expect, sync_playwright
from native_ui import fixture, ROOT

OUT = ROOT/'.tmp'
OUT.mkdir(exist_ok=True)


def exercise(page, base, command):
    page.set_default_timeout(7500)
    page.set_default_navigation_timeout(15000)
    errors, sends, turns = [], [], []
    page.on('pageerror', lambda err: errors.append(str(err)))
    page.on('request',lambda req: sends.append(req.post_data_json) if req.url.endswith('/api/relay') else turns.append(req.post_data_json) if req.url.endswith('/api/turns') else None)
    page.route('**/*', lambda r: r.continue_() if r.request.url.startswith(base) else r.abort())
    page.goto(base)
    page.evaluate('document.fonts.ready')
    left, right=page.locator('.pane.codex'), page.locator('.pane.claude')
    box, other = left.locator('.composer textarea'), right.locator('.composer textarea')
    entry, dialog=page.locator('.relay-entry'), page.locator('.relay-dialog')
    quote=dialog.get_by_label('引用内容',exact=True)
    note=dialog.get_by_label('发送内容',exact=True)
    choose=dialog.locator('select')
    send=dialog.locator('.send-relay')
    switch=dialog.locator('.relay-auto input')
    expect(left.locator('.answer strong')).to_contain_text('Aurora')
    expect(right.locator('.answer table')).to_be_visible()
    page.screenshot(path=OUT/'relay-start.png')
    box.fill('留在 Codex 的文字')
    other.fill('还没发给 Claude 的文字')
    right.locator('input[type=file]').set_input_files({'name':'未发送.bundle','mimeType':'application/octet-stream','buffer':b'\x01\x02fixture'})
    expect(right.locator('.upload-chip')).to_have_count(1)
    # A real selection is preserved through a mouse click on the relay action.
    left.locator('.answer strong').evaluate("""el=>{
      const s=getSelection(),r=document.createRange();r.selectNodeContents(el);
      s.removeAllRanges();s.addRange(r)
    }""")
    left.locator('.relay-quick').click()
    expect(quote).to_have_value('Aurora 登录页')
    expect(note).to_be_focused()
    assert choose.input_value()==other.get_attribute('data-chat')
    expect(switch).not_to_be_checked()
    assert len(sends)==0
    note.fill('请从键盘可达性和窄屏布局两个角度复核，列出最值得改的三点。')
    dialog.locator('.relay-preview').click()
    expect(dialog.locator('pre')).to_contain_text('> Aurora 登录页')
    expect(dialog.locator('pre')).not_to_contain_text('查看交付说明')
    dialog.locator('.relay-preview').click()
    switch.check()
    expect(switch).to_be_checked()
    page.wait_for_timeout(220)
    page.screenshot(path=OUT/'relay.png')
    for w,h in [(1024,680),(855,620),(390,820),(320,640),(1510,950)]:
        page.set_viewport_size(dict(width=w,height=h))
        page.wait_for_timeout(120)
        assert dialog.evaluate('(e)=>e.scrollWidth<=e.clientWidth+1'),(w,dialog.evaluate('e=>[e.clientWidth,e.scrollWidth]'))
        if w==390:
            page.screenshot(path=OUT/'relay-mobile.png')
    assert command('status')==[]
    old_id=box.get_attribute('data-chat')
    note.press('Control+Enter')
    expect(dialog).to_have_count(0)
    expect(left.locator('.relay-wait')).to_be_visible()
    expect(right.locator('.relay-arrival')).to_contain_text('转自 Codex')
    expect(box).to_have_value('留在 Codex 的文字')
    expect(other).to_have_value('还没发给 Claude 的文字')
    expect(right.locator('.upload-chip')).to_have_count(1)
    assert command('status')==['claude'] and len(sends)==1
    assert sends[0]['quote']=='Aurora 登录页' and sends[0]['returnOnce']
    assert '未发送' not in json.dumps(sends,ensure_ascii=False) and not turns
    page.screenshot(path=OUT/'relay-running.png')
    # Change the origin pane while B is working. A's exact old chat must get the return.
    page.get_by_label('新建 Codex 会话',exact=True).click()
    expect(box).to_have_value('')
    command('finish claude')
    expect(right.locator('.relay-quick').last).to_contain_text('回给 Codex',timeout=10000)
    assert command('status')==['codex']
    expect(left.locator('.relay-arrival')).to_have_count(0)
    right.locator('.relay-quick').last.click()
    expect(choose).to_have_value(old_id)
    expect(send).to_be_disabled()
    dialog.locator('.relay-history').click()
    expect(dialog.locator('.relay-record')).to_contain_text('正在回传')
    command('finish codex')
    expect(dialog.locator('.relay-record')).to_contain_text('往返完成',timeout=8500)
    dialog.locator('.relay-path button').first.click()
    expect(box).to_have_value('留在 Codex 的文字')
    expect(left.locator('.relay-arrival')).to_contain_text('Claude Code 回传')
    expect(left.locator('.reply.search-arrival')).to_have_count(1)
    left.locator('.relay-arrival').click()
    expect(right.locator('.reply.search-arrival')).to_have_count(1)
    right.locator('.relay-arrival').click()
    expect(left.locator('.reply.search-arrival .answer strong')).to_contain_text('Aurora')
    expect(right.locator('.upload-chip')).to_have_count(1)
    assert command('status')==[]
    # Verify manual append retains the existing text and file, no call.
    box.focus()
    page.evaluate('getSelection().removeAllRanges()')
    page.keyboard.press('Alt+m')
    expect(quote).to_be_visible()
    dialog.get_by_label('移除引用',exact=True).click()
    note.fill('附加一句话')
    dialog.locator('.draft-relay').click()
    expect(other).to_have_value('还没发给 Claude 的文字\n\n【转自 Codex】\n\n附加一句话')
    expect(right.locator('.upload-chip')).to_have_count(1)
    assert len(sends)==1
    # Cancel only the return and let the receiving Agent finish.
    left.locator('.relay-quick').first.click()
    switch.check()
    send.click()
    expect(left.locator('.relay-wait')).to_be_visible()
    left.locator('.relay-cancel').click()
    expect(left.locator('.relay-wait')).to_have_count(0)
    assert command('status')==['claude']
    command('finish claude')
    expect(entry.locator('b')).to_have_count(0,timeout=9000)
    assert command('status')==[]
    # Command palette supports keyboard navigation and never sends the @ prefix.
    box.fill('@')
    expect(left.locator('.mention-list button')).to_have_count(4)
    box.press('ArrowDown')
    expect(left.locator('[role=option][aria-selected=true]')).to_contain_text('Antigravity')
    page.wait_for_timeout(180)
    page.screenshot(path=OUT/'mention.png')
    box.press('Enter')
    expect(box).to_have_value('')
    expect(dialog.locator('.receiver strong')).to_contain_text('Antigravity')
    expect(quote).to_have_count(0)
    note.fill('单独检查小屏幕布局')
    choose.select_option('')
    send.click()
    agy=page.locator('.pane.agy')
    expect(agy.locator('.relay-arrival')).to_be_visible()
    assert command('status')==['agy']
    assert sends[-1]['to']['chatId'] is None
    assert sends[-1]['from']['chatId']==old_id
    assert not sends[-1]['returnOnce'] and sends[-1]['quote']==''
    assert not turns
    command('finish agy')
    expect(agy.locator('.relay-quick')).to_have_text('回给 Codex',timeout=9000)
    expect(left.locator('.composer')).to_be_visible()
    # The direct toolbar entry can create a one-way note, view history and stop a job.
    box.focus()
    entry.click()
    expect(dialog.locator('.receiver strong')).to_contain_text('Antigravity')
    dialog.get_by_label('DeepSeek Harness',exact=True).click()
    note.fill('本次无需回传')
    send.dblclick()
    expect(page.locator('.pane.dsh .relay-arrival')).to_be_visible()
    assert len(sends)==4 and command('status')==['dsh']
    entry.click()
    dialog.locator('.relay-history').click()
    expect(dialog.locator('.relay-record')).to_have_count(4)
    dialog.get_by_role('button',name='停止',exact=True).click()
    expect(dialog.locator('.relay-record').first).to_contain_text('已停止')
    assert command('status')==[]
    page.wait_for_timeout(160)
    page.screenshot(path=OUT/'relay-log.png')
    page.keyboard.press('Escape')
    # @ navigation never leaks to another Agent after cancellation
    box.fill('@cl')
    expect(left.locator('.mention-list button')).to_have_count(1)
    box.press('Escape')
    expect(left.locator('.mention-list')).to_have_count(0)
    expect(box).to_have_value('@cl')
    box.press('End')
    box.press('a')
    expect(left.locator('.mention-list button')).to_have_count(1)
    box.press('Control+Enter')
    expect(dialog.locator('.receiver strong')).to_contain_text('Claude Code')
    page.keyboard.press('Escape')
    box.fill('@ag')
    left.locator('.send').click()
    expect(dialog.locator('.receiver strong')).to_contain_text('Antigravity')
    page.keyboard.press('Escape')
    box.fill('@src/App.tsx')
    expect(left.locator('.relay-address,.mention-list')).to_have_count(0)
    box.fill('@claude 请再检查下边距')
    expect(left.locator('.relay-address')).to_contain_text('Claude Code')
    box.press('Enter')
    expect(note).to_have_value('请再检查下边距')
    expect(quote).to_have_count(0)
    page.keyboard.press('Escape')
    expect(box).to_have_value('@claude 请再检查下边距')
    box.press('Enter')
    dialog.locator('.draft-relay').click()
    expect(box).to_have_value('')
    expect(other).to_have_value('还没发给 Claude 的文字\n\n【转自 Codex】\n\n附加一句话\n\n【转自 Codex】\n\n请再检查下边距')
    assert not turns and len(sends)==4
    assert not errors,errors
    print('Relay selection, exact return, drafts/files, cancellation, @ menu, new chat, double-click, mobile layout and history OK')


if __name__=='__main__':
    with fixture('--rich') as (url,project,command), sync_playwright() as pw:
        browser=pw.chromium.launch(channel='chrome',headless=True)
        page=browser.new_page(viewport=dict(width=1510,height=950))
        try:
            exercise(page,url,command)
        except BaseException:
            page.screenshot(path=OUT/'relay-error.png')
            raise
        finally:
            browser.close()
