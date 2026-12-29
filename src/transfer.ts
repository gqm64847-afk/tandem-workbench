import { accessToken } from './browser.ts'

export type UploadProgress = {
  count: number
  total: number
  written: number
  size: number
  name: string
  paused: boolean
  checking: boolean
  toggle: () => void
}
type Scope = { id: string; projectId: string; chatId: string | null; agent: string }
type Offset = { busy: false; count: number; offset: number; written: number }
type Checkpoint = Offset | { busy: true }
type Delivery = { count: number; written: number; error?: string }

const mismatch = '附件传输进度不一致，未发送。请核对文件后重试。'
const offline = '本机连接中断，未发送。重新连接后可用原附件再试。'
const stride = 4 * 1024 * 1024

export function validateOffset(
  status: Offset,
  index: number,
  offset: number,
  length: number,
  size: number,
  written: number,
) {
  const received = status.written - written
  if (!Number.isSafeInteger(status.written) || received < 0 || received > length) throw Error(mismatch)
  if (status.count === index + 1 && status.offset === 0 && received + offset === size) return true
  // For an empty file only the file count distinguishes success from a
  // request that never arrived. A partial prefix may be any byte length.
  if (status.count === index && status.offset === offset + received && (status.offset < size || !size))
    return false
  throw Error(mismatch)
}

function delay(ms: number, signal: AbortSignal) {
  signal.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel)
      resolve()
    }, ms)
    const cancel = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    signal.addEventListener('abort', cancel, { once: true })
  })
}

async function uploadRequest(path: string, body: BodyInit, signal: AbortSignal, check = false) {
  const response = await fetch('/api/uploads/' + path, {
    method: 'POST',
    mode: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    headers: {
      'X-Tandem': accessToken,
      'Content-Type': check ? 'application/json' : 'application/octet-stream',
    },
    body,
    signal: AbortSignal.any([signal, AbortSignal.timeout(check ? 4000 : 120000)]),
  }).catch(() => null)
  signal.throwIfAborted()
  if (!response || response.status === 408) return null
  const result = await response.json().catch(() => null)
  signal.throwIfAborted()
  if (!response.ok) throw Error(result?.error || '附件传输失败，请检查文件后重试。')
  return result
}

async function checkpoint(scope: Scope, signal: AbortSignal): Promise<Offset> {
  const query = JSON.stringify(scope)
  for (const wait of [0, 250, 500, 1000, 2000, 4000, 8000]) {
    if (wait) await delay(wait, signal)
    const data: Checkpoint | null = await uploadRequest('status', query, signal, true)
    if (data && !data.busy) return data
  }
  throw Error(offline)
}

export async function streamBatch(
  scope: Scope,
  files: File[],
  signal: AbortSignal,
  progress: (p: UploadProgress) => void,
) {
  const size = files.reduce((s, f) => s + f.size, 0)
  let written = 0
  let paused = false
  let checking = false
  let notify: () => void
  let wake: (() => void) | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  function toggle() {
    paused = !paused
    notify()
    if (!paused) wake?.()
  }
  async function ready() {
    signal.throwIfAborted()
    while (paused) {
      await new Promise<void>((resolve, reject) => {
        const resume = () => {
          clearTimeout(timeout)
          signal.removeEventListener('abort', resume)
          wake = undefined
          resolve()
        }
        wake = resume
        signal.addEventListener('abort', resume, { once: true })
        // The server discards untouched batches after 20 minutes.
        timeout = setTimeout(() => {
          signal.removeEventListener('abort', resume)
          wake = undefined
          reject(Error('暂停已达 20 分钟，传输已取消。草稿和附件已保留。'))
        }, 20 * 60_000)
      })
      signal.throwIfAborted()
    }
  }
  for (const [index, file] of files.entries()) {
    let offset = 0
    let stalled = 0
    notify = () =>
      progress({
        count: index,
        total: files.length,
        written,
        size,
        name: file.name,
        paused,
        checking,
        toggle,
      })
    for (;;) {
      notify()
      await ready()
      const query = new URLSearchParams({
        id: scope.id,
        index: String(index),
        offset: String(offset),
        size: String(file.size),
        name: file.name,
      })
      const blob = file.slice(offset, offset + stride, 'application/octet-stream')
      const result: Delivery | null = await uploadRequest('chunk?' + query, blob, signal)
      let done
      if (result) {
        done = offset + blob.size === file.size
        if (result.written !== written + blob.size || result.count !== index + Number(done))
          throw Error(mismatch)
        offset += blob.size
        written = result.written
        stalled = 0
      } else {
        checking = true
        notify()
        const status = await checkpoint(scope, signal)
        checking = false
        done = validateOffset(status, index, offset, blob.size, file.size, written)
        stalled = written === status.written && !done ? stalled + 1 : 0
        if (stalled > 2) throw Error(offline)
        offset = status.offset
        written = status.written
      }
      if (done) break
    }
  }
  notify!()
  await ready()
}
