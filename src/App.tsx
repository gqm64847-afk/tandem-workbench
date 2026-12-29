import { useTerminal, type LaunchTerminal } from './Terminal'
import { useHorizontal } from './horizontal'
import { Settings, type SettingsPage } from './Settings'
import { useOptions, shortcutText, comboOf, shortcutFor, visibleAgents, revealAgent } from './customize'
import { RelayDialog, relaySelection, type RelaySeed, type RelayRequest, isLive } from './Relay'
import { History } from './History'
import { Search } from './Search'
import { chooseFolder, isDesktop } from './desktop'
import { webEdition, webPicker, pickWebFolder } from './browser'
import { useWebNavigation, copyWebLink, openWebChat, type Visit } from './webNavigation'
import { preferences, pinsKey, stableId, useSaveWarning, retryWebSave } from './persistence'
import { QuotaBar } from './Controls'
import { changeLayout } from './motion'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  CaretDown,
  Check,
  Columns,
  Chats,
  Folder,
  FolderOpen,
  GearSix,
  GitBranch,
  GitDiff,
  MagnifyingGlass,
  Moon,
  PencilSimple,
  Plus,
  SidebarSimple,
  Sun,
  Trash,
  X,
  Rectangle,
  ArrowsClockwise,
  Copy,
  LinkSimple,
  ArrowSquareOut,
  CaretUp,
  PushPin,
  PushPinSlash,
  ArrowLeft,
  ArrowRight,
} from '@phosphor-icons/react'
import { providerIds } from './store'
import { useWorkspace, type Agent, type Chat } from './workspace'
import { changes, names, agents as demoAgents, seed, type Change } from './data'
import { Brand, Button, AgentIcon, Menu, Modal, Stats, useMedia, usePreference } from './ui'
import { ChatPane } from './ChatPane'
import { LoginPreview } from './Examples'
import { Divider } from './Divider'
import { DraftReview } from './DraftReview'

type Dialog =
  | { kind: 'relay'; seed: RelaySeed }
  | { kind: 'settings'; page?: SettingsPage }
  | { kind: 'new' | 'preview' }
  | { kind: 'search'; agent?: Agent; projectOnly?: boolean }
  | { kind: 'project' }
  | { kind: 'delete' | 'rename'; chat: Chat }
  | { kind: 'changes'; files: Change[] }
