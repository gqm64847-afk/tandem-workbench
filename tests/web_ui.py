"""Web-only flows with real browser storage and a synthetic local workbench."""
from contextlib import contextmanager
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit, parse_qs
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / '.tmp'
OUT.mkdir(exist_ok=True)


@contextmanager
def fixture():
    with subprocess.Popen(['node','tests/native_fixture.mjs','--web','--rich'], cwd=ROOT,
            stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,encoding='utf8') as proc:
        data = json.loads(proc.stdout.readline())
        base = 'http://127.0.0.1:' + str(data['port']) + '/'
        def cmd(text):
            proc.stdin.write(text+'\n')
            proc.stdin.flush()
            return json.loads(proc.stdout.readline())
        try:
            yield base,base+'#open='+data['ticket'],cmd
        finally:
            proc.stdin.close()
            assert proc.wait(timeout=10)==0


def run(browser,base,link,command,folder):
    context = browser.new_context(viewport=dict(width=1440,height=905),locale='zh-CN',reduced_motion='reduce')
    context.add_init_script("""
        Object.defineProperty(navigator,'clipboard',{value:{
          async writeText(text){window.testClipboard=text}
        }})
    """)
    errors, transfers, sent = [], [], []
    def observe(req):
        if req.url.startswith('http') and not req.url.startswith(base):
            errors.append('unexpected outbound request')
        if req.url.endswith('/api/turns'):
            sent.append(req.post_data_json)
        if '/api/uploads/chunk?' in req.url:
            transfers.append(parse_qs(urlsplit(req.url).query))
        if '#open=' in req.url or 'launch=' in req.url:
            errors.append('invitation in request URL')
    context.on('request',observe)
    context.on('page',lambda p:p.on('pageerror',lambda e:errors.append(str(e))))
    context.set_default_timeout(8500)
    p=context.new_page()
    p.goto((ROOT/'dist'/'index.html').as_uri())
    p.locator('.preview').first.screenshot(path=OUT/'界面.png')
    p.goto(base)
    expect(p.locator('.browser-gate')).to_be_visible()
    expect(p.locator('.app')).to_have_count(0)
    # A pasted fragment in a tab already on the landing page is a same-document navigation.
    p.goto(link)
    left,right = p.locator('.pane.codex'),p.locator('.pane.claude')
    lbox,rbox = left.locator('textarea'),right.locator('textarea')
    expect(left.locator('.answer strong')).to_contain_text('Aurora',timeout=18000)
    expect(right.locator('.md-table tbody tr')).to_have_count(2)
    expect(left.locator('.chat-image img')).to_be_visible()
    assert p.url == base
    assert not p.locator('meta[name=tandem-token]').count()
    p.wait_for_timeout(310)
    p.screenshot(path=OUT/'web-home.png')
    p.get_by_role('button',name='网页版连接与隐私').click()
    expect(p.get_by_role('button',name='锁定网页版')).to_be_visible()
    p.keyboard.press('Escape')
    p.get_by_label('Codex 会话选项',exact=True).click()
    with context.expect_page() as child:
        p.get_by_role('menuitem',name='在新标签页打开').click()
    extra=child.value
    expect(extra.locator('.pane.codex .answer strong')).to_contain_text('Aurora')
    assert extra.evaluate('opener === null && document.referrer === ""')
    extra.close()
    p.bring_to_front()
    stranger = browser.new_page()
    stranger.goto(link)
    expect(stranger.locator('.browser-gate [role=alert]')).to_contain_text('过期')
    expect(stranger.locator('.app')).to_have_count(0)
    stranger.close()
    # Relinking must route to the right project and message without ever sending a turn.
    right.get_by_role('button',name='更多回复操作').click()
    p.get_by_role('menuitem',name='复制本机消息链接').click()
    deep = p.evaluate('window.testClipboard')
    query = parse_qs(urlsplit(deep).fragment)
    assert deep.startswith(base+'#chat=') and set(query)=={'chat','message'}
    assert query['chat'][0].startswith('claude:') and query['message'][0]
    p.get_by_label('Codex 会话选项',exact=True).click()
    p.get_by_role('menuitem',name='复制本机会话链接').click()
    chat = p.evaluate('window.testClipboard')
    assert chat.startswith(base+'#chat=codex') and 'open=' not in chat
    lbox.fill('左侧 · 保留这句')
    rbox.fill('右侧 · 保留这句')
    p.keyboard.press('Control+k')
    p.get_by_label('搜索所有项目的会话').fill('History C2')
    expect(p.locator('.search-results button mark')).to_have_text('History C2')
    p.keyboard.press('Enter')
    expect(left.locator('.answer')).to_have_text('History C2')
    expect(lbox).to_have_value('')
    p.go_back()
    expect(lbox).to_have_value('左侧 · 保留这句')
    expect(rbox).to_have_value('右侧 · 保留这句')
    p.go_forward()
    expect(left.locator('.answer')).to_have_text('History C2')
    p.reload()
    expect(left.locator('.answer')).to_have_text('History C2')
    p.keyboard.press('Alt+ArrowLeft')
    expect(lbox).to_have_value('左侧 · 保留这句')
    p.get_by_role('button',name='前进 (Alt →)').click()
    expect(left.locator('.answer')).to_have_text('History C2')
    opened = context.new_page()
    opened.set_viewport_size(dict(width=385,height=785))
    opened.goto(deep)
    expect(opened.locator('.pane.claude .answer h2')).to_have_text('组件状态')
    expect(opened.locator('#input-claude')).to_have_value('右侧 · 保留这句')
    expect(opened.locator('.pane.codex')).not_to_be_visible()
    assert not sent
    opened.screenshot(path=OUT/'web-phone.png')
    opened.close()
    p.go_back()
    expect(lbox).to_have_value('左侧 · 保留这句')
    p.wait_for_timeout(250)
    # Background tabs update just one chat at a time. Closing immediately flushes pending input.
    other=context.new_page()
    other.goto(base)
    expect(other.locator('#input-claude')).to_have_value('右侧 · 保留这句')
    other.locator('#input-claude').fill('第二标签页写的 Claude 草稿')
    other.close()
    lbox.fill('第一个标签页保留的 Codex 草稿')
    p.wait_for_timeout(330)
    p.reload()
    expect(lbox).to_have_value('第一个标签页保留的 Codex 草稿')
    expect(rbox).to_have_value('第二标签页写的 Claude 草稿')
    persisted=p.evaluate('JSON.stringify([localStorage,sessionStorage,history.state])')
    assert '草稿' not in persisted and 'Aurora' not in persisted
    # Two simultaneous edits of the same draft must never silently replace one another.
    other=context.new_page()
    other.goto(base)
    expect(other.locator('#input-codex')).to_have_value('第一个标签页保留的 Codex 草稿')
    lbox.fill('Codex 草稿修改一')
    p.wait_for_timeout(350)
    other.locator('#input-codex').fill('Codex 草稿修改二')
    expect(other.locator('.storage-error')).to_contain_text('另一标签页修改了同一份草稿')
    other.close()
    p.reload()
    expect(lbox).to_have_value('Codex 草稿修改一')
    expect(p.locator('.storage-error')).to_have_count(0)
    # During a brief failure keep the input editable and resume saving after reconnect.
    context.set_offline(True)
    lbox.fill('断线期间仍然可编辑')
    expect(p.locator('.storage-error')).to_contain_text('自动重试')
    context.set_offline(False)
    expect(p.locator('.storage-error')).to_have_count(0,timeout=9500)
    p.reload()
    expect(lbox).to_have_value('断线期间仍然可编辑')
    # Real multi-format drag and chunked upload through authenticated web endpoints.
    data = folder/'sample.unknown'
    data.write_bytes(b'Z'*(4*1024*1024+25))
    preview = OUT/'界面.png'
    session = context.new_cdp_session(p)
    rect = left.bounding_box()
    for event in ['dragEnter','dragOver','drop']:
        session.send('Input.dispatchDragEvent',dict(type=event,x=rect['x']+100,y=rect['y']+170,
            data={'items':[], 'files':[str(data),str(preview)],'dragOperationsMask':1}))
    expect(left.locator('.upload-chip')).to_have_count(2)
    expect(right.locator('.upload-chip')).to_have_count(0)
    expect(left.locator('.upload-chip img')).to_be_visible()
    lbox.press('Enter')
    expect(lbox).to_have_value('',timeout=15000)
    assert len(sent)==1 and sent[0]['agent']=='codex'
    assert [int(part['offset'][0]) for part in transfers]==[0,4*1024*1024,0]
    assert sum(int(part['size'][0]) for part in transfers if part['offset']==['0'])==data.stat().st_size+preview.stat().st_size
    assert command('finish codex')==[]
    expect(left.locator('.answer').last).to_contain_text('codex resume',timeout=8000)
    expect(rbox).to_have_value('第二标签页写的 Claude 草稿')
    p.get_by_label('新建 Codex 会话',exact=True).click()
    expect(left.locator('.session-picker')).to_have_text('新会话')
    lbox.fill('网页新草稿，刷新后恢复')
    p.reload()
    expect(lbox).to_have_value('网页新草稿，刷新后恢复')
    for w,h in [(1170,704),(850,600),(768,450),(430,805),(360,720),(320,640)]:
        p.set_viewport_size(dict(width=w,height=h))
        expect(p.locator('.composer:visible')).to_have_count(2 if w>855 else 1)
        assert p.evaluate('document.documentElement.scrollWidth<=innerWidth && document.documentElement.scrollHeight<=innerHeight+1')
        send=p.locator('.send:visible').first.bounding_box()
        assert send and send['x']+send['width']<=w and send['y']+send['height']<=h
    p.set_viewport_size(dict(width=1440,height=910))
    other=context.new_page()
    other.goto(base)
    expect(other.locator('#input-codex')).to_have_value('网页新草稿，刷新后恢复')
    p.keyboard.press('Control+,')
    p.get_by_role('button',name='数据与隐私').click()
    p.get_by_role('button',name='锁定网页版').click()
    expect(p.locator('.browser-gate')).to_be_visible()
    expect(other.locator('.browser-gate')).to_be_visible()
    other.goto(base+'#open='+command('invite')['ticket'])
    expect(other.locator('#input-codex')).to_have_value('网页新草稿，刷新后恢复')
    expect(p.locator('#input-claude')).to_have_value('第二标签页写的 Claude 草稿')
    other.close()
    p.keyboard.press('Control+,')
    p.get_by_role('switch',name='加密保存草稿').click()
    p.wait_for_timeout(250)
    p.reload()
    expect(lbox).to_have_value('')
    expect(rbox).to_have_value('')
    assert not errors,errors
    context.close()


if __name__=='__main__':
    with sync_playwright() as pw,TemporaryDirectory(prefix='tandem-web-drop-') as temp,fixture() as info:
        browser=pw.chromium.launch(channel='chrome' if '--chrome' in sys.argv else 'msedge',headless=True)
        try:
            run(browser,*info,Path(temp))
        finally:
            browser.close()
        print('PASS: pairing, gate, search, deep links, history, cross-tab drafts, conflict protection, encrypted state toggle, chunked drag/drop, send, lock, mobile.')
