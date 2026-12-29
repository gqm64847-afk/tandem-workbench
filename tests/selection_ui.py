"""Hold one create acknowledgement until a second pane discovers both drafts.
Exercises the unmodified UI and server with local fixture agents only.
"""

import sys
from urllib.parse import unquote

from native_ui import fixture
from playwright.sync_api import expect, sync_playwright


def exercise(browser, blocked, web):
    with fixture(*(["--web"] if web else [])) as (url, _, control):
        page = browser.new_page(
            viewport={"width": 1440, "height": 900}, locale="zh-CN", reduced_motion="reduce"
        )
        try:
            sent = []
            created = {}
            errors = []

            def guard(route):
                req = route.request
                if not req.url.startswith(url):
                    return route.abort()
                if req.url.endswith("/api/chats"):
                    data = req.post_data_json
                    created[data["agent"]] = data["draftId"]
                if req.url.endswith("/api/turns"):
                    sent.append(req.post_data_json)
                route.continue_()

            page.route("**/*", guard)
            page.on("pageerror", lambda e: errors.append(str(e)))
            # Hold only the renderer's create acknowledgement. The native
            # store has already created the draft and can include it in polls.
            page.add_init_script(
                """(()=>{
              const fetchOriginal=window.fetch.bind(window)
              const gate=new Promise(resolve=>window.acknowledgeDraft=resolve)
              window.fetch=async (input,init)=>{
                const result=await fetchOriginal(input,init)
                if(String(input).endsWith('/api/chats') && JSON.parse(init.body).agent==='BLOCKED') {
                  window.holdingDraft=true
                  await gate
                }
                return result
              }
            })()""".replace("BLOCKED", blocked)
            )
            page.goto(url + ("#open=" + control("invite")["ticket"] if web else ""))
            panes = {a: page.locator(".pane." + a) for a in ["codex", "claude"]}
            other = "claude" if blocked == "codex" else "codex"
            for pane in panes.values():
                expect(pane.locator(".answer")).to_be_visible()

            def create(a):
                label = "Codex" if a == "codex" else "Claude Code"
                panes[a].get_by_role("button", name="新建 " + label + " 会话", exact=True).click()
                expect(panes[a].locator(".session-picker")).to_have_text("新会话")

            with page.expect_response(lambda r: r.url.endswith("/api/chats")):
                create(blocked)

            # The server must have supplied both history bodies before Enter.
            def body_received(agent):
                return page.expect_response(
                    lambda r: "/api/sessions/" + agent + ":draft:" in unquote(r.url), timeout=7500
                )

            with body_received(blocked), body_received(other):
                create(other)
            assert page.evaluate("() => window.holdingDraft === true")
            for agent in [blocked, other]:
                pane = panes[agent]
                expect(pane.locator(".session-picker")).to_have_text("新会话")
                box = pane.locator(".composer textarea")
                box.fill("仅发送到新会话 " + agent)
                box.press("Enter")
            for pane in panes.values():
                expect(pane.locator(".thinking")).to_be_visible()
            assert control("status") == ["claude", "codex"]
            assert len(sent) == 2
            assert all(r["chatId"] == created[r["agent"]] for r in sent)
            for a in [blocked, other]:
                control("finish " + a)
            page.get_by_role("button", name="同步本机会话", exact=True).click()
            for a, pane in panes.items():
                expect(pane.locator(".answer")).to_have_text(a + " start 仅发送到新会话 " + a)
            # A later acknowledgement must not steal focus from a manual selection.
            label = "Initial Codex" if blocked == "codex" else "Initial Claude"
            page.locator(".history-row." + blocked).filter(has_text=label).locator(".history").click()
            with page.expect_response(lambda r: "/api/sessions" in r.url):
                page.evaluate("() => window.acknowledgeDraft()")
            expect(panes[blocked].locator(".session-picker")).to_have_text(label)
            expect(panes[other].locator(".answer")).to_have_text(other + " start 仅发送到新会话 " + other)
            assert not errors, errors
            print(
                "PASS",
                "web" if web else "desktop",
                "delayed " + blocked + " acknowledgement, both new IDs, manual selection preserved",
            )
        finally:
            page.close()


if __name__ == "__main__":
    web = "--web" in sys.argv
    expect.set_options(timeout=9000)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome" if web else "msedge", headless=True)
        try:
            for agent in ("codex", "claude"):
                exercise(browser, agent, web)
        finally:
            browser.close()
