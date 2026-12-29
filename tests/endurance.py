"""Time-based split pane endurance check. Only talks to the local isolated fixture.

Run after npm run build. Supply --minutes and --interval to simulate a work session
including idle polling, tab switches, two in-flight requests, errors and new drafts.
No stored profile, installed Agent or third party endpoint is accessed.
"""
import argparse
import json
import time
from statistics import median
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright
from native_ui import fixture


def run(browser, options, base, project, command):
    ctx = browser.new_context(viewport=dict(width=1430, height=865), locale="zh-CN")
    page = ctx.new_page()
    cdp = ctx.new_cdp_session(page)
    calls, errors, samples = [], [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("crash", lambda _: errors.append("renderer crashed"))
    page.set_default_timeout(12000)
    expect.set_options(timeout=14000)
    def local(route):
        req = route.request
        if not req.url.startswith(base):
            errors.append("unexpected outbound request")
            return route.abort()
        if urlsplit(req.url).path == "/api/turns":
            calls.append((req.post_data_json["agent"], req.post_data_json["text"]))
        route.continue_()
    page.route("**/*", local)
    page.goto(base + ("#open=" + command("invite")["ticket"] if options.web else ""))
    agents = ["codex", "claude"]
    panes = [page.locator(".pane." + a) for a in agents]
    boxes = [p.locator("textarea") for p in panes]
    for i, pane in enumerate(panes):
        expect(pane.locator(".answer")).to_have_text("History " + "CA"[i])
    if options.diagnose:
        cdp.send("DOM.enable")
        cdp.send("DOM.getDocument", {"depth":0})
    start = time.monotonic()
    elapsed = lambda: time.monotonic() - start
    cycle, failures, previous = 0, 0, ["", ""]
    latencies = []
    while cycle == 0 or elapsed() < options.minutes * 60:
        tick = elapsed()
        for box, value in zip(boxes, previous):
            expect(box).to_have_value(value)
        assert not errors, errors
        calls.clear()
        if cycle and cycle % 12 == 0:
            page.get_by_label("切换项目", exact=True).click()
            page.get_by_role("menuitem", name="tests", exact=True).click()
            expect(panes[0].locator(".answer")).to_have_text("History C2")
            expect(boxes[0]).to_have_value("")
            page.get_by_label("切换项目", exact=True).click()
            page.get_by_role("menuitem", name=project, exact=True).click()
            for box, value in zip(boxes, previous):
                expect(box).to_have_value(value)
        prompts = [f"第 {cycle} 轮 · {agent} · " + "双栏独立对话 " * (cycle % 14 + 1) for agent in agents]
        prompts = [s.rstrip() for s in prompts]
        order = [cycle % 2, 1 - cycle % 2]
        initiated = elapsed()
        for i in order:
            boxes[i].fill(prompts[i])
            boxes[i].press("Enter")
            expect(boxes[i]).to_have_value("")
        assert command("status") == ["claude", "codex"]
        latencies.append(round((elapsed() - initiated) * 1000))
        assert sorted(calls) == sorted(zip(agents, prompts))
        for i in reversed(order):
            if cycle % 9 == 4 and i == cycle % 2:
                command("fail " + agents[i] + " NETWORK")
                panes[i].get_by_role("button", name="放回输入框").click()
                expect(boxes[i]).to_have_value(prompts[i])
                failures += 1
            else:
                command("finish " + agents[i])
                expect(panes[i].locator(".answer").last).to_contain_text(agents[i] + " resume " + prompts[i])
        assert not command("status")
        previous = [f"{a} 草稿 {cycle}" for a in agents]
        for box, text in zip(boxes, previous):
            box.fill(text)
        if cycle % 4 == 1:
            page.set_viewport_size(dict(width=[375, 430, 320][cycle % 3], height=760))
            for a, box, text in zip(agents, boxes, previous):
                page.locator(".switch-agent button." + a).click()
                expect(box).to_be_visible()
                expect(box).to_have_value(text)
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.set_viewport_size(dict(width=1170 + (cycle * 37) % 480, height=715 + cycle % 9 * 22))
        if cycle % 8 == 2:
            boxes[0].focus()
            page.keyboard.press("Control+f")
            field = panes[0].get_by_label("查找当前会话")
            field.fill("History C")
            expect(panes[0].locator(".answer").first).to_have_text("History C")
            field.press("Escape")
            jump = panes[0].get_by_label("滚动到最新消息")
            if jump.is_visible():
                jump.click()
        page.wait_for_timeout(400)
        assert len(calls) == 2 and not errors, errors
        expect(page.locator(".storage-error")).to_have_count(0)
        if cycle % 5 == 0:
            cdp.send("HeapProfiler.collectGarbage")
            stats = cdp.send("Memory.getDOMCounters")
            point = dict(cycle=cycle, seconds=round(elapsed()), **stats,
                         mb=round(cdp.send("Runtime.getHeapUsage")["usedSize"] / 1048576, 2),
                         mounted=page.locator("[data-message-id]").count(),
                         median_ms=median(latencies[-5:]))
            assert point["mounted"] <= 64, point
            point["live"] = page.evaluate("""()=>{
              const iter=document.createNodeIterator(document,NodeFilter.SHOW_ALL)
              let n=0
              while(iter.nextNode())n++
              return n
            }""")
            if options.diagnose and cycle%20==0:
                from collections import Counter
                try:
                    trees=cdp.send("DOM.getDetachedDomNodes")["detachedNodes"]
                    point["detached"]=len(trees)
                    point["tags"]=dict(Counter(t["treeNode"]["nodeName"] for t in trees).most_common(10))
                    point["retained"]=sum(len(t.get("retainedNodeIds",[])) for t in trees)
                except Exception as e:
                    point["unavailable"]=str(e)[:100]
            samples.append(point)
            print(json.dumps(point), flush=True)
        cycle += 1
        delay = min(options.minutes * 60 - elapsed(), tick + options.interval - elapsed())
        if delay > 0:
            page.wait_for_timeout(delay * 1000)
    if options.web:
        page.reload()
        for box, text in zip(boxes, previous):
            expect(box).to_have_value(text)
    assert not errors, errors
    print("PASS", json.dumps(dict(rounds=cycle, seconds=round(elapsed()), turns=cycle*2,
          recovered=failures, median_ms=median(latencies), peak_mb=max(p["mb"] for p in samples),
          mounted=max(p["mounted"] for p in samples))), flush=True)
    ctx.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--minutes", type=float, default=1)
    parser.add_argument("--interval", type=float, default=6)
    parser.add_argument("--web", action="store_true")
    parser.add_argument("--diagnose", action="store_true")
    parser.add_argument("--channel", choices=["chrome", "msedge"], default="chrome")
    opts = parser.parse_args()
    with fixture(*(["--web"] if opts.web else [])) as backend, sync_playwright() as pw:
        client = pw.chromium.launch(channel=opts.channel, headless=True)
        try:
            run(client, opts, *backend)
        finally:
            client.close()
