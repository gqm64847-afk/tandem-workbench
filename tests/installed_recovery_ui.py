"""Reproduce a stale Codex thread and a Claude model rejection in two real client processes.
Only synthetic history, keys and the local HTTP test model from installed_agents.py are used.
"""

import argparse
import base64
import json
import shutil
import subprocess
import tempfile
import uuid
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import urlsplit

from installed_agents import new, root, settings
from playwright.sync_api import expect, sync_playwright

PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)
expected = "测试已完成 TW-42"


def archived(env):
    sid = str(uuid.uuid4())
    old = Path(env["CODEX_HOME"]) / "sessions/2026/12/26/rollout-example.jsonl"
    old.parent.mkdir(parents=True)
    items = [
        {"type": "session_meta", "payload": {"id": sid, "cwd": env["TANDEM_ROOT"], "source": "vscode"}}
    ]
    for role, txt in [("user", "旧问题不带入"), ("assistant", "原始结果")]:
        items.append(
            {
                "type": "response_item",
                "timestamp": "2026-12-26T01:00:00.000Z",
                "payload": {
                    "type": "message",
                    "role": role,
                    "content": [{"type": "input_text" if role == "user" else "output_text", "text": txt}],
                },
            }
        )
    old.write_text("".join(json.dumps(x) + "\n" for x in items), encoding="utf8")
    return old, sid, old.read_bytes()


@contextmanager
def application(browser, env, node, package, web):
    command = [str(node), "server/start.mjs"]
    if web:
        command.append("--web")
    with subprocess.Popen(
        command,
        cwd=package,
        env=env,
        text=True,
        encoding="utf-8",
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW,
    ) as proc:
        page = browser.new_page(
            viewport={"width": 1450, "height": 930}, locale="zh-CN", reduced_motion="reduce"
        )
        try:
            line = proc.stdout.readline().strip()
            assert line.startswith("Tandem http://127.0.0.1:")
            link = line.split()[-1]
            base = "http://" + urlsplit(link).netloc + "/"
            calls, errors = [], []

            def route(r):
                if not r.request.url.startswith(base):
                    return r.abort()
                if r.request.url == base + "api/turns":
                    calls.append(r.request.post_data_json)
                r.continue_()

            page.route("**/*", route)
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.set_default_timeout(25000)
            with page.expect_response(lambda r: r.url == base + "api/status") as response:
                page.goto(link)
            states = response.value.json()
            assert states["codex"] == "configured" and states["claude"] == "ready", states
            try:
                yield page, calls
                assert not errors, errors
                assert "PRIVATE-FIXTURE-KEY" not in page.locator("body").inner_text()
            except Exception:
                page.screenshot(path=root / ".tmp/installed-recovery-error.png")
                raise
        finally:
            page.close()
            proc.stdin.close()
            try:
                assert proc.wait(timeout=12) == 0
            except subprocess.TimeoutExpired:
                proc.terminate()
                proc.wait()
                raise


