import { macDesktop } from './desktop'
import { needsContinuation } from './agy-context'
import { options, useOptions } from './customize'
import { ConversationPicker, MultipleTargets, type Destination } from './RelayTargets'
import { useRef, useState, useLayoutEffect, type KeyboardEvent } from 'react'
import {
  ListChecks,
  ArrowRight,
  ArrowsLeftRight,
  CaretDown,
  ClockCounterClockwise,
  Copy,
  PaperPlaneTilt,
  Plus,
  Quotes,
  X,
  Chats,
  ArrowSquareOut,
} from '@phosphor-icons/react'
import { defaultTask, relayText, maxRelay } from '../server/relay-text.mjs'
import { names, shortNames as short } from './data'
import { profileFor } from './providers'
import { request } from './native'
import { AgentIcon, Button, Modal } from './ui'
import type { Actions, Workspace } from './App'
import type { Agent, Chat, Message, Relay } from './store'
import './relay.css'

type Host = { ws: Workspace; actions: Actions }
type ChatHost = Host & { chat: Chat }
export type RelayRequest = {
  addressed?: string
  message?: Message
  selection?: string
  to?: Agent
  tab?: 'log'
}
export type RelaySeed = {
  sourceMessageId?: string
  addressed?: string
  projectId: string
  sourceId: string
  from: Agent
  targetId: string
  to: Agent
  quote: string
  include: boolean
  selected: boolean
  tab?: 'log'
}
export const isLive = (r: Relay) => r.state === 'sending' || r.state === 'returning'
const blocked = (value: string) => value === 'missing' || value === 'login'
const status = {
  missing: '未安装',
  login: '需登录',
  unknown: '待确认',
  ready: '已连接',
  configured: '已配置',
}
const chatKey = (id: string) => (id && !id.startsWith('blank:') ? id : null)

export function relaySelection(el: HTMLElement | null): string | null {
  const selection = window.getSelection()
  if (!el || !selection?.rangeCount || selection.isCollapsed) return ''
  const range = selection.getRangeAt(0)
  if (!range.intersectsNode(el)) return ''
  return el.contains(range.commonAncestorContainer) ? selection.toString().trim() : null
}

function parseAddress(chat: Chat, agents: readonly Agent[]) {
  const prefix = chat.draft.slice(1, 112).toLowerCase()
  for (const agent of agents) {
    if (agent === chat.agent) continue
    const aliases = [
      profileFor(agent)?.alias || agent,
      names[agent],
      names[agent].replaceAll(' ', ''),
      short[agent],
      agent,
    ]
    for (const alias of aliases) {
      if (!alias || !prefix.startsWith(alias.toLowerCase()) || !/^\s/.test(prefix.slice(alias.length)))
        continue
      const note = chat.draft.slice(alias.length + 1).trimStart()
      if (note) return { agent, note }
    }
  }
}
export function useMention(ws: Workspace, chat: Chat, actions: Actions) {
  const [literal, setLiteral] = useState('')
  const [trigger, setTrigger] = useState('')
  const [index, highlight] = useState(0)
  const { mention } = useOptions()
  const match = mention && trigger === chat.id && /^@[\p{L}0-9_-]*$/iu.test(chat.draft)
  const query = match ? chat.draft.slice(1).toLowerCase() : ''
  const list = match
    ? actions.agents.filter(
        (a) =>
          a !== chat.agent &&
          [a, profileFor(a)?.alias || a, names[a].toLowerCase().replaceAll(' ', '')].some((n) =>
            n.startsWith(query),
          ),
      )
    : []
  const current = list[index] ?? list[0]
  // Treat only an exact Agent name and a non-empty sentence as an
  // address. Requests such as @src/file.ts still reach the original CLI.
  const addressed =
    mention && chat.draft.startsWith('@') && literal !== chat.id
      ? parseAddress(chat, actions.agents)
      : undefined
  const receiver = addressed?.agent
  const forward = addressed
    ? () => actions.relay(chat, { to: addressed.agent, addressed: addressed.note })
    : undefined
  function close() {
    setTrigger('')
  }
  function choose(agent: Agent) {
    close()
    ws.updateChat(chat.id, { draft: '' })
    actions.relay(chat, { to: agent })
  }
  function edited(value: string) {
    if (!value.startsWith('@')) setLiteral('')
    setTrigger(value.startsWith('@') ? chat.id : '')
    highlight(0)
  }
  function key(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      !current ||
      e.nativeEvent.isComposing ||
      e.keyCode === 229 ||
      e.shiftKey ||
      ((e.ctrlKey || e.metaKey) && e.key !== 'Enter') ||
      e.altKey
    )
      return false
    if (e.key === 'Enter' || e.key === 'Tab') choose(current)
    else if (e.key === 'Escape') close()
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp')
      highlight((index + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length)
    else return false
    e.preventDefault()
    return true
  }
  const option = (a: Agent) => 'mention-' + chat.agent + '-' + a
  useLayoutEffect(() => {
    if (current)
      document.getElementById(option(current))?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [current, chat.agent])
  const menu = current ? (
    <div className="mention-list" role="listbox" id={'mention-' + chat.agent} aria-label="发送给其他 Agent">
      <div>
        发送给其他 Agent <small>↑ ↓ 选择 · Enter 确认</small>
      </div>
      {list.map((a) => (
        <button
          key={a}
          id={option(a)}
          type="button"
          role="option"
          tabIndex={-1}
          aria-selected={a === current}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => choose(a)}
        >
          <AgentIcon agent={a} />
          {names[a]}
          <small>
            {!ws.connected
              ? '演示'
              : blocked(ws.local.auth[a])
                ? profileFor(a)
                  ? '已停用'
                  : status[ws.local.auth[a]]
                : ws.project.active[a]
                  ? '当前会话'
                  : '新会话'}
          </small>
        </button>
      ))}
    </div>
  ) : null
  const hint =
    receiver && forward ? (
      <div className="relay-address">
        <button type="button" onClick={forward}>
          <AgentIcon agent={receiver} size={15} />
          转给 {names[receiver]}
          <span>· 发送前确认</span>
        </button>
        <Button label="作为原文输入" onClick={() => setLiteral(chat.id)}>
          <X size={13} />
        </Button>
      </div>
    ) : null
  return {
    menu,
    hint,
    receiver: receiver ?? current,
    forward: forward ?? (current ? () => choose(current) : undefined),
    edited,
    key,
    close,
    active: current ? option(current) : undefined,
  }
}

