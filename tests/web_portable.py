"""Check the actual distributable without relying on the development tree or global Node."""
from contextlib import contextmanager
from hashlib import sha256
from http.client import HTTPConnection
import json
import os
from pathlib import Path
from socket import socket
import subprocess
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit
import zipfile

ROOT = Path(__file__).resolve().parents[1]
archive = ROOT / 'release' / 'Tandem-Web-0.8.2-Windows-x64.zip'


@contextmanager
def host(folder, home, busy):
    env = {**os.environ, 'PATH':str(folder)+';'+os.environ['SystemRoot']+'\\System32',
           'TANDEM_PORT':str(busy), 'TANDEM_ROOT':str(home), 'TANDEM_AGENT_HOME':str(home),
           'TANDEM_WEB_CHILD':'1', 'USERPROFILE':str(home), 'HOME':str(home),
           'LOCALAPPDATA':str(home/'local'), 'APPDATA':str(home/'roaming'),
           'DSH_HOME':str(home/'.dsh'), 'KIMI_CODE_HOME':str(home/'.kimi'),
           'CODEX_HOME':str(home/'.codex'),'CLAUDE_CONFIG_DIR':str(home/'.claude')}
    for k in ['NODE_OPTIONS','NODE_PATH','TANDEM_OPEN_MESSAGE','CLAUDECODE','CODEX_THREAD_ID']:
        env.pop(k,None)
    node = str(folder/'node.exe')
    subprocess.run([node,'-e',"require('node-pty'); require('node:sqlite')"],cwd=folder,env=env,
                   creationflags=subprocess.CREATE_NO_WINDOW,timeout=10,check=True)
    with subprocess.Popen([node,'server/start.mjs','--web'], cwd=folder,env=env,
                          stdin=subprocess.PIPE,stdout=subprocess.PIPE, text=True,encoding='utf8',
                          creationflags=subprocess.CREATE_NO_WINDOW) as proc:
        try:
            welcome = proc.stdout.readline().strip()
            assert welcome.startswith('Tandem http://127.0.0.1:')
            addr = urlsplit(welcome.split()[-1])
            assert addr.port != busy and addr.fragment.startswith('open=') and not addr.query
            conn = HTTPConnection('127.0.0.1',addr.port,timeout=15)
            origin = 'http://127.0.0.1:' + str(addr.port)
            def request(path, expected, data=None, token='', override=None):
                headers={'Origin':origin,'Content-Type':'application/json','X-Tandem':token}
                if override:
                    headers.update(override)
                conn.request('POST' if data is not None else 'GET','/api/'+path,
                             json.dumps(data).encode() if data is not None else None, headers)
                response = conn.getresponse()
                body = response.read()
                assert response.status == expected, (path.split('?')[0],expected,response.status)
                return json.loads(body) if body else None
            yield request,addr.fragment[5:]
            conn.close()
        finally:
            proc.stdin.write('exit\n')
            proc.stdin.flush()
            proc.stdin.close()
            try:
                assert proc.wait(timeout=12)==0
            except subprocess.TimeoutExpired:
                proc.terminate()
                proc.wait()
                raise


if __name__=='__main__':
    checksum = Path(str(archive)+'.sha256').read_text('ascii').strip().split()[0]
    assert sha256(archive.read_bytes()).hexdigest() == checksum
    with TemporaryDirectory(prefix='tandem-unzip-') as temp, socket() as occupied:
        target = Path(temp)/'项目 空间'
        home = Path(temp)/'独立工作区'
        home.mkdir()
        with zipfile.ZipFile(archive) as z:
            assert all(item.filename.replace('\\','/').startswith('Tandem-Web-0.8.2/') and
                       '..' not in item.filename.replace('\\','/').split('/') for item in z.infolist())
            z.extractall(target)
        folder = target/'Tandem-Web-0.8.2'
        assert (folder/'TandemWeb.exe').exists()
        occupied.bind(('127.0.0.1',0))
        occupied.listen(1)
        old=None
        for second in [False,True]:
            with host(folder,home,occupied.getsockname()[1]) as (req,ticket):
                req('sessions',403)
                req('web/connect',403,{'ticket':ticket},override={'Host':'example.invalid'})
                req('web/connect',403,{'ticket':ticket},override={'Origin':'https://example.invalid'})
                if old:
                    req('web/connect',403,{'grant':old['grant']})
                    req('sessions',403,token=old['token'])
                old=req('web/connect',200,{'ticket':ticket})
                req('web/connect',403,{'ticket':ticket})
                def api(path, data=None, status=200):
                    return req(path,status,data,old['token'])
                data=api('sessions')
                assert data['projects'][0]['directory']==str(home)
                api('sessions?since='+data['version'],status=204)
                if not second:
                    api('web/state',{'prefs':{'tandem.theme':'light'},'projects':[str(home)]})
                else:
                    state=api('web/state')
                    assert state['preferences']['tandem.theme']=='light'
                    assert state['projects']==[str(home)]
        print('PASS: ZIP checksum, self-contained runtime outside repo, Unicode path, ConPTY, port fallback, host/origin, one-time link, restart revocation, encrypted recovery.')
