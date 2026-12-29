import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { CaretUp, CaretDown, MagnifyingGlass, X } from '@phosphor-icons/react'
import type { Agent, Message } from './store'
import { names } from './data'
import { Button } from './ui'
import { articleFor, rangesIn, searchTranscript, type Match } from './transcript'

// Highlight DOM ranges so searches never rewrite Markdown or move the anchors
// used when a pane is resized. Matches are scoped to just this transcript.
export function FindBar({
  agent,
  feed,
  messages,
  from,
  to,
  navigate,
  close,
}: {
  agent: Agent
  feed: RefObject<HTMLDivElement | null>
  messages: Message[]
  from: number
  to: number
  navigate: (match: Match) => void
  close: () => void
}) {
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const q = query.trim()
  const results = useMemo(() => searchTranscript(messages, q), [messages, q])
  const { count } = results
  const cursor = index < count ? index : 0
  const selected = useMemo(() => results.at(cursor), [results, cursor])
  const previous = useRef<Match | undefined>(undefined)
  const input = useRef<HTMLInputElement>(null)
  const composing = useRef(false)
  function change(value: string) {
    setQuery(value)
    setIndex(0)
  }
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true })
  }, [])
  useLayoutEffect(() => {
    const old = previous.current
    previous.current = selected
    if (
      !selected ||
      (old &&
        old.messageId === selected.messageId &&
        old.occurrence === selected.occurrence &&
        old.query === selected.query)
    )
      return
    navigate(selected)
  }, [selected, navigate])
  useLayoutEffect(() => {
    if (!feed.current || !q || !CSS.highlights) return
    const ranges: Range[] = []
    for (const range of rangesIn(feed.current, q)) {
      ranges.push(range)
      if (ranges.length >= 1000) break
    }
    const key = 'matches-' + agent
    if (ranges.length) CSS.highlights.set(key, new Highlight(...ranges))
    return () => {
      CSS.highlights?.delete(key)
    }
  }, [agent, q, feed, messages, from, to])
  useLayoutEffect(() => {
    const match = results.at(cursor)
    if (!feed.current || !match) return
    const article = articleFor(feed.current, match.messageId)
    if (!article) return
    if (CSS.highlights) {
      let n = 0
      for (const range of rangesIn(article, q)) {
        if (n++ !== match.occurrence) continue
        const active = new Highlight(range)
        active.priority = 1
        CSS.highlights.set('selected-' + agent, active)
        return () => {
          CSS.highlights.delete('selected-' + agent)
        }
      }
    }
    article.classList.add('find-result')
    return () => {
      article.classList.remove('find-result')
    }
  }, [agent, q, cursor, feed, results, from, to])
  function move(delta: number) {
    if (count === 1 && selected) navigate(selected)
    else if (count) setIndex((cursor + count + delta) % count)
  }
  return (
    <div className="find-bar" role="search" aria-label={'查找 ' + names[agent]}>
      <MagnifyingGlass size={17} />
      <input
        ref={input}
        aria-label="查找当前会话"
        placeholder="查找当前会话"
        maxLength={512}
        autoComplete="off"
        spellCheck={false}
        onCompositionStart={() => {
          composing.current = true
        }}
        onCompositionEnd={(event) => {
          composing.current = false
          change(event.currentTarget.value)
        }}
        onChange={(event) => {
          if (!composing.current) change(event.target.value)
        }}
        onKeyDown={(e) => {
          if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return
          if (e.key === 'Escape') {
            e.stopPropagation()
            close()
          }
          if (e.key === 'Enter') {
            e.preventDefault()
            move(e.shiftKey ? -1 : 1)
          }
        }}
      />
      <small aria-live="polite">{q && (count ? cursor + 1 + ' / ' + count : '无结果')}</small>
      <Button label="上一个结果" onClick={() => move(-1)} disabled={count < 2}>
        <CaretUp />
      </Button>
      <Button label="下一个结果" onClick={() => move(1)} disabled={count < 2}>
        <CaretDown />
      </Button>
      <Button label="关闭查找" onClick={close}>
        <X />
      </Button>
    </div>
  )
}
