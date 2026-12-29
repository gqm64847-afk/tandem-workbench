"""Only the focused composer is allowed to undo or redo."""
import sys
from playwright.sync_api import expect, sync_playwright
from native_ui import fixture


def check(page, base, command, web):
    errors, turns = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("request", lambda r: turns.append(r.post_data_json) if r.url.endswith("/api/turns") else None)
    page.goto(base + ("#open=" + command("invite")["ticket"] if web else ""))
    left, right = page.locator("#input-codex"), page.locator("#input-claude")
    expect(left).to_be_visible()
    left.fill("左")
    left.press("End")
    left.press_sequentially("Hello")
    right.fill("这个草稿必须保留")
    left.focus()
    left.press("Control+z")
    expect(left).to_have_value("左")
    expect(left).to_be_focused()
    expect(right).to_have_value("这个草稿必须保留")
    left.press("Control+Shift+z")
    expect(left).to_have_value("左Hello")
    left.evaluate("el=>el.setSelectionRange(1,4)")
    page.keyboard.insert_text("换")
    expect(left).to_have_value("左换lo")
    left.press("Control+z")
    expect(left).to_have_value("左Hello")
    assert left.evaluate("el=>[el.selectionStart,el.selectionEnd]")==[1,4]
    right.press("Control+z")
    expect(right).to_have_value("")
    right.press("Control+y")
    expect(right).to_have_value("这个草稿必须保留")
    left.focus()
    left.press('End')
    session=page.context.new_cdp_session(page)
    for text in ('p','pi','pin','拼'):
        session.send('Input.imeSetComposition',dict(text=text,selectionStart=len(text),selectionEnd=len(text)))
    session.send('Input.insertText',dict(text="拼"))
    expect(left).to_have_value("左Hello拼")
    left.press("Control+z")
    expect(left).to_have_value("左Hello")
    left.press("Control+y")
    expect(left).to_have_value("左Hello拼")
    expect(right).to_have_value("这个草稿必须保留")
    left.press("Enter")
    expect(left).to_have_value("")
    expect(left).to_be_focused()
    left.press("Control+z")
    left.press("Control+y")
    expect(left).to_have_value("")
    expect(right).to_have_value("这个草稿必须保留")
    command('finish codex')
    expect(page.locator('.pane.codex .answer').last).to_contain_text('左Hello拼')
    left.fill("旧会话的文字")
    page.get_by_label("新建 Codex 会话",exact=True).click()
    expect(page.locator(".pane.codex .session-picker")).to_have_text("新会话")
    left.press("Control+z")
    expect(left).to_have_value("")
    left.press("Control+y")
    expect(left).to_have_value("")
    expect(right).to_have_value("这个草稿必须保留")
    file=dict(name='附件.dat',mimeType='application/octet-stream',buffer=b'xyz')
    page.locator('.pane.codex input[type=file]').first.set_input_files(file)
    left.fill("新会话")
    left.press("Control+z")
    expect(page.locator('.pane.codex .upload-chip')).to_have_count(1)
    expect(left).to_have_value("")
    assert len(turns)==1 and turns[0]['text']=='左Hello拼' and turns[0]['agent']=='codex'
    assert not errors,errors
    print("PASS", "web" if web else "desktop", "undo/redo scope, selected replacement, IME, caret, focus, attachment, new conversation, no resubmission")


if __name__=="__main__":
    web="--web" in sys.argv
    expect.set_options(timeout=9000)
    with fixture(*(["--web"] if web else [])) as (url, project, command),sync_playwright() as pw:
        browser=pw.chromium.launch(channel="chrome" if web else "msedge",headless=True)
        try:
            check(browser.new_page(locale="zh-CN",viewport=dict(width=1440,height=850)),url,command,web)
        finally:
            browser.close()
