"""Test the packaged server entry and local log sync with temporary native histories."""
import json
import os
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit
from uuid import uuid4
from playwright.sync_api import expect, sync_playwright

root = Path(__file__).resolve().parents[1]
timestamp = '2026-12-27T00:00:00Z'


def append(file, *rows):
    file.parent.mkdir(parents=True, exist_ok=True)
    with file.open('a', encoding='utf-8') as stream:
        for row in rows:
            stream.write(json.dumps(dict(timestamp=timestamp, **row)) + '\n')


def run(tmp):
    shared_id = str(uuid4())
    codex = tmp / 'codex'
    claude = tmp / 'claude'
    cfile = codex / 'sessions' / '2026' / '12' / '27' / f'rollout-{shared_id}.jsonl'
    afile = claude / 'projects' / 'temp' / f'{shared_id}.jsonl'
    append(cfile,
           dict(type='session_meta', payload=dict(id=shared_id, cwd=str(root), source='cli')),
           dict(type='response_item', payload=dict(type='message', role='user',
                content=[dict(type='input_text', text='左侧测试会话')])),
           dict(type='response_item', payload=dict(type='message', role='assistant', phase='final_answer',
                content=[dict(type='output_text', text='左侧测试回复')])))
    append(afile, dict(type='user', sessionId=shared_id, cwd=str(root),
                       message=dict(role='user', content='右侧测试会话')))
    # Simulate the Windows user's Node entry without launching a personal browser
    # profile. No prompt, login request or personal chat record is used.
    with subprocess.Popen(['node', 'server/start.mjs'], cwd=root, stdout=subprocess.PIPE,
                          encoding='utf-8', env={**os.environ, 'TANDEM_PORT': '0',
                          'TANDEM_AGENT_HOME': str(tmp), 'CODEX_HOME': str(codex), 'CLAUDE_CONFIG_DIR': str(claude)}) as proc:
        try:
            private_url = proc.stdout.readline().strip().split(' ')[-1]
            base = 'http://' + urlsplit(private_url).netloc
            assert base.startswith('http://127.0.0.1:') and '?launch=' in private_url
            with sync_playwright() as pw:
                browser = pw.chromium.launch(channel='chrome', headless=True)
                page = browser.new_page(viewport={'width': 1366, 'height': 768})
                page.route('**/*', lambda route: route.continue_()
                           if route.request.method=='GET' and route.request.url.startswith(base+'/')
                           else route.abort())
                # Agent metadata is separately exercised against protocol fixtures.
                page.route('**/api/catalog?*',lambda route: route.fulfill(json={'models':[],'quotas':[], 'source':'fixture', 'checkedAt':0}))
                assert page.request.get(base).status == 403
                assert page.request.get(base + '/api/sessions').status == 403
                page.goto(private_url)
                expect(page.locator('.pane.codex .answer')).to_have_text('左侧测试回复')
                expect(page.locator('.pane.claude .user-msg')).to_have_text('右侧测试会话')
                append(afile, dict(type='assistant', sessionId=shared_id, cwd=str(root),
                                   message=dict(role='assistant',content=[dict(type='text', text='右侧新增回复')])))
                expect(page.locator('.pane.claude .answer')).to_have_text('右侧新增回复', timeout=7000)
                expect(page.locator('.pane.codex .answer')).to_have_text('左侧测试回复')
                page.get_by_role('button', name='浏览全部 Claude Code 会话').click()
                expect(page.locator('.search-results button')).to_have_count(1)
                expect(page.locator('.search-results button')).to_contain_text('右侧测试会话')
                browser.close()
        finally:
            proc.terminate()
            proc.wait(timeout=10)
    print('Window authorization, startup, both transcript readers, session filter and automatic update: OK')


if __name__ == '__main__':
    with TemporaryDirectory(prefix='tandem-launch-') as folder:
        run(Path(folder))