export function Arrival({ ws, actions, link }: Host & { link: NonNullable<Message['relay']> }) {
  const chat = ws.project.chats.find((c) => c.id === link.fromId && c.agent === link.from)
  const channel = ws.local.sync.relays?.find((c) => c.id === link.id)
  const origin = channel?.sourceMessageId
  return (
    <button
      className={'relay-arrival ' + link.from}
      disabled={!chat}
      title={chat ? '回到 ' + chat.title : '原会话不可用'}
      onClick={() =>
        chat &&
        actions.select(
          chat,
          link.returning
            ? { relayId: link.id, messageId: '', query: '' }
            : origin
              ? { messageId: origin, query: '' }
              : undefined,
        )
      }
    >
      <AgentIcon agent={link.from} size={15} />
      {link.returning ? names[link.from] + ' 回传' : '转自 ' + names[link.from]}
      {chat && <ArrowSquareOut size={13} />}
    </button>
  )
}

function RelayControl({ ws, channel, mode }: { ws: Workspace; channel: Relay; mode: 'return' | 'stop' }) {
  const [busy, lock] = useState(false)
  const [error, setError] = useState('')
  return (
    <>
      <button
        type="button"
        className="relay-cancel"
        disabled={busy}
        onClick={async () => {
          if (busy) return
          lock(true)
          try {
            await request('relay/cancel', { id: channel.id, projectId: channel.projectId, mode })
            setError('')
          } catch (e) {
            setError((e as Error).message)
          } finally {
            ws.local.sync.refresh()
            lock(false)
          }
        }}
      >
        {mode === 'return' ? '取消回传' : '停止'}
      </button>
      {error && <small role="alert">{error}</small>}
    </>
  )
}
export function WaitingRelay({ ws, chat, actions }: ChatHost) {
  const channel = ws.local.sync.relays?.find(
    (r) => r.fromId === chat.id && r.auto && !r.cancelled && r.state === 'sending',
  )
  if (!channel) return null
  return (
    <div className="relay-wait">
      <button onClick={() => actions.relay(chat, { tab: 'log' })}>
        <AgentIcon agent={channel.to} size={16} />
        <span className="truncate">等待 {short[channel.to]} 回传</span>
      </button>
      <RelayControl ws={ws} channel={channel} mode="return" />
    </div>
  )
}

