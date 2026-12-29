"""Run python tests/native_ui.py after npm run build. Uses an isolated in-memory local backend."""

from contextlib import contextmanager
import json
from pathlib import Path
import subprocess

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]


@contextmanager
def fixture(*args, package=None):
    root = package or ROOT
    node = str(package / "node.exe") if package else "node"
    proc = subprocess.Popen(
        [node, "tests/native_fixture.mjs", *args], cwd=root, stdin=subprocess.PIPE,
        stdout=subprocess.PIPE, text=True, encoding="utf-8",
    )

    def command(action):
        proc.stdin.write(action + "\n")
        proc.stdin.flush()
        return json.loads(proc.stdout.readline())

    try:
        settings = json.loads(proc.stdout.readline())
        assert settings["port"] != 4173
        yield f"http://127.0.0.1:{settings['port']}/", settings["project"], command
    finally:
        proc.stdin.close()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
        proc.stdout.close()
        assert proc.returncode == 0


def exercise(page, base, project, command):
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("response", lambda r: errors.append((r.url, r.status)) if r.status >= 400 else None)
    page.route("**/*", lambda r: r.continue_() if r.request.url.startswith(base) else r.abort())
    page.set_default_timeout(6500)
    page.goto(base)
    left = page.locator(".pane.codex")
    right = page.locator(".pane.claude")
    codex = left.locator("textarea")
    claude = right.locator("textarea")

    def click(label):
        page.get_by_role("button", name=label, exact=True).click()

    def send(box, prompt):
        box.fill(prompt)
        box.press("Enter")
        expect(box).to_have_value("")

    def check_layout(width, height):
        page.set_viewport_size({"width": width, "height": height})
        expect(page.locator(".composer:visible")).to_have_count(1)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        box = page.locator(".send:visible").bounding_box()
        assert box and box["x"] + box["width"] <= width and box["y"] + box["height"] <= height

    expect(left.locator(".answer")).to_have_text("History C")
    expect(right.locator(".answer")).to_have_text("History A")
    click("新建 Codex 会话")
    expect(left.locator(".session-picker")).to_have_text("新会话")
    page.keyboard.press("Alt+n")
    page.get_by_role("dialog").get_by_role("button", name="Claude Code").click()
    expect(right.locator(".session-picker")).to_have_text("新会话")
    send(codex, "synthetic one")
    send(claude, "synthetic two")
    expect(left.locator(".thinking")).to_be_visible()
    expect(right.locator(".thinking")).to_be_visible()
    assert command("status") == ["claude", "codex"]
    assert command("finish codex") == ["claude"]
    assert command("finish claude") == []
    # Do not press refresh here. The native polling path must deliver both replies.
    expect(left.locator(".answer")).to_have_text("codex start synthetic one")
    expect(right.locator(".answer")).to_have_text("claude start synthetic two")
    print("Initial synchronization, independent creation and parallel sends: OK")

    page.reload()
    expect(left.locator(".answer")).to_have_text("codex start synthetic one")
    expect(right.locator(".answer")).to_have_text("claude start synthetic two")
    send(codex, "synthetic three")
    send(claude, "stop me")
    expect(right.locator(".thinking")).to_be_visible()
    click("停止 Claude Code 回复")
    expect(right.locator(".turn-error")).to_be_visible()
    assert command("status") == ["codex"]
    assert command("finish codex") == []
    click("同步本机会话")
    expect(left.locator(".answer")).to_have_text(["codex start synthetic one", "codex resume synthetic three"])
    expect(right.locator(".answer")).to_have_text("claude start synthetic two")
    command("external")
    expect(left.locator(".answer").last).to_have_text("External answer")
    expect(left.locator(".answer")).to_have_count(3)
    assert "synthetic" not in page.evaluate("JSON.stringify(localStorage)")
    print("Reload, resume, stop, native append and deduplication: OK")

    codex.fill("private draft")
    click("切换项目")
    page.get_by_role("menuitem", name="tests", exact=True).click()
    expect(left.locator(".answer")).to_have_text("History C2")
    expect(codex).to_have_value("")
    expect(right.locator(".empty")).to_be_visible()
    send(claude, "second project")
    expect(right.locator(".thinking")).to_be_visible()
    command("finish claude")
    expect(right.locator(".answer")).to_have_text("claude start second project")
    click("切换项目")
    page.get_by_role("menuitem", name=project, exact=True).click()
    expect(codex).to_have_value("private draft")
    expect(left.locator(".answer").last).to_have_text("External answer")
    expect(right.locator(".answer")).to_have_text("claude start synthetic two")
    print("Project selection, blank agent creation and draft isolation: OK")

    check_layout(375, 812)
    page.locator(".switch-agent button.codex").click()
    expect(codex).to_have_value("private draft")
    page.locator(".switch-agent button.claude").click()
    expect(claude).to_be_visible()
    expect(codex).not_to_be_visible()
    click("展开侧边栏")
    page.locator(".history-row.codex").filter(has_text="Initial Codex").locator(".history").click()
    expect(codex).to_be_visible()
    expect(left.locator(".answer")).to_have_text("History C")
    check_layout(812, 375)
    assert not errors, errors
    print("Mobile switcher, history drawer and landscape: OK")


if __name__ == "__main__":
    expect.set_options(timeout=6500)
    with fixture() as config, sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", headless=True)
        try:
            tab = browser.new_page(viewport={"width": 1440, "height": 900}, locale="zh-CN")
            exercise(tab, *config)
        finally:
            browser.close()
