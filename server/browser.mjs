import { randomBytes } from 'node:crypto'
import { createInterface } from 'node:readline'
import { check, RequestError } from './request.mjs'
import { createWebState } from './web-state.mjs'

// The web host issues short-lived, single-use invitations over its private
// stdout pipe. The fragment never goes into HTTP request URLs or API logs.
const random = () => randomBytes(32).toString('base64url')
export function createBrowserAccess(now = Date.now) {
  const tickets = new Map()
  const grants = new Map()
  const tokens = new Map()
  const epoch = random()
  function clearExpired() {
    const time = now()
    for (const [code, expires] of tickets) if (expires <= time) tickets.delete(code)
  }
  return {
    epoch,
    ticket() {
      clearExpired()
      if (tickets.size >= 16) tickets.delete(tickets.keys().next().value)
      const code = random()
      tickets.set(code, now() + 90000)
      return code
    },
    connect({ ticket, grant }) {
      clearExpired()
      const authorized = grants.has(grant)
      const invited = tickets.delete(ticket)
      check(authorized || invited, '请从本机的 Tandem 网页版重新打开。', 403)
      if (!authorized) {
        grant = random()
        const token = random()
        tokens.set(token, grant)
        grants.set(grant, token)
      }
      return { grant, token: grants.get(grant) }
    },
    accepts(token) {
      return tokens.has(token)
    },
    lock(token) {
      grants.delete(tokens.get(token))
      tokens.delete(token)
    },
    close() {
      tickets.clear()
      grants.clear()
      tokens.clear()
    },
  }
}

export function createBrowserHost({ directory, native }) {
  const access = createBrowserAccess()
  const state = createWebState(directory)
  let folder, lines
  function pickFolder() {
    check(native, '请使用 Windows 网页版启动器，或直接填写项目路径。')
    check(!folder, '请先完成上一次文件夹选择。', 409)
    const id = random()
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        folder = null
        reject(new RequestError('选择已超时，请重新打开。', 408))
      }, 5 * 60000)
      folder = {
        id,
        finish(value) {
          clearTimeout(timeout)
          folder = null
          if (value === '-') reject(new RequestError('无法打开 Windows 文件夹选择器。'))
          else resolve({ directory: Buffer.from(value, 'base64').toString('utf8') })
        },
      }
      console.log('Folder ' + id)
    })
  }

  function listen(port, workbench, shutdown) {
    const prefix = 'http://127.0.0.1:' + port + '/#open='
    const invite = (command = 'Tandem') => console.log(command + ' ' + prefix + access.ticket())
    invite()
    function stop() {
      console.log('Closing')
      shutdown()
    }
    // Only the parent process or an interactive CLI can issue a new invite.
    if (!native && !process.stdin.isTTY) return
    lines = createInterface({ input: process.stdin, terminal: false })
    lines.on('line', (line) => {
      if (line === 'open' || (!line && !native)) invite()
      if (!native) return
      if (line === 'copy') invite('Copy')
      if (line === 'exit') {
        if (workbench.busy()) console.log('Busy')
        else stop()
      }
      if (line === 'force') stop()
      if (folder && line.startsWith('folder ' + folder.id + ' ')) {
        folder.finish(line.slice(8 + folder.id.length))
      }
    })
  }
  return {
    access,
    state,
    native,
    pickFolder,
    listen,
    close() {
      folder?.finish('')
      lines?.close()
      access.close()
      state.close()
    },
  }
}