function Recent({ ws, actions, channels }: Host & { channels: Relay[] }) {
  return (
    <section className="relay-log" aria-label="当前项目互通记录">
      {!channels.length && (
        <div className="relay-empty">
          <Chats size={30} />
          本项目还没有互通记录
        </div>
      )}
      {channels.map((r) => {
        const a = ws.project.chats.find((c) => c.id === r.fromId && c.agent === r.from)
        const b = ws.project.chats.find((c) => c.id === r.toId && c.agent === r.to)
        const state = {
          sending: r.auto && !r.cancelled ? '等待回传' : '回复中',
          returning: '正在回传',
          completed: r.returned ? '往返完成' : '已完成',
          stopped: '已停止',
          failed: '未完成',
        }[r.state]
        return (
          <article key={r.id} className="relay-record">
            <div className="relay-path">
              <button
                disabled={!a}
                onClick={() =>
                  a &&
                  actions.select(
                    a,
                    r.returned
                      ? { relayId: r.id, messageId: '', query: '' }
                      : r.sourceMessageId
                        ? { messageId: r.sourceMessageId, query: '' }
                        : undefined,
                  )
                }
                title={a?.title ?? '无原会话'}
              >
                <AgentIcon agent={r.from} size={17} />
                {short[r.from]}
              </button>
              {r.auto && !r.cancelled ? <ArrowsLeftRight size={15} /> : <ArrowRight size={15} />}
              <button
                disabled={!b}
                onClick={() => b && actions.select(b, { relayId: r.id, messageId: '', query: '' })}
                title={b?.title ?? '会话不可用'}
              >
                <AgentIcon agent={r.to} size={17} />
                {short[r.to]}
              </button>
              <time>
                {new Date(r.started).toLocaleTimeString('zh-CN', {
                  hour: '2-digit',
                  minute: '2-digit',
                  hour12: false,
                })}
              </time>
            </div>
            <div className="relay-details">
              {isLive(r) && <span className="spin" />}
              <span>{state}</span>
              <span className="truncate">{(r.returned ? a : b)?.title}</span>
              {r.auto && !r.cancelled && r.state === 'sending' && (
                <RelayControl ws={ws} channel={r} mode="return" />
              )}
              {isLive(r) && <RelayControl ws={ws} channel={r} mode="stop" />}
            </div>
            {!!r.reason && <small>{r.reason}</small>}
          </article>
        )
      })}
      <p>点击 Agent 可定位对应消息。这里只显示本次启动后的往来，正文留在各自会话中。</p>
    </section>
  )
}

const presets = [
  ['复核', defaultTask],
  ['补充建议', '请从另一个角度补充遗漏的风险和可行建议。'],
  ['接着完成', '请基于下面的进展继续完成任务，并总结改动和验证结果。'],
]

