"""Cross-tab resolution with the actual local archive. Uses no real CLI or profile."""
from playwright.sync_api import expect, sync_playwright
import sys
from web_ui import fixture, OUT


def check(context, base, url, channel):
    errors, sent = [], []
    context.on("page", lambda p: p.on("pageerror", lambda e: errors.append(str(e))))
    context.on("request", lambda r: sent.append(r.url) if r.url.endswith("/api/turns") else None)
    context.set_default_timeout(9500)
    expect.set_options(timeout=9500)
    def open_tab(url=base):
        p = context.new_page()
        p.goto(url)
        expect(p.locator("#input-codex")).to_be_visible()
        return p

    def save(p, box, value):
        with p.expect_response(lambda r: r.url.endswith('/api/web/state') and r.request.method == 'POST'
                and value in (r.request.post_data or '')) as response:
            p.locator('#input-' + box).fill(value)
        assert response.value.ok, response.value.status
        assert response.value.json()["saving"]

    a = open_tab(url)
    b = open_tab()
    save(a, 'codex', '把设置页改成两栏，并保留快捷键。')
    save(b, 'codex', '先补上窄屏布局，再调快捷键。')
    banner = b.locator('.draft-warning')
    expect(banner).to_contain_text('另一标签页')
    # The left conflict must not block the unrelated right pane.
    save(b, 'claude', '保留右栏 1')
    c = open_tab()
    expect(c.locator('#input-claude')).to_have_value('保留右栏 1')
    expect(c.locator('#input-codex')).to_have_value('把设置页改成两栏，并保留快捷键。')
    c.close()
    b.bring_to_front()
    def compare():
        banner.get_by_role("button").click()
        expect(b.locator('.draft-compare')).to_be_visible()
    def click(text):
        b.get_by_role('button', name=text, exact=True).click()
    compare()
    expect(b.locator('.draft-text').first).to_have_text('先补上窄屏布局，再调快捷键。')
    expect(b.locator('.draft-text').last).to_contain_text('设置页')
    b.wait_for_timeout(240)
    b.screenshot(path=OUT/'drafts.png')
    for width, height in [(360,740),(320,595),(1440,905)]:
        b.set_viewport_size(dict(width=width,height=height))
        assert b.locator('.draft-compare').evaluate('el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth')
        if width == 360:
            b.screenshot(path=OUT/'drafts-narrow.png')
    click('稍后处理')
    expect(banner).to_be_visible()
    b.locator('#input-codex').fill('当前页继续写，保留这段。')
    b.wait_for_timeout(220)
    compare()
    expect(b.locator('.draft-text').first).to_contain_text('当前页继续写')
    # A concurrent change after opening the comparison must prompt again.
    save(a, 'codex', '打开对比后其他页面又改了。')
    click('保留当前页')
    expect(b.locator('.draft-problem')).to_contain_text('又有变化')
    expect(b.locator('.draft-text').last).to_have_text('打开对比后其他页面又改了。')
    expect(b.locator('#input-codex')).to_have_value('当前页继续写，保留这段。')
    click('合并编辑')
    merged = b.get_by_label('合并后的草稿', exact=True)
    expect(merged).to_have_value('打开对比后其他页面又改了。\n\n当前页继续写，保留这段。')
    merged.fill('合并后的文字 · 不自动发送')
    context.set_offline(True)
    click('保存合并结果')
    expect(b.locator('.draft-problem')).to_contain_text('保存失败')
    expect(merged).to_have_value('合并后的文字 · 不自动发送')
    context.set_offline(False)
    click('保存合并结果')
    expect(banner).to_have_count(0)
    expect(b.locator('#input-codex')).to_have_value('合并后的文字 · 不自动发送')
    b.reload()
    expect(b.locator('#input-codex')).to_have_value('合并后的文字 · 不自动发送')
    expect(b.locator('#input-claude')).to_have_value('保留右栏 1')
    # Concurrent conflicts across both agents, resolved one at a time.
    a.reload()
    expect(a.locator('#input-claude')).to_have_value('保留右栏 1')
    for agent in ('codex', 'claude'):
        save(a, agent, agent + ' version A')
        save(b, agent, agent + ' version B')
    expect(banner).to_contain_text('(2)')
    compare()
    click('使用已保存版本')
    expect(b.locator('.draft-text').first).to_contain_text('claude version B')
    click('保留当前页')
    expect(banner).to_have_count(0)
    expect(b.locator('#input-codex')).to_have_value('codex version A')
    expect(b.locator('#input-claude')).to_have_value('claude version B')
    # Deletion is a version too, never resurrect the other tab's previous text.
    save(a, "codex", "")
    save(b, "codex", "只保留到确认清空")
    compare()
    expect(b.locator('.draft-text').last).to_have_text('空草稿')
    click('采用空白并清除草稿')
    expect(banner).to_have_count(0)
    expect(b.locator('#input-codex')).to_have_value('')
    b.reload()
    expect(b.locator('#input-codex')).to_have_value('')
    expect(b.locator('#input-claude')).to_have_value('claude version B')
    assert 'version B' not in b.evaluate('JSON.stringify([localStorage, sessionStorage, history.state])')
    assert not errors and not sent, (errors, sent)
    a.close()
    b.close()
    print("PASS",channel,"independent saves, live CAS, offline merge, multi-conflict, deletion, reload, no sends")


if __name__ == "__main__":
    channel = 'chrome' if '--chrome' in sys.argv else 'msedge'
    with fixture() as (base, link, command), sync_playwright() as pw:
        browser = pw.chromium.launch(channel=channel, headless=True)
        try:
            check(browser.new_context(viewport=dict(width=1440,height=905),locale="zh-CN"), base, link, channel)
        finally:
            browser.close()
