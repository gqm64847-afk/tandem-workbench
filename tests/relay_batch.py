"""Multi-recipient dialog, mixed outcomes, live history and offline draft-only path."""
from collections import Counter
import json
from playwright.sync_api import expect, sync_playwright
from native_ui import fixture, ROOT

OUT = ROOT / '.tmp'
OUT.mkdir(exist_ok=True)


def exercise(p,url,command):
    errors,requests,turns=[],[],[]
    p.set_default_timeout(7000)
    p.on('pageerror',lambda e: errors.append(str(e)))
    p.on('request',lambda r: turns.append(r.post_data_json) if r.url.endswith('/api/turns') else None)
    def route(r):
        if not r.request.url.startswith(url):
            return r.abort()
        if r.request.url.endswith('/api/relay'):
            body=r.request.post_data_json
            requests.append(body)
            if body['to']['agent']=='dsh' and len([q for q in requests if q['to']['agent']=='dsh'])==1:
                return r.fulfill(status=409,content_type='application/json',body=json.dumps({'error':'模拟会话忙碌'}))
        r.continue_()
    p.route('**/*',route)
    p.goto(url)
    left,right=p.locator('.pane.codex'),p.locator('.pane.claude')
    area=left.locator('.composer textarea')
    other=right.locator('.composer textarea')
    expect(left.locator('.answer strong')).to_be_visible()
    area.fill('私有草稿')
    other.fill('Claude 私有草稿')
    left.locator('.relay-quick').click()
    dialog=p.locator('.relay-dialog')
    dialog.locator('.relay-auto input').check()
    dialog.get_by_role('button',name='多选').click()
    expect(dialog.locator('.relay-route[data-selected="true"]')).to_have_count(1)
    expect(dialog.locator('.relay-auto')).to_have_count(0)
    dialog.get_by_role('button',name='Antigravity',exact=True).click()
    dialog.get_by_role('button',name='DeepSeek Harness',exact=True).click()
    expect(dialog.locator('.relay-route[data-selected=true]')).to_have_count(3)
    dsh=dialog.get_by_label('DeepSeek Harness 接收会话',exact=True)
    dsh.select_option('')
    dialog.get_by_label('发送内容',exact=True).fill('请各自审阅这个方案，先列风险与建议，暂不修改文件。')
    expect(dialog.locator('.send-relay')).to_contain_text('分别发送 · 3')
    for width in [320,390,1080,1440]:
        p.set_viewport_size(dict(width=width,height=932))
        p.wait_for_timeout(100)
        assert dialog.evaluate('e=>e.scrollWidth<=e.clientWidth+1')
    p.screenshot(path=OUT/'relay-multi.png')
    dialog.locator('.send-relay').click()
    expect(dialog.get_by_role('alert')).to_contain_text('已发送给 2 位')
    expect(dialog.locator('.relay-route[data-selected=true]')).to_have_count(1)
    expect(dsh).to_have_value('')
    assert command('status')==['agy','claude']
    dialog.locator('.send-relay').click()
    expect(dialog).to_have_count(0)
    assert command('status')==['agy','claude','dsh']
    assert Counter(r['to']['agent'] for r in requests)==Counter(claude=1,agy=1,dsh=2)
    assert all(not r['returnOnce'] and '私有草稿' not in json.dumps(r,ensure_ascii=False) for r in requests)
    assert len(set(r['id'] for r in requests))==3
    assert len(set(r['quote'] for r in requests))==1
    expect(p.locator('.relay-entry b')).to_have_text('3')
    p.locator('.relay-entry').click()
    dialog.get_by_role('button',name='往来 · 3').click()
    expect(dialog.locator('.relay-record')).to_have_count(3)
    dialog.locator('.relay-record').filter(has_text='Antigravity').get_by_role('button',name='停止',exact=True).click()
    expect(dialog.locator('.relay-record').filter(has_text='Antigravity')).to_contain_text('已停止')
    assert command('status')==['claude','dsh']
    command('finish claude')
    command('finish dsh')
    expect(dialog.locator('.relay-record').filter(has_text='已完成')).to_have_count(2)
    assert command('status')==[]
    dialog.locator('.relay-path button').filter(has_text='Claude').click()
    expect(other).to_have_value('Claude 私有草稿')
    expect(area).to_have_value('私有草稿')
    expect(right.locator('.relay-arrival')).to_contain_text('转自 Codex')
    assert not turns and not errors, (turns,errors)
    print('Independent multi-recipient calls, switching, throttled receiver, stop only one and retry the failed route OK')