type DialogProps = Host & {
  seed: RelaySeed
  channels: Relay[]
  close: () => void
  finish: (from: Agent, to: Agent, id: string, original?: string, append?: string, total?: number) => void
}
export function RelayDialog({ ws, actions, seed, channels, close, finish }: DialogProps) {
  const { project, connected, local } = ws
  const [log, showLog] = useState(seed.tab === 'log')
  const [to, target] = useState(seed.to)
  const [targetId, select] = useState(seed.targetId)
  const [quote, editQuote] = useState(seed.quote)
  const [include, attach] = useState(seed.include)
  const [expanded, expand] = useState(false)
  const [note, write] = useState(seed.addressed ?? '')
  const [auto, automatic] = useState(false)
  const [busy, lock] = useState(false)
  const [error, setError] = useState('')
  const [preview, show] = useState(false)
  const [batch, setBatch] = useState<Destination[] | null>(null)
  const ids = useRef(new Map<Agent, string>())
  const newSource = useRef('')
  const submitting = useRef(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const { from, sourceId } = seed
  function byId(agent: Agent, key: string) {
    if (!key) return
    const c = project.chats.find((chat) => chat.id === key && chat.agent === agent)
    if (c) return c
    if (connected && key.startsWith('blank:')) {
      const blank = local.selected(agent)
      if (blank.id === key) return blank
    }
  }
  const source = byId(from, sourceId)
  const recipient = byId(to, targetId)
  const routes = batch ?? [{ agent: to, key: targetId }]
  const choices = actions.agents.filter((a) => a !== from)
  function toggleBatch() {
    if (!batch) {
      setBatch(blocked(local.auth[to]) ? [] : [{ agent: to, key: targetId }])
    } else {
      if (batch[0]) {
        target(batch[0].agent)
        select(batch[0].key)
      }
      setBatch(null)
    }
    automatic(false)
    setError('')
  }
  function choose(agent: Agent) {
    if (to === agent) return
    select(agent === seed.to ? seed.targetId : project.active[agent] || '')
    target(agent)
    setError('')
    automatic(false)
  }
  const payload = relayText({ agent: from, label: names[from], note, quote: include ? quote : '' })
  const empty = !note.trim() && !(include && quote.trim())
  const invalid =
    project.id !== seed.projectId || !source || routes.some((r) => r.key && !byId(r.agent, r.key))
  const inactive = connected && routes.find((r) => blocked(local.auth[r.agent]))
  const pending = routes.find((r) => ws.pending.has(r.key))
  const desktopTarget = routes.some((r) => needsContinuation(byId(r.agent, r.key)))
  const waiting = channels.some(
    (c) => c.fromId === sourceId && c.auto && !c.cancelled && c.state === 'sending',
  )
  const reason = invalid
    ? '会话已变更，请重新选择。'
    : desktopTarget
      ? '这条记录需先续聊。请选择新会话' + (batch ? '。' : '，或先放入输入框。')
      : payload.length > maxRelay
        ? '消息超过 12 万字符，请缩短内容。'
        : pending
          ? names[pending.agent] + ' 正在回复，' + (batch ? '请改选其他会话。' : '可以先放入输入框。')
          : inactive
            ? names[inactive.agent] +
              (profileFor(inactive.agent)
                ? ' 已停用'
                : local.auth[inactive.agent] === 'missing'
                  ? ' 尚未安装'
                  : ' 需要登录') +
              (batch ? '。' : '，可先放入输入框。')
            : ''
  const autoReason = blocked(local.auth[from])
    ? '原 Agent 暂不可用'
    : needsContinuation(source)
      ? '在续聊会话中可使用自动回传。'
      : ws.pending.has(sourceId) || waiting
        ? '原会话正在工作'
        : ''
  const canDraft = !batch && !empty && !busy && !invalid && payload.length <= maxRelay
  const canSend = connected && routes.length > 0 && !empty && !busy && !reason && (!auto || !autoReason)
  async function submit(draft: boolean) {
    if (submitting.current || !(draft ? canDraft : canSend)) return
    submitting.current = true
    lock(true)
    setError('')
    try {
      const projectId = project.id
      const endpoint = (agent: Agent, chat?: Chat) => ({
        agent,
        chatId: chatKey(chat?.id || ''),
        model: chat?.model ?? options().models[agent]?.model,
        effort: chat ? chat.effort : options().models[agent]?.effort,
      })
      const consumeMention = () => {
        if (seed.addressed && source?.draft.startsWith('@') && source.draft.endsWith(seed.addressed))
          ws.updateChat(source.id, { draft: '' })
      }
      if (draft) {
        const key = chatKey(targetId) || (await request<{ id: string }>('chats', { projectId, agent: to })).id
        consumeMention()
        finish(from, to, key, targetId, payload)
      } else {
        // A new project can have an empty placeholder, with no CLI identity
        // yet. Only an explicit round trip needs to create an origin there.
        const origin = endpoint(from, source)
        if (auto && !batch && !origin.chatId) {
          newSource.current ||= (await request<{ id: string }>('chats', { projectId, agent: from })).id
          origin.chatId = newSource.current
        }
        // One independent request per recipient. Keep the same request ID on
        // a network retry and remove accepted routes before retrying a partial batch.
        const responses = await Promise.allSettled(
          routes.map(({ agent, key }) => {
            if (!ids.current.has(agent)) ids.current.set(agent, crypto.randomUUID())
            return request<Relay>('relay', {
              id: ids.current.get(agent),
              projectId,
              from: origin,
              to: endpoint(agent, byId(agent, key)),
              sourceMessageId:
                include && seed.sourceMessageId && /^[\w:.@-]{1,256}$/.test(seed.sourceMessageId)
                  ? seed.sourceMessageId
                  : undefined,
              quote: include ? quote : '',
              note,
              returnOnce: !batch && auto,
            })
          }),
        )
        const failed: Destination[] = []
        const detail: string[] = []
        let first: Relay | undefined
        for (const [i, result] of responses.entries()) {
          const route = routes[i]
          if (result.status === 'rejected') {
            failed.push(route)
            detail.push(names[route.agent] + ' · ' + (result.reason?.message ?? '发送失败'))
          } else {
            if (i === 0) first = result.value
            if ((i > 0 || responses.some((r) => r.status === 'rejected')) && route.key.startsWith('blank:'))
              local.receiveRelay(route.agent, result.value.toId, route.key, undefined, true)
          }
        }
        if (failed.length || !first) {
          if (batch) setBatch(failed)
          const sent = responses.length - failed.length
          setError((sent ? '已发送给 ' + sent + ' 位，重试只会发送给余下的接收方。' : '') + detail.join(' '))
          local.sync.refresh()
          return
        }
        consumeMention()
        if (newSource.current && origin.chatId === newSource.current) {
          local.receiveRelay(from, newSource.current, sourceId, undefined, true)
          local.sync.refresh(newSource.current)
        }
        finish(from, first.to, first.toId, routes[0].key, undefined, routes.length)
      }
    } catch (e) {
      setError((e as Error).message)
      if (connected) local.sync.refresh()
    } finally {
      lock(false)
      submitting.current = false
    }
  }
  function toggleLog() {
    showLog(!log)
    if (log) requestAnimationFrame(() => input.current?.focus())
  }
  const title = log ? '互通记录' : 'Agent 互通'
  return (
    <Modal
      title={title}
      className="relay-dialog"
      onClose={() => {
        if (!busy) close()
      }}
      headingAction={
        connected ? (
          <>
            {!log && (
              <button
                type="button"
                className="relay-mode"
                aria-pressed={!!batch}
                disabled={busy}
                onClick={toggleBatch}
              >
                <ListChecks size={16} />
                {batch ? '单选' : '多选'}
              </button>
            )}
            <button type="button" className="relay-history" disabled={busy} onClick={toggleLog}>
              {log ? (
                <>
                  <Plus size={15} />
                  发消息
                </>
              ) : (
                <>
                  <ClockCounterClockwise size={16} />
                  往来{channels.length ? ' · ' + channels.length : ''}
                </>
              )}
            </button>
          </>
        ) : undefined
      }
    >
      {log ? (
        <Recent ws={ws} actions={actions} channels={channels} />
      ) : (
        <fieldset
          disabled={busy}
          className="relay-form"
          onKeyDown={(e) => {
            if (
              (e.ctrlKey || e.metaKey) &&
              e.key === 'Enter' &&
              !e.nativeEvent.isComposing &&
              e.keyCode !== 229
            ) {
              e.preventDefault()
              void submit(!connected)
            }
          }}
        >
          {batch ? (
            <MultipleTargets
              ws={ws}
              source={source}
              choices={choices}
              destinations={batch}
              resolve={byId}
              change={(values) => {
                setBatch(values)
                setError('')
              }}
            />
          ) : (
            <>
              <div className="relay-endpoints">
                <div className={'relay-end ' + from}>
                  <AgentIcon agent={from} size={25} />
                  <div>
                    <strong>{names[from]}</strong>
                    <small className="truncate" title={source?.title}>
                      {source?.title ?? '会话不可用'}
                    </small>
                  </div>
                </div>
                <div className="relay-arrow" aria-label={auto ? '往返一次' : '单向发送'}>
                  {auto ? <ArrowsLeftRight size={18} /> : <ArrowRight size={18} />}
                </div>
                <ConversationPicker
                  ws={ws}
                  agent={to}
                  value={targetId}
                  chat={recipient}
                  change={(id) => {
                    select(id)
                    setError('')
                  }}
                />
              </div>
              <div className="relay-targets" role="group" aria-label="接收 Agent">
                {choices.map((a) => (
                  <button
                    key={a}
                    type="button"
                    className={a}
                    onClick={() => choose(a)}
                    aria-pressed={a === to}
                    aria-label={names[a]}
                    title={
                      names[a] +
                      (connected
                        ? ' · ' +
                          (profileFor(a)
                            ? profileFor(a)?.enabled
                              ? '已配置'
                              : '已停用'
                            : status[local.auth[a]])
                        : '')
                    }
                  >
                    <AgentIcon agent={a} size={16} />
                    <span>{short[a]}</span>
                  </button>
                ))}
              </div>
            </>
          )}
          <section className="relay-editor">
            {include ? (
              <div className={'relay-quote ' + from}>
                <div>
                  <Quotes size={15} />
                  {seed.selected ? '选中文字' : '引用回复'}
                  <span>{quote.length.toLocaleString()} 字符</span>
                  <button type="button" onClick={() => expand(!expanded)} aria-expanded={expanded}>
                    {expanded ? '收起' : '展开'}
                  </button>
                  <Button label="移除引用" onClick={() => attach(false)}>
                    <X size={14} />
                  </Button>
                </div>
                <textarea
                  rows={expanded ? 8 : 2}
                  spellCheck={false}
                  aria-label="引用内容"
                  value={quote}
                  onChange={(e) => editQuote(e.target.value)}
                />
              </div>
            ) : (
              !!seed.quote && (
                <button
                  type="button"
                  className="add-quote"
                  onClick={() => {
                    if (!quote) editQuote(seed.quote)
                    attach(true)
                  }}
                >
                  <Quotes size={15} />
                  {seed.selected ? '带上选中文字' : seed.include ? '重新引用回复' : '带上最近回复'}
                </button>
              )
            )}
            <textarea
              ref={input}
              className="relay-note"
              data-autofocus
              rows={3}
              aria-label="发送内容"
              placeholder={
                include && quote.trim()
                  ? defaultTask
                  : batch
                    ? '分别发送相同的任务，每位 Agent 独立回复。'
                    : '想让 ' + names[to] + ' 做什么？'
              }
              value={note}
              onChange={(e) => write(e.target.value)}
              maxLength={maxRelay}
            />
            <div className="relay-presets">
              {presets.map(([label, task]) => (
                <button
                  type="button"
                  key={label}
                  onClick={() => {
                    write((old) => (old.includes(task) ? old : old.trim() ? old.trim() + '\n' + task : task))
                    input.current?.focus()
                  }}
                >
                  {label}
                </button>
              ))}
              <button
                className="relay-preview"
                type="button"
                aria-expanded={preview}
                onClick={() => show(!preview)}
                disabled={empty}
              >
                {preview ? '收起' : '预览'}
                <CaretDown size={12} />
              </button>
            </div>
          </section>
          {preview && !empty && (
            <div className="relay-exact">
              <pre>{payload}</pre>
              <Button
                label="复制发送内容"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(payload)
                    actions.toast('已复制发送内容')
                  } catch {
                    setError('请手动选择文字复制。')
                  }
                }}
              >
                <Copy size={15} />
              </Button>
            </div>
          )}
          {batch ? (
            <p className="relay-info">
              每位 Agent 独立回复，不自动回传。共调用 {routes.length} 次，请避免同时修改同一文件。
            </p>
          ) : connected ? (
            <label className="relay-auto">
              <input
                type="checkbox"
                checked={auto}
                onChange={(e) => automatic(e.target.checked)}
                disabled={!auto && (!!autoReason || !!reason)}
              />
              <span className="relay-toggle" aria-hidden="true" />
              <div>
                <strong>自动回传一次</strong>
                <small>
                  {autoReason ||
                    (auto
                      ? '将最终答复发回 ' + names[from] + ' 再回应一次。共调用两次，可能修改项目。'
                      : '只发送本次文字，不附带草稿、附件或其他记录。')}
                </small>
              </div>
            </label>
          ) : (
            <p className="relay-info">演示模式仅支持添加到输入框。请在桌面版使用直接发送和自动回传。</p>
          )}
          {((auto && profileFor(from)) || routes.some((r) => profileFor(r.agent))) && (
            <p className="relay-destinations">
              API 接收地址 ·{' '}
              {[
                ...new Set(
                  [...routes.map((r) => r.agent), ...(auto ? [from] : [])]
                    .map((a) => profileFor(a))
                    .filter((p) => !!p)
                    .map((p) => new URL(p.base).host),
                ),
              ].join('、')}
            </p>
          )}
          {(error || reason) && (
            <p role="alert" className="relay-error">
              {error || reason}
            </p>
          )}
          <div className="relay-footer">
            {connected && (
              <span title={project.directory} className="truncate">
                {project.name}
              </span>
            )}
            {!batch && (
              <button
                type="button"
                className="draft-relay"
                disabled={!canDraft}
                onClick={() => void submit(true)}
                title="追加到接收方草稿，不会发送或自动回传"
              >
                放入输入框
              </button>
            )}
            {connected && (
              <button
                type="button"
                className="send-relay"
                disabled={!canSend}
                onClick={() => void submit(false)}
                title={macDesktop?'⌘ + Enter':'Ctrl + Enter'}
              >
                {busy ? <span className="spin" /> : <PaperPlaneTilt size={16} />}
                {batch ? '分别发送 · ' + routes.length : '发送给 ' + short[to]}
                <kbd>{macDesktop?'⌘':'Ctrl'} ↵</kbd>
              </button>
            )}
          </div>
        </fieldset>
      )}
    </Modal>
  )
}
