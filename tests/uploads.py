"""Drag real files through the browser's native DataTransfer path into synthetic chats."""
from pathlib import Path
from tempfile import TemporaryDirectory
import base64
import json
import subprocess
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / '.tmp'
OUT.mkdir(exist_ok=True)


def exercise(p, server, temp):
    p.set_default_timeout(7000)
    url='http://127.0.0.1:'+str(json.loads(server.stdout.readline())['port'])
    errors, turns = [], []
    p.on('pageerror', lambda e: errors.append(str(e)))
    p.on('request', lambda req: turns.append(req.post_data_json) if req.url.endswith('/api/turns') else None)
    p.goto((ROOT/'dist'/'index.html').as_uri())
    preview = temp/'界面效果.png'
    p.locator('.preview').first.screenshot(path=preview)
    text=temp/'说明.md'
    text.write_text('# Test fixture\n只属于 Codex 的附件。',encoding='utf8')
    p.goto(url)
    p.evaluate('document.fonts.ready')
    left,right=p.locator('.pane.codex'),p.locator('.pane.claude')
    expect(left.locator('.answer strong')).to_contain_text('Aurora')
    expect(p.locator('.agent-history')).to_have_count(5)
    expect(p.locator('.agent-history.codex .history-row')).to_have_count(1)
    expect(p.locator('.agent-history.claude .history-row.codex')).to_have_count(0)
    p.get_by_label('收起Codex 会话',exact=True).click()
    expect(p.locator('.agent-history.codex .history-row')).to_have_count(0)
    expect(p.locator('.agent-history.claude .history-row')).to_have_count(1)
    p.get_by_label('展开Codex 会话',exact=True).click()
    p.get_by_label('显示所有项目的会话',exact=True).click()
    expect(p.locator('.agent-history.codex .history-row')).to_have_count(2)
    expect(p.locator('.agent-history.codex')).to_contain_text('Second project')
    p.get_by_label('仅显示当前项目的会话',exact=True).click()
    cdp = p.context.new_cdp_session(p)
    def drop(panel, files, shot=False):
        rect=panel.bounding_box()
        for kind in ('dragEnter','dragOver','drop'):
            cdp.send('Input.dispatchDragEvent',dict(type=kind,x=rect['x']+120,y=rect['y']+160,
                     data={'items':[], 'files':[str(f) for f in files], 'dragOperationsMask':1}))
            if kind=='dragOver' and shot:
                expect(panel.locator('.file-target')).to_be_visible()
                p.wait_for_timeout(200)
                p.screenshot(path=OUT/'drop-target.png')
        expect(p.locator('.file-target')).to_have_count(0)

    left.locator('textarea').fill('请查看这张图和说明')
    drop(left,[preview,text],True)
    expect(left.locator('.upload-chip')).to_have_count(2)
    expect(right.locator('.upload-chip')).to_have_count(0)
    expect(left.locator('.upload-chip img')).to_be_visible()
    left.get_by_label('预览 界面效果.png',exact=True).click()
    expect(p.locator('dialog .image-canvas img')).to_be_visible()
    p.keyboard.press('Escape')
    left.get_by_label('预览 说明.md',exact=True).click()
    expect(p.locator('dialog pre')).to_contain_text('只属于 Codex 的附件')
    p.keyboard.press('Escape')
    # Drop on a different pane, then remove and paste from the clipboard.
    assert left.locator('input[type=file]').get_attribute('accept') is None
    generic=[]
    for name in ('独立工程.bundle','代码.zip','库.dll','Dockerfile','.gitignore','样本.7z','图纸.dwg'):
        item=temp/name
        item.write_bytes(bytes.fromhex('0001ffff1200'))
        generic.append(item)
    drop(right,generic)
    right.get_by_role('button',name='查看全部',exact=True).click()
    expect(right.locator('.upload-chip')).to_have_count(len(generic))
    for f in generic:
        right.get_by_label('移除 '+f.name,exact=True).click()
    drop(right,[text])
    right.get_by_label('移除 说明.md',exact=True).click()
    right.locator('textarea').evaluate("""(el,encoded)=>{
      const data=new DataTransfer()
      const bytes=Uint8Array.from(atob(encoded), c=>c.charCodeAt(0))
      data.items.add(new File([bytes],'截屏.png',{type:'image/png'}))
      el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,clipboardData:data,cancelable:true}))
    }""",base64.b64encode(preview.read_bytes()).decode())
    expect(right.locator('.upload-chip')).to_have_count(1)
    right.locator('textarea').evaluate("""el=>{
      const data=new DataTransfer()
      data.items.add(new File(['png'],'截屏.png',{type:'image/png'}))
      el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,clipboardData:data,cancelable:true}))
    }""")
    right.get_by_label('移除 截屏 (2).png',exact=True).click()
    expect(right.locator('textarea')).to_have_value('')
    expect(right.locator('.send')).to_be_enabled()
    assert turns==[]
    assert '界面效果' not in p.evaluate('JSON.stringify(localStorage)')
    p.screenshot(path=OUT/'attachments.png')
    p.get_by_label('新建 Codex 会话',exact=True).click()
    expect(left.locator('.upload-chip')).to_have_count(0)
    p.locator('.agent-history.codex .history').filter(has_text='检查登录页').click()
    expect(left.locator('.upload-chip')).to_have_count(2)
    left.locator('.send').click()
    expect(left.locator('.upload-chip')).to_have_count(0)
    expect(right.locator('.upload-chip')).to_have_count(1)
    assert turns[0]['agent']=='codex' and len(turns[0]['attachments'])==2
    assert base64.b64decode(turns[0]['attachments'][0]['data'])==preview.read_bytes()
    assert base64.b64decode(turns[0]['attachments'][1]['data'])==text.read_bytes()
    right.locator('textarea').press('Enter')
    expect(right.locator('.upload-chip')).to_have_count(0)
    assert turns[1]['agent']=='claude' and len(turns[1]['attachments'])==1 and turns[1]['text']==''
    assert turns[1]['attachments'][0]['name']=='截屏.png'
    for agent in ['codex','claude']:
        server.stdin.write('finish '+agent+'\n')
        server.stdin.flush()
        server.stdout.readline()
    expect(p.locator('.thinking')).to_have_count(0)
    assert not errors,errors
    drop(left,[text])
    drop(left,[text])
    expect(left.locator('.upload-chip')).to_have_count(1)
    expect(p.locator('.toast')).to_contain_text('同名')
    large=temp/'大文件.bin'
    with large.open('wb') as writer:writer.truncate(22*1024*1024+33)
    bigpng=temp/'大图.png'
    bigpng.write_bytes(preview.read_bytes()+b'\0'*(6*1024*1024))
    extra=[temp/('file'+str(i)+'.txt') for i in range(16)]
    for i,f in enumerate(extra):f.write_text(str(i) if i else '')
    drop(left,[large,bigpng,*extra])
    expect(left.locator('.batch-bar')).to_contain_text('19 个文件')
    left.get_by_role('button',name='查看全部',exact=True).click()
    expect(left.locator('.upload-chip')).to_have_count(19)
    left.get_by_role('button',name='收起',exact=True).click()
    p.screenshot(path=OUT/'large-batch.png')
    left.locator('textarea').fill('check cancelled draft')
    held=[]
    def pause_chunk(route):
        if 'offset=4194304' in route.request.url:
            held.append(route)
        else:
            route.continue_()
    p.route('**/api/uploads/chunk?*',pause_chunk)
    before=len(turns)
    left.locator('.send').click()
    for _ in range(100):
        if held:break
        p.wait_for_timeout(50)
    assert held,'did not receive second chunk'
    with p.expect_response('**/api/uploads/cancel'):
        left.get_by_role('button',name='取消传输').click()
    for route in held:
        route.abort()
    p.unroute('**/api/uploads/chunk?*',pause_chunk)
    expect(left.locator('progress')).to_have_count(0)
    expect(left.locator('textarea')).to_have_value('check cancelled draft')
    assert len(turns)==before
    left.locator('.send').click()
    expect(left.locator('.upload-chip')).to_have_count(0,timeout=24000)
    assert turns[-1]['upload'] and not turns[-1].get('attachments')
    server.stdin.write('finish codex\n')
    server.stdin.flush()
    server.stdout.readline()
    expect(left.locator('.thinking')).to_have_count(0)
    left.locator('textarea').evaluate("""el=>{
      const data=new DataTransfer()
      for(let i=0;i<105;i++)data.items.add(new File([String(i).padStart(3,'0')],'名称相同.dat',{lastModified:100}))
      el.dispatchEvent(new DragEvent('drop',{dataTransfer:data,bubbles:true,cancelable:true}))
    }""")
    expect(left.locator('.batch-bar')).to_contain_text('105 个文件')
    left.get_by_role('button',name='查看全部',exact=True).click()
    expect(left.locator('.upload-chip')).to_have_count(48)
    for _ in range(2):
        left.get_by_role('button',name='下一页',exact=True).click()
    expect(left.locator('.upload-chip')).to_have_count(9)
    expect(left.locator('.upload-chip').last).to_contain_text('名称相同 (105).dat')
    left.get_by_role('button',name='清空附件',exact=True).click()
    drop(left,[text])
    left.locator('input[type=file]').set_input_files(dict(name='bad.png',mimeType='image/png',buffer=b'not an image'))
    expect(left.locator('.upload-chip')).to_have_count(2)
    left.locator('.send').click()
    expect(p.locator('.sync-notice')).to_be_visible()
    expect(left.locator('.upload-chip')).to_have_count(2)
    assert not errors, errors
    print('Agent grouping, drag, preview, clipboard, unsent isolation, original bytes, attachment-only and rejection retention: OK')


if __name__=='__main__':
    with TemporaryDirectory(prefix='tandem-test-',dir=OUT) as work, sync_playwright() as pw, subprocess.Popen(
        ['node','tests/native_fixture.mjs','--rich'],cwd=ROOT,stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,encoding='utf8') as proc:
        try:
            browser=pw.chromium.launch(channel='chrome',headless=True)
            exercise(browser.new_page(viewport=dict(width=1510,height=950)),proc,Path(work))
        finally:
            proc.stdin.close()
            proc.wait(timeout=8)
            browser.close()
