import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { RequestError } from './request.mjs'

// The Windows account protects the local master key. Secrets never appear on
// a command line, in a renderer preference, or in the public provider catalog.
function dpapi(action, bytes) {
  if (process.platform !== 'win32') return Promise.resolve(bytes)
  return new Promise((resolve, reject) => {
    const exe = join(
      process.env.SystemRoot || 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    )
    const helper = fileURLToPath(new URL('./protect.ps1', import.meta.url))
    const child = spawn(exe, ['-NoProfile', '-NonInteractive', '-File', helper, action], {
      windowsHide: true,
      shell: false,
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: 12000,
    })
    const parts = []
    child.stdout.on('data', (x) => parts.push(x))
    child.stdin.on('error', reject)
    child.on('error', reject)
    child.once('close', (code) => (code === 0 ? resolve(Buffer.concat(parts)) : reject(Error('DPAPI'))))
    child.stdin.end(bytes)
  })
}

export function createVault(directory) {
  const file = join(directory, 'workspace.sqlite')
  let opening, db, key
  async function open() {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const { DatabaseSync } = await import('node:sqlite')
    const store = new DatabaseSync(file)
    try {
      store.exec(
        'PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS objects (id TEXT PRIMARY KEY,payload BLOB NOT NULL)',
      )
      const get = store.prepare('SELECT payload FROM objects WHERE id=?')
      const previous = get.get('master')
      let secret
      if (previous) secret = await dpapi('unprotect', Buffer.from(previous.payload))
      else {
        if (store.prepare('SELECT 1 FROM objects LIMIT 1').get()) throw Error()
        secret = randomBytes(32)
        const wrapped = await dpapi('protect', secret)
        const { changes } = store.prepare('INSERT OR IGNORE INTO objects VALUES (?,?)').run('master', wrapped)
        if (!changes) secret = await dpapi('unprotect', Buffer.from(get.get('master').payload))
      }
      if (secret.length !== 32) throw Error()
      key = secret
      db = store
    } catch (e) {
      store.close()
      throw e
    }
  }
  async function ready() {
    if (db) return
    opening ??= open().finally(() => {
      opening = null
    })
    try {
      await opening
    } catch {
      throw new RequestError('无法打开服务商加密存档。请检查 Windows 账户和本机存储权限。', 503)
    }
  }
  function decode(id, payload) {
    try {
      const data = Buffer.from(payload)
      const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12))
      decipher.setAAD(Buffer.from(id))
      decipher.setAuthTag(data.subarray(12, 28))
      return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString())
    } catch {
      throw new RequestError('本机加密记录无法读取，已保留原数据。', 503)
    }
  }
  function encode(id, value) {
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, nonce)
    cipher.setAAD(Buffer.from(id))
    const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()])
    return Buffer.concat([nonce, cipher.getAuthTag(), data])
  }
  return {
    ready,
    // SQLite increments this per connection when a different process
    // commits. A poll with unchanged data never needs to decrypt records.
    dataVersion() {
      return db?.prepare('PRAGMA data_version').get().data_version
    },
    async exists() {
      try {
        return (await stat(file)).isFile()
      } catch (e) {
        if (e.code === 'ENOENT') return false
        throw e
      }
    },
    list(prefix) {
      return db
        .prepare('SELECT id,payload FROM objects WHERE id GLOB ?')
        .all(prefix + '*')
        .map((r) => decode(r.id, r.payload))
    },
    get(id) {
      const item = db.prepare('SELECT payload FROM objects WHERE id=?').get(id)
      return item ? decode(id, item.payload) : undefined
    },
    save(values) {
      db.exec('BEGIN IMMEDIATE')
      try {
        if (typeof values === 'function') values = values()
        const put = db.prepare('INSERT OR REPLACE INTO objects VALUES (?,?)')
        for (const [id, data] of Object.entries(values)) {
          if (id === 'master') throw Error()
          if (data === null) db.prepare('DELETE FROM objects WHERE id=?').run(id)
          else put.run(id, encode(id, data))
        }
        db.exec('COMMIT')
      } catch (error) {
        try {
          db.exec('ROLLBACK')
        } catch {}
        if (error instanceof RequestError) throw error
        throw new RequestError('无法写入加密存档，请检查磁盘空间。', 503)
      }
    },
    close() {
      db?.close()
      key?.fill(0)
      key = undefined
      db = undefined
    },
  }
}
