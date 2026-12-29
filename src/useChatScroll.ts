import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { getReading, saveReading } from './reading'
import type { Bookmark } from '../server/reading.mjs'
import type { Message } from './workspace'
import { articleFor, centerMatch, type Match } from './transcript'

type Anchor = Exclude<Bookmark, 0>
type Position = 'bottom' | number | Anchor
// Both slots in one workbench share positions. Swapping the agents should move
// the reading position with the conversation, even when its DOM is recreated.
const workbenchPositions = new WeakMap<Element, Map<string, Position>>()

// Keep the live Markdown tree small in either direction. Overlapping half
// pages retain the exact DOM (including decoded images) around the viewport.
const pageSize = 32
const step = pageSize / 2
type Page = { id: string; start: number }

// A message may itself be many screens tall. Use a character in the first
// readable line, not the message's pixel offset, as the invariant when it wraps.
function charTop(node: Node, offset: number) {
  if (node.nodeType !== Node.TEXT_NODE || offset < 0 || offset >= (node as Text).length) return
  const range = document.createRange()
  range.setStart(node, offset)
  range.setEnd(node, offset + 1)
  return range.getClientRects()[0]?.top
}

function capture(feed: HTMLDivElement): Position {
  const scrollTop = feed.scrollTop
  const flow = feed.firstElementChild!
  if (scrollTop <= 1 && !flow.firstElementChild?.classList.contains('earlier-page')) return 0
  const viewport = feed.getBoundingClientRect()
  const y = viewport.top + Math.min(36, feed.clientHeight / 2)
  // Children are stacked in message order. Don't measure every earlier message
  // for every wheel tick when reading a long transcript.
  let index = 0
  let limit = flow.children.length
  while (index < limit) {
    const mid = Math.floor((index + limit) / 2)
    if (flow.children[mid].getBoundingClientRect().bottom <= y) index = mid + 1
    else limit = mid
  }
  while (index < flow.children.length && !flow.children[index].hasAttribute('data-message-id')) index++
  const article = flow.children.item(index)
  if (!article) return scrollTop
  const box = article.getBoundingClientRect()
  const position: Anchor = {
    messageId: article.getAttribute('data-message-id')!,
    index,
    y: box.top - viewport.top,
    scrollTop,
  }
  if (box.top >= viewport.top) return position
  const x = box.left + Math.min(38, box.width / 2)
  const point = document.caretPositionFromPoint?.(x, y)
  const fallback = point ? null : document.caretRangeFromPoint?.(x, y)
  let node: Node | undefined = point?.offsetNode ?? fallback?.startContainer
  if (!node || !article.contains(node) || node.nodeType !== Node.TEXT_NODE) return position
  const offset = Math.min(point?.offset ?? fallback!.startOffset, (node as Text).length - 1)
  const top = charTop(node, offset)
  if (top === undefined || Math.abs(top - y) > 36) return position
  // Store a short DOM address rather than retaining detached nodes or message text.
  const path: number[] = []
  while (node !== article) {
    const parent: Node = node.parentNode!
    path.unshift(Array.prototype.indexOf.call(parent.childNodes, node))
    node = parent
  }
  position.line = { path, offset, y: top - viewport.top }
  return position
}

function target(feed: HTMLDivElement, position: Position) {
  if (position === 'bottom') return feed.scrollHeight - feed.clientHeight
  if (typeof position === 'number') return position
  const flow = feed.firstElementChild!
  let article = flow.children.item(position.index)
  if (article?.getAttribute('data-message-id') !== position.messageId) {
    article = articleFor(feed, position.messageId) ?? article
  }
  if (!article?.hasAttribute('data-message-id')) return position.scrollTop
  const base = feed.scrollTop - feed.getBoundingClientRect().top
  if (position.line) {
    let node: Node | null = article
    for (const i of position.line.path) node = node?.childNodes.item(i) ?? null
    const top = node && charTop(node, position.line.offset)
    if (top != null) return base + top - position.line.y
  }
  return base + article.getBoundingClientRect().top - position.y
}

function geometry(feed: HTMLDivElement) {
  return {
    top: feed.scrollTop,
    width: feed.clientWidth,
    height: feed.clientHeight,
    content: feed.scrollHeight,
  }
}

