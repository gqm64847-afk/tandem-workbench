import { snippet } from './data'
import type { Message } from './store'

export type Match = { messageId: string; query: string; occurrence: number }
export type SearchJump = Omit<Match, 'occurrence'> & { chatId: string; key: number; relayId?: string }

// Match literal text, including punctuation in paths and code. The regexp keeps
// offsets in the original string even if a Unicode case mapping changes length.
const literal = (query: string) => new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')

// Store one interval per matching message, regardless of the number of hits.
// Finding early messages should never require mounting their entire Markdown.
export function searchTranscript(messages: Message[], query: string) {
  const groups: { messageId: string; start: number; end: number }[] = []
  let count = 0
  if (query) {
    const pattern = literal(query)
    for (const message of messages) {
      const start = count
      const countIn = (text: string) => {
        while (pattern.exec(text)) count++
      }
      countIn(message.text)
      if (message.example === 'code') countIn(snippet)
      for (const file of message.changes ?? []) countIn(file.path)
      if (start < count) groups.push({ messageId: message.id, start, end: count })
    }
  }
  return {
    count,
    at(index: number): Match | undefined {
      const group = groups.find((g) => g.end > index)
      if (group) return { messageId: group.messageId, query, occurrence: index - group.start }
    },
  }
}

export function articleFor(feed: HTMLElement, id: string) {
  return feed.querySelector<HTMLElement>('[data-message-id="' + CSS.escape(id) + '"]')
}

// A single code match can cross many syntax-highlighted spans. Map offsets to
// DOM ranges without replacing text nodes, so selection and scroll anchors survive.
export function* rangesIn(root: HTMLElement, query: string) {
  if (!query) return
  const pattern = literal(query)
  for (const block of root.querySelectorAll('.md, .code-line code, .edit-card')) {
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
    const nodes: Text[] = []
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.parentElement?.closest('.source-block > div, .locate, [role=alert]')) continue
      nodes.push(node as Text)
    }
    const text = nodes.map((n) => n.data).join('')
    let i = 0
    let start = 0
    const advance = (offset: number) => {
      while (offset >= start + nodes[i].length) start += nodes[i++].length
    }
    for (const match of text.matchAll(pattern)) {
      const range = new Range()
      advance(match.index)
      range.setStart(nodes[i], match.index - start)
      const end = match.index + match[0].length
      advance(end - 1)
      range.setEnd(nodes[i], end - start)
      yield range
    }
  }
}

export function centerMatch(feed: HTMLElement, article: HTMLElement, match: Match) {
  let index = 0
  let chosen: Range | undefined
  for (const range of rangesIn(article, match.query)) {
    chosen = range
    if (index++ === match.occurrence) break
  }
  // The match can be Markdown source (e.g. a link destination or file path)
  // whose display text is different. Fall back to the beginning of the message.
  const rect = chosen?.getClientRects()[0] ?? article.getBoundingClientRect()
  feed.scrollTop += rect.top - feed.getBoundingClientRect().top - feed.clientHeight * 0.32
  const horizontal = chosen?.startContainer.parentElement?.closest('pre,.md-table,.code-scroll')
  if (horizontal) horizontal.scrollLeft += rect.left - horizontal.getBoundingClientRect().left - 42
  return chosen
}
