// These bookmarks contain a position in a rendered message. Never retain a
// DOM node, selection text or the contents of the line itself.
export const readingKey = 'tandem.reading.v1'
export const resumeKey = 'tandem.resumeReading'
export const readingLimit = 48
const coord = (n) => Number.isFinite(n) && Math.abs(n) <= 100000000
const index = (n) => coord(n) && Number.isInteger(n) && n >= 0
const fields = (o, allowed) =>
  !!o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).every((k) => allowed.includes(k))

export function isBookmark(value) {
  if (value === 0) return true
  if (!fields(value, ['messageId', 'index', 'y', 'line', 'scrollTop'])) return false
  const { messageId, y, line, scrollTop } = value
  return (
    typeof messageId === 'string' &&
    messageId.length > 0 &&
    messageId.length <= 1024 &&
    !/[\x00-\x1f]/.test(messageId) &&
    index(value.index) &&
    coord(y) &&
    coord(scrollTop) &&
    (line === undefined ||
      (fields(line, ['path', 'offset', 'y']) &&
        Array.isArray(line.path) &&
        line.path.length <= 64 &&
        line.path.every(index) &&
        index(line.offset) &&
        coord(line.y)))
  )
}

export function bookmarks(json) {
  if (!json) return {}
  try {
    const values = JSON.parse(json)
    if (values && typeof values === 'object' && !Array.isArray(values)) return values
  } catch {}
  return {}
}

export function mergeBookmarks(json, delta) {
  const entries = new Map(Object.entries(bookmarks(json)))
  for (const [key, value] of Object.entries(delta)) {
    entries.delete(key)
    if (value !== null) entries.set(key, value)
  }
  return JSON.stringify(Object.fromEntries([...entries].slice(-readingLimit)))
}
