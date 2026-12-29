"""Exercise attachment drive preference and a real isolated upload."""
from playwright.sync_api import expect, sync_playwright
from native_ui import fixture, ROOT

with fixture('--web') as (base, project, command),sync_playwright() as pw:
    browser=pw.chromium.launch(channel="msedge",headless=True)
    try:
        page=browser.new_page(locale='zh-CN',viewport=dict(width=1380,height=890))
        errors, submits, batches = [], [], []
        page.on("pageerror",lambda e:errors.append(str(e)))
        def observe(r):
            if r.url.endswith('/api/uploads'):
                batches.append(r.post_data_json)
            if r.url.endswith('/api/turns'):
                submits.append(r.post_data_json)
        page.on('request',observe)
        page.goto(base+'#open='+command('invite')['ticket'])
        def inspect():
            expect(page.locator('#input-codex')).to_be_visible()
            page.keyboard.press('Control+,')
            page.get_by_role('button',name="数据与隐私",exact=True).click()
            row=page.get_by_role("group",name="附件临时位置")
            expect(row).to_be_visible()
            expect(row.get_by_text("应用目录")).to_be_enabled()
            return row
        row=inspect()
        expect(row.get_by_text('系统临时目录')).to_have_attribute('aria-pressed','true')
        row.get_by_text('应用目录').click()
        expect(row.get_by_text('应用目录')).to_have_attribute('aria-pressed','true')
        page.wait_for_timeout(400)
        page.screenshot(path=ROOT/'.tmp'/'storage-settings.png')
        page.reload()
        row=inspect()
        expect(row.get_by_text('应用目录')).to_have_attribute('aria-pressed','true')
        page.set_viewport_size(dict(width=340,height=740))
        row.scroll_into_view_if_needed()
        assert row.evaluate('el=>el.getBoundingClientRect().right<=innerWidth && el.scrollWidth<=el.clientWidth')
        page.keyboard.press('Escape')
        page.set_viewport_size(dict(width=1440,height=860))
        pane=page.locator('.pane.codex')
        files=pane.locator('input[type=file]').first
        files.set_input_files(dict(name='local.csv',mimeType='text/csv',buffer=b'a,b,c\n1,2,3'))
        expect(pane.locator('.upload-chip')).to_have_count(1)
        pane.locator('textarea').fill('测试临时位置')
        pane.locator('textarea').press('Enter')
        expect(pane.locator('.upload-chip')).to_have_count(0)
        assert len(batches)==len(submits)==1 and batches[0]['storage']=='app' and 'upload' in submits[0]
        command('finish codex')
        expect(pane.locator('.answer').last).to_contain_text("测试临时位置")
        assert not errors,errors
        print("PASS: location preference saved, narrow settings, small attachment used chosen drive, no duplicate.")
    finally:
        browser.close()
