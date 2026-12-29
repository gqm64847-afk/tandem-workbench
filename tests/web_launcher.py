"""Run a smoke-compiled WebTray with a real local server and isolated Windows profile."""
import json
import os
from pathlib import Path
from queue import Queue
import subprocess
import sys
from tempfile import TemporaryDirectory
import threading
from urllib.parse import urlsplit
import uuid
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[1]
package = Path(sys.argv[1]).resolve()
assert package.parent == root / '.tmp' and package.name.startswith('web-smoke-')
stop = package / 'smoke.stop'
exe = str(package / 'TandemWeb.exe')


def env_for(home):
    env = {**os.environ, 'TANDEM_ROOT': str(home), 'TANDEM_AGENT_HOME': str(home),
           'CODEX_HOME': str(home / '.codex'), 'CLAUDE_CONFIG_DIR': str(home / '.claude'),
           'DSH_HOME': str(home / '.dsh'), 'KIMI_CODE_HOME': str(home / '.kimi'),
           'HOME': str(home), 'USERPROFILE': str(home), 'APPDATA': str(home / 'roaming'),
           'LOCALAPPDATA': str(home / 'local'), 'PATH': str(package) + ';' + os.environ['SystemRoot'] + '\\System32'}
    for k in ['NODE_OPTIONS', 'NODE_PATH', 'CLAUDECODE', 'CODEX_THREAD_ID', 'TANDEM_OPEN_MESSAGE']:
        env.pop(k, None)
    return env


def records(home):
    sid = str(uuid.uuid4())
    c = home / '.codex' / 'sessions' / '2026' / '12' / '27'
    a = home / '.claude' / 'projects' / 'demo'
    c.mkdir(parents=True)
    a.mkdir(parents=True)
    file = c / 'rollout-example.jsonl'
    now = '2026-12-27T01:00:00.000Z'
    def text(role, value):
        return {'type':'response_item','timestamp':now,'payload':{
            'type':'message','role':role, 'content':[{'type':'output_text' if role=='assistant' else 'input_text','text':value}]}}
    items = [{'type':'session_meta','payload':{'id':sid,'cwd':str(home),'source':'vscode'}},
             text('user','历史测试'), text('assistant','**Codex 本地历史**')]
    file.write_text(''.join(json.dumps(x)+'\n' for x in items),encoding='utf8')
    other = a / (sid+'.jsonl')
    other.write_text(''.join(json.dumps({
        'type':role,'sessionId':sid,'cwd':str(home),'timestamp':now,
        'message':{'role':role,'content':value}})+'\n' for role,value in
        [('user','Claude 记录'),('assistant','**Claude 本地历史**')]),encoding='utf8')
    return {p:p.read_bytes() for p in [file,other]}


def roundtrip(browser, home, second):
    env = env_for(home)
    stop.unlink(missing_ok=True)
    def again():
        result = subprocess.run([exe],cwd=package,env=env,timeout=8,creationflags=subprocess.CREATE_NO_WINDOW)
        assert result.returncode == 0
    with subprocess.Popen([exe],cwd=package,env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,
                          text=True,encoding='utf8',creationflags=subprocess.CREATE_NO_WINDOW) as proc:
        lines = Queue()
        def inbox():
            for line in proc.stdout:
                lines.put(line.strip())
            lines.put(None)
        threading.Thread(target=inbox,daemon=True).start()
        try:
            link = lines.get(timeout=25)
            assert link and link.startswith('http://127.0.0.1:') and '/#open=' in link
            url = link.split('#')[0]
            again()
            next_link = lines.get(timeout=10)
            assert next_link and next_link != link and next_link.startswith(url+'#open=')
            ctx = browser.new_context(viewport=dict(width=1440,height=900),locale='zh-CN',reduced_motion='reduce')
            page = ctx.new_page()
            page.set_default_timeout(12000)
            failures = []
            def restrict(route):
                if not route.request.url.startswith(url) or route.request.url.endswith(('/turns','/terminal','/login')):
                    failures.append('unexpected request')
                    route.abort()
                else:
                    route.continue_()
            ctx.route('**/*',restrict)
            page.on('pageerror',lambda e:failures.append(str(e)))
            page.goto(url)
            expect(page.get_by_role('heading',name='连接本机工作台')).to_be_visible()
            expect(page.locator('.browser-gate p').first).to_contain_text('双击桌面')
            page.screenshot(path=root/'.tmp'/'web-windows-locked.png')
            page.goto(link)
            expect(page.locator('.pane.codex strong').first).to_have_text('Codex 本地历史')
            expect(page.locator('.pane.claude strong').first).to_have_text('Claude 本地历史')
            assert page.url == url
            page.get_by_role('button',name='打开本机项目',exact=True).first.click()
            picker=page.get_by_role('button',name='浏览文件夹')
            with page.expect_response('**/api/web/folder') as folder:
                picker.click()
            assert folder.value.json()=={'directory':''}
            page.keyboard.press('Escape')
            left = page.locator('#input-codex')
            right = page.locator('#input-claude')
            if not second:
                left.fill('Tandem-Win-Web-Codex')
                right.fill('Tandem-Win-Web-Claude')
                page.get_by_role('button',name='切换为浅色').click()
                page.wait_for_timeout(450)
                page.screenshot(path=root/'.tmp'/'web-windows-light.png')
            else:
                expect(left).to_have_value('Tandem-Win-Web-Codex')
                expect(right).to_have_value('Tandem-Win-Web-Claude')
                expect(page.locator('html')).to_have_attribute('data-theme','light')
                page.keyboard.press('Control+,')
                with page.expect_response('**/api/uploads/storage') as storage:
                    page.get_by_role('button',name='数据与隐私').click()
                status = storage.value.json()
                assert status["app"]["drive"].lower() == package.anchor.lower()
                folders = list(package.glob("Tandem-Uploads-*"))
                assert len(folders) == 1 and folders[0].is_dir()
                app=page.get_by_role("button",name="应用目录",exact=True)
                expect(app).to_be_enabled()
                app.click()
                expect(app).to_have_attribute('aria-pressed','true')
                page.get_by_role('button',name='锁定网页版').click()
                expect(page.locator('.browser-gate')).to_be_visible()
                page.get_by_role('button', name='使用一次性链接').click()
                page.get_by_label('一次性链接',exact=True).fill(next_link)
                page.get_by_role('button',name='连接',exact=True).click()
                expect(left).to_have_value('Tandem-Win-Web-Codex')
            expect(page.locator('.storage-error')).to_have_count(0)
            assert not failures,failures
            ctx.close()
        finally:
            if proc.poll() is None:
                stop.touch()
                again()
                try:
                    assert proc.wait(timeout=12)==0
                except subprocess.TimeoutExpired:
                    proc.terminate()
                    proc.wait()
                    raise
            stop.unlink(missing_ok=True)
        assert not list(package.glob('Tandem-Uploads-*'))
        return urlsplit(url).port


with TemporaryDirectory(prefix='tandem-web-win-') as folder, sync_playwright() as p:
    home = Path(folder)
    original = records(home)
    browser = p.chromium.launch(channel='msedge',headless=True)
    roundtrip(browser,home,False)
    vault = home / '.tandem' / 'web-v1' / 'workspace.sqlite'
    assert vault.is_file() and b'Tandem-Win-Web' not in vault.read_bytes()
    roundtrip(browser,home,True)
    for path,content in original.items():
        assert path.read_bytes() == content
    browser.close()
    print('PASS: tray activation, real local records, distinct drafts, folder IPC, encrypted restart, lock and manual invite, clean exit.')