export type Workspace = ReturnType<typeof useWorkspace>
type Filter = Agent | 'all'
export type Actions = {
  open: (dialog: Dialog) => void
  relay: (chat: Chat, options?: RelayRequest) => void
  toast: (msg: string) => void
  finding: string
  find: (id: string) => void
  agents: readonly Agent[]
  switchAgent: (agent: Agent, slot?: Agent) => void
  terminal: LaunchTerminal
  create: (agent: Agent, draft?: string) => void
  select: (chat: Chat, match?: { messageId: string; query: string; relayId?: string }) => void
  focus: (agent: Agent) => void
  expand: (agent: Agent) => void
  chatMenu: (chat: Chat) => { text: string; icon: React.ReactNode; onSelect: () => void; danger?: boolean }[]
}
type Jump = { relayId?: string; chatId: string; messageId: string; query: string; key: number }
export default function App() {
  const ws = useWorkspace(seed)
  const { project, projects, pending, local, connected } = ws
  const { sync } = local
  const saveWarning = useSaveWarning()
  useEffect(() => {
    if (sync.lastSync) retryWebSave()
  }, [sync.lastSync])
  const inputPath = useRef<HTMLInputElement>(null)
  const [saving, setSaving] = usePreference<'yes' | 'no'>('saveDrafts', 'yes')
  const prefs = useOptions()
  const [jump, setJump] = useState<Jump>()
  const jumpKey = useRef(0)
  const done = useCallback((key: number) => setJump((j) => (j?.key === key ? undefined : j)), [])
  const pinKey = connected ? pinsKey : 'tandem.demo.pins.v1'
  const [pins, setPins] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(preferences.getItem(pinKey) || '[]'))
    } catch {
      return new Set()
    }
  })
  useLayoutEffect(() => {
    if (!local.bound) return
    const { from, to } = local.bound
    if (!pins.has(from)) return
    const next = new Set(pins)
    next.delete(from)
    next.add(to)
    setPins(next)
    try {
      preferences.setItem(pinKey, JSON.stringify([...next]))
    } catch {
      toast('无法保存置顶状态')
    }
  }, [local.bound])
  const pinned = useCallback((chat: Chat) => pins.has(chat.id) || pins.has(stableId(chat)), [pins])
  function togglePin(chat: Chat) {
    const next = new Set(pins)
    if (pinned(chat)) {
      next.delete(chat.id)
      next.delete(stableId(chat))
    } else next.add(stableId(chat))
    setPins(next)
    try {
      preferences.setItem(pinKey, JSON.stringify([...next]))
    } catch {
      toast('无法保存置顶状态')
    }
  }
  const [allProjects, setAllProjects] = useState(false)
  const [creating, setCreating] = useState(false)
  const shownProjects =
    connected && !allProjects
      ? [project, ...projects.filter((p) => p.id !== project.id)].slice(0, 4)
      : projects
  const [theme, setTheme] = usePreference<'dark' | 'light' | 'system'>('theme', 'dark')
  const light = useMedia('(prefers-color-scheme: light)')
  const activeTheme = theme === 'system' ? (light ? 'light' : 'dark') : theme
  const [layout, setLayout] = usePreference<'split' | 'single'>('layout', 'split')
  const [sendKey, setSendKey] = usePreference<'enter' | 'ctrl'>('send', 'enter')
  const [collapsed, setCollapsed] = usePreference<'yes' | 'no'>('collapsed', 'no')
  const agents: readonly Agent[] = connected ? visibleAgents(providerIds, prefs) : demoAgents
  const [left, setLeft] = usePreference<Agent>('left', 'codex')
  const [right, setRight] = usePreference<Agent>('right', 'claude')
  const [preferred, setFocus] = usePreference<Agent>('focus', 'codex')
  const first = agents.includes(left) ? left : agents[0]
  const second = agents.includes(right) && right !== first ? right : agents.find((a) => a !== first)!
  const panels: Agent[] = [first, second]
  const focus = panels.includes(preferred) ? preferred : first
  const [past, setPast] = useState<Visit[]>([])
  const [future, setFuture] = useState<Visit[]>([])
  function locationNow(): Visit {
    const active = panels.map((a) => project.active[a] || '')
    if (webEdition) {
      active.forEach((id, i) => {
        if (!id.includes(':draft:')) return
        const c = project.chats.find((chat) => chat.id === id)
        if (c) active[i] = stableId(c)
      })
    }
    return { project: project.id, first, second, focus, active }
  }
  const navigation = useWebNavigation(locationNow(), goVisit)
  function recordVisit() {
    if (webEdition) return navigation.record()
    const now = locationNow()
    setPast((stack) => [...stack.slice(-49), now])
    setFuture([])
  }
  function travel(previous: boolean) {
    if (webEdition) return navigation.travel(previous)
    const stack = previous ? past : future
    let pos = stack.length - 1
    while (
      pos >= 0 &&
      (!projects.some((p) => p.id === stack[pos].project) ||
        !agents.includes(stack[pos].first) ||
        !agents.includes(stack[pos].second))
    )
      pos--
    const setSource = previous ? setPast : setFuture
    if (pos < 0) {
      setSource([])
      return
    }
    const target = stack[pos]
    const here = locationNow()
    setSource(stack.slice(0, pos))
    const setOther = previous ? setFuture : setPast
    setOther((stack) => [...stack.slice(-49), here])
    goVisit(target)
  }
  function goVisit(target: Visit) {
    const p = projects.find((p) => p.id === target.project)
    if (!p || !agents.includes(target.first) || !agents.includes(target.second)) return
    if (webEdition) {
      close()
      hideDrawer()
    }
    setJump(undefined)
    find('')
    setAllProjects(false)
    setFilter('all')
    setLeft(target.first)
    setRight(target.second)
    setFocus(target.focus)
    if (p.id !== project.id) ws.selectProject(p.id)
    for (const id of target.active) {
      const c = p.chats.find((c) => c.id === id || (webEdition && stableId(c) === id))
      if (c && p.active[c.agent] !== c.id) ws.openChat(c.id)
    }
  }
  function switchAgent(agent: Agent, slot?: Agent) {
    if (connected && providerIds.includes(agent)) revealAgent(agent)
    if (slot && panels.includes(agent) && slot !== agent) {
      setLeft(second)
      setRight(first)
    } else if (!panels.includes(agent)) {
      if ((slot ?? focus) === first) setLeft(agent)
      else setRight(agent)
    }
    setFocus(agent)
  }
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [notice, setNotice] = useState('')
  const [drawer, setDrawer] = useState(false)
  const [finding, find] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [error, setError] = useState('')
  const [, tick] = useState(0)
  const narrow = useMedia('(max-width: 1080px)')
  const phone = useMedia('(max-width: 855px)')
  const split = layout === 'split' && !phone
  useLayoutEffect(() => {
    if (connected) sync.setVisible(split ? [first, second] : [focus])
  }, [connected, split, first, second, focus, sync.setVisible])
  const strip = useHorizontal(split ? '' : focus + agents.join(','), true)
  const panelHidden = narrow ? !drawer : collapsed === 'yes'
  const alertTimer = useRef<number>(0)
  const sidebar = useRef<HTMLElement>(null)
  const onTop = useRef<HTMLButtonElement>(null)
  const openChats = panels.map((agent) =>
    connected ? local.selected(agent) : project.chats.find((c) => c.id === project.active[agent])!,
  )
  useEffect(() => {
    if (webEdition) document.title = (pending.size ? '● ' : '') + names[focus] + ' · Tandem'
  }, [focus, pending.size])
  const channels = (sync.relays ?? []).filter((r) => r.projectId === project.id)
  const working = channels.filter(isLive).length
  const observed = useRef<Map<string, string>>(new Map())
  useEffect(() => {
    if (!sync.relays) return
    const prior = observed.current
    observed.current = new Map(sync.relays.map((r) => [r.id, r.state + (r.cancelled ? '-cancelled' : '')]))
    if (dialog?.kind === 'relay') return
    for (const r of sync.relays) {
      if (r.projectId !== project.id) continue
      const prev = prior.get(r.id)
      if (!prev || prev === r.state + (r.cancelled ? '-cancelled' : '')) continue
      if (r.state === 'failed') {
        toast(names[r.returned ? r.from : r.to] + ' 未完成回复，可在「往来」查看')
        break
      }
      if (r.auto && r.cancelled && r.reason && !prev.endsWith('-cancelled') && r.state !== 'stopped') {
        toast(r.reason)
        break
      }
      if (r.state === 'completed' && r.returned && project.active[r.from] !== r.fromId) {
        toast(names[r.from] + ' 已回应回传内容，可在「往来」定位')
        break
      }
    }
  }, [sync.relays, project.id, dialog?.kind])
  function relay(chat: Chat, options: RelayRequest = {}) {
    const { message, selection, tab } = options
    const to = options.to ?? message?.relay?.from ?? (first === chat.agent ? second : first)
    const back = message?.relay?.from === to ? message.relay.fromId : undefined
    const recent = chat.messages.findLast((m) => m.role === 'assistant' && m.text.trim())
    open({
      kind: 'relay',
      seed: {
        projectId: project.id,
        from: chat.agent,
        sourceId: chat.id,
        to,
        targetId: back === null ? '' : (back ?? (project.active[to] || '')),
        quote: selection || message?.text || recent?.text || '',
        sourceMessageId: (message ?? recent)?.id,
        include: !!(selection || message?.text),
        selected: !!selection,
        tab,
        addressed: options.addressed,
      },
    })
  }
  function relayCurrent(include: boolean) {
    const range = window.getSelection()
    const selected = range?.anchorNode?.parentElement?.closest<HTMLElement>('.answer')
    const pane = selected?.closest<HTMLElement>('.pane:not([hidden]) .feed')
    const current = openChats.find((c) => c.agent === (pane?.dataset.agent ?? focus))!
    if (range && !range.isCollapsed && !selected && range.anchorNode?.parentElement?.closest('.feed'))
      return toast('请在一条回复内选择要转发的文字')
    if (selected && pane && range && !range.isCollapsed) {
      const text = relaySelection(selected)
      if (!text) return toast('请在一条回复内选择要转发的文字')
      const id = selected.closest<HTMLElement>('.reply')?.dataset.messageId
      return relay(current, { selection: text, message: current.messages.find((m) => m.id === id) })
    }
    relay(current, {
      message: include
        ? current.messages.findLast((m) => m.role === 'assistant' && m.text.trim())
        : undefined,
    })
  }
  function finishRelay(from: Agent, to: Agent, id: string, original?: string, append?: string, total = 1) {
    const change = !panels.includes(to) || project.active[to] !== id || (!split && focus !== to)
    if (change) recordVisit()
    setJump(undefined)
    find('')
    close()
    hideDrawer()
    setFilter('all')
    if (connected) local.receiveRelay(to, id, original, append)
    else {
      const chat = project.chats.find((c) => c.id === id)
      if (chat && append) ws.updateChat(id, { draft: (chat.draft ? chat.draft + '\n\n' : '') + append })
      ws.openChat(id)
    }
    if (!panels.includes(to)) switchAgent(to, from === first ? second : first)
    else setFocus(to)
    if (append)
      requestAnimationFrame(() => document.getElementById('input-' + to)?.focus({ preventScroll: true }))
    toast(
      append
        ? '已追加到 ' + names[to] + ' 输入框'
        : total > 1
          ? '已分别发送给 ' + total + ' 位 Agent，可在往来中查看进度'
          : '已发送给 ' + names[to],
    )
  }
  const isFinding = openChats.some((c) => c.id === finding && (split || focus === c.agent))
  useEffect(() => {
    if (!isFinding) find('')
  }, [isFinding])
  const allChanges = connected
    ? []
    : project.chats.flatMap((c) => c.messages.flatMap((m) => (m.example ? changes[m.example] : [])))
  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset.theme = activeTheme
    root.dataset.motion = prefs.reduced ? 'reduced' : 'normal'
    root.dataset.density = prefs.dense ? 'compact' : 'regular'
    root.dataset.clock = prefs.times ? 'show' : 'hide'
    root.dataset.code = prefs.wrap ? 'wrap' : 'scroll'
    for (const [k, n] of Object.entries({
      font: prefs.font,
      code: prefs.code,
      width: prefs.width,
      side: prefs.side,
    })) {
      if (n) root.style.setProperty('--custom-' + k, n + 'px')
      else root.style.removeProperty('--custom-' + k)
    }
    root.style.setProperty('--custom-line', String(prefs.line))
  }, [activeTheme, prefs])
  useEffect(() => {
    if (filter !== 'all' && !agents.includes(filter)) setFilter('all')
  }, [filter, agents])
  useEffect(() => {
    const id = window.setInterval(() => tick((n) => n + 1), 30000)
    return () => {
      clearInterval(id)
      clearTimeout(alertTimer.current)
    }
  }, [])
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return
      if (e.key === 'Escape' && drawer && !dialog) {
        hideDrawer()
        return
      }
      if (dialog || document.querySelector('[role=menu],dialog[open],.control-pop')) return
      const key = comboOf(e)
      if (!key) return
      if (key === shortcutFor('palette') || key === shortcutFor('terminal')) {
        e.preventDefault()
        if (e.repeat) return
        const chat = openChats.find((c) => c.agent === focus)
        if (!chat) return
        if (key === shortcutFor('palette')) document.getElementById('command-' + chat.agent)?.click()
        else if (connected && !chat.agent.startsWith('api-')) terminal.open(chat)
        else toast('当前会话没有本机交互终端')
        return
      }
      if (key === shortcutFor('relay') && project.id) {
        e.preventDefault()
        relayCurrent(true)
        return
      }
      if (key === shortcutFor('back') || key === shortcutFor('next')) {
        if (
          webEdition &&
          ((key === 'Alt+ArrowLeft' && !navigation.hasBack) ||
            (key === 'Alt+ArrowRight' && !navigation.hasNext))
        )
          return
        e.preventDefault()
        travel(key === shortcutFor('back'))
        return
      }
      if (key === shortcutFor('left') || key === shortcutFor('right')) {
        e.preventDefault()
        const agent = key === shortcutFor('left') ? first : second
        setFocus(agent)
        requestAnimationFrame(() => document.getElementById('input-' + agent)?.focus({ preventScroll: true }))
        return
      }
      if (key === shortcutFor('split') && !phone) {
        e.preventDefault()
        changeLayout(() => setLayout(split ? 'single' : 'split'))
        return
      }
      if (key === shortcutFor('find')) {
        e.preventDefault()
        const pane = document.querySelector<HTMLElement>('.pane.' + focus)
        const input = pane?.querySelector<HTMLInputElement>('.find-bar input')
        if (input) {
          input.select()
          return
        }
        const chatId = pane?.querySelector<HTMLTextAreaElement>('textarea[data-chat]')?.dataset.chat
        if (chatId) find(chatId)
        return
      }
      if (key === shortcutFor('search')) {
        e.preventDefault()
        open({ kind: 'search' })
      } else if (key === shortcutFor('newChat')) {
        e.preventDefault()
        open({ kind: 'new' })
      } else if (key === shortcutFor('settings')) {
        e.preventDefault()
        open({ kind: 'settings' })
      }
    }
    document.addEventListener('keydown', shortcut)
    return () => document.removeEventListener('keydown', shortcut)
  })
  useEffect(() => {
    if (!narrow) setDrawer(false)
  }, [narrow])
  useEffect(() => {
    if (drawer) sidebar.current?.querySelector('button')?.focus()
  }, [drawer])
  function hideDrawer() {
    if (drawer) {
      setDrawer(false)
      requestAnimationFrame(() => onTop.current?.focus())
    }
  }
  function toggleTheme() {
    setTheme(activeTheme === 'dark' ? 'light' : 'dark')
  }
  function showPanel() {
    if (narrow) setDrawer(true)
    else changeLayout(() => setCollapsed('no'))
  }
  function open(d: Dialog) {
    setDialog(d)
    setError('')
  }
  function close() {
    setDialog(null)
  }
  function toast(message: string) {
    setNotice(message)
    clearTimeout(alertTimer.current)
    alertTimer.current = window.setTimeout(() => setNotice(''), 3200)
  }
  function pickProject(id: string) {
    if (id !== project.id) recordVisit()
    setJump(undefined)
    find('')
    ws.selectProject(id)
    setAllProjects(false)
    setFilter('all')
    hideDrawer()
  }
  function select(chat: Chat, match?: { messageId: string; query: string; relayId?: string }) {
    if (
      project.active[chat.agent] !== chat.id ||
      !panels.includes(chat.agent) ||
      (!split && focus !== chat.agent)
    )
      recordVisit()
    setJump(match ? { ...match, chatId: chat.id, key: ++jumpKey.current } : undefined)
    find('')
    close()
    hideDrawer()
    ws.openChat(chat.id)
    setAllProjects(false)
    switchAgent(chat.agent)
    if (filter !== chat.agent) setFilter('all')
    if (!match)
      requestAnimationFrame(() =>
        document.getElementById('input-' + chat.agent)?.focus({ preventScroll: true }),
      )
  }
  function create(agent: Agent, draft?: string) {
    recordVisit()
    setJump(undefined)
    close()
    hideDrawer()
    if (draft && connected) void local.actions.newChat(agent, draft)
    else ws.newChat(agent)
    switchAgent(agent)
    setFilter('all')
    requestAnimationFrame(() => document.getElementById('input-' + agent)?.focus())
  }
  function expand(agent: Agent) {
    changeLayout(() => {
      setFocus(agent)
      setLayout(split ? 'single' : 'split')
    })
  }
  function chatMenu(chat: Chat) {
    return [
      {
        text: pinned(chat) ? '取消置顶' : '置顶会话',
        icon: pinned(chat) ? <PushPinSlash /> : <PushPin />,
        onSelect: () => togglePin(chat),
      },
      ...(webEdition && !chat.id.startsWith('blank:')
        ? [
            { text: '在新标签页打开', icon: <ArrowSquareOut />, onSelect: () => openWebChat(chat) },
            { text: '复制本机会话链接', icon: <LinkSimple />, onSelect: () => copyWebLink(chat, toast) },
          ]
        : []),
      ...(connected && chat.sessionId
        ? [
            {
              text: '复制会话 ID',
              icon: <Copy />,
              onSelect: async () => {
                try {
                  await navigator.clipboard.writeText(chat.sessionId!)
                  toast('会话 ID 已复制')
                } catch {
                  toast('请允许访问剪贴板后重试')
                }
              },
            },
          ]
        : []),
      { text: '重命名会话', icon: <PencilSimple />, onSelect: () => open({ kind: 'rename', chat }) },
      ...(!chat.id.startsWith('blank:') && (!pending.has(chat.id) || !connected)
        ? [
            {
              text: connected ? '隐藏会话' : '删除会话',
              icon: <Trash />,
              danger: true,
              onSelect: () => open({ kind: 'delete', chat }),
            },
          ]
        : []),
    ]
  }
  const launchTarget = useRef(document.querySelector<HTMLMetaElement>('meta[name=tandem-open]')?.content)
  useLayoutEffect(() => {
    const link = navigation.link
    if (!link || !sync.project) return
    const chat = projects.flatMap((p) => p.chats).find((c) => c.id === link.chat || stableId(c) === link.chat)
    if (!chat) {
      const timer = window.setTimeout(() => {
        navigation.consume()
        toast('本机找不到该会话，请检查会话是否已隐藏')
      }, 5000)
      return () => clearTimeout(timer)
    }
    navigation.consume()
    select(chat, link.message ? { messageId: link.message, query: '' } : undefined)
  }, [navigation.link, projects, sync.project])
  useLayoutEffect(() => {
    if (!connected || !sync.project || !launchTarget.current) return
    const [chatId, messageId] = launchTarget.current.split('|')
    const target = projects.flatMap((p) => p.chats).find((c) => c.id === chatId)
    if (!target || !messageId) return
    launchTarget.current = undefined
    select(target, { messageId, query: '' })
  }, [sync.project, connected, projects])
  const terminal = useTerminal(ws, toast)
  const actions: Actions = {
    terminal: terminal.open,
    relay,
    finding,
    find,
    agents,
    switchAgent: (a, slot) => {
      setJump(undefined)
      if (a !== slot) recordVisit()
      switchAgent(a, slot)
    },
    open,
    toast,
    create,
    select,
    focus: setFocus,
    expand,
    chatMenu,
  }
  if (connected && !sync.project)
    return (
      <div className="native-loading">
        <Brand />
        <p>{sync.error || '正在同步本机 Agent 会话…'}</p>
        {sync.error && <button onClick={() => window.location.reload()}>重新连接</button>}
      </div>
    )
  return (
    <div className="app" onDragOver={(e) => e.preventDefault()} onDrop={(e) => e.preventDefault()}>
      <a
        href="#workbench"
        className="skip"
        onClick={
          webEdition
            ? (event) => {
                event.preventDefault()
                document.getElementById('workbench')?.focus()
              }
            : undefined
        }
      >
        前往对话区
      </a>
      {drawer && <div className="scrim" onClick={hideDrawer} />}
      {!panelHidden && (
        <aside
          ref={sidebar}
          className={drawer ? 'drawer' : ''}
          aria-label="项目与会话"
          onKeyDown={(e) => {
            if (!drawer || e.key !== 'Tab') return
            const list = sidebar.current!.querySelectorAll('button')
            if (e.shiftKey && e.target === list[0]) {
              e.preventDefault()
              list[list.length - 1].focus()
            } else if (!e.shiftKey && e.target === list[list.length - 1]) {
              e.preventDefault()
              list[0].focus()
            }
          }}
        >
          <header className="sidebar-head">
            <Brand />
            <Button
              label="收起侧边栏"
              onClick={() => {
                if (narrow) hideDrawer()
                else changeLayout(() => setCollapsed('yes'))
              }}
            >
              {drawer ? <X size={20} /> : <SidebarSimple size={20} />}
            </Button>
          </header>
          <div className="quick">
            <button className="side-item new" onClick={() => open({ kind: 'new' })}>
              <Plus weight="bold" size={18} />
              新建会话<kbd>{shortcutText('newChat')}</kbd>
            </button>
            <button className="side-item search" onClick={() => open({ kind: 'search' })}>
              <MagnifyingGlass size={19} />
              搜索会话<kbd>{shortcutText('search')}</kbd>
            </button>
          </div>
          <nav>
            <section className="projects">
              <div className="side-label">
                <h2>项目</h2>
                <Button
                  label={connected ? '打开本机项目' : '新建项目'}
                  onClick={() => open({ kind: 'project' })}
                >
                  <Plus size={17} />
                </Button>
              </div>
              {shownProjects.map((p) => {
                const active = p.id === project.id
                return (
                  <button
                    key={p.id}
                    className="side-item project"
                    aria-pressed={active}
                    onClick={() => pickProject(p.id)}
                  >
                    {active ? <FolderOpen size={19} weight="duotone" /> : <Folder size={19} />}
                    <span className="truncate" title={p.directory || p.name}>
                      {p.name}
                    </span>
                    <small>{p.chats.length}</small>
                  </button>
                )
              })}
              {connected && projects.length > 4 && (
                <button
                  className="side-item more-projects"
                  onClick={() => setAllProjects(!allProjects)}
                  aria-expanded={allProjects}
                >
                  {allProjects ? <CaretUp size={15} /> : <CaretDown size={15} />}
                  {allProjects ? '收起项目' : '全部项目（' + projects.length + '）'}
                </button>
              )}
            </section>
            <History
              key={project.id}
              ws={ws}
              actions={actions}
              filter={filter}
              setFilter={setFilter}
              pinned={pinned}
              visible={split ? panels : [focus]}
            />
          </nav>
          <footer className="sidebar-footer">
            <button className="side-item settings" onClick={() => open({ kind: 'settings' })}>
              <GearSix size={19} />
              设置
              {!webEdition && (
                <small>
                  {connected ? (local.hub.profiles.length ? 'CLI + API' : '本机 CLI') : '本地演示'}
                </small>
              )}
            </button>
            {webEdition && (
              <button
                className={'web-status' + (sync.error ? ' offline' : '')}
                aria-label="网页版连接与隐私"
                title={(sync.error ? '连接中断' : '已连接 ' + location.host) + ' · 管理浏览器授权'}
                onClick={() => open({ kind: 'settings', page: 'privacy' })}
              >
                <span />
                {sync.error ? '已断开' : '网页版'}
              </button>
            )}
            <Button label={activeTheme === 'dark' ? '切换为浅色' : '切换为深色'} onClick={toggleTheme}>
              {activeTheme === 'dark' ? <Sun size={19} /> : <Moon size={19} />}
            </Button>
          </footer>
        </aside>
      )}
      <main inert={drawer} id="workbench" tabIndex={-1}>
        <header className="topbar">
          {panelHidden && (
            <button
              className="icon-btn show-side"
              ref={onTop}
              aria-label="展开侧边栏"
              title="展开侧边栏"
              onClick={showPanel}
            >
              <SidebarSimple size={21} />
            </button>
          )}
          <div className="travel" role="group" aria-label="会话导航">
            <Button
              label={'后退 (' + shortcutText('back') + ')'}
              disabled={webEdition ? !navigation.hasBack : !past.length}
              onClick={() => travel(true)}
            >
              <ArrowLeft size={17} />
            </Button>
            <Button
              label={'前进 (' + shortcutText('next') + ')'}
              disabled={webEdition ? !navigation.hasNext : !future.length}
              onClick={() => travel(false)}
            >
              <ArrowRight size={17} />
            </Button>
          </div>
          <div className="current">
            <Menu
              label="切换项目"
              title={project.directory || project.name}
              align="left"
              className="current-project"
              items={[
                ...projects.map((p) => ({
                  text:
                    projects.filter((item) => item.name === p.name).length > 1
                      ? p.directory || p.name
                      : p.name,
                  icon: <Folder />,
                  selected: p.id === project.id,
                  onSelect: () => pickProject(p.id),
                })),
                {
                  text: connected ? '打开本机项目' : '新建项目',
                  icon: <Plus />,
                  onSelect: () => open({ kind: 'project' }),
                },
              ]}
            >
              <Folder size={20} weight="regular" />
              <span className="truncate">{project.name}</span>
              <CaretDown size={13} />
            </Menu>
            {project.branch && (
              <span className="branch" title={project.branch}>
                <GitBranch size={17} />
                <span className="truncate">{project.branch}</span>
              </span>
            )}
          </div>
          <div className="top-tools">
            {terminal.trigger}
            <button
              className="change-btn relay-entry"
              aria-label="Agent 互通"
              title={'Agent 互通 · ' + shortcutText('relay') + ' 转发最近回复或选中文字'}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => relayCurrent(false)}
            >
              <Chats size={18} />
              <span>Agent 互通</span>
              {!!working && <b aria-label={working + ' 条进行中'}>{working}</b>}
            </button>
            {panelHidden && (
              <Button
                label={'搜索会话 (' + shortcutText('search') + ')'}
                onClick={() => open({ kind: 'search' })}
              >
                <MagnifyingGlass size={19} />
              </Button>
            )}
            {connected && (
              <button
                className={'change-btn sync-action' + (sync.loading ? ' refreshing' : '')}
                disabled={sync.loading}
                title={'上次同步 ' + new Date(sync.lastSync).toLocaleTimeString() + ' · 点击立即同步'}
                aria-label="同步本机会话"
                onClick={() => {
                  sync.refresh()
                  void local.checkLogin()
                }}
              >
                <ArrowsClockwise size={17} />
                <span>{sync.error ? '重试同步' : sync.loading ? '同步中' : '同步会话'}</span>
              </button>
            )}
            {allChanges.length > 0 && (
              <button
                className="change-btn"
                aria-label="查看项目变更"
                title="查看项目变更"
                onClick={() => open({ kind: 'changes', files: allChanges })}
              >
                <GitDiff size={17} />
                <span>变更</span>
                <b>{allChanges.length}</b>
              </button>
            )}
            {!phone && (
              <div role="group" aria-label="布局" className="toggle layout">
                <button
                  aria-pressed={!split}
                  onClick={() => split && changeLayout(() => setLayout('single'))}
                >
                  <Rectangle size={16} />
                  单栏
                </button>
                <button aria-pressed={split} onClick={() => !split && changeLayout(() => setLayout('split'))}>
                  <Columns size={17} weight="duotone" />
                  分屏
                </button>
              </div>
            )}
          </div>
        </header>
        {!split && (
          <div ref={strip.ref} className="switch-agent" role="group" aria-label="当前 Agent">
            {agents.map((agent) => (
              <button
                key={agent}
                className={agent}
                aria-pressed={agent === focus}
                onClick={() => {
                  if (focus !== agent) recordVisit()
                  setJump(undefined)
                  switchAgent(agent)
                }}
              >
                <AgentIcon agent={agent} size={18} />
                {names[agent]}
                {pending.has(project.active[agent] || '') && <span className="spin" />}
              </button>
            ))}
          </div>
        )}
        <div className={'panes' + (!split ? ' solo' : '')}>
          <ChatPane
            chat={openChats[0]}
            ws={ws}
            actions={actions}
            jump={jump}
            onJumpDone={done}
            ctrl={sendKey === 'ctrl'}
            hidden={!split && focus !== first}
            split={split}
            phone={phone}
          />
          {split && <Divider />}
          <ChatPane
            chat={openChats[1]}
            ws={ws}
            actions={actions}
            jump={jump}
            onJumpDone={done}
            ctrl={sendKey === 'ctrl'}
            hidden={!split && focus !== second}
            split={split}
            phone={phone}
          />
        </div>
        {connected && (local.error || sync.error || local.loginHint) && (
          <div role="status" className="sync-notice">
            <span>{local.error || sync.error || local.loginHint}</span>
            {sync.error ? (
              <button
                onClick={() => {
                  if (!webEdition || sync.expired) location.reload()
                  else {
                    sync.refresh()
                    retryWebSave(true)
                  }
                }}
              >
                重新连接
              </button>
            ) : (
              <Button label="关闭提示" onClick={local.clearError}>
                <X />
              </Button>
            )}
          </div>
        )}
        {webEdition && <DraftReview ws={ws} toast={toast} />}
        {saveWarning && (
          <div role="alert" className="storage-error">
            {saveWarning}
          </div>
        )}
        {ws.storageError && (
          <div role="alert" className="storage-error">
            浏览器无法保存更改，关闭页面后新消息和草稿可能丢失。
          </div>
        )}
        {connected && prefs.quota && <QuotaBar ws={ws} agents={agents} />}
        {terminal.panel}
      </main>
      <div role="status" className={'toast' + (notice ? ' visible' : '')}>
        {notice && (
          <>
            <Check size={16} />
            {notice}
          </>
        )}
      </div>
      {dialog?.kind === 'relay' && (
        <RelayDialog
          ws={ws}
          actions={actions}
          seed={dialog.seed}
          channels={channels}
          close={close}
          finish={finishRelay}
        />
      )}
      {dialog?.kind === 'search' && (
        <Search
          pinned={pinned}
          ws={ws}
          agent={dialog.agent}
          projectOnly={dialog.projectOnly}
          actions={actions}
          close={close}
        />
      )}
      {dialog?.kind === 'new' && (
        <Modal title="新建会话" onClose={close}>
          <p className="muted">在 {project.name} 中选择一个 Agent，开启独立对话。</p>
          <div className="chooser">
            {agents.map((agent) => (
              <button key={agent} onClick={() => create(agent)}>
                <AgentIcon agent={agent} size={28} />
                {names[agent]}
                <Plus />
              </button>
            ))}
          </div>
        </Modal>
      )}
      {dialog?.kind === 'settings' && (
        <Settings
          ws={ws}
          actions={actions}
          close={close}
          initial={dialog.page}
          theme={theme}
          setTheme={setTheme}
          layout={layout}
          setLayout={setLayout}
          sendKey={sendKey}
          setSendKey={setSendKey}
          saving={saving}
          setSaving={setSaving}
        />
      )}
      {(dialog?.kind === 'project' || dialog?.kind === 'rename') && (
        <Modal
          title={dialog.kind === 'project' ? (connected ? '打开本机项目' : '新建项目') : '重命名会话'}
          onClose={close}
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault()
              const val = String(new FormData(e.currentTarget).get('name')).trim()
              if (!val) {
                setError('名称不能为空')
                return
              }
              if (dialog.kind === 'project') {
                if (connected) {
                  setCreating(true)
                  try {
                    const existing = projects.find(
                      (p) =>
                        p.directory?.replace(/[\\/]+$/, '').toLowerCase() ===
                        val.replace(/[\\/]+$/, '').toLowerCase(),
                    )
                    if (existing) pickProject(existing.id)
                    else {
                      await local.actions.addProject(val, focus)
                      recordVisit()
                    }
                    setFilter('all')
                    hideDrawer()
                    close()
                  } catch (e) {
                    setError((e as Error).message)
                  } finally {
                    setCreating(false)
                  }
                  return
                }
                if (projects.some((p) => p.name.toLowerCase() === val.toLowerCase())) {
                  setError('该项目已存在，请换一个名称')
                  return
                }
                recordVisit()
                ws.addProject(val)
                setFilter('all')
                hideDrawer()
              } else ws.renameChat(dialog.chat.id, val)
              close()
            }}
          >
            <label className="field">
              {dialog.kind === 'project' ? (connected ? '本机文件夹路径' : '项目名称') : '会话名称'}
              <input
                ref={inputPath}
                name="name"
                maxLength={connected ? 512 : 60}
                placeholder={connected && dialog.kind === 'project' ? project.directory : undefined}
                defaultValue={dialog.kind === 'rename' ? dialog.chat.title : ''}
                onChange={() => setError('')}
                aria-invalid={!!error}
              />
            </label>
            {(isDesktop || webPicker) && dialog.kind === 'project' && (
              <button
                type="button"
                className="pick-path"
                disabled={creating}
                onClick={async () => {
                  setCreating(true)
                  const field = inputPath.current
                  try {
                    const dir = webPicker ? await pickWebFolder() : await chooseFolder()
                    if (dir && field && field === inputPath.current) {
                      field.value = dir
                      field.focus()
                      field.scrollLeft = field.scrollWidth
                      setError('')
                    }
                  } catch {
                    setError('无法打开文件夹选择器，可手动输入路径。')
                  } finally {
                    setCreating(false)
                  }
                }}
              >
                <FolderOpen size={18} />
                浏览文件夹
              </button>
            )}
            {error && (
              <p role="alert" className="danger">
                {error}
              </p>
            )}
            {dialog.kind === 'project' && (
              <p className="muted">
                {connected
                  ? '输入已有的文件夹绝对路径。两边将使用同一工作目录，分别保存会话。'
                  : '项目仅用于在本地整理会话，不会创建磁盘文件夹。'}
              </p>
            )}
            <div className="form-btns">
              <button type="button" onClick={close}>
                取消
              </button>
              <button className="primary" disabled={creating}>
                {dialog.kind === 'project' ? (connected ? '打开' : '创建') : '保存'}
              </button>
            </div>
          </form>
        </Modal>
      )}
      {dialog?.kind === 'delete' && (
        <Modal title={connected ? '隐藏会话' : '删除会话'} onClose={close}>
          <p>
            {connected
              ? '在此工作台隐藏「' + dialog.chat.title + '」？原始记录会保留，可在设置中恢复。'
              : '确定删除「' + dialog.chat.title + '」吗？该会话的历史消息和草稿将无法恢复。'}
          </p>
          <div className="form-btns">
            <button onClick={close}>取消</button>
            <button
              className="danger-btn"
              onClick={() => {
                if (!connected && pinned(dialog.chat)) togglePin(dialog.chat)
                ws.deleteChat(dialog.chat.id)
                close()
                toast(connected ? '会话已隐藏' : '会话已删除')
              }}
            >
              {connected ? '隐藏' : '删除'}
            </button>
          </div>
        </Modal>
      )}
      {dialog?.kind === 'changes' && (
        <Modal title="文件变更" onClose={close}>
          <p className="diff-total">
            {dialog.files.length} 个文件 · 示例片段 <Stats rows={dialog.files} />
          </p>
          <div className="diff">
            {dialog.files.map((file, i) => (
              <details key={file.file} open={i === 0}>
                <summary>
                  {file.file}
                  <Stats rows={[file]} />
                </summary>
                <pre>
                  {file.lines.map((line, j) => (
                    <span key={j} className={line[0] === '+' ? 'added' : line[0] === '-' ? 'removed' : ''}>
                      {line}
                    </span>
                  ))}
                </pre>
              </details>
            ))}
          </div>
        </Modal>
      )}
      {dialog?.kind === 'preview' && (
        <Modal wide title="登录页预览" onClose={close}>
          <LoginPreview />
        </Modal>
      )}
    </div>
  )
}
