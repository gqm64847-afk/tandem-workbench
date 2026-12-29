"""Windows integration exercise. Real agy CLI with a synthetic desktop log,
an empty private profile, a dummy credential and a loopback-only model stub.
No real account, project files, session or authorization is used.
"""
import os, json, shutil, uuid, subprocess, threading, sys, hashlib, time, urllib.parse, tempfile
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
TEMP = ROOT / ".tmp"
TEMP.mkdir(exist_ok=True)
PACKAGE = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT
WEB = '--web' in sys.argv[2:]
NODE = PACKAGE / 'node.exe' if PACKAGE != ROOT else Path(shutil.which("node.exe"))
AGY = shutil.which("agy.exe") or str(Path(os.environ["LOCALAPPDATA"]) / "agy/bin/agy.exe")
assert NODE.is_file() and Path(AGY).is_file()
calls=[]
class Stub(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass
    def do_POST(self):
        # Only route the synthetic model to this in-memory fixture.
        data=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        if 'streamGenerateContent' not in self.path:
            self.send_error(404)
            return
        turns=json.dumps(data.get('contents',[]), ensure_ascii=False)
        calls.append(turns)
        match='第二次查询' in turns
        msg='续聊测试通过' if not match else '第二次回复通过'
        data={'candidates':[{'content':{'role':'model','parts':[{'text':msg}]},
                             'finishReason':'STOP','index':0}],
              'usageMetadata':{'promptTokenCount':15,'candidatesTokenCount':6,'totalTokenCount':21}}
        raw=('data: '+json.dumps(data,ensure_ascii=False)+'\n\n').encode()
        self.send_response(200)
        self.send_header('Content-Type','text/event-stream')
        self.send_header('Content-Length',str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

def launch(home,model_url,sid):
    cli=home/'.gemini/antigravity-cli'
    scratch=home/'.gemini/antigravity/scratch'
    env={k:os.environ[k] for k in ['SystemRoot','COMSPEC','WINDIR','PATHEXT','PROCESSOR_ARCHITECTURE'] if k in os.environ}
    env.update(USERPROFILE=str(home),HOME=str(home),TEMP=str(home/'tmp'),TMP=str(home/'tmp'),
               APPDATA=str(home/'AppData/Roaming'),LOCALAPPDATA=str(home/'AppData/Local'),
               PATH=';'.join([str(Path(AGY).parent),str(NODE.parent),str(Path(os.environ['SystemRoot'])/'System32')]),
               TANDEM_ROOT=str(scratch),TANDEM_PORT='0',TANDEM_WINDOW_CHILD='1',
               TANDEM_OPEN_MESSAGE=f'agy:{sid}|agy:{sid}:1',
               TANDEM_AGENT_HOME=str(home),CODEX_HOME=str(home/'.codex'),CLAUDE_CONFIG_DIR=str(home/'.claude'),
               GEMINI_API_KEY='TANDEM-TEST-KEY-DUMMY',GEMINI_API_BASE_URL=model_url,
               GOOGLE_GEMINI_BASE_URL=model_url,GEMINI_API_ENDPOINT=model_url,GOOGLE_API_BASE_URL=model_url,
               HTTP_PROXY='http://127.0.0.1:1',HTTPS_PROXY='http://127.0.0.1:1',NO_PROXY='127.0.0.1,localhost')
    for d in ['APPDATA','LOCALAPPDATA','TEMP','TANDEM_ROOT','CODEX_HOME','CLAUDE_CONFIG_DIR']:
        Path(env[d]).mkdir(exist_ok=True,parents=True)
    cli.mkdir(exist_ok=True,parents=True)
    settings={'modelProvider':'gemini','customModelsConfig':{'customModels':{
        'tandem-mock':{'modelName':'gemini-api://localhost/models/gemini-2.5-flash','label':'TandemMock','maxTokens':1048576}}}}
    (cli/'settings.json').write_text(json.dumps(settings),encoding='utf8')
    if not calls:
        # Exercise the exact old failure once, before putting the new router in
        # the loop. This ID exists only in our synthetic desktop transcript.
        check=subprocess.run([str(NODE),'--input-type=module','-e',"""
import { launchExtra } from './server/extra.mjs'
const job=launchExtra({agent:'agy',cwd:process.env.TANDEM_ROOT,sessionId:process.argv[1],model:'TandemMock',text:'TANDEM_MISSING_ONLY'})
try{await job.done;console.log('unexpected-success')}catch(e){console.log(e.code)}
""",sid],cwd=PACKAGE,env=env,encoding='utf8',capture_output=True,timeout=36,creationflags=subprocess.CREATE_NO_WINDOW)
        assert check.returncode==0 and check.stdout.strip()=='AGY_NO_SESSION' and not calls, (check.returncode,check.stdout[:60],len(calls))
        print('Reproduced missing desktop trajectory with the real CLI. No model call, reported AGY_NO_SESSION.')
    job=subprocess.Popen([str(NODE),'server/start.mjs']+(['--web'] if WEB else []),cwd=PACKAGE,env=env,stdin=subprocess.PIPE,
                         stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,encoding='utf8',
                         creationflags=subprocess.CREATE_NO_WINDOW)
    link=job.stdout.readline().strip().split()[-1]
    assert link.startswith("http://127.0.0.1:") and ('#open=' if WEB else '?launch=') in link
    return job,link

def exercise(browser,home,model_url,sid,again):
    job,link=launch(home,model_url,sid)
    base='http://'+urllib.parse.urlsplit(link).netloc+'/'
    errors=[]; news=[]; blocked=[]; statuses=[]
    p=browser.new_page(viewport={'width':1440,'height':920})
    def block(r):
        req=r.request
        if not req.url.startswith(base):
            blocked.append(urllib.parse.urlsplit(req.url).netloc)
            return r.abort()
        if req.url==base+'api/turns':
            news.append(req.post_data_json)
            if req.post_data_json['model']!='TandemMock':
                return r.abort()
        r.continue_()
    p.route('**/*',block)
    p.on('pageerror',lambda e:errors.append(str(e)))
    p.on('response',lambda r:statuses.append((r.url.split('/')[-1],r.status)) if r.status>=400 else None)
    p.set_default_timeout(12000)
    try:
        p.goto(link)
        if WEB:
            expect(p.locator('.app')).to_be_visible(timeout=24000)
            assert p.url==base and not p.locator('meta[name=tandem-open]').count()
            p.goto(base+'#chat=agy%3A'+sid)
        panel=p.locator('.pane.agy')
        entry=panel.locator('.composer textarea')
        expect(panel.get_by_text('桌面端记录',exact=True)).to_be_visible(timeout=23000)
        expect(panel.locator('.answer').last).to_contain_text('已整理好')
        if not again:
            panel.locator('.model').click()
            p.get_by_label('搜索模型').fill('TandemMock')
            p.get_by_role('menuitemradio').filter(has_text='TandemMock').click(timeout=32000)
            entry.fill('请继续补充待办事项')
            entry.press('Enter')
            dialog=p.locator('dialog.agy-dialog')
            expect(dialog).to_be_visible()
            history=dialog.get_by_label('编辑要带入的历史')
            assert '已整理好' in history.input_value() and '不会带入' not in history.input_value()
            assert not news and not calls
            dialog.get_by_role('button',name='不带历史').click()
            expect(history).to_have_count(0)
            dialog.get_by_role('button',name='近期摘录').click()
            expect(history).to_be_visible()
            dialog.get_by_role('button',name='取消').click()
            expect(entry).to_have_value('请继续补充待办事项')
            assert not news and not calls
            panel.get_by_role('button',name='带上下文续聊').click()
            expect(dialog.get_by_label('本轮消息')).to_have_value('请继续补充待办事项')
            p.wait_for_timeout(220)
            p.screenshot(path=TEMP/'agy-continue.png')
            for width,height in [(898,660),(390,765),(326,610),(1440,920)]:
                p.set_viewport_size({'width':width,'height':height})
                p.wait_for_timeout(240)
                if not dialog.count():
                    panel.get_by_role('button',name='带上下文续聊').click()
                expect(dialog).to_be_visible()
                assert dialog.evaluate('d=>d.scrollWidth<=d.clientWidth+2')
                if width==390:p.screenshot(path=TEMP/'agy-narrow.png')
            history.fill(history.input_value().replace('删掉这条内容','用户已审阅'))
            dialog.get_by_role('button',name='续聊并发送').click()
            expect(panel.locator('.answer').last).to_contain_text('续聊测试通过',timeout=38000)
            expect(panel.get_by_text('独立续聊',exact=True)).to_be_visible()
            assert len(news)==1 and news[0]['chatId']=='agy:'+sid
            assert len(calls)==1 and '用户已审阅' in calls[0] and '删掉这条内容' not in calls[0] and '不会带入' not in calls[0]
            assert sid not in calls[0]
            p.wait_for_timeout(2500)
            assert panel.locator('.user-msg').count()==1
            assert 'Tandem context' not in panel.inner_text()
            p.screenshot(path=TEMP/'agy-branch.png')
            panel.get_by_role('button',name='返回原会话',exact=False).click()
            expect(panel.locator('.answer').last).to_contain_text('已整理好')
            expect(entry).to_have_value('')
            expect(panel.get_by_role('button',name='最近续聊')).to_be_visible()
        else:
            panel.get_by_role('button',name='最近续聊').click()
            expect(panel.locator('.answer').last).to_contain_text('续聊测试通过')
            expect(panel.locator('.user-msg')).to_have_count(1)
            assert 'Tandem context' not in panel.inner_text()
            panel.locator('.model').click()
            p.get_by_label('搜索模型').fill('TandemMock')
            p.get_by_role('menuitemradio').filter(has_text='TandemMock').click(timeout=25000)
            entry.fill('第二次查询')
            entry.press('Enter')
            expect(panel.locator('.answer').last).to_contain_text('第二次回复通过',timeout=38000)
            assert len(news)==1 and news[0]['chatId']!='agy:'+sid and 'continuation' not in news[0]
            assert len(calls)==2 and calls[1].count('用户已审阅')==1 and '第二次查询' in calls[1]
            expect(panel.locator('.user-msg')).to_have_count(2)
            expect(panel.locator('.answer')).to_have_count(2)
            expect(panel.locator('.turn-error')).to_have_count(0)
            panel.get_by_role('button',name='返回原会话').click()
            panel.get_by_role('button',name='带上下文续聊').click()
            p.get_by_role('button',name='原生导入',exact=True).click()
            expect(p.locator('.agy-import')).to_contain_text('/resume')
            expect(p.locator('.console-identity')).to_contain_text('导入桌面会话')
            expect(p.locator('.agy-import button')).to_have_attribute('title',sid)
            expect(p.locator('.console-presets').get_by_text('/resume',exact=True)).to_have_count(1)
            p.get_by_label('关闭当前终端').click()
            p.get_by_role('button',name='结束终端',exact=True).click()
            expect(p.locator('.console-dialog')).to_have_count(0,timeout=9000)
            assert len(calls)==2 and len(news)==1
        assert not blocked and not errors and not statuses,(blocked,errors,statuses)
    except Exception:
        p.screenshot(path=TEMP/'agy-problem.png')
        print('requests',len(news),'model calls',len(calls),'errors',errors[:3],statuses[:4])
        print('UI',p.locator('body').inner_text()[-600:].encode('ascii','backslashreplace').decode())
        raise
    finally:
        p.close()
        job.stdin.close()
        job.wait(timeout=32)

with tempfile.TemporaryDirectory(dir=TEMP,prefix='agy-e2e-',ignore_cleanup_errors=True) as workspace:
    home=Path(workspace)
    sid=str(uuid.uuid4())
    log=home/'.gemini/antigravity/brain'/sid/'.system_generated/logs/transcript.jsonl'
    log.parent.mkdir(parents=True)
    rows=[dict(type='USER_INPUT',source='USER_EXPLICIT',content='<USER_REQUEST>请整理发布计划。删掉这条内容</USER_REQUEST><ADDITIONAL_METADATA>不会带入</ADDITIONAL_METADATA>'),
          dict(type='PLANNER_RESPONSE',source='MODEL',content='已整理好发布计划，接下来请确认时间和负责人。',thinking='不会带入')]
    log.write_text(''.join(json.dumps(dict(m,status='DONE',created_at='2026-12-11T18:30:00Z'),ensure_ascii=False)+'\n' for m in rows),encoding='utf8')
    before=hashlib.sha256(log.read_bytes()).hexdigest()
    with ThreadingHTTPServer(('127.0.0.1',0),Stub) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        url=f'http://127.0.0.1:{server.server_port}'
        browser=pw.chromium.launch(channel='msedge',headless=True)
        try:
            for again in [False, True]:
                exercise(browser,home,url,sid,again)
                assert hashlib.sha256(log.read_bytes()).hexdigest()==before
                saved=list((home/'.gemini/antigravity-cli/conversations').glob('*.db'))
                assert len(saved)==1 and saved[0].stem!=sid
                mapping=(home/'.tandem/agy'/(saved[0].stem+'.json')).read_text(encoding='utf8')
                assert json.loads(mapping)['agyLink']['parent']=='agy:'+sid and '用户已审阅' not in mapping
        finally:
            browser.close()
            server.shutdown()
print('PASS: real Antigravity CLI, two loopback turns, session recovery after restart, no duplicates or original modifications')
