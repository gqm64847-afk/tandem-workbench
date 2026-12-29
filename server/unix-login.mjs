import { execFile, spawn } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { homedir } from 'node:os'
import { promisify } from 'node:util'
import { childEnv } from './cli.mjs'

const commands = { codex: ['login'], claude: ['auth', 'login'], kimi: ['acp', '--login'], agy: ['login'] }
const terminalScript = `on run argv
  set line to ""
  repeat with wordValue in argv
    set line to line & quoted form of (wordValue as text) & " "
  end repeat
  tell application "Terminal"
    activate
    do script line
  end tell
end run`

function installed(file) {
  try {
    accessSync(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}
export function loginCommand(agent, file, platform = process.platform, available = installed) {
  if (!Object.hasOwn(commands, agent) || !file.startsWith('/') || /[\r\n\0]/.test(file))
    throw Error('Invalid CLI')
  const args = [file, ...commands[agent]]
  // Pass the path separately. Never interpolate it into AppleScript or a shell command.
  if (platform === 'darwin') return ['/usr/bin/osascript', '-e', terminalScript, ...args]
  if (platform === 'linux') {
    for (const [term, option] of [
      ['gnome-terminal', '--'],
      ['konsole', '-e'],
      ['xfce4-terminal', '-x'],
      ['kitty', '--'],
      ['x-terminal-emulator', '-e'],
      ['xterm', '-e'],
    ]) {
      const path = '/usr/bin/' + term
      if (available(path)) return [path, option, ...args]
    }
  }
  throw Error('No supported terminal')
}

export async function startUnixLogin(agent, file) {
  const [app, ...args] = loginCommand(agent, file)
  const options = { env: childEnv(), cwd: homedir(), shell: false }
  if (process.platform === 'darwin') {
    await promisify(execFile)(app, args, { ...options, timeout: 45000 })
    return
  }
  await new Promise((resolve, reject) => {
    const child = spawn(app, args, { ...options, stdio: 'ignore', detached: true })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}
