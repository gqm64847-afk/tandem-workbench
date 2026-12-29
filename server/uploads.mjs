import { randomUUID } from 'node:crypto'
import { extname, parse } from 'node:path'
import { tmpdir } from 'node:os'
import { statfs, lstat } from 'node:fs/promises'
import { images, matchesImage, plain, safeName, temporaryFiles } from './attachments.mjs'
import { check, RequestError } from './request.mjs'

// A client can only append bytes, in order, to an opaque, single-use batch.
// Disk paths are allocated by the workbench, never supplied by the web view.
async function volume(folder) {
  try {
    const { bavail, bsize } = await statfs(folder)
    return {
      drive: parse(folder).root,
      free: Number.isFinite(bavail * bsize) && bavail >= 0 ? bavail * bsize : null,
    }
  } catch {
    return { drive: parse(folder).root, free: null }
  }
}
export function createUploads(validate, uploadRoot) {
  // Pin the optional launcher-created folder. A replacement (including a
  // junction with the same name) must never receive the next attachment.
  const initial = uploadRoot && lstat(uploadRoot).catch(() => null)
  async function appRoot() {
    if (!uploadRoot) return
    const original = await initial
    const directory = await lstat(uploadRoot).catch(() => null)
    if (
      original?.isDirectory() &&
      directory?.isDirectory() &&
      !directory.isSymbolicLink() &&
      directory.dev === original.dev &&
      directory.ino === original.ino &&
      directory.birthtimeMs === original.birthtimeMs
    )
      return uploadRoot
  }
  async function storage() {
    const app = await appRoot()
    return { system: await volume(tmpdir()), app: app ? await volume(app) : null }
  }
  const tickets = new Map()
  const number = (v) => Number.isSafeInteger(v) && v >= 0
  const ttl = 20 * 60 * 1000
  function expire(job) {
    clearTimeout(job.timer)
    job.timer = setTimeout(() => void discard(job), ttl)
    job.timer.unref()
  }
  async function discard(job) {
    if (!job || job.claimed) return
    job.cancelled = true
    tickets.delete(job.id)
    clearTimeout(job.timer)
    if (job.busy) return
    await job.current?.handle.close().catch(() => {})
    job.current = null
    await job.temporary.cleanup()
  }
  async function begin({ agent, projectId, chatId, count, total, storage }) {
    validate({ agent, projectId, chatId })
    check(number(count) && count > 0 && number(total), '附件批次信息无效。')
    check(storage === undefined || storage === 'system' || storage === 'app', '附件存储位置无效。')
    const root = storage === 'app' ? await appRoot() : tmpdir()
    check(root, '应用目录不可用，请在设置的「数据与隐私」中切换附件临时位置。', 409)
    if (storage) {
      const { free, drive } = await volume(root)
      check(
        free === null || total <= free,
        drive + ' 可用空间不足，附件未发送。可在设置的「数据与隐私」中切换临时位置。',
        507,
      )
    }
    let temporary
    try {
      temporary = await temporaryFiles(root)
    } catch {
      throw new RequestError('无法创建附件临时目录。')
    }
    const id = randomUUID()
    const job = {
      id,
      agent,
      projectId,
      chatId,
      count,
      total,
      temporary,
      files: [],
      written: 0,
      current: null,
      nativeBytes: 0,
      commandLength: 0,
      textBytes: 0,
    }
    tickets.set(id, job)
    expire(job)
    return { id }
  }
  async function complete(job) {
    const f = job.current
    const bytes = Buffer.alloc(Math.min(32, f.size))
    await f.handle.read(bytes, 0, bytes.length, 0)
    const image = images.get(f.originalExt)
    const isImage = image && matchesImage(bytes, image)
    // Preserve image MIME validation for the native image protocols.
    if (image && f.size) check(isImage, '图片内容与文件格式不一致。')
    if (isImage) {
      f.image = image
      if (job.agent === 'codex' && job.commandLength + f.path.length + 16 < 26000 && !f.path.includes(',')) {
        f.native = true
        job.commandLength += f.path.length + 16
      }
      // Very large batches use local references instead of exceeding CLI
      // argument lengths or materializing an unbounded frame for Claude.
      if (job.agent === 'claude' && job.nativeBytes + f.size <= 4 * 1024 * 1024) {
        f.native = true
        f.bytes = Buffer.alloc(f.size)
        await f.handle.read(f.bytes, 0, f.size, 0)
        job.nativeBytes += f.size
      }
    } else if (plain.has(f.originalExt) && f.size + job.textBytes <= 96 * 1024) {
      const data = Buffer.alloc(f.size)
      await f.handle.read(data, 0, data.length, 0)
      try {
        const text = new TextDecoder('utf8', { fatal: true }).decode(data)
        if (!/[\x00-\x08\x0b\x0e-\x1f\x7f]|data:[^\s,]{0,200};base64,/i.test(text)) {
          f.text = text
          job.textBytes += f.size
        }
      } catch {}
    }
    await f.handle.close()
    delete f.handle
    job.files.push(f)
    job.current = null
  }
  async function chunk(req, query) {
    const job = tickets.get(query.get('id'))
    check(job && !job.cancelled && !job.busy, '附件批次已失效或正在使用。', 409)
    job.busy = true
    clearTimeout(job.timer)
    let reading = false
    try {
      const index = Number(query.get('index'))
      const offset = Number(query.get('offset'))
      const name = query.get('name')
      const size = Number(query.get('size'))
      const length = Number(req.headers['content-length'])
      check(
        ['index', 'offset', 'name', 'size'].every((k) => query.has(k)) &&
          req.headers['content-type'] === 'application/octet-stream' &&
          index === job.files.length &&
          index < job.count &&
          number(size) &&
          number(offset) &&
          number(length) &&
          (length || !size) &&
          length + offset <= size &&
          job.written + length <= job.total &&
          safeName(name),
        '附件名称、大小或顺序无效。',
      )
      if (!job.current) {
        check(offset === 0 && job.written + size <= job.total, '附件起始位置无效。')
        const originalExt = extname(name).slice(1).toLowerCase()
        const ext = images.has(originalExt)
          ? originalExt
          : plain.has(originalExt)
            ? 'txt'
            : originalExt === 'pdf'
              ? 'pdf'
              : 'bin'
        const file = await job.temporary.create(ext)
        job.current = { ...file, originalExt, ext, name, size, offset: 0 }
      }
      const f = job.current
      check(f.offset === offset && f.name === name && f.size === size, '附件块顺序错误。', 409)
      reading = true
      for await (const data of req) {
        check(!job.cancelled && f.offset + data.length <= size, '已取消附件传输。', 409)
        reading = false
        await f.handle.writeFile(data)
        reading = true
        f.offset += data.length
        job.written += data.length
      }
      reading = false
      check(f.offset === offset + length && !job.cancelled, '未收到完整附件，请重新添加。')
      if (f.offset === size) await complete(job)
      return { written: job.written, count: job.files.length }
    } catch (e) {
      // Only a disconnected request stream may leave a resumable prefix.
      // Validation errors and failed writes always discard the entire batch.
      if (
        reading &&
        !job.cancelled &&
        job.current &&
        job.current.offset < job.current.size &&
        req.aborted &&
        ['ECONNRESET', 'ERR_STREAM_PREMATURE_CLOSE'].includes(e?.code)
      )
        throw new RequestError('附件传输中断，可核对进度后继续。', 408)
      job.cancelled = true
      if (e instanceof RequestError) throw e
      throw new RequestError(
        e?.code === 'ENOSPC' ? '磁盘空间不足，未发送附件。' : '附件写入失败，请检查文件和临时目录。',
      )
    } finally {
      job.busy = false
      if (job.cancelled) await discard(job)
      else expire(job)
    }
  }
  async function claim(id, { agent, projectId, chatId }) {
    const job = tickets.get(id)
    check(
      job &&
        !job.busy &&
        !job.current &&
        !job.cancelled &&
        job.files.length === job.count &&
        job.written === job.total,
      '附件不完整或已失效，请重新发送。',
      409,
    )
    check(
      job.agent === agent && job.projectId === projectId && job.chatId === chatId,
      '附件属于其他会话。',
      409,
    )
    tickets.delete(id)
    clearTimeout(job.timer)
    job.claimed = true
    try {
      for (const f of job.files) check(await job.temporary.verify(f), '临时附件已变更，请重新添加。')
      return job
    } catch (e) {
      await job.temporary.cleanup()
      throw e
    }
  }
  return {
    begin,
    storage,
    status({ id, projectId, agent, chatId }) {
      const job = tickets.get(id)
      check(
        job && !job.cancelled && job.agent === agent && job.projectId === projectId && job.chatId === chatId,
        '无法继续这个附件批次，请重新发送。',
        409,
      )
      if (job.busy) return { busy: true }
      return { busy: false, written: job.written, count: job.files.length, offset: job.current?.offset ?? 0 }
    },
    chunk,
    claim,
    async cancel({ id }) {
      await discard(tickets.get(id))
      return { ok: true }
    },
    async shutdown() {
      await Promise.all([...tickets.values()].map(discard))
    },
  }
}