def first_use(p,url,command):
    p.set_default_timeout(8500)
    errors,requests=[],[]
    p.on('pageerror', lambda e:errors.append(str(e)))
    p.on('request',lambda r:requests.append(r.post_data_json) if r.url.endswith('/api/relay') else None)
    p.route('**/*',lambda r:r.continue_() if r.request.url.startswith(url) else r.abort())
    p.goto(url)
    p.get_by_label('切换项目',exact=True).click()
    p.get_by_role('menuitem',name='tests',exact=True).click()
    a,b=p.locator('.pane.codex'),p.locator('.pane.claude')
    box=b.locator('.composer textarea')
    expect(a.locator('.answer')).to_have_text('History C2')
    assert box.get_attribute('data-chat').startswith('blank:')
    box.fill('请保留这份未发草稿')
    b.locator('input[type=file]').set_input_files(dict(name='项目.myformat',mimeType='application/octet-stream',buffer=b'fixture'))
    expect(b.locator('.upload-chip')).to_have_count(1)
    p.get_by_label('切换为浅色',exact=True).click()
    box.focus()
    p.get_by_label('Agent 互通',exact=True).click()
    dialog=p.locator('.relay-dialog')
    dialog.get_by_label('发送内容',exact=True).fill('请检查本项目的键盘交互，整理问题清单。')
    dialog.locator('.relay-auto input').check()
    p.wait_for_timeout(200)
    p.screenshot(path=OUT/'relay-light.png')
    dialog.locator('.send-relay').click()
    expect(b.locator('.relay-wait')).to_be_visible()
    assert command('status')==['codex']
    assert requests[0]['from']['chatId'].startswith('claude:draft:')
    assert requests[0]['from']['chatId']==box.get_attribute('data-chat')
    assert '未发草稿' not in json.dumps(requests,ensure_ascii=False)
    assert 'myformat' not in json.dumps(requests,ensure_ascii=False)
    command('finish codex')
    expect(b.locator('.relay-arrival')).to_contain_text('Codex 回传')
    assert command('status')==['claude']
    command('finish claude')
    expect(b.locator('.answer')).to_contain_text('claude start')
    expect(b.locator('.upload-chip')).to_have_count(1)
    expect(box).to_have_value('请保留这份未发草稿')
    p.reload()
    expect(b.locator('.relay-arrival')).to_have_count(1)
    assert command('status')==[] and len(requests)==1
    assert not errors,errors
    print('First run in a new project binds a real destination for the return without including local drafts or attachments OK')


def offline(p):
    errors=[]
    p.on('pageerror',lambda e:errors.append(str(e)))
    p.goto((ROOT/'dist'/'index.html').as_uri())
    p.set_default_timeout(5200)
    a,b=p.locator('.pane.codex'),p.locator('.pane.claude')
    expect(a.locator('.relay-quick').last).to_be_visible()
    a.locator('.relay-quick').last.click()
    d=p.locator('.relay-dialog')
    expect(d.locator('.send-relay')).to_have_count(0)
    d.get_by_label('发送内容',exact=True).fill('演示附加')
    d.locator('.draft-relay').click()
    expect(d).to_have_count(0)
    assert '演示附加' in b.locator('.composer textarea').input_value()
    assert not errors,errors
    print('Unconnected workspace appends a local draft without contacting any provider OK')


if __name__=='__main__':
    with fixture('--rich') as (url,project,command),sync_playwright() as pw:
        browser=pw.chromium.launch(channel='chrome',headless=True)
        page=browser.new_page(viewport=dict(width=1440,height=932))
        try:
            exercise(page,url,command)
            first_use(browser.new_page(viewport=dict(width=1290,height=810)),url,command)
            offline(browser.new_page(viewport=dict(width=1380,height=840)))
        except BaseException:
            page.screenshot(path=OUT/'relay-batch-err.png')
            raise
        finally:
            browser.close()
