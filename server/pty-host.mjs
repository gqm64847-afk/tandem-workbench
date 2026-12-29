// Each native console owns its ConPTY worker. A native module error or a
// late Windows pipe callback cannot bring down the history/attachment server.
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
let pty,
  ending = false
const notify = (packet, after) => {
  if (!process.connected) return process.exit(0)
  process.send(packet, (err) => {
    if (err) finish(-1)
    else after?.()
  })
}
function finish(code) {
  if (ending) return
  ending = true
  setTimeout(() => process.exit(0), 450).unref()
  notify({ event: 'exit', code }, () => process.exit(0))
}
function close() {
  if (ending) return
  try {
    pty?.kill()
  } catch {}
  setTimeout(() => finish(-1), 800).unref()
}
process.once('disconnect', () => {
  close()
  setTimeout(() => process.exit(0), 950).unref()
})
process.on('message', (packet) => {
  if (ending) return
  try {
    if (packet.action === 'start' && !pty) {
      const { file, args, cwd, cols, rows } = packet
      const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'Tandem' }
      for (const k of Object.keys(env)) if (/^(TANDEM_|NODE_CHANNEL_|NODE_UNIQUE_ID$)/i.test(k)) delete env[k]
      delete env.ELECTRON_RUN_AS_NODE
      delete env.GEMINI_CLI_SESSION_ID
      delete env.OPENCODE_SESSION_ID
      delete env.KIMI_SESSION_ID
      pty = require('node-pty').spawn(file, args, {
        name: 'xterm-256color',
        cwd,
        env,
        cols,
        rows,
        encoding: 'utf8',
        useConpty: true,
      })
      pty.onData((data) => {
        if (!ending) notify({ event: 'data', data })
      })
      pty.onExit(({ exitCode }) => finish(exitCode))
      notify({ event: 'ready' })
    } else if (packet.action === 'resize') pty?.resize(packet.cols, packet.rows)
    else if (packet.action === 'write') pty?.write(packet.data)
    else if (packet.action === 'close') close()
  } catch {
    close()
    finish(-1)
  }
})
