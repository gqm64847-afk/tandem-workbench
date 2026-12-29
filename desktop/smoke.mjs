// Only copied into the isolated test package. No account or session integrations.
import { createServer } from 'node:http'
import { readFileSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { stripTypeScriptTypes } from 'node:module'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const stage = readFileSync('test-stage.txt', 'ascii').trim()
if (process.env.TANDEM_TEST_DUPLICATE) process.exit(3)
if (stage === 'write') {
  const duplicate = spawnSync(fileURLToPath(new URL('../Tandem.exe', import.meta.url)), [], {
    windowsHide: true,
    timeout: 5000,
    env: { ...process.env, TANDEM_TEST_DUPLICATE: '1' },
  })
  if (duplicate.status !== 0) process.exit(4)
}
const bridge = stripTypeScriptTypes(readFileSync('desktop.ts', 'utf8'))
const endToEnd = stage === 'ui-write' || stage === 'ui-read'
let html =
  stage === 'app'
    ? readFileSync(new URL('../dist/index.html', import.meta.url))
    : `<!doctype html><html><body><div id="root"></div><script type="module">
    ${bridge}
    const stage = '${stage}'
    const restored = await loadDesktopState().catch(() => 'failed')
    if (!isDesktop || (await chooseFolder()) !== null) throw Error('Bad host')
    if (stage === 'corrupt') {
      if (restored !== 'failed') throw Error('Corruption undetected')
      const rejected = await saveDesktopState({draft:'replacement'}).then(() => false, () => true)
      if (!rejected) throw Error('Existing file overwritten')
    } else if (stage === 'write') {
      if (restored !== null) throw Error('Unexpected initial state')
      await Promise.all([saveDesktopState({draft: 'a'}), saveDesktopState({draft: '文本 ✓'})])
      if ((await loadDesktopState()).draft !== '文本 ✓') throw Error('Coalescing failed')
      const tooBig = await saveDesktopState({draft:'字'.repeat(1500000)}).then(() => false, () => true)
      if (!tooBig) throw Error('Missing size limit')
      void saveDesktopState({draft: 'latest-before-close'})
    } else if (restored?.draft !== 'latest-before-close') throw Error('Missing saved draft')
    document.querySelector('#root').append(document.createElement('main'))
  </script></body></html>`
const key = randomBytes(32).toString('base64url')
const token = randomBytes(32).toString('hex')
const sessionId = 'shared-id'
const chats = ['codex', 'claude'].map((agent) => ({
  agent,
  id: agent + ':' + sessionId,
  sessionId,
  title: agent + ' test',
  updated: 100,
  revision: '1',
  files: [],
  draft: '',
  model: '默认模型',
  messages: [],
}))
const project = {
  id: 'fixture',
  name: 'Smoke',
  branch: 'main',
  directory: 'C:\\Test',
  chats,
  active: { codex: chats[0].id, claude: chats[1].id },
}
let gate
let complete = false
let relayed = false
if (endToEnd) {
  // A pending local image holds the window's load event until the UI assertions
  // pass. The real compiled React module and WinForms bridge run unchanged.
  html = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8')
    .replace(
      '<head>',
      '<head><meta name="tandem-providers" content="1"><meta name="tandem-token" content="' + token + '">',
    )
    .replace(
      '</body>',
      () => `<img hidden src="/ui-gate"><script type="module">
      const writing = ${stage === 'ui-write'}
      const sleep = () => new Promise(resolve => setTimeout(resolve, 35))
      const fields = [['codex','草稿甲，核对代码'], ['claude','草稿乙，补充说明']]
      const input = agent => document.querySelector('#input-' + agent + '[data-chat="' + agent + ':shared-id"]')
      for (let n = 0; n < 100 && !fields.every(([agent]) => input(agent)); n++) await sleep()
      if (writing) {
        document.querySelector('[aria-label="切换为浅色"]').click()
        await sleep()
        const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
        for (const [agent, text] of fields) {
          set.call(input(agent), text)
          input(agent).dispatchEvent(new Event('input', {bubbles:true}))
          await sleep()
        }
      } else await sleep()
      if (document.documentElement.dataset.theme !== 'light') throw Error('theme')
      if (!fields.every(([agent, text]) => input(agent)?.value === text)) throw Error('draft')
      document.querySelector('.sidebar-footer .settings').click()
      await sleep()
      const pref=document.querySelector('dialog.preferences-dialog')
      const quota=pref?.querySelector('[aria-label="底部额度栏"]')
      if(!quota)throw Error('No preferences')
      if(writing){quota.click();await sleep()}
      if(quota.getAttribute('aria-checked')!=='false')throw Error('Lost setting')
      Array.from(pref.querySelectorAll('.pref-tab')).find(b=>b.textContent==='服务商').click()
      await sleep()
      if(pref.querySelectorAll('.preset-grid button').length<8)throw Error('Provider choices')
      pref.querySelector('.modal-heading .icon-btn').click()
      await sleep()
      if(!writing){
        input('codex').focus()
        await sleep()
        document.querySelector('[aria-label="Agent 互通"]').click()
        await sleep()
        const dialog=document.querySelector('.relay-dialog')
        if(!dialog || dialog.querySelector('select').value!=='claude:shared-id')throw Error('Wrong delivery route')
        const note=dialog.querySelector('.relay-note')
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(note,'桌面互通测试')
        note.dispatchEvent(new Event('input',{bubbles:true}))
        await sleep()
        dialog.querySelector('.send-relay').click()
        for(let n=0;n<80&&dialog.isConnected;n++)await sleep()
        if(dialog.isConnected||!fields.every(([agent,text])=>input(agent)?.value===text))throw Error('Relay changed drafts')
      }
      await fetch('/ui-pass')
    </script></body>`,
    )
}
if (process.env.TANDEM_PORT !== '4195' || !process.env.TANDEM_WINDOW_CHILD || !process.env.TANDEM_ROOT)
  process.exit(2)
const server = createServer((req, res) => {
  if (endToEnd && req.url === '/ui-gate') {
    if (complete) return res.writeHead(204).end()
    gate = res
    setTimeout(() => {
      if (!res.writableEnded) res.writeHead(204).end()
    }, 7000).unref()
    return
  }
  if (
    stage === 'ui-read' &&
    req.url === '/api/relay' &&
    req.headers['x-tandem'] === token &&
    req.method === 'POST'
  ) {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      body += chunk
    })
    req.on('end', () => {
      const p = JSON.parse(body)
      if (
        relayed ||
        p.from?.chatId !== chats[0].id ||
        p.to?.chatId !== chats[1].id ||
        p.returnOnce !== false ||
        p.note !== '桌面互通测试' ||
        p.quote !== '' ||
        body.includes('草稿') ||
        p.attachments
      )
        return res.writeHead(400).end()
      relayed = true
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ toId: chats[1].id }))
    })
    return
  }
  if (endToEnd && req.url === '/ui-pass') {
    if (stage === 'ui-read' && !relayed) return res.writeHead(409).end()
    complete = true
    writeFileSync('test-passed-' + stage + '.txt', 'ready')
    res.writeHead(204).end()
    gate?.writeHead(204).end()
    return
  }
  if (endToEnd && req.headers['x-tandem'] === token && req.method === 'GET') {
    const send = (value) =>
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value))
    const path = req.url.split('?')[0]
    if (path === '/api/providers') return send({ native: [{ id: 'kimi', installed: true }], profiles: [] })
    if (path === '/api/status')
      return send({ codex: 'ready', claude: 'ready', agy: 'missing', dsh: 'missing', muse: 'missing' })
    if (path === '/api/catalog') return send({ models: [], quotas: [], checkedAt: 100, source: 'fixture' })
    if (path === '/api/sessions')
      return send({ version: '1', projects: [project], counts: { codex: 1, claude: 1 }, skipped: 0 })
    if (path.startsWith('/api/sessions/')) return send({ messages: [] })
  }
  if (req.url !== '/?launch=' + key) {
    res.writeHead(404).end()
    return
  }
  writeFileSync('test-ready-' + stage + '.txt', 'ready')
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(html)
})
server.listen(0, '127.0.0.1', () => {
  console.log('Tandem http://127.0.0.1:' + server.address().port + '/?launch=' + key)
})
process.stdin.resume()
process.stdin.once('end', () => {
  writeFileSync('test-exit-' + stage + '.txt', 'closed')
  server.close()
})
