"""Real desktop UI in Chromium against synthetic agents and a loopback-only HTTP server."""
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
import json
from native_ui import fixture, ROOT
from playwright.sync_api import sync_playwright, expect

OUT = ROOT / '.tmp'
OUT.mkdir(exist_ok=True)


@contextmanager
def service():
    calls = []
    class Provider(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass
        def response(self, obj):
            self.send_response(200)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.end_headers()
            self.wfile.write(json.dumps(obj, ensure_ascii=False).encode('utf-8'))
        def do_GET(self):
            calls.append((self.path, self.headers.get('Authorization'), None))
            self.response(dict(data=[dict(id='aurora-pro'), dict(id='aurora-mini')]))
        def do_POST(self):
            raw = bytearray()
            if self.headers.get('Transfer-Encoding', '') == 'chunked':
                while True:
                    count = int(self.rfile.readline().strip(), 16)
                    if not count:
                        self.rfile.readline()
                        break
                    raw.extend(self.rfile.read(count))
                    self.rfile.readline()
            else:
                raw.extend(self.rfile.read(int(self.headers['Content-Length'])))
            data = json.loads(raw)
            calls.append((self.path, self.headers.get('Authorization'), data))
            self.response(dict(choices=[dict(message=dict(content='**测试回执** · '+data['model']+' · '+str(len(data['messages']))))]))
    with ThreadingHTTPServer(('127.0.0.1',0),Provider) as server:
        thread=Thread(target=server.serve_forever,daemon=True)
        thread.start()
        try:
            yield 'http://127.0.0.1:'+str(server.server_address[1])+'/v1', calls
        finally:
            server.shutdown()
            thread.join(timeout=2)


def check(page, url, base, calls):
    p = page
    errors=[]
    saved={}
    def bridge(msg):
        if msg.startswith('theme.'):
            return ''
        uid,action,data = msg.split(' ',2)
        if action=='save':
            saved.update(json.loads(data))
        return uid+' ok '+(json.dumps(saved, ensure_ascii=False) if action=='read' and saved else '')
    p.expose_function('transport',bridge)
    p.add_init_script("""
        let listener
        window.chrome.webview = {
          addEventListener(t, f) {listener=f},
          async postMessage(msg) {listener({data:await window.transport(msg)})}
        }
    """)
    p.set_default_timeout(6000)
    p.on('pageerror', lambda e:errors.append(str(e)))
    p.route('**/*',lambda route:route.continue_() if route.request.url.startswith(url) else route.abort())
    p.goto(url+'?launch='+'p'*43)
    expect(p.locator('.pane.codex .answer')).to_contain_text('Aurora')
    def click(name):
        p.get_by_role('button',name=name,exact=True).click()
    def label(name):
        return p.get_by_label(name,exact=True)
    def tab(name):
        p.locator('.pref-tab').filter(has_text=name).click()
    def toggle(name):
        p.get_by_role('switch',name=name,exact=True).click()
    def shot(name):
        p.evaluate('document.fonts.ready')
        p.wait_for_timeout(175)
        p.screenshot(path=OUT/(name+'.png'))
    def layout(width,height):
        p.set_viewport_size({'width':width,'height':height})
        p.wait_for_timeout(60)
        issue=p.evaluate("""() => ['.preferences-dialog','.pref-body','.pref-shell','.profile-editor fieldset'].filter(s=>{
          const n=document.querySelector(s);return n&&n.clientWidth+3<n.scrollWidth
        })""")
        assert not issue,(issue,width)
    press=p.keyboard.press
    expect(p.locator('.usage-button')).to_have_count(8)
    p.set_viewport_size(dict(width=1060,height=770))
    if p.get_by_role('button',name='查看右侧额度').count():
        click('查看右侧额度')
        expect(p.get_by_role('button',name='查看左侧额度')).to_be_visible()
        click('查看左侧额度')
    p.set_viewport_size(dict(width=1440,height=900))
    press('Control+,')
    shot('preferences')
    tab('服务商')
    expect(p.locator('.preset-grid button')).to_have_count(8)
    shot('services')
    click('Ollama 本机')
    expect(label('API 基础地址')).to_have_value('http://localhost:11434/v1')
    expect(p.get_by_role('combobox',name='认证方式')).to_have_value('none')
    click('取消')
    click('自定义服务商')
    label('显示名称').fill('星云助手')
    label('@ 快捷名').fill('nova')
    label('API 基础地址').fill(base)
    label('API 密钥').fill('fake-isolated-key')
    press('Escape')
    click('继续编辑')
    assert not calls
    click('读取模型')
    expect(label('默认模型')).to_have_value('aurora-pro')
    assert calls==[('/v1/models','Bearer fake-isolated-key',None)]
    label('默认模型').select_option('')
    label('默认模型').fill('aurora-mini')
    shot('service-edit')
    click('更多参数')
    label('系统提示词').fill('only-testing-synthetic-service')
    label('温度').fill('0.4')
    label('上下文轮数').fill('1')
    label('提供推理强度选择').check()
    click('通义千问图标')
    expect(label('通义千问图标')).to_have_attribute('aria-pressed','true')
    click('名称首字图标')
    for width,height in [(390,840),(320,670),(1024,620),(1440,900)]:
        layout(width,height)
    click('保存并添加')
    expect(p.locator('.profile-item')).to_have_count(1)
    assert len(calls)==1
    assert 'fake-isolated-key' not in str(saved) and 'only-testing-synthetic-service' not in str(saved)
    shot('service-connected')
    click('编辑 星云助手')
    expect(label('API 密钥')).to_have_value('')
    expect(label('API 密钥')).to_have_attribute('placeholder','已保存，留空沿用')
    expect(label('API 基础地址')).to_be_disabled()
    click('复制为新连接')
    expect(label('API 密钥')).to_have_value('')
    expect(label('API 基础地址')).to_be_enabled()
    click('取消')
    tab('Agent 管理')
    expect(p.locator('.agent-option')).to_have_count(10)
    click('上移 Claude Code')
    expect(p.locator('.agent-option').first).to_contain_text('Claude Code')
    toggle('显示 GitHub Copilot')
    click('Codex 默认设置')
    label('Codex 新会话模型').select_option('codex-model-2')
    label('Codex 默认推理强度').select_option('high')
    shot('agent-settings')
    tab('外观与排版')
    label('正文字号').focus()
    press('ArrowRight')
    toggle('代码自动换行')
    toggle('显示消息时间')
    expect(p.locator('.feed .byline time').first).not_to_be_visible()
    expect(p.locator('.pane.codex .answer').first).to_have_css('font-size','16px')
    tab('常规')
    click('浅色')
    toggle('底部额度栏')
    expect(p.locator('.quota-bar')).to_have_count(0)
    tab('服务商')
    shot('services-light')
    for width,height in [(390,840),(320,670),(1120,640)]:
        layout(width,height)
        if width==390:
            shot('services-narrow')
    layout(1440,900)
    tab('快捷键')
    click('设置快捷键 搜索会话')
    press('Control+f')
    expect(p.locator('.pref-body')).to_contain_text('快捷键已用于')
    press('Alt+g')
    tab('对话与输入')
    click('Ctrl + Enter')
    toggle('输入 @ 选择 Agent')
    click('新增提示词')
    label('提示词名称').fill('核对需求')
    label('提示词适用范围').select_option('codex')
    label('提示词正文').fill('仅用于 Codex 的自定义文本')
    click('保存提示词')
    expect(p.locator('.prompt-library')).to_contain_text('核对需求')
    tab('数据与隐私')
    click('复制')
    prefs=label('偏好设置文本').input_value()
    assert 'fake-isolated-key' not in prefs and 'nova' not in prefs and '星云助手' not in prefs and '仅用于' not in prefs
    click('完成')
    click('导入')
    label('偏好设置文本').fill(prefs)
    click('应用偏好')
    expect(p.locator('.pref-body')).to_contain_text('已应用偏好设置')
    press('Escape')
    press('Control+k')
    expect(p.locator('.search-dialog')).to_have_count(0)
    press('Alt+g')
    expect(p.locator('.search-dialog')).to_be_visible()
    press('Escape')
    press('Alt+n')
    expect(p.locator('.chooser button')).to_have_count(9)
    p.locator('.chooser button').filter(has_text='Codex').click()
    expect(p.locator('.pane.codex .model')).to_have_text('GPT-6.2-Sol')
    expect(p.locator('.pane.codex .effort-button')).to_have_text('高')
    codex=p.locator('#input-codex')
    click('Codex 常用提示词')
    p.get_by_role('menuitem',name='核对需求').click()
    expect(codex).to_have_value('仅用于 Codex 的自定义文本')
    expect(p.locator('.pane.claude [aria-label*="常用提示词"]')).to_have_count(0)
    codex.fill('@nova 内容')
    expect(p.locator('.pane.codex .send')).to_have_attribute('aria-label','发送给 Codex')
    codex.fill('Codex 私有草稿')
    press('Control+,')
    tab('常规')
    click('深色')
    toggle('底部额度栏')
    tab('对话与输入')
    toggle('输入 @ 选择 Agent')
    tab('服务商')
    click('开始对话')
    a=p.locator('textarea[id^=input-api-]')
    expect(a).to_be_visible()
    holder=p.locator('.pane').filter(has=a)
    expect(holder.locator('.model')).to_have_text('aurora-mini')
    expect(holder.locator('.effort-button')).to_be_visible()
    holder.locator('input[type=file]').set_input_files([
        dict(name='test'+str(i)+'.txt',mimeType='text/plain',buffer=('chunk'+str(i)).encode()) for i in range(16)
    ])
    a.fill('独立会话第一问')
    a.press('Enter')
    assert len(calls)==1
    a.press('Control+Enter')
    expect(holder.locator('.answer').first).to_contain_text('测试回执 · aurora-mini · 2',timeout=12000)
    body=calls[-1][2]
    assert body['messages'][0]['content']=='only-testing-synthetic-service'
    assert len(body['messages'][1]['content'])==17 and body['temperature']==0.4
    assert 'Codex 私有草稿' not in str(body)
    p.wait_for_timeout(300)
    assert all(d['agent']=='codex' for d in saved['drafts']),saved['drafts']
    p.reload()
    expect(a).to_be_visible()
    expect(p.locator('.storage-error')).to_have_count(0)
    expect(holder.locator('.answer')).to_have_count(1)
    expect(p.locator('html')).to_have_attribute('data-clock','hide')
    a.fill('续聊问题')
    a.press('Control+Enter')
    expect(holder.locator('.answer').last).to_contain_text('测试回执 · aurora-mini · 4')
    assert calls[-1][1]=='Bearer fake-isolated-key'
    assert len(calls)==3
    other=p.locator('#input-claude')
    other.fill('@nova 这是预览')
    expect(p.locator('.pane.claude .send')).to_have_attribute('aria-label','转给 星云助手')
    other.press('Control+Enter')
    expect(p.locator('.relay-dialog')).to_be_visible()
    expect(p.locator('.relay-targets button[aria-pressed=true]')).to_have_attribute('aria-label','星云助手')
    press('Escape')
    other.fill('')
    pending=[]
    p.route('**/api/chats', lambda route:pending.append(route))
    press('Alt+n')
    p.locator('.chooser button').filter(has_text='Gemini CLI').click()
    gem=p.locator('#input-gemini')
    gem.fill('模拟 CLI 启动')
    gem.press('Control+Enter')
    assert len(pending)==1
    pending[0].continue_()
    p.unroute('**/api/chats')
    expect(p.locator('.pane.gemini .answer')).to_contain_text('模拟会话开始')
    expect(p.locator('.pane.gemini .model')).to_have_text('模拟 CLI 模型')
    expect(p.locator('.agent-history.gemini .history')).to_have_count(1)
    gem.fill('模拟 CLI 续聊')
    gem.press('Control+Enter')
    expect(p.locator('.pane.gemini .answer').last).to_contain_text('模拟会话继续')
    press('Alt+g')
    label('搜索所有项目的会话').fill('独立会话第一问')
    p.locator('.search-results button').first.click()
    expect(holder.locator('.answer').last).to_contain_text('测试回执')
    press('Control+,')
    tab('服务商')
    click('编辑 星云助手')
    click('移除')
    click('确认移除')
    expect(p.locator('.profile-item')).to_contain_text('已停用')
    click('编辑 星云助手')
    expect(label('API 密钥')).to_have_value('')
    expect(label('API 密钥')).to_have_attribute('placeholder','在本机加密保存')
    click('取消')
    press('Escape')
    expect(holder.locator('.answer')).to_have_count(2)
    expect(holder.get_by_text('服务商已停用')).to_be_visible()
    assert not errors,errors
    print('Settings, responsive layout, desktop persistence, shortcuts, defaults, provider onboarding, streaming upload, restart, ACP, relay, retirement OK')


if __name__=='__main__':
    expect.set_options(timeout=6500)
    with service() as (base,calls),fixture('--providers','--rich') as (url,_,cmd),sync_playwright() as pw:
        browser=pw.chromium.launch(channel='chrome',headless=True)
        p=browser.new_page(viewport={'width':1440,'height':900},locale='zh-CN',reduced_motion='reduce')
        try:
            check(p,url,base,calls)
        except Exception:
            p.screenshot(path=OUT/'settings-error.png')
            raise
        finally:
            browser.close()
