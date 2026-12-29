"""Exercise the packaged UI using synthetic transcripts and process stubs only."""
from pathlib import Path
import json
import subprocess
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[1]
temp = root / '.tmp'
temp.mkdir(exist_ok=True)


def run(page, proc):
    port = json.loads(proc.stdout.readline())['port']
    errors, outbound, actions = [], [], []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto((root / 'dist' / 'index.html').as_uri())
    page.locator('.preview').first.screenshot(path=temp / '界面.png')
    def route(r):
        if not r.request.url.startswith('http://127.0.0.1:'+str(port)+'/'):
            outbound.append(r.request.url)
            return r.abort()
        if r.request.url.endswith('/api/media'):
            body = r.request.post_data_json
            if body['action'] != 'preview':
                actions.append(body)
                return r.fulfill(json={'ok':True})
        r.continue_()
    page.route('**/*', route)
    page.goto('http://127.0.0.1:'+str(port))
    page.evaluate('document.fonts.ready')
    page.set_default_timeout(5000)
    left = page.locator('.pane').first
    right = page.locator('.pane').last
    def swap(panel, name):
        panel.locator('.identity').click()
        page.locator('[role=menu]').get_by_text(name, exact=True).click()
        expect(panel.locator('.agent-name')).to_have_text(name)
    expect(left.locator('.duration')).to_contain_text('1 分 15 秒')
    expect(left.locator('.answer strong')).to_contain_text('Aurora')
    expect(left.locator('.answer li')).to_have_count(2)
    expect(right.locator('.answer h2')).to_have_text('组件状态')
    expect(right.locator('.md-table tbody tr')).to_have_count(2)
    expect(right.locator('input[type=checkbox]').first).to_be_checked()
    expect(right.locator('pre code .hljs-keyword').first).to_be_visible()
    expect(left.locator('.chat-image img')).to_be_visible()
    page.wait_for_function("document.querySelector('.chat-image img').naturalWidth > 0")
    page.wait_for_timeout(350)
    page.screenshot(path=temp / 'rich.png')
    left.locator('textarea').click()
    page.keyboard.press('Control+f')
    left.get_by_label('查找当前会话').fill('Aurora')
    expect(left.locator('.find-bar small')).to_have_text('1 / 1')
    expect(right.locator('.find-bar')).to_have_count(0)
    page.keyboard.press('Escape')
    expect(left.locator('.find-bar')).to_have_count(0)
    left.locator('.chat-image > button').click()
    expect(page.locator('dialog .image-canvas')).to_be_visible()
    page.get_by_role('button', name='原始尺寸').last.click()
    expect(page.locator('.image-canvas.zoom')).to_be_visible()
    page.keyboard.press('Escape')
    expect(page.locator('dialog')).to_have_count(0)
    left.get_by_text('打开源文件',exact=True).click()
    left.get_by_role('button',name='查看变更').click()
    left.locator('.edit-item .icon-btn').click()
    right.get_by_text('ChatPane.tsx',exact=True).click()
    page.wait_for_timeout(200)
    assert [(a['action'],a['ref']) for a in actions]==[
        ('open','src/App.tsx#L23'),('reveal','src/App.tsx'),('open','src/ChatPane.tsx')],actions
    assert actions[0]['chatId'].startswith('codex:') and actions[2]['chatId'].startswith('claude:')
    left.get_by_role('button',name='引用到当前输入框').click()
    assert left.locator('textarea').input_value().startswith('> 已整理好 **Aurora 登录页**')
    expect(right.locator('textarea')).to_have_value('')
    left.locator('textarea').fill('保留的草稿')
    swap(left,'Antigravity')
    expect(left.locator('.chat-image img')).to_be_visible()
    expect(left.locator('.file-link button').first).to_contain_text('界面.png')
    expect(left.locator('.chat-image img')).to_have_count(1)
    swap(right,'DeepSeek Harness')
    expect(right.locator('.chat-image img')).to_be_visible()
    expect(right.locator('textarea')).to_have_value('')
    page.screenshot(path=temp/'extra.png')
    for panel,agent in ((left,'agy'), (right,'dsh')):
        panel.locator('textarea').fill('独立消息 '+agent)
        panel.locator('textarea').press('Enter')
        expect(panel.locator('.thinking')).to_be_visible(timeout=7000)
    for agent in ('agy','dsh'):
        proc.stdin.write('finish '+agent+'\n')
        proc.stdin.flush()
        proc.stdout.readline()
    expect(left.locator('.answer').last).to_have_text('agy resume 独立消息 agy',timeout=7000)
    expect(right.locator('.answer').last).to_have_text('dsh resume 独立消息 dsh',timeout=7000)
    swap(left,'Muse Code')
    expect(left.locator('.answer')).to_have_text('Muse 单独回执')
    swap(left,'Codex')
    expect(left.locator('textarea')).to_have_value('保留的草稿')
    expect(left.locator('.answer strong')).to_contain_text('Aurora')
    page.reload()
    expect(right.locator('.agent-name')).to_have_text('DeepSeek Harness')
    expect(right.locator('.answer').last).to_have_text('dsh resume 独立消息 dsh')
    for w,h in ((1240,770),(870,820),(390,844)):
        page.set_viewport_size(dict(width=w,height=h))
        page.wait_for_timeout(220)
        assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
        assert page.locator('.feed:visible').evaluate_all('els=>els.every(el=>el.scrollWidth<=el.clientWidth+1)')
    assert not outbound and not errors, (outbound, errors)
    print('Rich text, image preview, file actions, five agent slots, concurrent resume, drafts and layout: OK')


if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='chrome',headless=True)
        page=browser.new_page(viewport={'width':1510,'height':950},locale='zh-CN')
        with subprocess.Popen(['node','tests/native_fixture.mjs','--rich'],cwd=root,encoding='utf-8',
                              stdin=subprocess.PIPE,stdout=subprocess.PIPE) as proc:
            try: run(page,proc)
            finally:
                browser.close()
                proc.terminate()
                proc.wait(timeout=10)
