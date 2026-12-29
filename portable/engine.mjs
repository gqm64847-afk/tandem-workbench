// Isolated from both the web renderer and the desktop main loop.
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { configureKeyring, createVault } from '../server/vault.mjs'

if (!process.send || !process.env.TANDEM_DATA_HOME) throw Error('Start using the Tandem launcher')
if (process.platform !== 'win32') process.umask(0o077)
const desktop = createVault(join(process.env.TANDEM_DATA_HOME, 'desktop-v1'))
const protectedStore = process.env.TANDEM_KEYRING === '1'
delete process.env.TANDEM_KEYRING
const requests = new Map()
if (protectedStore)
  configureKeyring(
    (action, bytes) =>
      new Promise((resolve, reject) => {
        const id = randomUUID()
        const timer = setTimeout(() => {
          requests.delete(id)
          reject(Error('Keyring timeout'))
        }, 30000)
        requests.set(id, (result) => {
          clearTimeout(timer)
          if (result) resolve(Buffer.from(result, 'base64'))
          else reject(Error('Keyring unavailable'))
        })
        process.send({ type: 'keyring', id, action, payload: bytes.toString('base64') })
      }),
  )

let saves = Promise.resolve()
const field = 'desktop:workspace:v1'
async function state({ id, action, payload }) {
  try {
    await desktop.ready()
    let value = ''
    if (action === 'read') value = desktop.get(field) ?? ''
    else if (
      action === 'save' &&
      typeof payload === 'string' &&
      Buffer.byteLength(payload) <= 4 * 1024 * 1024 &&
      JSON.parse(payload)?.version === 1
    )
      desktop.save({ [field]: payload })
    else throw Error('Invalid request')
    process.send({ type: 'reply', id, ok: true, value })
  } catch {
    process.send({
      type: 'reply',
      id,
      ok: false,
      value: '无法读写工作台存档。请检查系统密钥存储和目录权限。',
    })
  }
}
process.on('message', (packet) => {
  if (packet?.type === 'keyring-result') {
    requests.get(packet.id)?.(packet.result)
    requests.delete(packet.id)
  }
  if (packet?.type === 'storage') saves = saves.then(() => state(packet))
})
process.on('disconnect', () => desktop.close())
// Smoke tests run in a new profile. Exercise the actual terminal add-on
// before marking the desktop ready, without invoking any installed agent.
if (process.env.TANDEM_SMOKE_PTY === '1') {
  delete process.env.TANDEM_SMOKE_PTY
  const { createRequire } = await import('node:module')
  const pty = createRequire(import.meta.url)('node-pty')
  await new Promise((resolve, reject) => {
    const child = pty.spawn('/bin/sh', ['-c', 'printf tandem-pty-ok'], {
      cwd: process.env.HOME,
      env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME },
      cols: 72,
      rows: 22,
    })
    let text = ''
    const timer = setTimeout(() => {
      child.kill()
      reject(Error('Terminal timeout'))
    }, 8000)
    child.onData((data) => {
      text += data
    })
    child.onExit(({ exitCode }) => {
      clearTimeout(timer)
      if (exitCode === 0 && text.includes('tandem-pty-ok')) resolve()
      else reject(Error('Terminal did not return the test string'))
    })
  })
}
await import('../server/start.mjs')
