import {
  CaretRight,
  DotsThree,
  FadersHorizontal,
  Folders,
  PushPin,
  Plus,
  Desktop,
  GitBranch,
  TerminalWindow,
  Archive,
} from '@phosphor-icons/react'
import { useState } from 'react'
import { AgentIcon, Button, Menu, usePreference } from './ui'
import { webEdition } from './browser'
import { openWebChat } from './webNavigation'
import { names, relativeTime } from './data'
import type { Actions, Workspace } from './App'
import type { Agent, Chat } from './store'

type Filter = Agent | 'all'
export function History({
  ws,
  actions,
  filter,
  setFilter,
  pinned,
  visible,
}: {
  ws: Workspace
  actions: Actions
  filter: Filter
  setFilter: (value: Filter) => void
  pinned: (chat: Chat) => boolean
  visible: Agent[]
}) {
  const { project, projects, pending } = ws
  const [scope, change] = usePreference<'project' | 'all'>('historyScope', 'project')
  const [folds, store] = usePreference<string>('foldedAgents', '')
  const [more, show] = useState<Partial<Record<Agent, boolean>>>({})
  const closed = new Set(folds.split(',').filter(Boolean))
  function fold(a: Agent) {
    if (closed.has(a)) closed.delete(a)
    else closed.add(a)
    store([...closed].join(','))
  }
  const items = (scope === 'all' ? projects : [project]).flatMap((p) => p.chats.map((c) => ({ c, p })))
  const sources = actions.agents.filter(
    (a) => (filter === 'all' || a === filter) && items.some(({ c }) => c.agent === a),
  )
  return (
    <section className="recent">
      <div className="side-label">
        <h2>{scope === 'all' ? '全部项目会话' : '会话记录'}</h2>
        <Button
          className="scope-switch"
          aria-pressed={scope === 'all'}
          label={scope === 'all' ? '仅显示当前项目的会话' : '显示所有项目的会话'}
          onClick={() => change(scope === 'all' ? 'project' : 'all')}
        >
          <Folders size={17} />
        </Button>
        <Menu
          label="筛选会话"
          className={'icon-btn' + (filter !== 'all' ? ' filtered' : '')}
          items={(['all', ...actions.agents] as const).map((a) => ({
            text: a === 'all' ? '全部会话' : names[a],
            selected: filter === a,
            onSelect: () => {
              setFilter(a)
              if (a !== 'all' && closed.has(a)) fold(a)
            },
            icon: a === 'all' ? <FadersHorizontal /> : <AgentIcon agent={a} size={17} />,
          }))}
        >
          <FadersHorizontal size={17} />
        </Menu>
      </div>
      {sources.map((a) => {
        const rows = items
          .filter(({ c }) => c.agent === a)
          .sort((a, b) => Number(pinned(b.c)) - Number(pinned(a.c)) || b.c.updated - a.c.updated)
        const selected = ({ c }: (typeof rows)[number]) =>
          visible.includes(c.agent) && project.active[c.agent] === c.id
        const searchable = rows.length > 32
        const short = rows.filter(
          (row, i) =>
            i < 4 || ((!searchable || i < 12) && pinned(row.c)) || selected(row) || pending.has(row.c.id),
        )
        const expanded = !closed.has(a)
        return (
          <section className={'agent-history ' + a} aria-label={names[a] + ' 会话分组'} key={a}>
            <div className="history-heading">
              <button
                aria-expanded={expanded}
                aria-label={(expanded ? '收起' : '展开') + names[a] + ' 会话'}
                onClick={() => fold(a)}
              >
                <CaretRight className="group-chevron" size={12} weight="bold" />
                <AgentIcon agent={a} size={17} />
                <span className="truncate">{names[a]}</span>
                <small>{rows.length}</small>
                {!expanded && rows.some(({ c }) => pending.has(c.id)) && <span className="spin" />}
              </button>
              <Button
                label={'在当前项目新建 ' + names[a] + ' 会话'}
                onClick={() => {
                  if (!expanded) fold(a)
                  actions.create(a)
                }}
              >
                <Plus size={15} />
              </Button>
            </div>
            {expanded && (
              <div className="group-sessions">
                {(!searchable && more[a] ? rows : short).map(({ c, p }) => {
                  const active = selected({ c, p })
                  const hasDraft = !!(c.draft || c.files.length)
                  const source =
                    c.agySource === 'desktop'
                      ? '桌面端记录'
                      : c.agySource === 'archive'
                        ? '历史记录'
                        : c.agyParent
                          ? '独立续聊'
                          : c.agySource === 'cli'
                            ? '命令行会话'
                            : ''
                  const SourceIcon =
                    c.agySource === 'desktop'
                      ? Desktop
                      : c.agySource === 'archive'
                        ? Archive
                        : c.agyParent
                          ? GitBranch
                          : TerminalWindow
                  return (
                    <div key={c.id} className={'history-row ' + c.agent + (active ? ' selected' : '')}>
                      <button
                        className="side-item history"
                        aria-pressed={active}
                        onClick={(event) => {
                          if (webEdition && (event.ctrlKey || event.metaKey) && !c.id.startsWith('blank:'))
                            return openWebChat(c)
                          actions.select(c)
                        }}
                        onAuxClick={(event) => {
                          if (webEdition && event.button === 1 && !c.id.startsWith('blank:')) {
                            event.preventDefault()
                            openWebChat(c)
                          }
                        }}
                        title={[names[c.agent], source, c.title, p.directory || p.name]
                          .filter(Boolean)
                          .join(' · ')}
                      >
                        {pinned(c) && (
                          <PushPin
                            weight="fill"
                            size={13}
                            className="pin-indicator"
                            aria-label="已置顶"
                            aria-hidden={false}
                          />
                        )}
                        {source && !pinned(c) && (
                          <SourceIcon
                            className="agy-history-kind"
                            size={14}
                            aria-label={source}
                            aria-hidden={false}
                          />
                        )}
                        <span className="thread-name">
                          <span className="truncate">{c.title}</span>
                          {scope === 'all' && <span className="thread-project truncate">{p.name}</span>}
                        </span>
                        {c.permission ? (
                          <small style={{ color: 'var(--agent)' }}>待授权</small>
                        ) : pending.has(c.id) ? (
                          <span className="spin" aria-label="正在回复" />
                        ) : (
                          <small>{hasDraft ? '草稿' : c.updated ? relativeTime(c.updated) : '新建'}</small>
                        )}
                      </button>
                      <Menu
                        className="icon-btn row-menu"
                        label={'管理 ' + c.title}
                        items={() => actions.chatMenu(c)}
                      >
                        <DotsThree size={20} weight="bold" />
                      </Menu>
                    </div>
                  )
                })}
                {searchable ? (
                  <button
                    className="history-more"
                    aria-haspopup="dialog"
                    onClick={() =>
                      actions.open({ kind: 'search', agent: a, projectOnly: scope === 'project' })
                    }
                  >
                    查看全部 {rows.length} 条会话
                  </button>
                ) : (
                  short.length < rows.length && (
                    <button
                      className="history-more"
                      aria-expanded={!!more[a]}
                      onClick={() => show({ ...more, [a]: !more[a] })}
                    >
                      {more[a] ? '收起较早会话' : '另有 ' + (rows.length - short.length) + ' 条会话'}
                    </button>
                  )
                )}
              </div>
            )}
          </section>
        )
      })}
      {!sources.length && (
        <p className="no-history">
          {scope === 'project' ? '当前项目' : ''}还没有{filter === 'all' ? '' : names[filter]}会话
        </p>
      )}
    </section>
  )
}
