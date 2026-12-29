import { renderIndices, rowAt, rowGap, searchOffsets } from './searchWindow'
import { useHorizontal } from './horizontal'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ArrowElbowDownLeft,
  MagnifyingGlass,
  PushPin,
  X,
  FolderSimple,
  PencilLine,
  MagnifyingGlassMinus,
} from '@phosphor-icons/react'
import type { Actions, Workspace } from './App'
import { names, relativeTime } from './data'
import { request } from './native'
import { AgentIcon, Button, Modal } from './ui'
import type { Agent, Chat } from './store'

type Hit = { id: string; messageId: string; excerpt: string }
type Batch = { hits: Hit[]; skipped: number }
type Scan = { key: string; hits: Map<string, Hit>; done: number; skipped: number; error: boolean }
type Scope = 'pinned' | 'draft' | 'all'
function empty(key: string): Scan {
  return { key, hits: new Map(), done: 0, skipped: 0, error: false }
}
function sample(text: string, query: string) {
  const i = text.toLowerCase().indexOf(query)
  if (i < 0) return ''
  const first = Math.max(0, i - 16)
  const last = i + query.length + 64
  return (first ? '…' : '') + text.slice(first, last).replace(/\s+/g, ' ') + (last < text.length ? '…' : '')
}
function plainSnippet(raw: string, query: string) {
  // Keep literal markup when the query itself contains a path, marker or code fence.
  const clean = raw
    .replace(/!?\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/(\*\*|```\w*|`|~~|^#{1,6}\s+)/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
  return sample(clean.toLowerCase().includes(query) ? clean : raw, query) || raw
}
function highlighted(text: string, term: string) {
  if (!term) return text
  const i = text.toLowerCase().indexOf(term)
  return i < 0 ? (
    text
  ) : (
    <>
      {text.slice(0, i)}
      <mark>{text.slice(i, i + term.length)}</mark>
      {text.slice(i + term.length)}
    </>
  )
}

// The browser only receives excerpts. Changing the text, project or source cancels outstanding disk reads.
function useScan(connected: boolean, query: string, ids: string[]) {
  const key = connected && query && ids.length ? JSON.stringify([query, ids]) : ''
  const [scan, setScan] = useState(() => empty(''))
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (!key) {
      setScan(empty(''))
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    const timer = window.setTimeout(async () => {
      let next = empty(key)
      setScan(next)
      try {
        for (let i = 0; i < ids.length; i += 24) {
          const chunk = ids.slice(i, i + 24)
          const data = await request<Batch>('search', { query, ids: chunk }, signal)
          if (signal.aborted) return
          const hits = new Map(next.hits)
          data.hits.forEach((hit) => hits.set(hit.id, hit))
          next = { ...next, hits, done: i + chunk.length, skipped: next.skipped + data.skipped }
          setScan(next)
        }
      } catch {
        if (!signal.aborted) setScan({ ...next, error: true })
      }
    }, 180)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [key, retry])
  const current = scan.key === key ? scan : empty(key)
  return {
    ...current,
    busy: !!key && !current.error && current.done < ids.length,
    retry: () => setRetry((n) => n + 1),
  }
}

export function Search({
  ws,
  actions,
  close,
  agent,
  projectOnly = false,
  pinned,
}: {
  ws: Workspace
  actions: Actions
  close: () => void
  agent?: Agent
  projectOnly?: boolean
  pinned: (chat: Chat) => boolean
}) {
  const [q, setQ] = useState('')
  const [owner, setOwner] = useState<Agent | 'all'>(agent || 'all')
  const strip = useHorizontal(owner + actions.agents.join(','), true)
  const [here, setHere] = useState(projectOnly)
  const [scope, setScope] = useState<Scope>('all')
  const [cursor, choose] = useState('')
  const [composing, compose] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [top, setTop] = useState(0)
  const term = q.trim().toLowerCase()
  const rows = useMemo(
    () =>
      ws.projects
        .filter((p) => !here || p.id === ws.project.id)
        .flatMap((p) => p.chats.map((c) => ({ c, p, pin: pinned(c) })))
        .filter(
          ({ c, pin }) =>
            actions.agents.includes(c.agent) &&
            (owner === 'all' || c.agent === owner) &&
            (scope !== 'pinned' || pin) &&
            (scope !== 'draft' || c.draft.trim() || c.files.length),
        )
        .sort((a, b) => Number(b.pin) - Number(a.pin) || b.c.updated - a.c.updated),
    [ws.projects, ws.project.id, owner, scope, here, pinned, actions.agents],
  )
  const scan = useScan(
    ws.connected && !composing,
    term,
    rows.flatMap(({ c }) => (c.id.startsWith('blank:') ? [] : [c.id])),
  )
  const results = useMemo(
    () =>
      rows
        .flatMap(({ c, p, pin }) => {
          const title = c.title.toLowerCase()
          let hit = scan.hits.get(c.id)
          if (term && !hit && !ws.connected) {
            const match = c.messages.findLast((m) => m.text.toLowerCase().includes(term))
            if (match) hit = { id: c.id, messageId: match.id, excerpt: sample(match.text, term) }
          }
          const draftText = [c.draft, ...c.files].join(' ').trim()
          const draft = term ? sample(draftText, term) : scope === 'draft' ? draftText.slice(0, 90) : ''
          const rank = !term
            ? 0
            : title === term
              ? 6
              : title.startsWith(term)
                ? 5
                : title.includes(term)
                  ? 4
                  : hit
                    ? 3
                    : draft
                      ? 2
                      : [p.name, p.directory || '', names[c.agent]].some((t) =>
                            t.toLowerCase().includes(term),
                          )
                        ? 1
                        : -1
          return rank < 0 ? [] : [{ c, p, pin, rank, hit, draft }]
        })
        .sort((a, b) => b.rank - a.rank),
    [rows, scan.hits, term, ws.connected],
  )
  const index = Math.max(
    0,
    results.findIndex((row) => row.c.id === cursor),
  )
  const current = results[index]
  const offsets = useMemo(() => searchOffsets(results), [results])
  const virtual = results.length > 32
  const indices = renderIndices(offsets, top, index)
  const totalHeight = offsets[results.length]
  useLayoutEffect(() => {
    const el = list.current
    if (!el) return
    el.scrollTop = 0
    setTop(0)
  }, [term, scope, owner, here])
  useLayoutEffect(() => {
    const el = list.current
    if (!el) return
    if (cursor) {
      if (virtual) {
        const start = offsets[index]
        const end = offsets[index + 1] + 2
        if (start < el.scrollTop) el.scrollTop = start
        else if (end > el.scrollTop + el.clientHeight) el.scrollTop = end - el.clientHeight
      } else el.querySelector('#match-' + index)?.scrollIntoView({ block: 'nearest' })
    }
    setTop(el.scrollTop)
  }, [cursor, index, virtual, offsets])
  function pick(row: typeof current) {
    if (row) actions.select(row.c, row.hit ? { messageId: row.hit.messageId, query: q.trim() } : undefined)
  }
  function reset() {
    choose('')
    input.current?.focus()
  }
  function toggle(s: Scope | 'project') {
    if (s === 'project') setHere(!here)
    else setScope(scope === s ? 'all' : s)
    reset()
  }
  const scopes = [
    { id: 'project', icon: <FolderSimple size={16} />, text: '当前项目' },
    { id: 'pinned', icon: <PushPin size={16} />, text: '已置顶' },
    { id: 'draft', icon: <PencilLine size={16} />, text: '草稿' },
  ] as const
  return (
    <Modal title="搜索会话" onClose={close} className="search-dialog">
      <div className="spotlight">
        <MagnifyingGlass size={22} />
        <input
          ref={input}
          aria-label="搜索所有项目的会话"
          role="combobox"
          aria-expanded="true"
          aria-controls="match-list"
          aria-activedescendant={current ? 'match-' + index : undefined}
          autoComplete="off"
          spellCheck={false}
          placeholder={here ? '搜索当前项目的对话或标题…' : '搜索对话正文、标题或项目…'}
          maxLength={512}
          value={q}
          onCompositionStart={() => compose(true)}
          onCompositionEnd={() => compose(false)}
          onChange={(e) => {
            setQ(e.target.value)
            choose('')
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229 || !results.length) return
            if (e.key === 'Enter') {
              e.preventDefault()
              pick(current)
            } else if (e.key === 'PageUp' || e.key === 'PageDown') {
              e.preventDefault()
              const step = Math.max(80, (list.current?.clientHeight || 400) - 64)
              const next = rowAt(offsets, offsets[index] + (e.key === 'PageUp' ? -step : step))
              choose(results[next].c.id)
            } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault()
              choose(results[(index + (e.key === 'ArrowUp' ? -1 : 1) + results.length) % results.length].c.id)
            }
          }}
        />
        {q && (
          <Button
            label="清空搜索"
            onClick={() => {
              setQ('')
              reset()
            }}
          >
            <X size={15} />
          </Button>
        )}
        <button className="esc-key" aria-label="关闭搜索" onClick={close}>
          <kbd>Esc</kbd>
        </button>
      </div>
      <div ref={strip.ref} role="group" className="search-agents" aria-label="选择会话来源">
        {(['all', ...actions.agents] as const).map((a) => (
          <button
            key={a}
            className={a}
            aria-pressed={owner === a}
            onClick={() => {
              setOwner(a)
              reset()
            }}
          >
            {a === 'all' ? (
              '全部'
            ) : (
              <>
                <AgentIcon agent={a} size={16} />
                {names[a]}
              </>
            )}
          </button>
        ))}
      </div>
      <div className="scope-tools">
        <span aria-live="polite">
          {scan.busy ? (
            <>
              <span className="spin" />
              搜索中 {scan.done}/{rows.length}
            </>
          ) : term || here || scope !== 'all' ? (
            results.length + ' 个会话'
          ) : (
            '最近会话'
          )}
        </span>
        {scopes.map((s) => (
          <button
            key={s.id}
            aria-pressed={s.id === 'project' ? here : scope === s.id}
            onClick={() => toggle(s.id)}
          >
            {s.icon}
            {s.text}
          </button>
        ))}
      </div>
      <div
        className="search-results"
        id="match-list"
        ref={list}
        role="listbox"
        aria-label="会话结果"
        onScroll={(event) => {
          if (virtual) setTop(event.currentTarget.scrollTop)
        }}
      >
        <div
          role="presentation"
          className={virtual ? 'match-window' : 'match-group'}
          style={virtual ? { height: totalHeight } : undefined}
        >
          {indices.map((i) => {
            const row = results[i]
            const { c, p, pin, hit, draft } = row
            return (
              <button
                key={c.id}
                id={'match-' + i}
                tabIndex={-1}
                role="option"
                aria-selected={i === index}
                aria-posinset={i + 1}
                aria-setsize={results.length}
                style={
                  virtual ? { top: offsets[i], height: offsets[i + 1] - offsets[i] - rowGap } : undefined
                }
                title={c.title + ' · ' + (p.directory || p.name)}
                className={c.agent}
                onClick={() => pick(row)}
              >
                <AgentIcon agent={c.agent} size={22} label />
                <span className="match-text">
                  <span className="match-line">
                    <strong className="truncate">{highlighted(c.title, term)}</strong>
                    {pin && <PushPin size={13} weight="fill" />}
                  </span>
                  <span className="match-sub truncate">
                    {names[c.agent]}
                    <span> / </span>
                    {highlighted(p.name, term)}
                  </span>
                  {(hit || draft) && (
                    <span className="match-body">
                      {!hit && <b>草稿 </b>}
                      {highlighted(hit ? plainSnippet(hit.excerpt, term) : draft, term)}
                    </span>
                  )}
                </span>
                <small>
                  {c.draft || c.files.length ? '草稿' : c.updated ? relativeTime(c.updated) : '新建'}
                </small>
              </button>
            )
          })}
        </div>
        {!results.length && !scan.busy && (
          <div className="match-empty">
            <MagnifyingGlassMinus size={31} />
            <strong>
              {term
                ? '没有匹配的会话'
                : scope === 'draft'
                  ? '这里还没有草稿'
                  : scope === 'pinned'
                    ? '还没有置顶会话'
                    : '暂无会话'}
            </strong>
            <span>
              {scope === 'pinned' && !term
                ? '在会话菜单中选择「置顶会话」'
                : term
                  ? '试试更短的关键词或更换筛选条件'
                  : '切换 Agent 或搜索范围试试'}
            </span>
          </div>
        )}
      </div>
      <footer className="search-hint">
        {scan.error || scan.skipped ? (
          <button onClick={scan.retry}>
            {scan.error ? '正文搜索中断' : scan.skipped + ' 条记录暂不可读'} · 重试
          </button>
        ) : (
          <span>仅搜索本机记录</span>
        )}
        <span>
          <ArrowUp size={14} />
          <ArrowDown size={14} />
          选择 <ArrowElbowDownLeft size={15} />
          打开
        </span>
      </footer>
    </Modal>
  )
}
