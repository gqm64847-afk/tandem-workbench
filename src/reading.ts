import { webEdition } from './browser'
import { isDesktop } from './desktop'
import { preferences } from './persistence'
import {
  bookmarks,
  isBookmark,
  mergeBookmarks,
  readingKey,
  resumeKey,
  type Bookmark,
} from '../server/reading.mjs'

const persistent = isDesktop || webEdition
const queued = new Map<string, Bookmark | null>()
let timer: number | undefined
export function remembersReading() {
  return persistent && preferences.getItem(resumeKey) === 'yes'
}
export function changeReading(enabled: boolean) {
  if (!persistent) return
  preferences.setItem(resumeKey, enabled ? 'yes' : 'no')
  if (!enabled) {
    queued.clear()
    preferences.setItem(readingKey, '{}')
  }
}

export function getReading(key: string) {
  if (!remembersReading()) return
  const saved = queued.has(key) ? queued.get(key) : bookmarks(preferences.getItem(readingKey))[key]
  if (isBookmark(saved)) return saved
}

function flushReading() {
  window.clearTimeout(timer)
  if (!queued.size) return
  const old = preferences.getItem(readingKey)
  const next = mergeBookmarks(old, Object.fromEntries(queued))
  queued.clear()
  if (next !== (old || '{}')) preferences.setItem(readingKey, next)
}

// Keep the normal wheel and divider drag paths free from state serialization.
// Check before scheduling and again before restoring. A stale bookmark must
// never displace the latest message in a rewritten transcript.
export function saveReading(key: string, pos: unknown) {
  if (!remembersReading() || !/^[a-z][\w-]*:[^\s\x00-\x1f]{1,1024}$/.test(key)) return
  if (pos !== 'bottom' && !isBookmark(pos)) return
  queued.set(key, pos === 'bottom' ? null : pos)
  window.clearTimeout(timer)
  timer = window.setTimeout(flushReading, 180)
}
if (persistent) {
  window.addEventListener('blur', flushReading)
  window.addEventListener('pagehide', flushReading)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) flushReading()
  })
}