export function useChatScroll(
  id: string,
  messages: Message[],
  hidden: boolean,
  pending: boolean,
  connected: boolean,
  readingKey: string,
) {
  const feed = useRef<HTMLDivElement>(null)
  const positions = useRef(new Map<string, Position>())
  const measured = useRef<ReturnType<typeof geometry> | null>(null)
  const [jump, setJump] = useState(false)
  const last = useRef({ id, count: messages.length })
  const [page, setPage] = useState<Page | null>(null)
  const tail = Math.max(0, messages.length - pageSize)
  const from = page?.id === id ? Math.min(page.start, tail) : tail
  const to = Math.min(messages.length, from + pageSize)
  const more = to < messages.length
  const requested = useRef<{ id: string; match: Match; done?: () => void } | null>(null)
  const clearFlash = useRef<(() => void) | null>(null)
  useLayoutEffect(
    () => () => {
      clearFlash.current?.()
      requested.current = null
    },
    [id, hidden],
  )

  const navigate = useCallback(
    (match: Match, done?: () => void) => {
      const index = messages.findIndex((m) => m.id === match.messageId)
      if (index < 0) return false
      requested.current = { id, match, done }
      const start = index >= from && index < to ? from : Math.max(0, Math.min(tail, index - step))
      setPage({ id, start })
      return true
    },
    [id, messages, from, to, tail],
  )

  const restore = useCallback(() => {
    const el = feed.current
    if (hidden || !el?.clientHeight) return
    const destination = target(el, positions.current.get(id) ?? 'bottom')
    if (Math.abs(el.scrollTop - destination) > 0.5) el.scrollTop = destination
    const current = geometry(el)
    measured.current = current
    setJump(more || current.content - current.height - current.top > 30)
  }, [id, hidden, more])

  function record(position: Position) {
    positions.current.set(id, position)
    if (readingKey && messages.length) saveReading(readingKey, position)
  }

  function end() {
    record('bottom')
    if (page) setPage(null)
    else restore()
  }

  function movePage(direction: number) {
    const el = feed.current
    if (!el?.clientHeight) return
    record(capture(el))
    setPage({ id, start: Math.max(0, Math.min(tail, from + direction * step)) })
  }

  function storeScroll() {
    const el = feed.current
    const old = measured.current
    if (hidden || !el?.clientHeight || !old) return
    const current = geometry(el)
    // Browser clamping and our own scrollTop writes also emit scroll events.
    // Neither should recapture a different line during an ongoing drag.
    if (
      old.top === current.top ||
      old.width !== current.width ||
      old.height !== current.height ||
      old.content !== current.content
    )
      return
    const gap = current.content - current.height - current.top
    measured.current = current
    if (current.top < old.top && current.top <= 160 && from) return movePage(-1)
    if (current.top > old.top && gap <= 160 && more) return movePage(1)
    record(!more && gap <= 3 ? 'bottom' : capture(el))
    setJump(more || gap > 30)
  }

  useLayoutEffect(() => {
    if (hidden) return
    const panes = feed.current?.closest('.panes')
    if (panes) {
      const saved = workbenchPositions.get(panes)
      if (saved) positions.current = saved
      else workbenchPositions.set(panes, positions.current)
    }
    // An open conversation can have a blank frame while its native log is
    // still loading. Wait for messages before deciding on its initial position.
    if (!positions.current.has(id) && messages.length) {
      const saved = readingKey ? getReading(readingKey) : undefined
      const valid = saved === 0 || (saved && messages.some((m) => m.id === saved.messageId))
      positions.current.set(
        id,
        valid && saved !== undefined
          ? saved
          : !connected && messages.length === 2 && messages[1].example
            ? 0
            : 'bottom',
      )
    }
    if (
      !connected &&
      last.current.id === id &&
      messages.length > last.current.count &&
      messages.at(-1)?.role === 'user'
    ) {
      positions.current.set(id, 'bottom')
    }
    last.current = { id, count: messages.length }
    const el = feed.current
    const request = requested.current
    if (el && request?.id === id) {
      requested.current = null
      clearFlash.current?.()
      const article = articleFor(el, request.match.messageId)
      if (article) {
        const range = centerMatch(el, article, request.match)
        record(capture(el))
        if (request.done) {
          article.classList.add('search-arrival')
          const name =
            'arrival-' +
            (['codex', 'claude', 'agy', 'dsh', 'muse'].includes(el.dataset.agent || '')
              ? el.dataset.agent
              : 'extension')
          if (range && CSS.highlights) CSS.highlights.set(name, new Highlight(range))
          const clear = () => {
            window.clearTimeout(timer)
            article.classList.remove('search-arrival')
            CSS.highlights?.delete(name)
            clearFlash.current = null
          }
          const timer = window.setTimeout(clear, 2100)
          clearFlash.current = clear
        }
      }
      request.done?.()
    }
    // Swapping panes or receiving a large append can move a saved anchor
    // outside this page. Rebuild its neighborhood before the next paint.
    const position = positions.current.get(id)
    if (position === 'bottom' && more) return setPage(null)
    if (position === 0 && from) return setPage({ id, start: 0 })
    if (el && typeof position === 'object' && !articleFor(el, position.messageId)) {
      const index = messages.findIndex((m) => m.id === position.messageId)
      if (index >= 0 && (index < from || index >= to))
        return setPage({ id, start: Math.max(0, index - step) })
    }
    restore()
  }, [id, hidden, messages, pending, connected, readingKey, restore, page, more, from, to])

  useLayoutEffect(() => {
    const el = feed.current
    if (hidden || !el) return
    // Observe the viewport and the transcript independently. Composer growth
    // changes the former; wrapping, late media and incoming messages change the latter.
    const observer = new ResizeObserver(restore)
    observer.observe(el)
    observer.observe(el.firstElementChild!)
    const panes = el.closest('.panes')
    panes?.addEventListener('tandem:resize', restore)
    return () => {
      observer.disconnect()
      panes?.removeEventListener('tandem:resize', restore)
    }
  }, [hidden, restore])
  return { feed, storeScroll, jump, end, from, to, movePage, navigate }
}
