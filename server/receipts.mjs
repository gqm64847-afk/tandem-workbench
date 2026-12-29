import { createHash } from 'node:crypto'
import { check, RequestError } from './request.mjs'

const valid = (key) => typeof key === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(key)
const digest = (data) => createHash('sha256').update(data).digest('base64url')

// A receipt means the local dispatcher accepted a request. It does not
// claim that the model replied or that a file change succeeded. No prompts,
// access grants, file bytes or original errors belong in the receipt table.
export function createReceipts(send, { now = Date.now, ttl = 30 * 60_000, capacity = 2048 } = {}) {
  const entries = new Map()
  function find(key, owner) {
    check(valid(key), '无效的发送编号。')
    const id = digest(owner + '/' + key)
    const entry = entries.get(id)
    if (entry && now() >= entry.expires) entries.delete(id)
    return { id, entry: entries.get(id) }
  }
  function read(key, owner) {
    const { entry } = find(key, owner)
    if (!entry) return { status: 'unknown' }
    if (entry.running) return { status: 'pending' }
    if (!entry.receipt) return { status: 'rejected' }
    return { status: 'accepted', ...entry.receipt }
  }
  async function submit(input, owner) {
    const { requestId, ...payload } = input
    if (requestId === undefined) return send(payload)
    const { id, entry } = find(requestId, owner)
    const fingerprint = digest(JSON.stringify(payload))
    if (entry) {
      check(entry.fingerprint === fingerprint, '发送编号已用于其他内容。', 409)
      if (entry.running) return entry.running
      if (entry.receipt) return entry.receipt
      throw new RequestError('本轮请求未被接受，请确认状态。', 409)
    }
    if (entries.size >= capacity) {
      for (const [old, record] of entries) {
        if (record.running) continue
        entries.delete(old)
        break
      }
      check(entries.size < capacity, '正在处理的请求过多，请稍后再试。', 429)
    }
    const record = { fingerprint, expires: Infinity }
    entries.set(id, record)
    try {
      record.running = Promise.resolve()
        .then(() => send(payload))
        .then(({ id: chat, turnId }) => ({ id: chat, ...(turnId && { turnId }) }))
      record.receipt = await record.running
      return record.receipt
    } finally {
      delete record.running
      record.expires = now() + ttl
    }
  }
  return { read, submit }
}
