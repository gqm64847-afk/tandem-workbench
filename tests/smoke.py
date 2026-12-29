"""Run with python tests/smoke.py [dist/index.html | file:///... | http://127.0.0.1:5173]."""

from argparse import ArgumentParser
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import Page, expect, sync_playwright


def target_url(target: str) -> str:
    if urlsplit(target).scheme in {"http", "https", "file"}:
        return target
    return Path(target).resolve(strict=True).as_uri()


def no_overflow(page: Page) -> None:
    page.evaluate("document.fonts.ready")
    width, available = page.evaluate(
        "[document.documentElement.scrollWidth, window.innerWidth]"
    )
    assert width <= available, f"Page width {width}px exceeds viewport {available}px"


def desktop(page: Page) -> None:
    codex = page.locator('textarea[aria-label="向 Codex 发送消息"]')
    claude = page.locator('textarea[aria-label="向 Claude Code 发送消息"]')
    expect(codex).to_be_visible()
    expect(claude).to_be_visible()
    left, right = codex.bounding_box(), claude.bounding_box()
    assert left and right and left["x"] + left["width"] <= right["x"]
    no_overflow(page)

    separator = page.get_by_role("separator", name="调整两栏宽度")
    box = separator.bounding_box()
    assert box
    page.mouse.move(box["x"] + box["width"] / 2, box["y"] + 30)
    page.mouse.down()
    page.mouse.move(box["x"] + 125, box["y"] + 30, steps=6)
    page.mouse.up()
    expect(separator).to_have_attribute("aria-valuenow", "60")
    assert codex.bounding_box()["width"] > claude.bounding_box()["width"]
    separator.press("Enter")
    expect(separator).to_have_attribute("aria-valuenow", "50")

    first = "Codex 独立消息 1701"
    second = "Claude 独立消息 2702"
    codex.fill(first)
    claude.fill(second)
    page.reload()
    expect(codex).to_have_value(first)
    expect(claude).to_have_value(second)

    codex.press("Enter")
    expect(codex).to_have_value("")
    expect(claude).to_have_value(second)
    codex.fill("仅保留在左栏的草稿")
    claude.press("Enter")
    expect(claude).to_have_value("")
    expect(codex).to_have_value("仅保留在左栏的草稿")

    for text, pane in ((first, left), (second, right)):
        message = page.get_by_text(text, exact=True)
        expect(message).to_be_visible()
        box = message.bounding_box()
        assert box and pane["x"] <= box["x"] + box["width"] / 2 <= pane["x"] + pane["width"], (
            f"Message rendered outside its own pane: {text}"
        )

    page.keyboard.press("Control+k")
    search = page.locator('input:is([type="search"], [type="text"], :not([type])):visible')
    expect(search).to_be_focused()
    page.keyboard.press("Escape")
    expect(search).to_be_hidden()
    expect(codex).to_have_value("仅保留在左栏的草稿")


def mobile(page: Page) -> None:
    composer = page.locator('textarea[aria-label^="向 "][aria-label$=" 发送消息"]:visible')
    expect(composer).to_have_count(1)
    no_overflow(page)
    page.get_by_role("button",name="展开侧边栏").click()
    page.get_by_role("button",name="筛选会话").click()
    page.keyboard.press("Escape")
    expect(page.get_by_role("menu")).to_have_count(0)
    expect(page.locator("aside")).to_be_visible()
    page.keyboard.press("Escape")
    expect(page.locator("aside")).to_be_hidden()
    page.locator(".switch-agent .claude").click()
    expect(composer).to_have_attribute("aria-label", "向 Claude Code 发送消息")
    page.set_viewport_size({"width": 812, "height": 375})
    expect(composer.first).to_be_visible()
    no_overflow(page)


def main() -> None:
    parser = ArgumentParser(description=__doc__)
    default = Path(__file__).resolve().parents[1] / "dist" / "index.html"
    parser.add_argument("target", nargs="?", default=str(default))
    url = target_url(parser.parse_args().target)
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel="chrome", headless=True)
        try:
            for check, width, height in ((desktop, 1440, 900), (mobile, 375, 812)):
                page = browser.new_page(
                    viewport={"width": width, "height": height},
                    locale="zh-CN",
                    reduced_motion="reduce",
                )
                errors = []
                page.on("pageerror", lambda error: errors.append(str(error)))
                page.goto(url)
                check(page)
                assert not errors, errors
                page.close()
                print(f"{check.__name__}: OK")
        finally:
            browser.close()


if __name__ == "__main__":
    main()
