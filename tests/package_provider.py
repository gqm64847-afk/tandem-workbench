"""Exercise the installed runtime and production server on an isolated Windows profile.

All prompts are synthetic. A loopback fixture receives them. The test does not
invoke an external CLI or require access to any user's credentials.
"""
import base64
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit
import os
import subprocess
import sys

from playwright.sync_api import sync_playwright, expect
from settings import service, ROOT


@contextmanager
def server(directory):
    web = '--web' in sys.argv
    folder = ROOT / 'release' / ('Tandem-Web-0.8.2' if web else 'Tandem-0.8.2')
    if web and len(sys.argv) == 3:
        folder = Path(sys.argv[2]).resolve()
    env = {**os.environ, 'TANDEM_WINDOW_CHILD':'1', 'TANDEM_PORT':'0',
           'TANDEM_ROOT':str(directory), 'TANDEM_AGENT_HOME':str(directory),
           'CODEX_HOME':str(directory/'.codex'), 'CLAUDE_CONFIG_DIR':str(directory/'.claude'),
           'DSH_HOME':str(directory/'.dsh'),'KIMI_CODE_HOME':str(directory/'.kimi'),
           'USERPROFILE':str(directory),'HOME':str(directory),'APPDATA':str(directory/'appdata'),
           'LOCALAPPDATA':str(directory/'localappdata'),'PATH':str(folder)+';'+os.environ['SystemRoot']+'\\System32'}
    for item in ['NODE_OPTIONS','NODE_PATH','CLAUDECODE','CODEX_THREAD_ID']:
        env.pop(item,None)
    with subprocess.Popen([str(folder/'node.exe'),'server/start.mjs']+(['--web'] if web else []),cwd=folder,env=env,
                          creationflags=subprocess.CREATE_NO_WINDOW,stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,encoding='utf8') as proc:
        try:
            line=proc.stdout.readline().strip()
            assert line.startswith('Tandem http://127.0.0.1:') and ('/#open=' if web else '/?launch=') in line
            yield line.split()[-1]
        finally:
            proc.stdin.close()
            try:
                assert proc.wait(timeout=10)==0
            except subprocess.TimeoutExpired:
                proc.terminate()
                proc.wait()
                raise


def check(browser,url,base,calls,root,second):
    context=browser.new_context(viewport=dict(width=1460,height=910),reduced_motion='reduce',locale='zh-CN')
    page=context.new_page()
    errors=[]
    local='http://'+urlsplit(url).netloc+'/'
    def guard(route):
        request=route.request
        if not request.url.startswith(local):
            return route.abort()
        path=request.url[len(local):]
        if path.startswith('api/catalog?') and 'agent=api-' not in path:
            return route.fulfill(json={'models':[],'quotas':[],'source':'fixture','checkedAt':0})
        if path=='api/status':
            return route.fulfill(json={'codex':'missing','claude':'missing','agy':'missing','muse':'missing','dsh':'missing'})
        if path=='api/turns':
            assert request.post_data_json['agent'].startswith('api-')
        if path.startswith('api/providers/') and path!='api/providers/retire':
            assert request.post_data_json['base']==base
        return route.continue_()
    page.route('**/*',guard)
    page.on('pageerror', lambda e:errors.append(str(e)))
    page.goto(url)
    if '--web' in sys.argv and second:
        expect(page.locator('textarea[id^=input-api-]')).to_be_visible(timeout=20000)
    else:
        expect(page.locator('#input-codex')).to_be_attached(timeout=20000)
    other=None
    if '--web' in sys.argv and not second:
        other=page.context.new_page()
        other.route('**/*',guard)
        other.on('pageerror',lambda e:errors.append(str(e)))
        other.goto(local)
        expect(other.locator('#input-codex')).to_be_attached(timeout=20000)
    def click(name):
        page.get_by_role('button',name=name,exact=True).click(timeout=6500)
    def field(name):
        return page.get_by_label(name,exact=True)
    page.keyboard.press('Control+,')
    click('服务商')
    if not second:
        click('自定义服务商')
        field('显示名称').fill('星河测试')
        field('@ 快捷名').fill('star')
        field('API 基础地址').fill(base)
        field('API 密钥').fill('only-loopback-synthetic')
        click('读取模型')
        expect(field('默认模型')).to_have_value('aurora-pro')
        click('保存并添加')
        expect(page.locator('.profile-item')).to_have_count(1,timeout=12000)
        assert len(calls)==1
        click('开始对话')
    else:
        expect(page.locator('.profile-item')).to_contain_text('星河测试')
        click('编辑 星河测试')
        expect(field('API 密钥')).to_have_value('')
        expect(field('API 密钥')).to_have_attribute('placeholder','已保存，留空沿用')
        click('取消')
        page.keyboard.press('Escape')
        expect(page.locator('.history-row')).to_have_count(1)
        page.locator('.history-row .history').click()
    agent=page.locator('textarea[id^=input-api-]')
    pane=page.locator('.pane').filter(has=agent)
    expect(agent).to_be_visible()
    if not second:
        files=[]
        for i in range(20):
            file=root/('测试_'+str(i)+'.log')
            file.write_text('第'+str(i)+'份材料',encoding='utf8')
            files.append(file)
        raw=bytes(range(256))*65536+b'final-fragment'
        large=root/'原始字节.bundle'
        large.write_bytes(raw)
        pane.locator('input[type=file]').set_input_files([large,*files])
        agent.fill('synthetic workbench test')
        agent.press('Enter')
        expect(pane.locator('.answer').first).to_contain_text('测试回执',timeout=25000)
        data=calls[-1][2]['messages'][0]['content']
        assert len(data)==22
        assert base64.b64decode(data[1]['file']['file_data'].split(',')[1])==raw
        assert '第19份材料' in data[-1]['text']
        expect(pane.locator('.sent-batch')).to_contain_text('21 个附件')
        if other:
            other.bring_to_front()
            other.get_by_role('button',name='同步本机会话',exact=True).click()
            expect(other.locator('.agent-history .history-row')).to_have_count(1,timeout=12000)
            other.locator('.history-row .history').click()
            expect(other.locator('.pane .answer').first).to_contain_text('测试回执')
            expect(other.locator('.sync-notice')).to_have_count(0)
            other.close()
            page.bring_to_front()
    else:
        expect(pane.locator('.answer')).to_have_count(1)
        agent.fill('synthetic resume')
        agent.press('Enter')
        expect(pane.locator('.answer')).to_have_count(2,timeout=15000)
        assert len(calls)==3 and calls[-1][1]=='Bearer only-loopback-synthetic'
        messages=calls[-1][2]['messages']
        assert len(messages)==3 and messages[0]['content']=='synthetic workbench test'
        assert messages[2]['content']=='synthetic resume'
    assert not errors, errors
    context.close()


if __name__=='__main__':
    with TemporaryDirectory(prefix='tandem-package-test-') as directory, service() as (base,calls), sync_playwright() as pw:
        root=Path(directory)
        browser=pw.chromium.launch(channel='msedge',headless=True)
        try:
            for second in (False,True):
                with server(root) as url:
                    check(browser,url,base,calls,root,second)
                binary=(root/'.tandem'/'providers-v1'/'workspace.sqlite').read_bytes()
                assert all(item not in binary for item in (b'only-loopback-synthetic',b'synthetic workbench test',b'synthetic resume'))
        finally:
            browser.close()
        print('Packaged runtime: Edge, 21 attachments, 16 MiB + 14 raw bytes intact, Windows DPAPI vault, full server restart and independent resume OK')
