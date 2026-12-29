import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { buildServer } from './http.mjs'
import { createBrowserHost } from './browser.mjs'
import { createRecords } from './records.mjs'
import { createIntegrations } from './integrations.mjs'
import { createWorkbench } from './workbench.mjs'
import { launch } from './cli.mjs'
import { launchCodex } from './codex.mjs'
import { authStatus, startLogin } from './auth.mjs'

import { museRecords, museStatus, launchMuse } from './muse.mjs'
import { mainCatalog } from './catalog-main.mjs'
import { extraCatalog } from './catalog-extra.mjs'
import { extraRecords, launchExtra, extraStatus, startExtraLogin } from './extra.mjs'
const root = fileURLToPath(new URL('../', import.meta.url))
// Optional local launch target. It cannot set a project directory, start an
// agent or send a prompt. The renderer resolves the pair from its synced list.
const uploadRoot = process.env.TANDEM_UPLOAD_ROOT
delete process.env.TANDEM_UPLOAD_ROOT
let initial = process.env.TANDEM_OPEN_MESSAGE
delete process.env.TANDEM_OPEN_MESSAGE
async function html() {
  const page = await readFile(join(root, 'dist', 'index.html'), 'utf8')
  if (web || !initial || !/^[-a-zA-Z0-9_:]{1,200}\|[-a-zA-Z0-9_:]{1,250}$/.test(initial)) return page
  const target = initial
  initial = undefined
  return page.replace('<head>', '<head><meta name="tandem-open" content="' + target + '">')
}
const desktop = process.argv.includes('--desktop')
const browser = !desktop && process.argv.includes('--web')
const port = Number(process.env.TANDEM_PORT || (browser ? 4190 : 4174))
const base = createRecords({
  codexHome: resolve(process.env.CODEX_HOME || join(homedir(), '.codex')),
  claudeHome: resolve(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')),
})
const dataHome = process.env.TANDEM_DATA_HOME
delete process.env.TANDEM_DATA_HOME
const home = resolve(process.env.TANDEM_AGENT_HOME || homedir())
const web = browser
  ? createBrowserHost({
      native: process.env.TANDEM_WEB_CHILD === '1',
      directory: process.env.TANDEM_AGENT_HOME
        ? join(home, '.tandem', 'web-v1')
        : join(process.env.LOCALAPPDATA || home, 'Tandem', 'web-v1'),
    })
  : undefined
const more = extraRecords({ home })
const muse = museRecords({ home })
let museSnapshot = { records: [], skipped: 0 }
let scanningMuse = false
let nextMuseSync = 0
// Keep CLI-backed enumeration off the critical path for file-backed histories.
function pullMuse() {
  if (scanningMuse || Date.now() < nextMuseSync) return
  scanningMuse = true
  nextMuseSync = Date.now() + 30000
  muse
    .scan()
    .then((result) => {
      museSnapshot = result
    })
    .catch(() => {
      museSnapshot = { ...museSnapshot, skipped: 1 }
    })
    .finally(() => {
      scanningMuse = false
    })
}
const extra = (id) => id === 'agy' || id === 'dsh'
const records = {
  ...base,
  async scan() {
    pullMuse()
    const [first, second] = await Promise.all([
      base.scan(),
      more.scan().catch(() => ({ records: [], skipped: 1 })),
    ])
    return {
      records: [...first.records, ...second.records, ...museSnapshot.records],
      skipped: first.skipped + second.skipped + museSnapshot.skipped,
    }
  },
  messages(row) {
    return (row.agent === 'muse' ? muse : extra(row.agent) ? more : base).messages(row)
  },
}
function startAgent(args) {
  if (args.agent === 'codex') return launchCodex(args)
  if (args.agent === 'claude') return launch({ ...args, interactive: true })
  if (args.agent !== 'muse') return (extra(args.agent) ? launchExtra : launch)(args)
  const handle = launchMuse(args, { home })
  handle.done.then(
    () => {
      nextMuseSync = 0
    },
    () => {
      nextMuseSync = 0
    },
  )
  return handle
}
const loadCatalog = (agent) => (extra(agent) || agent === 'muse' ? extraCatalog : mainCatalog)(agent)
const integrations = await createIntegrations({
  directory: dataHome
    ? join(dataHome, 'providers-v1')
    : process.env.TANDEM_AGENT_HOME
      ? join(home, '.tandem', 'providers-v1')
      : undefined,
})
const workbench = createWorkbench({
  home,
  integrations,
  records,
  launch: startAgent,
  loadCatalog,
  uploadRoot,
  root: process.env.TANDEM_ROOT || root,
})
const launchKey = randomBytes(32).toString('base64url')
let lastSeen = Date.now()
const server = buildServer({
  html,
  web,
  workbench,
  authStatus: async () => {
    const [first, second] = await Promise.all([authStatus(), extraStatus()])
    return { ...first, agy: second.agy, dsh: second.dsh, muse: museStatus({ home }) }
  },
  startLogin: (id) => (extra(id) ? startExtraLogin : startLogin)(id),
  launchKey,
  onActivity: () => {
    lastSeen = Date.now()
  },
})
server.once('error', (e) => {
  if (e.code === 'EADDRINUSE' && (desktop || web || process.env.TANDEM_WINDOW_CHILD))
    server.listen(0, '127.0.0.1')
  else throw e
})
server.once('listening', () => {
  if (web) return web.listen(server.address().port, workbench, shutdown)
  const url = 'http://127.0.0.1:' + server.address().port + '/?launch=' + launchKey
  if (process.send && process.env.TANDEM_WINDOW_CHILD === '1') {
    process.send({ type: 'ready', url })
    return
  }
  if (!desktop) {
    console.log('Tandem ' + url)
    return
  }
  // The launcher runs only when the user opens Tandem.cmd. No permanent auto-start.
  const ps = join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  )
  execFile(
    ps,
    ['-NoProfile', '-File', join(root, 'server', 'open.ps1')],
    { windowsHide: true, env: { ...process.env, TANDEM_WINDOW_URL: url } },
    (err) => {
      if (err) shutdown()
    },
  )
  setInterval(() => {
    if (!workbench.busy() && Date.now() - lastSeen > 180000) shutdown()
  }, 30000).unref()
})
server.listen(port, '127.0.0.1')
let closing = false
function shutdown() {
  if (closing) return
  closing = true
  web?.close()
  workbench.shutdown()
  void muse.close()
  server.close()
  if (web) process.stdin.pause()
}
if (process.send && process.env.TANDEM_WINDOW_CHILD === '1') {
  process.once('disconnect', shutdown)
  process.on('message', (msg) => {
    if (msg?.type === 'exit') shutdown()
    if (msg?.type === 'busy') process.send?.({ type: 'busy', value: workbench.busy() })
  })
}
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
if (process.env.TANDEM_WINDOW_CHILD || process.env.TANDEM_WEB_CHILD === '1') {
  process.stdin.once('end', shutdown)
  process.stdin.resume()
}
