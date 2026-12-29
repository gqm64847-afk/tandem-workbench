"""Page through large local transcripts in an isolated, synthetic Chrome profile."""
import sys
from pathlib import Path
from playwright.sync_api import expect, sync_playwright


def seed():
    def chat(agent):
        rows = []
        for i in range(1200):
            text = f"第 {i} 条。**独立会话**，测量加载前后的阅读位置。"
            if i in (4, 1183):
                text += "\n\n```js\nconst anchor = 42;\n```"
            if i == 608:
                text += f"\n\n定位到 **{agent}** 的中段历史。"
            rows.append(dict(id=f"{agent}:{i}", time="11:00", role="assistant" if i % 2 else "user", text=text))
        return dict(agent=agent, id=agent, title=agent, model="test", updated=1, files=[], draft="", messages=rows)

    project = dict(id="large", name="Large", branch="main", chats=[chat("codex"), chat("claude")],
                   active={"codex": "codex", "claude": "claude"})
    return dict(projects=[project], projectId="large")


def exercise(page, url):
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.set_default_timeout(5000)
    page.goto(url)
    page.evaluate("s => localStorage.setItem('tandem.workspace.v1', JSON.stringify(s))", seed())
    page.reload()
    page.evaluate("document.fonts.ready")
    pane = page.locator(".pane.codex")
    feed = pane.locator(".feed")
    sibling = page.locator(".pane.claude .feed")
    articles = feed.locator("[data-message-id]")

    def settle():
        page.evaluate("() => new Promise(r => requestAnimationFrame(()=>requestAnimationFrame(()=>r())))")
        assert abs(sibling.evaluate("el => el.scrollHeight - el.clientHeight - el.scrollTop")) <= 1
        assert articles.count() <= 40
        assert not errors, errors

    def offset(key):
        return feed.evaluate("""(el, key) => el.querySelector('[data-message-id="' + key + '"]')
            .getBoundingClientRect().top - el.getBoundingClientRect().top""", key)

    def visible(i):
        loc = feed.locator(f'[data-message-id="codex:{i}"]')
        expect(loc).to_be_in_viewport()
        settle()

    visible(1199)
    print('Opened 2,400 messages with', articles.count(), 'mounted per pane')
    for direction in (-1, -1, 1, 1):
        original = articles.first.get_attribute('data-message-id')
        key, before = feed.evaluate("""(el, dir) => {
          el.scrollTop = dir < 0 ? 80 : el.scrollHeight - el.clientHeight - 80
          const top = el.getBoundingClientRect().top
          const marker = [...el.querySelectorAll('[data-message-id]')].find(a=>a.getBoundingClientRect().top >= top)
          return [marker.dataset.messageId,marker.getBoundingClientRect().top-top]
        }""", direction)
        expect(articles.first).not_to_have_attribute("data-message-id", original)
        settle()
        assert abs(before - offset(key)) <= 1, (before, offset(key))
    print('Bidirectional page boundaries held the visible message within 1px')

    pane.locator('textarea').click()
    page.keyboard.press('Control+f')
    field = pane.get_by_label("查找当前会话")
    field.fill("const anchor = 42;")
    expect(pane.locator(".find-bar small")).to_have_text("1 / 2")
    visible(4)
    assert page.evaluate("() => [...CSS.highlights.get('selected-codex')][0].toString()") == "const anchor = 42;"
    field.press("Enter")
    visible(1183)
    field.press("Shift+Enter")
    visible(4)
    field.fill("独立会话")
    expect(pane.locator(".find-bar small")).to_have_text("1 / 1200")
    field.press("Shift+Enter")
    expect(pane.locator(".find-bar small")).to_have_text("1200 / 1200")
    visible(1199)
    field.press('Escape')
    assert page.evaluate("!CSS.highlights.has('selected-codex')")
    print('Ctrl+F traversed all pages and highlighted a multi-token code expression')

    page.keyboard.press("Control+k")
    search = page.get_by_role("combobox")
    search.fill("**codex** 的中段")
    search.press("Enter")
    expect(feed.locator('.search-arrival')).to_have_attribute("data-message-id", "codex:608")
    visible(608)
    expect(feed.locator('.search-arrival')).to_have_count(0)
    before = offset("codex:608")
    page.get_by_label("切换 Agent · Codex").click()
    page.get_by_role("menuitem", name="Claude Code", exact=True).click()
    visible(608)
    assert abs(before - offset('codex:608')) <= 1
    pane.locator('textarea').fill('未发送\n' * 6)
    settle()
    assert abs(before - offset('codex:608')) <= 1
    pane.get_by_label("滚动到最新消息").click()
    visible(1199)
    expect(pane.locator(".jump")).to_have_count(0)
    print('Global source match, 2s feedback, pane swap, draft growth and latest-message shortcut: OK')


if __name__ == "__main__":
    target = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[1] / "dist" / "index.html"
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", headless=True)
        try:
            exercise(browser.new_page(viewport={"width": 1440, "height": 900}, locale="zh-CN"),
                     target.resolve(strict=True).as_uri())
        finally:
            browser.close()
