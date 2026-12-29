"""Exercise split-pane scrolling in a temporary Chrome profile with entirely synthetic messages."""
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


def seed():
    paragraph = "这是用于测试换行的中文段落。改变窗口尺寸时，固定当前阅读位置，不应该在两条消息之间来回跳动。" * 3
    long_text = "\n\n".join(f"段落 {i:03d} {paragraph}" for i in range(60))

    def chat(agent, name):
        transcript = [paragraph, paragraph * 4, "下面是长文", long_text, paragraph, paragraph * 3]
        return dict(
            agent=agent,
            id=name,
            title=name,
            draft="",
            files=[],
            updated=10,
            model="test",
            messages=[
                dict(id=name + str(i), role="assistant" if i % 2 else "user", text=text, time="10:00")
                for i, text in enumerate(transcript)
            ],
        )

    project = dict(
        id="synthetic",
        name="Synthetic",
        branch="main",
        chats=[chat("codex", "C1"), chat("claude", "A1"), chat("codex", "C2")],
        active={"codex": "C1", "claude": "A1"},
    )
    return dict(projects=[project], projectId=project["id"])


def settle(page):
    page.evaluate("() => new Promise(resolve => requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))")


def exercise(page, url):
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(url)
    page.evaluate("(s)=>localStorage.setItem('tandem.workspace.v1', JSON.stringify(s))", seed())
    page.reload()
    page.evaluate("document.fonts.ready")
    left = page.locator(".pane.codex .feed")
    right = page.locator(".pane.claude .feed")
    expect(left.locator(".answer")).to_have_count(3)
    settle(page)

    def gap(feed):
        return feed.evaluate("el=>el.scrollHeight - el.clientHeight - el.scrollTop")

    def marker():
        # Measure a fixed character deep inside a single multi-page message.
        return left.evaluate("""el=>{
          const body=el.querySelectorAll('.reply')[1]
          const walker=document.createTreeWalker(body,NodeFilter.SHOW_TEXT)
          let node=walker.nextNode()
          while (node && !node.textContent.includes('段落 030')) node=walker.nextNode()
          const offset=node.textContent.indexOf('段落 030')
          const range=new Range();range.setStart(node,offset);range.setEnd(node,offset+1)
          return range.getBoundingClientRect().top-el.getBoundingClientRect().top
        }""")

    def check(reading=False):
        settle(page)
        assert abs(gap(right)) <= 1, f"Claude lost bottom by {gap(right)} px"
        if reading:
            assert abs(marker() - 24) <= 2, f"Reading marker moved to y={marker()}"
        else:
            assert abs(gap(left)) <= 1, f"Codex lost bottom by {gap(left)} px"

    def drag(reading=False, swapped=False):
        box = page.locator(".divider").bounding_box()
        x, y = box["x"] + box["width"] / 2, box["y"] + 70
        page.mouse.move(x, y)
        page.mouse.down()
        original = left.bounding_box()["width"]
        for dx in (-135, -80, -10, 70, 140, 55, -96, 0):
            page.mouse.move(x + dx, y, steps=4)
            check(reading)
            displacement = left.bounding_box()["width"] - original
            assert abs(displacement - (-dx if swapped else dx)) < 2
        page.mouse.up()
        check(reading)

    check()
    drag()
    print("Pinned both panes throughout divider drag")
    left.evaluate("(el,target)=>el.scrollTop += target-24", marker())
    check(True)
    drag(True)
    for w, h in [(1210, 755), (1560, 975), (1390, 800), (1440, 900)]:
        page.set_viewport_size({"width": w, "height": h})
        check(True)
    print("Preserved a text range across pane and browser resizes")

    for swapped in (True, False):
        page.get_by_label("切换 Agent · Codex").click()
        page.get_by_role("menuitem", name="Claude Code", exact=True).click()
        check(True)
        assert (left.bounding_box()["x"] > right.bounding_box()["x"]) == swapped
        if swapped:
            drag(True, swapped=True)
    print("Moved both scroll positions with their Agent when swapping panels")

    page.get_by_label("放大 Codex").click()
    expect(right).to_be_hidden()
    for width in (1440, 375, 1440):
        page.set_viewport_size({"width": width, "height": 900})
        for agent in ("claude", "codex"):
            page.locator(".switch-agent button." + agent).click()
            settle(page)
            if agent == "claude":
                expect(right).to_be_visible()
                assert abs(gap(right)) <= 1
            else:
                expect(left).to_be_visible()
                assert abs(marker() - 24) <= 2
    page.get_by_role("button", name="恢复分屏").click()
    check(True)
    print("Restored either Agent's position in single-pane and narrow layouts")

    for draft in ["可随面板换行的长草稿。" * 10, "long draft\n" * 20, ""]:
        for box in page.locator("textarea").all():
            box.fill(draft)
        check(True)
        if draft.startswith("可随"):
            drag(True)
    for feed in (left, right):
        feed.evaluate("""async el=>{
          const img=document.createElement('img')
          img.style.display='block'
          el.querySelector('.answer').append(img)
          img.src='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="130"/>')
          await img.decode()
          el.querySelectorAll('.answer')[2].append('补充消息'.repeat(90))
        }""")
    check(True)
    print("Preserved scroll while composers, deferred images and transcript grew")
    for name in ["C2", "C1"]:
        page.get_by_label("切换 Codex 会话").click()
        page.get_by_role("menuitem", name=name, exact=True).click()
        expect(page.locator(".pane.codex .session-picker")).to_have_text(name)
        check(name == "C1")
    page.get_by_label("滚动到最新消息").click()
    check()
    assert not errors, errors
    print("Restored history on chat switch, then jumped to bottom")


if __name__ == "__main__":
    target = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[1] / "dist" / "index.html"
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", headless=True)
        try:
            tab = browser.new_page(viewport={"width": 1440, "height": 900}, locale="zh-CN")
            exercise(tab, target.resolve(strict=True).as_uri())
        finally:
            browser.close()
