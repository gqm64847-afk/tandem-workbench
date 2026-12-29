"""Opt-in reading position recovery, with two panes, resizing and rewritten native history."""
import argparse
from time import monotonic
import json

from native_ui import fixture
from playwright.sync_api import expect, sync_playwright


def run(p, url, command, opts):
    errors, saved, remote = [], {}, []
    p.set_default_timeout(8000)
    p.on("pageerror", lambda e: errors.append(str(e)))

    def bridge(msg):
        if msg.startswith('theme.'):
            return ''
        uid, action, data = msg.split(' ', 2)
        if action == 'save':
            saved.update(json.loads(data))
        return uid + ' ok ' + (json.dumps(saved, ensure_ascii=False) if action == 'read' and saved else '')

    def local(route):
        req = route.request
        if not req.url.startswith(url) or req.url.endswith('/turns'):
            errors.append('unexpected network call')
            return route.abort()
        if req.url.endswith('/web/state') and req.method == 'POST':
            remote.append(req.post_data_json)
        route.continue_()
    p.route('**/*', local)
    if not opts.web:
        p.expose_function('transport', bridge)
        p.add_init_script("""
            let listener
            window.chrome.webview = {
              addEventListener(t, f) {listener=f},
              async postMessage(msg) {listener({data:await window.transport(msg)})}
            }
        """)
    p.goto(url + ('#open='+command('invite')['ticket'] if opts.web else '?launch='+'p'*43))
    agents = ['codex', 'claude']
    panes = [p.locator('.pane.' + key) for key in agents]
    feeds = [pane.locator('.feed') for pane in panes]

    def toggle(enabled):
        p.keyboard.press('Control+,')
        option = p.get_by_role('switch', name='记住阅读位置', exact=True)
        expect(option).to_have_attribute('aria-checked', str(not enabled).lower())
        option.click()
        expect(option).to_have_attribute('aria-checked', str(enabled).lower())
        p.keyboard.press('Escape')

    def see(i, index):
        row = feeds[i].locator('[data-message-id="' + agents[i] + ':' + str(index) + '"]')
        expect(row).to_be_in_viewport()
        return row

    def locate(i, index):
        pane = panes[i]
        pane.locator('textarea').click()
        p.keyboard.press('Control+f')
        field = pane.get_by_label('查找当前会话')
        field.fill('第 ' + str(index) + ' 条记录')
        expect(pane.locator('.find-bar small')).to_have_text('1 / 1')
        see(i, index)
        field.press('Escape')
        p.wait_for_timeout(90)

    def move_to_line():
        feeds[0].evaluate("""el=>{
          const msg=el.querySelector('[data-message-id="codex:519"]')
          el.scrollTop+=msg.getBoundingClientRect().top-el.getBoundingClientRect().top+980
        }""")
        p.wait_for_timeout(90)
        return feeds[0].evaluate("""el => {
          const a=el.querySelector('[data-message-id="codex:519"]')
          const top=el.getBoundingClientRect().top
          const c = document.caretRangeFromPoint(a.getBoundingClientRect().left+38,top+36)
          const node=c.startContainer
          if (!a.contains(node) || node.nodeType!==3) throw Error("line unavailable")
          const offset=c.startOffset, path=[]
          for(let t=node;t!==a;t=t.parentNode) path.unshift([...t.parentNode.childNodes].indexOf(t))
          c.setEnd(node,offset+1)
          return {path,offset,y:c.getBoundingClientRect().top-top}
        }""")

    def verify_line(position):
        see(0,519)
        p.evaluate('document.fonts.ready')
        p.wait_for_timeout(100)
        delta = feeds[0].evaluate("""(el,{path,offset,y})=>{
          const a=el.querySelector('[data-message-id="codex:519"]')
          const node=path.reduce((n,i)=>n.childNodes[i],a)
          const r=document.createRange()
          r.setStart(node,offset)
          r.setEnd(node,offset+1)
          return r.getBoundingClientRect().top-el.getBoundingClientRect().top-y
        }""",position)
        assert abs(delta) <= 2, (delta,position)
        return abs(delta)

    def tail(i):
        see(i,1179)
        expect(panes[i].locator('.jump')).to_have_count(0)
    tail(0)
    tail(1)
    locate(0,31)
    p.wait_for_timeout(600)
    p.reload()
    tail(0)
    toggle(True)
    start = monotonic()
    rounds = 0
    peak = 0
    while True:
        tick = monotonic()
        other = 130 + (rounds * 131) % 830
        if not rounds:
            locate(0,519)
        locate(1, other)
        pos = move_to_line()
        p.wait_for_timeout(680)
        if opts.web:
            assert any('reading' in item for item in remote)
        else:
            assert len(json.loads(saved['preferences']['tandem.reading.v1'])) == 2
            assert '第 519 条' not in json.dumps(saved, ensure_ascii=False)
        p.set_viewport_size(dict(width=1160 if rounds % 2 == 0 else 1512,height=875))
        p.reload()
        see(1,other)
        peak=max(peak,verify_line(pos))
        assert not errors, errors
        rounds += 1
        end = start + opts.minutes*60
        pause = min(end, tick + opts.interval)-monotonic()
        if pause > 0:
            p.wait_for_timeout(pause * 1000)
        if rounds % 10 == 0:
            print(rounds, round(monotonic()-start), peak,flush=True)
        if monotonic() >= end:
            break
    panes[1].get_by_label('滚动到最新消息').click()
    tail(1)
    p.wait_for_timeout(700)
    p.reload()
    verify_line(pos)
    tail(1)
    command('rewrite')
    p.reload()
    tail(0)
    tail(1)
    locate(0,118)
    p.wait_for_timeout(500)
    toggle(False)
    p.wait_for_timeout(660)
    p.reload()
    tail(0)
    tail(1)
    if not opts.web:
        assert not json.loads(saved['preferences']['tandem.reading.v1'])
    assert not errors,errors
    print('PASS: opt-in, independent pane recovery, width changes, tail reset, stale message, clear.',
          'rounds',rounds,'s',round(monotonic()-start),'peak line drift px',peak)


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--web', action='store_true')
    parser.add_argument('--channel', default='msedge')
    parser.add_argument('--minutes', type=float, default=0)
    parser.add_argument('--interval', type=float, default=22)
    options=parser.parse_args()
    with fixture('--reading', *(['--web'] if options.web else [])) as data, sync_playwright() as pw:
        browser=pw.chromium.launch(channel=options.channel, headless=True)
        try:
            page=browser.new_page(locale='zh-CN', viewport=dict(width=1480,height=888),reduced_motion='reduce')
            run(page,data[0],data[2],options)
        finally:
            browser.close()
