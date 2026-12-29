import { startUnixLogin } from './unix-login.mjs'
import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { childEnv, resolveCli } from './cli.mjs'
import { resolveAcp } from './acp.mjs'
import { probe } from './catalog-main.mjs'

const run = promisify(execFile)

function statusValue(agent, success, stdout = '', stderr = '') {
  if (agent === 'codex') {
    if (/not logged in/i.test(stdout + stderr)) return 'login'
    return success ? 'ready' : 'unknown'
  }
  try {
    const { loggedIn } = JSON.parse(stdout)
    if (loggedIn === false) return 'login'
    if (success && loggedIn === true) return 'ready'
  } catch {
    /* The installed CLI might predate --json. */
  }
  return 'unknown'
}

// 'codex login status' only describes OpenAI credentials. A local or
// separately configured model provider may not use those credentials.
// Let the CLI decide, without parsing config files or reading account fields.
async function codexProvider(cli) {
  let state = 'login'
  let initialized = false
  const init = {
    id: 0,
    method: 'initialize',
    params: { clientInfo: { name: 'tandem', title: 'Tandem', version: '0.8.3' } },
  }
  await probe(cli, ['app-server', '--listen', 'stdio://'], init, (row, send) => {
    if (row?.id === 0 && !initialized) {
      if (!row.result || row.error) return true
      initialized = true
      send({ method: 'initialized', params: {} })
      send({ id: 1, method: 'account/read', params: { refreshToken: false } })
    } else if (initialized && row?.id === 1) {
      if (!row.error && row.result?.requiresOpenaiAuth === false) state = 'configured'
      return true
    }
  })
  return state
}

async function check(agent) {
  const cli = resolveCli(agent)
  if (!cli) return 'missing'
  const args = agent === 'codex' ? ['login', 'status'] : ['auth', 'status', '--json']
  // Only the state crosses this boundary, never account or credential details.
  let status
  try {
    const { stdout, stderr } = await run(cli.file, [...cli.prefix, ...args], {
      cwd: homedir(),
      env: childEnv(),
      windowsHide: true,
      shell: false,
      timeout: 10000,
      maxBuffer: 65536,
    })
    status = statusValue(agent, true, stdout, stderr)
  } catch (error) {
    status = statusValue(agent, false, error.stdout, error.stderr)
  }
  return agent === 'codex' && status === 'login' ? codexProvider(cli) : status
}

export async function authStatus() {
  const [codex, claude] = await Promise.all([check('codex'), check('claude')])
  return { codex, claude }
}

export async function startLogin(agent) {
  // The Kimi ACP host advertises a terminal login. Only allow our fixed local
  // executable and arguments, never a command supplied in a server response.
  const cli = agent === 'kimi' ? resolveAcp(agent) : resolveCli(agent)
  if (!cli) throw new Error('请先安装对应的 CLI。')
  if (process.platform !== 'win32') return startUnixLogin(agent,cli.file)
  const powershell = join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  )
  // This runs only after an explicit login click. Let the native app own the
  // interactive console, so Tandem never handles the login exchange.
  const env = childEnv()
  env.TANDEM_LOGIN_EXE = cli.file
  const prefix = (cli.prefix ?? []).map((arg) => '"' + arg + '" ').join('')
  env.TANDEM_LOGIN_ARGS =
    prefix + (agent === 'codex' ? 'login' : agent === 'kimi' ? 'acp --login' : 'auth login')
  try {
    await run(
      powershell,
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Start-Process -FilePath $env:TANDEM_LOGIN_EXE -ArgumentList $env:TANDEM_LOGIN_ARGS -WindowStyle Normal -ErrorAction Stop',
      ],
      { env, cwd: homedir(), windowsHide: true, shell: false, timeout: 10000 },
    )
  } catch {
    throw new Error('无法打开登录窗口，请检查本机 CLI 和 PowerShell。')
  }
}
