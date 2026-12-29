"""Exercise the actual renderer, upload route and workbench with local fixture agents."""

import base64
import sys

from native_ui import ROOT, fixture
from playwright.sync_api import expect, sync_playwright

PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)
OUT = ROOT / ".tmp"
OUT.mkdir(exist_ok=True)
web = "--web" in sys.argv


def exercise(browser, url, command):
    context = browser.new_context(
        viewport={"width": 1410, "height": 904}, locale="zh-CN", reduced_motion="reduce"
    )
    page = context.new_page()
    page.set_default_timeout(12000)
    sent, errors = [], []

    def route(r):
        if not r.request.url.startswith(url):
            return r.abort()
        if r.request.url.endswith("api/turns"):
            sent.append(r.request.post_data_json)
        r.continue_()

    page.route("**/*", route)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on(
        "response", lambda r: errors.append([r.url.split("/")[-1], r.status]) if r.status >= 400 else None
    )
    page.goto(url + ("#open=" + command("invite")["ticket"] if web else ""))
    left, right = (page.locator(".pane." + a) for a in ("codex", "claude"))
    box, other = (a.locator(".composer textarea") for a in (left, right))
    expect(left.locator(".answer")).to_have_text("History C")
    expect(right.locator(".answer")).to_have_text("History A")
    files = [
        {"name": "design.png", "mimeType": "image/png", "buffer": PNG},
        {"name": "test.txt", "mimeType": "text/plain", "buffer": b"only-codex-attachment"},
    ]
    left.locator("input[type=file]").set_input_files(files)
    expect(left.locator(".upload-chip")).to_have_count(2)
    box.fill("下一步确认左栏")
    box.press("Enter")
    other.fill("右栏独立的问题")
    other.press("Enter")
    expect(left.locator(".thinking")).to_be_visible()
    expect(right.locator(".thinking")).to_be_visible()
    assert command("fail codex NO_SESSION") == ["claude"]
    assert command("fail claude MODEL") == []
    expect(left.locator(".turn-error")).to_contain_text("找不到这条会话")
    expect(right.locator(".turn-error")).to_contain_text("当前模型不可用")
    expect(left.locator(".turn-error button").filter(has_text="恢复消息和附件")).to_be_visible()
    assert len(sent) == 2
    page.screenshot(path=OUT / "recovery-both.png")
    left.locator(".turn-detail").focus()
    expect(left.get_by_role("tooltip")).to_contain_text("退出码 1")
    for width, height in [(1030, 650), (821, 617), (390, 790), (328, 675), (1410, 904)]:
        page.set_viewport_size({"width": width, "height": height})
        page.wait_for_timeout(160)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        for alert in page.locator(".turn-error:visible").all():
            assert alert.evaluate("a=>a.scrollWidth <= a.clientWidth + 1")
        if width == 390:
            page.screenshot(path=OUT / "recovery-narrow.png")
    right.get_by_role("button", name="重选模型").click()
    expect(other).to_have_value("右栏独立的问题")
    expect(page.get_by_role("dialog", name="选择模型")).to_be_visible()
    page.keyboard.press("Escape")
    other.fill("右栏后来输入的草稿")
    expect(right.locator(".turn-error button").filter(has_text="放回输入框")).to_have_count(0)
    expect(left.locator(".upload-chip")).to_have_count(0)
    left.locator(".turn-error").get_by_role("button", name="带上下文续聊").click()
    dialog = page.get_by_role("dialog", name="继续这段对话")
    history = dialog.get_by_label("编辑要带入的历史")
    expect(history).to_have_value("我\nInitial Codex\n\nCodex\nHistory C")
    expect(dialog.get_by_label("本轮消息")).to_have_value("下一步确认左栏")
    expect(dialog).to_contain_text("附带本轮 2 个文件")
    dialog.get_by_role("button", name="取消").click()
    assert len(sent) == 2 and command("status") == []
    expect(left.locator(".upload-chip")).to_have_count(2)
    expect(right.locator(".upload-chip")).to_have_count(0)
    expect(box).to_have_value("下一步确认左栏")
    box.press("Enter")
    expect(dialog).to_be_visible()
    history.fill("仅确认左栏的历史")
    with page.expect_response(lambda r: r.url.endswith("/api/turns")) as reply:
        dialog.get_by_role("button", name="续聊并发送").click()
    assert reply.value.ok, (reply.value.status, reply.value.text())
    expect(left.locator(".thinking")).to_be_visible()
    assert len(sent) == 3 and sent[-1]["agent"] == "codex"
    assert sent[-1]["continuation"]["context"] == "仅确认左栏的历史"
    assert sent[-1]["attachments"] == sent[0]["attachments"]
    assert command("finish codex") == []
    expect(left.locator(".answer").last).to_have_text("续聊成功")
    expect(left.locator(".user-msg")).to_have_count(1)
    expect(left.locator(".turn-error")).to_have_count(0)
    expect(left.locator(".user-msg")).not_to_contain_text("Tandem context")
    expect(other).to_have_value("右栏后来输入的草稿")
    box.fill("再问一次")
    with page.expect_response(lambda r: r.url.endswith("/api/turns")) as reply:
        box.press("Enter")
    assert reply.value.ok, (reply.value.status, reply.value.text())
    expect(left.locator(".thinking")).to_be_visible()
    assert command("finish codex") == []
    expect(left.locator(".answer").last).to_have_text("codex resume 再问一次")
    assert len(sent) == 4 and not sent[-1].get("continuation")
    left.get_by_role("button", name="返回原会话", exact=False).click()
    expect(left.locator(".answer").last).to_have_text("History C")
    expect(left.get_by_role("button", name="最近续聊")).to_be_visible()
    expect(other).to_have_value("右栏后来输入的草稿")
    assert command("status") == []
    assert not errors, errors
    print(
        "Recovery UI passed",
        "web" if web else "desktop renderer",
        "dual failure, model, draft, attachments, preview, branch, resume, narrow view",
    )
    context.close()


if __name__ == "__main__":
    expect.set_options(timeout=12500)
    with fixture(*(["--web"] if web else [])) as (url, _, command), sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome" if web else "msedge", headless=True)
        try:
            exercise(browser, url, command)
        finally:
            browser.close()
