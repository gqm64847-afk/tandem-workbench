import { profileFor } from './providers'
import { needsContinuation } from './agy-context'
import { Check, CaretDown } from '@phosphor-icons/react'
import type { Workspace } from './App'
import type { Agent, Chat } from './store'
import { AgentIcon } from './ui'
import { names } from './data'

export type Destination = { agent: Agent; key: string }

type ConversationProps = {
  ws: Workspace
  agent: Agent
  value: string
  chat?: Chat
  change: (id: string) => void
  multiple?: boolean
}
export function ConversationPicker({ ws, agent, value, chat, change, multiple }: ConversationProps) {
  const { project, connected } = ws
  const choices = project.chats.filter((c) => c.agent === agent)
  const title = chat?.title ?? (value ? '会话不可用' : '新建独立会话')
  return (
    <label className={'relay-end receiver ' + agent}>
      {!multiple && <AgentIcon agent={agent} size={25} />}
      <div>
        {!multiple && <strong>{names[agent]}</strong>}
        <small className="truncate" title={title}>
          {title}
        </small>
      </div>
      <CaretDown size={15} />
      <select
        aria-label={multiple ? names[agent] + ' 接收会话' : '接收会话'}
        value={value}
        onChange={(e) => change(e.target.value)}
      >
        {connected && <option value="">新建独立会话</option>}
        {value && !chat && (
          <option value={value} disabled>
            会话不可用
          </option>
        )}
        {choices.map((c) => (
          <option key={c.id} value={c.id}>
            {(c.id === project.active[agent] ? '当前 · ' : '') +
              c.title +
              (needsContinuation(c) ? ' · 需先续聊' : '') +
              (ws.pending.has(c.id) ? ' · 回复中' : '')}
          </option>
        ))}
      </select>
    </label>
  )
}

type MultipleProps = {
  ws: Workspace
  source?: Chat
  choices: readonly Agent[]
  destinations: Destination[]
  change: (values: Destination[]) => void
  resolve: (agent: Agent, key: string) => Chat | undefined
}
export function MultipleTargets({ ws, source, choices, destinations, change, resolve }: MultipleProps) {
  return (
    <section className="relay-multi" aria-label="分别发送给多位 Agent">
      <div className="relay-origin">
        {source && (
          <>
            <AgentIcon agent={source.agent} size={17} />
            {names[source.agent]}
            <small className="truncate">{source.title}</small>
          </>
        )}
        <span>已选 {destinations.length} 位</span>
      </div>
      {choices.map((agent) => {
        const auth = ws.local.auth[agent]
        const inactive =
          auth === 'missing' ? (profileFor(agent) ? '已停用' : '未安装') : auth === 'login' ? '需登录' : ''
        const picked = destinations.find((t) => t.agent === agent)
        const selected = !!picked
        const key = picked?.key ?? ws.project.active[agent] ?? ''
        const chat = resolve(agent, key)
        return (
          <div key={agent} className={'relay-route ' + agent} data-selected={selected}>
            <button
              type="button"
              disabled={!!inactive && !selected}
              aria-label={names[agent]}
              aria-pressed={selected}
              onClick={() => {
                change(
                  selected
                    ? destinations.filter((t) => t.agent !== agent)
                    : [...destinations, { agent, key }],
                )
              }}
            >
              <span aria-hidden="true">{selected && <Check size={11} weight="bold" />}</span>
              <AgentIcon agent={agent} size={16} />
              <span className="truncate">{names[agent]}</span>
            </button>
            {selected ? (
              <ConversationPicker
                multiple
                ws={ws}
                agent={agent}
                value={key}
                chat={chat}
                change={(value) =>
                  change(destinations.map((t) => (t.agent === agent ? { agent, key: value } : t)))
                }
              />
            ) : (
              <small
                className="truncate"
                onClick={() => {
                  if (!inactive) change([...destinations, { agent, key }])
                }}
              >
                {inactive || chat?.title || '新建独立会话'}
              </small>
            )}
          </div>
        )
      })}
    </section>
  )
}
