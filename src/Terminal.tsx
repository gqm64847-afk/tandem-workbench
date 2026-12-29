import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import {
  ArrowsInSimple,
  ArrowsOutSimple,
  Minus,
  Plus,
  TerminalWindow,
  X,
  Copy,
  Check,
  ArrowClockwise,
} from '@phosphor-icons/react'
import { AgentIcon, Button } from './ui'
import { isAcp } from './providers'
import { names } from './data'
import { request } from './native'
import type { Agent, Chat } from './store'
import type { Workspace } from './App'
import '@xterm/xterm/css/xterm.css'

type Meta = {
  id: string
  chatId: string | null
  projectId: string
  agent: Agent
  resumed: boolean
  importId?: string
  exit?: number | null
}
type Link = Meta & { hint?: string; label?: string }
type Screen = { data: string; cursor: number; reset: boolean; exit: number | null }
export type LaunchTerminal = (chat: Chat, hint?: string) => void
const api = <T,>(data: object, signal?: AbortSignal) => request<T>('terminal', data, signal)

export function useTerminal(ws: Workspace, toast: (text: string) => void) {
  const [items, set] = useState<Link[]>([])
  const [front, show] = useState('')
  const [busy, wait] = useState(false)
  const once = useRef(false)
  const ui = useRef<HTMLDialogElement>(null)
  const [maximize, expand] = useState(false)
  const [closing, confirm] = useState('')
  const entry = items.find((it) => it.id === front)
  const connected = ws.connected && !!document.querySelector('meta[name=tandem-commands]')
  const current = useRef(ws)
  current.current = ws
  useEffect(() => {
    if (!connected || once.current) return
    once.current = true
    void request<{ items: Link[] }>('terminals')
      .then((result) => {
        set((prev) => [...prev, ...result.items.filter((t) => !prev.some((s) => s.id === t.id))])
      })
      .catch(() => {})
  }, [connected])
  useEffect(() => {
    const dialog = ui.current
    if (!dialog) return
    if (front && !dialog.open) dialog.showModal()
    if (!front && dialog.open) dialog.close()
  }, [front])
  useEffect(() => {
    confirm('')
  }, [front])
  function open(chat: Chat, hint?: string) {
    if (busy) return
    const chatId = chat.id.startsWith('blank:') ? null : chat.id
    const agent = chat.agent,
      projectId = ws.project.id
    const target = items.find(
      (t) => t.agent === agent && t.chatId === chatId && t.projectId === projectId && t.exit == null,
    )
    if (target) {
      if (hint) set((old) => old.map((t) => (t.id === target.id ? { ...t, hint } : t)))
      show(target.id)
      return
    }
    if (ws.pending.has(chat.id) || chat.compacting) return toast('请等当前会话的任务结束后再打开终端')
    wait(true)
    void api<Meta>({ action: 'open', chatId, projectId, agent, cols: 106, rows: 30 })
      .then((meta) => {
        set((old) => [...old.filter((t) => t.id !== meta.id), { ...meta, hint, label: chat.title }])
        show(meta.id)
        current.current.local.sync.refresh()
      })
      .catch((err) => toast(err.message))
      .finally(() => wait(false))
  }
  function exit(id: string, code: number) {
    set((old) => old.map((t) => (t.id === id ? { ...t, exit: code } : t)))
    current.current.local.sync.refresh()
  }
  function close(tab: Link) {
    if (tab.exit == null && closing !== tab.id) {
      confirm(tab.id)
      return
    }
    void api({ action: 'close', id: tab.id })
      .then(() => {
        set((prev) => prev.filter((t) => t.id !== tab.id))
        if (tab.id === front) show(items.find((t) => t.id !== tab.id)?.id || '')
        confirm('')
        current.current.local.sync.refresh()
      })
      .catch((err) => toast(err.message))
  }
  const project = ws.projects.find((p) => p.id === entry?.projectId)
  const trigger = connected && !!(items.length || busy) && (
    <button
      className="change-btn console-trigger"
      onClick={() => show(items.at(-1)?.id || '')}
      aria-label="显示原生终端"
      title="显示原生终端"
    >
      {busy ? <span className="spin" /> : <TerminalWindow size={18} />} <b>{items.length || '…'}</b>
    </button>
  )
  const panel = connected && items.length > 0 && (
    <dialog
      ref={ui}
      className={'console-dialog' + (maximize ? ' expanded' : '')}
      aria-label="Agent 原生终端"
      onCancel={(e) => {
        e.preventDefault()
        if (closing) confirm('')
      }}
    >
      <div className="console-top">
        <div className="console-tabs" role="tablist" aria-label="原生会话">
          {items.map((tab) => (
            <button
              type="button"
              role="tab"
              aria-selected={front === tab.id}
              key={tab.id}
              onClick={() => show(tab.id)}
              title={names[tab.agent] + ' · ' + (tab.label || '原生终端')}
            >
              <AgentIcon agent={tab.agent} size={17} />
              {names[tab.agent]}
              <span className="truncate">{tab.label || ''}</span>
              {tab.exit != null && <small>已结束</small>}
            </button>
          ))}
        </div>
        <Button label="收起终端，保持运行" onClick={() => show('')}>
          <Minus />
        </Button>
        <Button label={maximize ? '还原终端' : '最大化终端'} onClick={() => expand(!maximize)}>
          {maximize ? <ArrowsInSimple /> : <ArrowsOutSimple />}
        </Button>
        {entry && (
          <Button label="关闭当前终端" onClick={() => close(entry)}>
            <X />
          </Button>
        )}
      </div>
      {entry && (
        <div className="console-identity">
          <TerminalWindow size={16} />
          <strong>{entry.importId ? '导入桌面会话' : entry.resumed ? '接续原生会话' : '独立原生会话'}</strong>
          <span className="truncate" title={project?.directory}>
            {project?.directory || project?.name}
          </span>
          <span className="console-status">
            {entry.exit != null
              ? '已结束'
              : isAcp(entry.agent)
                ? 'ACP 历史仅显示工作台消息'
                : '沿用 CLI 的权限与配置'}
          </span>
        </div>
      )}
      {entry?.importId && (
        <div className="agy-import">
          <span>
            完成首次设置后输入 <code>/resume</code>，按 Tab 切到 Other。搜索会话编号，核对标题后按 Enter 和 Y
            导入副本。
          </span>
          <button
            type="button"
            title={entry.importId}
            onClick={() => {
              void navigator.clipboard.writeText(entry.importId!).then(
                () => toast('已复制会话编号'),
                () => toast('无法访问剪贴板'),
              )
            }}
          >
            <Copy size={14} />
            复制编号
          </button>
        </div>
      )}
      {items.map((tab) => (
        <TerminalScreen tab={tab} active={front === tab.id} key={tab.id} onExit={exit} />
      ))}
      {entry && closing === front && (
        <div className="console-confirm" role="alert">
          <span>关闭会中断这个终端里的任务。收起后可以继续运行。</span>
          <button onClick={() => confirm('')}>取消</button>
          <button className="danger" onClick={() => close(entry)}>
            结束终端
          </button>
        </div>
      )}
    </dialog>
  )
  return { open, trigger, panel }
}

