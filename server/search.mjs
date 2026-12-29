import { setImmediate as yieldIO } from 'node:timers/promises'

const parallel = 2

function excerpt(text, start, length) {
  let left = Math.max(0, start - 46)
  let right = Math.min(text.length, start + length + 90)
  // Avoid cutting emoji in half at either edge of the snippet.
  if (left && /[\uDC00-\uDFFF]/.test(text[left])) left--
  if (right < text.length && /[\uD800-\uDBFF]/.test(text[right - 1])) right++
  return (left ? '…' : '') + text.slice(left, right) + (right < text.length ? '…' : '')
}

function bestHit(id, messages, pattern) {
  let best
  let score = -1
  // Ties favor the newest turn. Exact text outranks a prefix or an interior
  // occurrence. Prefer a prompt over a reply for the same kind of match.
  for (let i = messages.length - 1; i >= 0; i--) {
    const { id: messageId, role, text } = messages[i]
    const match = pattern.exec(text)
    if (!match) continue
    const length = match[0].length
    const rank = (length === text.length ? 4 : match.index === 0 ? 2 : 0) + Number(role === 'user')
    if (rank <= score) continue
    score = rank
    best = { id, messageId, excerpt: excerpt(text, match.index, length) }
    if (score === 5) break
  }
  // Release the backing text even if the match came from a history too
  // large to cache and the rest of this batch is still reading.
  return best && structuredClone(best)
}

// Per-workbench LRU. Retain only visible text and message IDs in memory.
// The readers' smaller full-history caches also contain activity, images and
// other UI metadata, none of which is needed for repeated searches.
export function createHistorySearch({ history, version, maxChars = 16 * 1024 * 1024, maxChats = 8192 }) {
  const cache = new Map()
  const loading = new Map()
  const waiters = new Set()
  let chars = 0
  let running = 0
  let closed = false

  function forget(id) {
    const old = cache.get(id)
    if (!old) return
    chars -= old.size
    cache.delete(id)
  }
  async function read(id, key, bulk) {
    const messages = []
    let size = 0
    for (const message of await history(id)) {
      const { role, text, id: messageId } = message
      if (role !== 'user' && role !== 'assistant') continue
      if (typeof text !== 'string' || !text || typeof messageId !== 'string' || !messageId) continue
      messages.push({ id: messageId, role, text })
      size += 80 + text.length + messageId.length
    }
    if (!closed && maxChats > 0 && key === version(id) && size <= maxChars) {
      forget(id)
      // A full sequential scan of an oversized archive would evict the
      // next page immediately before reading it, on every single keystroke.
      // Freeze body admission at capacity for batches. Individual lookups
      // retain LRU semantics and prune() releases stale revisions.
      if (bulk && (cache.size >= maxChats || chars + size > maxChars)) return messages
      while (cache.size >= maxChats || chars + size > maxChars) forget(cache.keys().next().value)
      // A short slice from a JSONL record can retain a large backing string.
      cache.set(id, { key, size, messages: structuredClone(messages) })
      chars += size
    }
    return messages
  }
  function load(id, key, bulk) {
    const saved = cache.get(id)
    if (saved?.key === key) {
      cache.delete(id)
      cache.set(id, saved)
      return saved.messages
    }
    forget(id)
    const old = loading.get(id)
    if (old?.key === key) return old.promise
    const promise = read(id, key, bulk).finally(() => {
      if (loading.get(id)?.promise === promise) loading.delete(id)
    })
    loading.set(id, { key, promise })
    return promise
  }

  function acquire(signal) {
    if (running < parallel) {
      running++
      return
    }
    return new Promise((resolve, reject) => {
      function cancel() {
        waiters.delete(ready)
        reject(signal.reason)
      }
      function ready() {
        waiters.delete(ready)
        signal?.removeEventListener('abort', cancel)
        resolve()
      }
      waiters.add(ready)
      signal?.addEventListener('abort', cancel, { once: true })
    })
  }
  function release() {
    if (waiters.size) waiters.values().next().value()
    else running--
  }

  async function run(query, ids, signal) {
    const pattern = new RegExp(RegExp.escape(query), 'iu')
    const results = new Array(ids.length)
    let cursor = 0
    const check = () => {
      signal?.throwIfAborted()
      if (closed) throw new DOMException('工作台已关闭。', 'AbortError')
    }
    async function worker() {
      while (cursor < ids.length) {
        check()
        const position = cursor++
        const id = ids[position]
        // The limit is shared by all requests. Already running reads can be
        // shared with a replacement query or an open conversation.
        await acquire(signal)
        try {
          check()
          const key = version(id)
          if (key !== undefined) {
            try {
              const messages = await load(id, key, ids.length > 1)
              if (!signal?.aborted && !closed)
                results[position] = { key, hit: bestHit(id, messages, pattern) }
            } catch {
              // A missing file or an unavailable provider only skips this ID.
            }
          }
        } finally {
          release()
        }
        await yieldIO()
      }
    }
    check()
    await Promise.all([worker(), worker()])
    check()
    const hits = []
    let skipped = 0
    for (let i = 0; i < ids.length; i++) {
      const result = results[i]
      if (!result || result.key !== version(ids[i])) skipped++
      else if (result.hit) hits.push(result.hit)
    }
    return { hits, skipped }
  }

  return {
    run,
    prune() {
      for (const [id, entry] of cache) if (entry.key !== version(id)) forget(id)
    },
    close() {
      closed = true
      cache.clear()
      chars = 0
    },
  }
}
