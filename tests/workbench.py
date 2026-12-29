"""Synthetic CLI records and a simulated WebView transport, no interaction with actual accounts."""
import json
import subprocess
from pathlib import Path
from contextlib import contextmanager
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / '.tmp'
OUT.mkdir(exist_ok=True)


@contextmanager
def fixture():
    with subprocess.Popen(['node', 'tests/native_fixture.mjs', '--rich'], cwd=ROOT,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding='utf8') as proc:
        origin = 'http://127.0.0.1:' + str(json.loads(proc.stdout.readline())['port'])
        try:
            yield origin + '/?launch=' + 'z' * 43
        finally:
            proc.stdin.close()
            proc.wait(timeout=8)


def run(browser):
    errors, saved, posts = [], {}, []
    def bridge(msg):
        if msg.startswith('theme.'):
            return ''
        uid, action, arg = msg.split(' ', 2)
        result = ''
        if action == 'save':
            saved.update(json.loads(arg))
        if action == 'read' and saved:
            result = json.dumps(saved, ensure_ascii=False)
        if action == 'folder':
            result = str(ROOT / 'tests')
        return uid + ' ok ' + result

    def open_app(url):
        page = browser.new_page(viewport=dict(width=1440, height=900), reduced_motion='reduce')
        page.set_default_timeout(5000)
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('request', lambda r: posts.append([r.url.split('/api/')[-1], r.post_data]) if r.method == 'POST' else None)
        page.expose_function('transport', bridge)
        page.add_init_script("""
          let listener
          window.chrome.webview = {
            addEventListener(t, f) { listener = f },
            async postMessage(msg) {listener({data:await window.transport(msg)})}
          }
        """)
        page.goto(url)
        expect(page.locator('#input-codex')).to_be_visible()
        return page

    with fixture() as url:
        p = open_app(url)
        left, right = p.locator('#input-codex'), p.locator('#input-claude')
        expect(p.locator('.pane.codex .answer')).to_contain_text('Aurora')
        p.get_by_label('Codex 会话选项', exact=True).click()
        p.get_by_role('menuitem', name='置顶会话').click()
        expect(p.locator('.history-row').first.locator('.pin-indicator')).to_have_count(1)
        draft = '未发出的独立测试草稿'
        left.fill(draft)
        right.fill('Claude draft only')
        p.keyboard.press('Control+k')
        q = p.get_by_label('搜索所有项目的会话')
        expect(q).to_be_focused()
        p.get_by_role('button',name='草稿',exact=True).click()
        results = p.locator('.search-results button')
        expect(results).to_have_count(2)
        p.keyboard.press('ArrowDown')
        expect(results.nth(1)).to_have_attribute('aria-selected','true')
        p.get_by_role('button',name='已置顶',exact=True).click()
        expect(results).to_have_count(1)
        p.get_by_role('button',name='已置顶',exact=True).click()
        p.screenshot(path=OUT/'library.png')
        q.fill('Aurora')
        expect(results.locator('mark')).to_have_text('Aurora')
        p.screenshot(path=OUT/'search.png')
        q.fill('History C2')
        expect(results.locator('mark')).to_have_text('History C2')
        p.keyboard.press('Enter')
        expect(p.locator('.pane.codex .answer')).to_have_text('History C2')
        expect(left).to_have_value('')
        expect(right).to_have_value('')
        p.keyboard.press('Alt+ArrowLeft')
        expect(left).to_have_value(draft)
        p.get_by_role('button',name='前进 (Alt →)').click()
        expect(p.locator('.pane.codex .answer')).to_have_text('History C2')
        p.get_by_text('熟悉项目',exact=True).click()
        expect(right).to_have_value('请先阅读当前项目，介绍主要目录、程序入口和本地运行方法。标出关键文件路径，暂时不要修改文件。')
        p.screenshot(path=OUT/'welcome.png')
        right.fill('Blank owner draft')
        p.keyboard.press('Control+k')
        q.fill('Blank owner')
        expect(results).to_have_count(1)
        p.keyboard.press('Escape')
        p.get_by_label('打开本机项目',exact=True).click()
        p.get_by_text('浏览文件夹',exact=True).click()
        expect(p.locator('[name=name]')).to_have_value(str(ROOT/'tests'))
        p.keyboard.press('Escape')
        p.keyboard.press('Control+k')
        q.fill('Aurora')
        expect(results.locator('mark')).to_have_text('Aurora')
        expect(p.locator('.search-hint')).not_to_contain_text('不可读')
        for w,h in [(390,844),(330,640),(812,375)]:
            p.set_viewport_size(dict(width=w,height=h))
            assert p.locator('.search-dialog').evaluate('e=>e.scrollWidth<=e.clientWidth+1&&e.scrollHeight<=e.clientHeight+1')
            if w==390:p.screenshot(path=OUT/'search-mobile.png')
        p.set_viewport_size(dict(width=1440,height=900))
        p.keyboard.press('Enter')
        expect(left).to_have_value(draft)
        expect(right).to_have_value('Claude draft only')
        p.keyboard.press('Alt+2')
        expect(right).to_be_focused()
        p.keyboard.press('Control+Shift+l')
        expect(p.locator('.panes.solo')).to_have_count(1)
        p.keyboard.press('Control+Shift+l')
        p.get_by_label('新建 Codex 会话',exact=True).click()
        expect(left).to_have_value('')
        left.fill('草稿甲')
        p.locator('.pane.codex .model').click()
        p.get_by_role('menuitemradio',name='GPT-6-Luna',exact=True).click()
        p.locator('.pane.codex .effort-button').click()
        p.get_by_role('menuitemradio',name='超高',exact=True).click()
        p.get_by_label('新建 Claude Code 会话',exact=True).click()
        expect(right).to_have_value('')
        right.fill('草稿乙')
        p.wait_for_timeout(400)
        assert len(saved['drafts']) == 2
        assert {e.get('draft') for e in saved['edits'].values()} >= {draft, 'Claude draft only', '草稿甲', '草稿乙', 'Blank owner draft'}
        assert not any(t in json.dumps(saved,ensure_ascii=False) for t in ['Aurora','History C2','tandem-token'])
        assert draft not in p.evaluate("JSON.stringify(localStorage)")
        p.reload()
        expect(left).to_have_value('草稿甲')
        expect(right).to_have_value('草稿乙')
        expect(p.locator('.pin-indicator')).to_have_count(1)
        p.close()
    with fixture() as url:
        p = open_app(url)
        left, right = p.locator('#input-codex'), p.locator('#input-claude')
        expect(left).to_have_value('草稿甲')
        expect(right).to_have_value('草稿乙')
        expect(p.locator('.pane.codex .model')).to_have_text('GPT-6-Luna')
        expect(p.locator('.pane.codex .effort-button')).to_have_text('超高')
        p.keyboard.press('Control+,')
        p.screenshot(path=OUT/'config.png')
        p.get_by_role('switch',name='加密保存草稿').click()
        p.keyboard.press('Escape')
        p.wait_for_timeout(400)
        assert not any('draft' in e for e in saved['edits'].values())
        expect(left).to_have_value('草稿甲')
        p.reload()
        expect(left).to_have_value('')
        expect(right).to_have_value('')
        expect(p.locator('.pane.codex .model')).to_have_text('GPT-6-Luna')
        p.close()
    assert not errors, errors
    assert all(path in ('media','restore','search','chats') for path, _ in posts), [k for k,_ in posts]
    assert all('草稿甲' not in body and '草稿乙' not in body for _,body in posts)
    print('Global search in unopened history, scopes, responsive layout, focus, pin, folder, isolated restart and privacy: OK')


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome',headless=True)
        run(browser)
        browser.close()