function TerminalScreen({
  tab,
  active,
  onExit,
}: {
  tab: Link
  active: boolean
  onExit: (id: string, code: number) => void
}) {
  const { id, agent, hint } = tab
  const host = useRef<HTMLDivElement>(null)
  const apiRef = useRef<{ write: (s: string) => void; resize: () => void; term: Terminal } | null>(null)
  const status = useRef(onExit)
  status.current = onExit
  const [error, fail] = useState('')
  const [copied, copy] = useState(false)
  const [font, zoom] = useState(14)
  const [retry, reconnect] = useState(0)
  const [end, stopped] = useState<number | null>(null)
  useLayoutEffect(() => {
    const node = host.current
    if (!node) return
    const term = new Terminal({
      fontFamily: 'Consolas, "Microsoft YaHei UI", monospace',
      fontSize: 14,
      lineHeight: 1.16,
      cursorBlink: true,
      cursorStyle: 'bar',
      scrollback: 8000,
      minimumContrastRatio: 4.5,
      allowProposedApi: false,
      theme: {
        background: '#101010',
        foreground: '#ececec',
        cursor: '#fafafa',
        selectionBackground: '#6f8db970',
      },
      linkHandler: { activate: () => {} },
    })
    const addon = new FitAddon()
    term.loadAddon(addon)
    term.open(node)
    let disposed = false,
      frame = 0,
      chain = Promise.resolve()
    function enqueue(data: object) {
      chain = chain
        .then(async () => {
          if (disposed) return
          await api({ id, ...data })
        })
        .catch((e) => {
          if (!disposed) fail(e.message)
        })
    }
    function write(data: string) {
      while (data) {
        let cut = Math.min(16000, data.length)
        if (cut < data.length && /[\ud800-\udbff]/.test(data[cut - 1])) cut--
        enqueue({ action: 'write', data: data.slice(0, cut) })
        data = data.slice(cut)
      }
    }
    function resize() {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (disposed || !node || node.clientWidth < 80 || node.clientHeight < 60) return
        const d = addon.proposeDimensions()
        if (!d) return
        const cols = Math.max(15, Math.min(600, d.cols)),
          rows = Math.max(4, Math.min(300, d.rows))
        if (cols === term.cols && rows === term.rows) return
        term.resize(cols, rows)
        enqueue({ action: 'resize', cols, rows })
      })
    }
    const observer = new ResizeObserver(resize)
    observer.observe(node)
    term.onData(write)
    term.attachCustomKeyEventHandler((e) => {
      if (e.ctrlKey && e.key.toLowerCase() === 'c' && term.hasSelection()) {
        if (e.type === 'keydown')
          void navigator.clipboard
            .writeText(term.getSelection())
            .catch(() => fail('请在系统中允许剪贴板访问。'))
        return false
      }
      if (e.ctrlKey && e.key.toLowerCase() === 'v') return false
      return true
    })
    apiRef.current = { write, resize, term }
    return () => {
      disposed = true
      observer.disconnect()
      cancelAnimationFrame(frame)
      term.dispose()
      apiRef.current = null
    }
  }, [id])
  const offset = useRef(0)
  useEffect(() => {
    const ref = apiRef.current
    if (!ref || !active) return
    const controller = new AbortController()
    const { signal } = controller
    const frame = requestAnimationFrame(() => {
      ref.resize()
      ref.term.focus()
    })
    async function consume() {
      if (!ref || end !== null) return
      try {
        while (!signal.aborted) {
          const block = await api<Screen>({ id, action: 'read', cursor: offset.current }, signal)
          if (signal.aborted) return
          if (block.reset) ref.term.reset()
          if (block.data) ref.term.write(block.data)
          offset.current = block.cursor
          if (block.exit != null) {
            stopped(block.exit)
            status.current(id, block.exit)
            return
          }
        }
      } catch (e) {
        if (!signal.aborted) fail((e as Error).message)
      }
    }
    void consume()
    return () => {
      controller.abort()
      cancelAnimationFrame(frame)
    }
  }, [id, active, retry, end])
  useEffect(() => {
    const t = apiRef.current
    if (t) {
      t.term.options.fontSize = font
      t.resize()
    }
  }, [font])
  const buttons = [
    ...new Set([
      hint,
      tab.importId ? '/resume' : undefined,
      '/',
      ...(agent === 'codex'
        ? ['$', '/skills', '/compact']
        : agent === 'claude'
          ? ['/skills', '/compact']
          : []),
      '/help',
    ]),
  ].filter((s): s is string => !!s)
  return (
    <div className="console-screen" hidden={!active}>
      <div className="console-body" ref={host} />
      <div className="console-foot">
        {error ? (
          <button
            role="alert"
            onClick={() => {
              fail('')
              reconnect((n) => n + 1)
            }}
          >
            {error}
            <ArrowClockwise size={15} />
            重连
          </button>
        ) : end != null ? (
          <span role="status">
            {end === 0 ? '终端已结束' : '终端已退出 · ' + end + '，请检查命令行配置或登录状态'}
          </span>
        ) : (
          <div className="console-presets">
            <span>填入</span>
            {buttons.map((text) => (
              <button
                key={text}
                title={'仅填入 ' + text + '，按回车执行'}
                onClick={() => {
                  const term = apiRef.current?.term
                  if (term) {
                    term.focus()
                    term.paste(text)
                  }
                }}
              >
                {text}
              </button>
            ))}
          </div>
        )}
        <span className="console-spacer" />
        <Button
          label="复制终端选区"
          onClick={() => {
            const selected = apiRef.current?.term.getSelection()
            if (!selected) {
              apiRef.current?.term.focus()
              return
            }
            void navigator.clipboard
              .writeText(selected)
              .then(() => {
                copy(true)
                setTimeout(() => copy(false), 1400)
              })
              .catch(() => fail('无法复制选区'))
          }}
        >
          {copied ? <Check /> : <Copy />}
        </Button>
        <Button label="减小终端字号" disabled={font <= 11} onClick={() => zoom((n) => n - 1)}>
          <Minus size={14} />
        </Button>
        <button onClick={() => zoom(14)} title="重置终端字号">
          {font}
        </button>
        <Button label="增大终端字号" disabled={font >= 24} onClick={() => zoom((n) => n + 1)}>
          <Plus size={14} />
        </Button>
      </div>
    </div>
  )
}
