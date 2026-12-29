import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdir, readFile, writeFile, stat, lstat } from 'node:fs/promises'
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

// The portable desktop process can use the operating system credential store.
// Without one, keep the per-vault key out of SQLite in an owner-only file.
const keyFileMarker = Buffer.from('Tandem/private-file/v1')
const wrappedMarker = Buffer.from('Tandem/os-store/v1:')
let keyring
export function configureKeyring(handler) {
  keyring = handler
}
async function protectKey(action, bytes, directory) {
  if (process.platform === 'win32') return dpapi(action, bytes)
  const file = join(directory, 'vault.key')
  if (action === 'unprotect') {
    if (bytes.length === 32) return bytes // pre-existing Unix development builds
    if (bytes.subarray(0, wrappedMarker.length).equals(wrappedMarker)) {
      if (!keyring) throw new Error('System keyring required')
      return keyring(action, bytes.subarray(wrappedMarker.length))
    }
    if (!bytes.equals(keyFileMarker)) throw new Error('Invalid key format')
  } else {
    if (keyring) return Buffer.concat([wrappedMarker, await keyring(action, bytes)])
    try {
      await writeFile(file, bytes, { flag: 'wx', mode: 0o600 })
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
    }
  }
  const meta = await lstat(file)
  if (!meta.isFile() || (meta.mode & 0o077) !== 0 || meta.uid !== process.getuid() || meta.size !== 32)
    throw new Error('Invalid private key file')
  if (action === 'protect') return keyFileMarker
  return readFile(file)
}

export function createVault(directory) {
  const file = join(directory, 'workspace.sqlite')
  let opening, db, key
  async function open() {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    if (process.platform !== 'win32') {
      const dir = await lstat(directory)
      if (!dir.isDirectory() || dir.uid !== process.getuid() || (dir.mode & 0o022) !== 0)
        throw new Error('Invalid storage directory')
    }
    const { DatabaseSync } = await import('node:sqlite')
    const store = new DatabaseSync(file)
    try {
      store.exec(
        'PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS objects (id TEXT PRIMARY KEY,payload BLOB NOT NULL)',
      )
      const get = store.prepare('SELECT payload FROM objects WHERE id=?')
      const previous = get.get('master')
      let secret
      if (previous) secret = await protectKey('unprotect', Buffer.from(previous.payload), directory)
      else {
        if (store.prepare('SELECT 1 FROM objects LIMIT 1').get()) throw Error()
        secret = randomBytes(32)
        const wrapped = await protectKey('protect', secret, directory)
        const { changes } = store.prepare('INSERT OR IGNORE INTO objects VALUES (?,?)').run('master', wrapped)
        if (!changes || wrapped.equals(keyFileMarker))
          secret = await protectKey('unprotect', Buffer.from(get.get('master').payload), directory)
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
      throw new RequestError('无法打开服务商加密存档。请检查系统账户、密钥存储和本机目录权限。', 503)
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
