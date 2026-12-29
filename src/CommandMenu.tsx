import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
  type KeyboardEvent,
} from 'react'
import {
  ArrowBendDownLeft,
  ArrowClockwise,
  ArrowUpRight,
  ArrowsInLineVertical,
  BookOpen,
  BookmarkSimple,
  ChatCircle,
  PlusCircle,
  CircleHalf,
  ClockCounterClockwise,
  Code,
  Columns,
  Command,
  GearSix,
  Lightbulb,
  MagnifyingGlass,
  Paperclip,
  Plugs,
  Sparkle,
  TerminalWindow,
  Wrench,
  X,
} from '@phosphor-icons/react'
import {
  actionsFor,
  commandAction,
  commandTrigger,
  entryFor,
  filterEntries,
  type Entry,
  type Filter,
  type Inventory,
} from './commands'
import { names } from './data'
import { AgentIcon, Button } from './ui'
import type { Actions, Workspace } from './App'
import { useOptions, shortcutText } from './customize'
import { request } from './native'
import type { Chat } from './store'
import { CompactDialog } from './CompactDialog'
import { promptItems } from './Prompts'

const tabs: Record<Filter, string> = { all: '全部', action: '常用', skill: '技能', tool: '工具' }
const figures: Record<string, typeof Sparkle> = {
  compact: ArrowsInLineVertical,
  tools: Wrench,
  skills: Sparkle,
  terminal: TerminalWindow,
  new: PlusCircle,
  model: CircleHalf,
  effort: Lightbulb,
  attach: Paperclip,
  find: MagnifyingGlass,
  search: MagnifyingGlass,
  history: ClockCounterClockwise,
  relay: ChatCircle,
  split: Columns,
  settings: GearSix,
  help: BookOpen,
  handoff: BookOpen,
}
const modeHint: Record<Filter, string> = {
  all: '输入命令或搜索技能',
  action: '查找常用操作',
  skill: '搜索技能和原生命令',
  tool: '搜索工具或 MCP 服务',
}
const serviceEnabled = !!document.querySelector('meta[name=tandem-commands]')
type Open = {
  id: string
  from: number
  to: number
  manual: boolean
  mode: Filter
  query: string
  draft: string
}
type Props = {
  ws: Workspace
  chat: Chat
  actions: Actions
  input: RefObject<HTMLTextAreaElement | null>
  uploader: RefObject<HTMLInputElement | null>
  phone: boolean
  hidden: boolean
}
export function useCommands({ ws, chat, actions, input, uploader, phone, hidden }: Props) {
  const { id, agent, draft } = chat
  const key = ws.project.id + '|' + id
  const [state, set] = useState<Open>()
  const [pos, highlight] = useState(0)
  const [received, update] = useState<{ key: string; data: Inventory }>()
  const [loading, load] = useState(false)
  const [iteration, bump] = useState(0)
  const [dialog, show] = useState<{ id: string; extract: boolean }>()
  const root = useRef<HTMLDivElement>(null),
    finder = useRef<HTMLInputElement>(null)
  const prefs = useOptions()
  const active = state?.id === id && state.draft === chat.draft && !hidden ? state : undefined
  const open = !!active
  const mode = active?.mode ?? 'all',
    query = active?.query ?? ''
  const tools = mode === 'tool'
  const native = ws.connected && serviceEnabled
  const cli = native && !agent.startsWith('api-')
  const basic = useMemo(
    () =>
      actionsFor(agent, native, !!chat.sessionId, phone).filter(
        (item) => item.name !== 'stop' || ws.pending.has(id),
      ),
    [agent, native, chat.sessionId, phone, ws.pending.has(id)],
  )
  const inventory = received?.key === key ? received.data : undefined
  const items = useMemo(() => {
    if (!open) return []
    const extra = (inventory?.entries ?? [])
      .filter((e) => e.kind !== 'command' || !basic.some((b) => b.name === e.name))
      .map((e) => entryFor(e, agent))
    const prompts: Entry[] = promptItems(prefs.prompts, agent).map((p) => ({
      kind: 'prompt',
      name: p.label,
      title: p.label,
      detail: p.text,
      source: '提示词',
      insert: p.text,
    }))
    return filterEntries([...basic, ...extra, ...prompts], mode, query)
  }, [basic, agent, inventory, mode, query, open, prefs.prompts])
  const selected = Math.min(pos, items.length - 1)
  const current = items[selected]
  const listId = 'commands-' + agent
  const target = current ? listId + '-' + selected : undefined
  const pending = ws.pending.has(id) || !!chat.compacting
  useEffect(() => {
    set(undefined)
    show(undefined)
    bump(0)
  }, [id, hidden])
  useEffect(() => {
    if (!open || !cli) {
      load(false)
      bump(0)
      return
    }
    const abort = new AbortController()
    load(true)
    const timer = window.setTimeout(
      () => {
        void request<Inventory>(
          'commands',
          {
            agent,
            chatId: id.startsWith('blank:') ? null : id,
            projectId: ws.project.id,
            refresh: iteration > 0,
            tools,
          },
          abort.signal,
        )
          .then((data) => {
            if (!abort.signal.aborted) update({ key, data })
          })
          .catch((e) => {
            if (!abort.signal.aborted) update({ key, data: { entries: [], note: e.message } })
          })
          .finally(() => {
            if (!abort.signal.aborted) load(false)
          })
      },
      iteration || tools ? 0 : 110,
    )
    return () => {
      clearTimeout(timer)
      abort.abort()
    }
  }, [open, cli, key, iteration, agent, id, ws.project.id, tools])
  useEffect(() => {
    if (!open) return
    function outside(event: PointerEvent) {
      const el = event.target as Node
      if (
        !root.current?.contains(el) &&
        el !== input.current &&
        !(el instanceof Element && el.closest('[aria-controls="' + listId + '"]'))
      )
        set(undefined)
    }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [open, input, listId])
  useLayoutEffect(() => {
    if (active?.manual) finder.current?.focus({ preventScroll: true })
  }, [active?.manual, mode])
  useLayoutEffect(() => {
    if (!target) return
    const node = document.getElementById(target)
    const box = node?.parentElement
    if (!box || !node) return
    if (node.offsetTop < box.scrollTop) box.scrollTop = node.offsetTop
    else if (node.offsetTop + node.offsetHeight > box.scrollTop + box.clientHeight)
      box.scrollTop = node.offsetTop + node.offsetHeight - box.clientHeight
  }, [target, mode, query, items.length])
  function close() {
    set(undefined)
    highlight(0)
  }
  function focus(offset?: number) {
    requestAnimationFrame(() => {
      const area = input.current
      if (!area || area.dataset.chat !== id || document.querySelector('dialog[open]')) return
      area.focus({ preventScroll: true })
      if (offset !== undefined) area.setSelectionRange(offset, offset)
    })
  }
  function launch(mode: Filter = 'all', source?: Open) {
    const area = input.current
    highlight(0)
    const from = area?.selectionStart ?? draft.length
    set(
      source
        ? { ...source, manual: true, mode, query: '' }
        : { id, mode, manual: true, query: '', from, to: area?.selectionEnd ?? from, draft },
    )
  }
  function edited(value: string, at: number) {
    const trigger = commandTrigger(value, at)
    if (
      !trigger ||
      (trigger.mode === 'skill' ? !prefs.dollar || (!cli && !prefs.prompts.length) : !prefs.slash)
    ) {
      close()
      return
    }
    set({ id, manual: false, ...trigger, draft: value })
    highlight(0)
  }
  function replace(text: string, where?: Open) {
    const start = where?.from ?? 0,
      end = where?.to ?? draft.length
    let before = draft.slice(0, start),
      after = draft.slice(end)
    if (before && !/\s$/.test(before) && text) before += ' '
    if (after && text && !/^\s/.test(after) && !/\s$/.test(text)) text += ' '
    if (text && text.endsWith(' ') && after.startsWith(' ')) after = after.slice(1)
    const next = before + text + after
    if (next !== draft) ws.updateChat(id, { draft: next })
    return before.length + text.length
  }
  function choose(item: Entry, source = active) {
    if (item.kind !== 'action') {
      const offset = replace(item.insert || '', source)
      close()
      focus(offset)
      return
    }
    if (['skills', 'tools', 'help'].includes(item.name)) {
      launch(
        item.name === 'help' ? 'action' : item.name === 'skills' ? 'skill' : 'tool',
        source ?? { id, manual: true, mode: 'all', draft, query: '', from: 0, to: draft.length },
      )
      return
    }
    if (item.name === 'compact' || item.name === 'handoff') {
      if (pending || chat.inTerminal) {
        actions.toast(chat.inTerminal ? '请先结束当前会话的原生终端' : '请等待当前任务结束')
        return
      }
    }
    if (!source || !source.manual || (/^[/／]/.test(source.draft) && source.from === 0 && source.to > 0))
      replace('', source)
    close()
    switch (item.name) {
      case 'new':
        actions.create(agent)
        break
      case 'compact':
      case 'handoff':
        show({ id, extract: item.name === 'handoff' })
        break
      case 'terminal':
        actions.terminal(chat)
        break
      case 'model':
      case 'effort': {
        const button = input.current
          ?.closest('.composer')
          ?.querySelector<HTMLButtonElement>(
            item.name === 'model' ? '.runtime-options .model' : '.effort-button',
          )
        if (button) button.click()
        else actions.toast('当前模型未提供推理强度选项')
        break
      }
      case 'attach':
        uploader.current?.click()
        break
      case 'find':
        actions.find(id)
        break
      case 'search':
        actions.open({ kind: 'search' })
        break
      case 'history':
        actions.open({ kind: 'search', agent })
        break
      case 'relay':
        actions.relay(chat)
        break
      case 'split':
        actions.expand(agent)
        break
      case 'stop':
        ws.stop(id)
        break
      case 'usage': {
        const quota = document.querySelector<HTMLButtonElement>('.usage-button.' + agent)
        if (quota) quota.click()
        else actions.toast('请在设置中打开底部额度栏')
        break
      }
      case 'settings':
        actions.open({ kind: 'settings' })
        break
    }
  }
  function intercept() {
    const action = prefs.slash ? commandAction(draft, basic) : undefined
    if (action) {
      choose(action, active)
      return true
    }
    if (active && !active.manual && current) {
      choose(current)
      return true
    }
    if (active && !active.manual) {
      actions.toast('未匹配到命令，按 Esc 收起后可作为普通文字发送')
      return true
    }
    return false
  }
  function handle(e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) {
    if (!active || e.nativeEvent.isComposing || e.keyCode === 229 || e.altKey || e.shiftKey) return false
    if (e.key === 'Escape') {
      close()
      focus()
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (items.length) highlight((selected + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length)
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      if (e.key === 'Tab' && current?.kind === 'action' && !active.manual) {
        const offset = replace('/' + current.name, active)
        close()
        focus(offset)
      } else if (current) choose(current)
      else if (e.key === 'Tab') {
        close()
        return false
      } else if (!loading) actions.toast('没有匹配的命令')
    } else return false
    e.preventDefault()
    e.stopPropagation()
    return true
  }
  const button = (
    <button
      type="button"
      id={'command-' + agent}
      className={'icon-btn command-open' + (open ? ' selected' : '')}
      aria-expanded={open}
      aria-controls={listId}
      aria-label={names[agent] + ' 命令与技能'}
      title={'命令、技能与工具 · ' + shortcutText('palette')}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        if (open) {
          close()
          focus()
        } else launch()
      }}
    >
      <span>/</span>
    </button>
  )
  const menu = active && (
    <div
      ref={root}
      className="command-pop"
      onMouseDown={(e) => {
        if (e.target !== finder.current) e.preventDefault()
      }}
    >
      <div className="command-top">
        <AgentIcon size={17} agent={agent} />
        <div className="command-tabs" aria-label="命令分类" role="group">
          {(Object.keys(tabs) as Filter[])
            .filter((t) => cli || t !== 'tool')
            .map((t) => (
              <button
                key={t}
                aria-pressed={mode === t}
                onClick={() => {
                  highlight(0)
                  set({ ...active, mode: t, query: '', manual: true })
                }}
              >
                {tabs[t]}
              </button>
            ))}
        </div>
        <span className="command-spacer" />
        {cli && (
          <Button
            label="重新读取技能与工具"
            title="启动当前项目的 CLI，重新读取技能和 MCP 工具"
            disabled={loading}
            onClick={() => bump((n) => n + 1)}
          >
            {loading ? <span className="spin" /> : <ArrowClockwise size={16} />}
          </Button>
        )}
        <Button
          label="收起命令菜单"
          onClick={() => {
            close()
            focus()
          }}
        >
          <X size={15} />
        </Button>
      </div>
      {active.manual && (
        <label className="command-query">
          <MagnifyingGlass size={16} />
          <input
            ref={finder}
            aria-label="搜索命令和技能"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={target}
            value={query}
            placeholder={modeHint[mode]}
            onChange={(e) => {
              set({ ...active, query: e.target.value })
              highlight(0)
            }}
            onKeyDown={handle}
          />
          <small>{items.length}</small>
        </label>
      )}
      {active.manual && mode === 'action' && !query && (
        <p className="command-note help">
          按 Tab 补全命令，按 Esc 收起。
          {cli ? '输入 $ 查找技能，原生终端提供 CLI 的完整交互界面。' : '可使用工作台操作和常用提示词。'}
        </p>
      )}
      <div className="command-list" id={listId} role="listbox" aria-label={names[agent] + ' 可用命令'}>
        {items.map((item, i) => {
          const Icon =
            item.kind === 'action'
              ? (figures[item.name] ?? Command)
              : item.kind === 'tool'
                ? Plugs
                : item.kind === 'command'
                  ? Code
                  : item.kind === 'prompt'
                    ? BookmarkSimple
                    : Sparkle
          return (
            <button
              key={item.kind + item.name + i}
              id={listId + '-' + i}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={i === selected}
              onPointerMove={(e) => {
                if (e.pointerType === 'mouse' && (e.movementX || e.movementY)) highlight(i)
              }}
              onClick={() => choose(item)}
              title={[item.title, item.detail, item.tags].filter(Boolean).join('\n')}
            >
              <span className="command-figure">
                <Icon size={17} />
              </span>
              <span className="command-line">
                <span className="command-name">
                  <b className="truncate">{item.kind === 'action' ? '/' + item.name : item.title}</b>
                  {item.kind === 'action' ? (
                    <em>{item.title}</em>
                  ) : (
                    <small className="truncate">{item.source}</small>
                  )}
                </span>
                <span className="command-hint truncate">{item.detail}</span>
              </span>
              <ArrowBendDownLeft className="command-return" size={15} />
            </button>
          )
        })}
      </div>
      {!items.length && (
        <div className="command-empty">
          {loading ? (
            <>
              <span className="spin" />
              正在读取 {names[agent]}…
            </>
          ) : query ? (
            '没有匹配的命令，试试其他关键词'
          ) : tools ? (
            '未发现已连接的 MCP 工具'
          ) : (
            '暂无可见技能'
          )}
        </div>
      )}
      {!loading && (mode === 'tool' || mode === 'skill') && (inventory?.note || !items.length) && (
        <p className="command-note">
          {inventory?.note || (cli ? '可刷新读取项目插件，或在原生终端查看。' : '可在设置中添加提示词。')}
        </p>
      )}
      <div className="command-foot">
        <span>
          <kbd>↑↓</kbd> 选择
        </span>
        <span>
          <kbd>↵</kbd> {current?.kind === 'action' ? '打开' : '填入'}
        </span>
        <span>
          <kbd>Esc</kbd> 收起
        </span>
        {cli && (
          <button onClick={() => choose(basic.find((b) => b.name === 'terminal')!)}>
            <TerminalWindow size={14} />
            原生终端
            <ArrowUpRight size={12} />
          </button>
        )}
      </div>
    </div>
  )
  return {
    button,
    menu,
    handle,
    edited,
    close,
    intercept,
    native,
    target,
    controls: open ? listId : undefined,
    dialog:
      dialog?.id === id && !hidden ? (
        <CompactDialog
          key={'compact-' + id}
          ws={ws}
          chat={chat}
          actions={actions}
          extract={dialog.extract}
          close={() => {
            show(undefined)
            focus()
          }}
        />
      ) : null,
  }
}