def test_ui(browser, home, package, web, node, http, env):
    old, sid, original = archived(env)
    params = browser, env, node, package, web
    with application(*params) as (page, calls):
        left, right = [page.locator(".pane." + a) for a in ("codex", "claude")]
        a, b = [pane.locator(".composer textarea") for pane in (left, right)]
        expect(left.locator(".answer").last).to_have_text("原始结果")
        left.locator("input[type=file]").set_input_files(
            [{"name": "图一.png", "mimeType": "image/png", "buffer": PNG}]
        )
        a.fill("本轮左栏问题")
        a.press("Enter")
        err = left.locator(".turn-error")
        expect(err).to_contain_text("找不到这条会话")
        expect(err).to_contain_text("恢复消息和附件")
        assert len(calls) == 1 and not http.calls
        http.reject_claude = True
        b.fill("右栏鉴权测试")
        b.press("Enter")
        auth = right.locator(".turn-error")
        expect(auth).to_contain_text("登录")
        expect(auth.get_by_role("button", name="重新登录")).to_be_visible()
        expect(right.locator(".answer")).to_have_count(0)
        assert "PRIVATE-FIXTURE-KEY" not in page.locator("body").inner_text()
        assert len(calls) == 2 and len(http.calls) == 1, (
            len(calls),
            [(item.get("model"), "右栏" in json.dumps(item, ensure_ascii=False)) for item in http.calls],
        )
        expect(auth.get_by_role("button", name="放回输入框")).to_be_visible()
        page.screenshot(path=root / (".tmp/installed-recovery-" + ("web" if web else "desktop") + ".png"))
        auth.get_by_role("button", name="放回输入框").click()
        expect(b).to_have_value("右栏鉴权测试")
        err.get_by_role("button", name="带上下文续聊").click()
        dialog = page.get_by_role("dialog", name="继续这段对话")
        expect(dialog.get_by_label("本轮消息")).to_have_value("本轮左栏问题")
        assert "原始结果" in dialog.get_by_label("编辑要带入的历史").input_value()
        dialog.get_by_label("编辑要带入的历史").fill("左栏仅授权摘录")
        expect(dialog).to_contain_text("附带本轮 1 个文件")
        dialog.get_by_role("button", name="续聊并发送").click()
        expect(left.locator(".answer").last).to_have_text(expected)
        expect(b).to_have_value("右栏鉴权测试")
        assert len(http.calls) == 2
        payload = json.dumps(http.calls[-1], ensure_ascii=False)
        assert "左栏仅授权摘录" in payload and "本轮左栏问题" in payload and "input_image" in payload
        assert all(s not in payload for s in ["右栏鉴权测试", "旧问题不带入", "原始结果", sid])
        http.reject_claude = False
        b.press("Enter")
        expect(right.locator(".answer").last).to_have_text(expected)
        expect(right.locator(".turn-error")).to_have_count(0)
        assert len(http.calls) == 3
        payload = json.dumps(http.calls[-1], ensure_ascii=False)
        assert "右栏鉴权测试" in payload and "左栏" not in payload
        expect(left.get_by_role("button", name="返回原会话", exact=False)).to_be_visible()
        expect(left.locator(".user-msg")).to_have_count(1)
        assert "Tandem context" not in left.inner_text()
        assert old.read_bytes() == original
        assert len(calls) == 4
    with application(*params) as (page, calls):
        left = page.locator(".pane.codex")
        expect(left.locator(".answer").last).to_have_text(expected)
        expect(left.locator(".user-msg")).to_have_count(1)
        assert "Tandem context" not in left.inner_text()
        left.get_by_role("button", name="返回原会话", exact=False).click()
        expect(left.locator(".answer")).to_have_text("原始结果")
        left.get_by_role("button", name="最近续聊").click()
        expect(left.locator(".answer").last).to_have_text(expected)
        box = left.locator(".composer textarea")
        box.fill("左栏下一轮")
        box.press("Enter")
        expect(left.locator(".answer")).to_have_count(2)
        expect(left.locator(".answer").last).to_have_text(expected)
        assert len(http.calls) == 4 and len(calls) == 1
        assert not calls[0].get("continuation")
        assert old.read_bytes() == original
    print(
        "PASS",
        "Web" if web else "desktop",
        "Codex & Claude real CLI / separate failures / attachment / authenticated retry / restart / resume / no duplicate calls",
        flush=True,
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("directory", type=Path, nargs="?", default=root)
    parser.add_argument("--web", action="store_true")
    args = parser.parse_args()
    package = args.directory.resolve()
    node = Path(shutil.which("node.exe")) if package == root else package / "node.exe"
    expect.set_options(timeout=32000)
    (root / ".tmp").mkdir(exist_ok=True)
    with (
        tempfile.TemporaryDirectory(dir=root / ".tmp", prefix="real-ui-") as tmp,
        sync_playwright() as pw,
    ):
        home = Path(tmp)
        http, env = new(home, node)
        try:
            settings(home, http, env)
            browser = pw.chromium.launch(channel="chrome" if args.web else "msedge", headless=True)
            try:
                test_ui(browser, home, package, args.web, node, http, env)
            finally:
                browser.close()
        finally:
            http.shutdown()
            http.server_close()
