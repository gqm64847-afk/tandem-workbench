import { useHorizontal } from './horizontal'
import { shortNames } from './data'
import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useState,
  useRef,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import {
  CaretDown,
  CaretLeft,
  CaretRight,
  Check,
  ArrowsClockwise,
  MagnifyingGlass,
  Gauge,
  Clock,
  SlidersHorizontal,
  Info,
} from '@phosphor-icons/react'
import type { Agent, Chat } from './store'
import { profileFor } from './providers'
import type { useWorkspace } from './workspace'
import type { Model, Quota } from './useCatalogs'
import { names, models } from './data'
import { AgentIcon, Button } from './ui'
type Workspace = ReturnType<typeof useWorkspace>
export const effortLabels: Record<string, string> = {
  off: '关闭',
  none: '关闭',
  minimal: '最低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '超高',
  max: '最大',
  ultra: '极致',
  persistent: '持续',
  auto: '自动',
  adaptive: '自适应',
}
const strength = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']
const display = (level: string) => effortLabels[level] ?? level

function Meter({ level, levels }: { level: string; levels?: string[] }) {
  const rank = strength.indexOf(level)
  const ordered = levels?.filter((v) => !['off', 'none'].includes(v)) || []
  const size = Math.max(4, ordered.length)
  const bars = ordered.length
    ? ordered.indexOf(level) + 1
    : level === 'off' || rank === 0
      ? 0
      : rank < 0
        ? 2
        : Math.min(4, Math.max(1, rank - 1))
  return (
    <span className="effort-meter" aria-hidden="true">
      {Array.from({ length: size }, (_, i) => (
        <i key={i} style={{ height: 4 + (i * 9) / (size - 1), opacity: i < bars ? 1 : 0.24 }} />
      ))}
    </span>
  )
}

type OverlayProps = {
  agent: Agent
  anchor: RefObject<HTMLButtonElement | null>
  label: string
  children: ReactNode
  close: () => void
  mode: 'models' | 'effort' | 'quota'
}
function Overlay({ agent, anchor, label, children, close, mode }: OverlayProps) {
  const popup = useRef<HTMLDivElement>(null)
  const latest = useRef(close)
  latest.current = close
  useLayoutEffect(() => {
    const button = anchor.current!
    const el = popup.current!
    function position() {
      const r = button.getBoundingClientRect()
      if (r.width === 0) {
        latest.current()
        return
      }
      const top = r.top,
        bottom = innerHeight - r.bottom
      const above = top >= bottom || top >= 380
      el.style.left = Math.max(8, Math.min(r.left, innerWidth - el.offsetWidth - 8)) + 'px'
      el.style.maxHeight = Math.max(100, (above ? top : bottom) - 16) + 'px'
      el.style.top = above ? 'auto' : r.bottom + 6 + 'px'
      el.style.bottom = above ? innerHeight - top + 7 + 'px' : 'auto'
    }
    function dismiss(event: Event) {
      const target = event.target as Node
      if (!el.contains(target) && !button.contains(target)) latest.current()
    }
    position()
    const selected = el.querySelector<HTMLElement>('[aria-checked=true]')
    selected?.scrollIntoView({ block: 'nearest' })
    const focus = el.querySelector<HTMLInputElement>('input') ?? selected ?? el
    focus.focus({ preventScroll: true })
    document.addEventListener('pointerdown', dismiss, true)
    document.addEventListener('focusin', dismiss)
    window.addEventListener('resize', position)
    const observer = new ResizeObserver(position)
    observer.observe(button)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', position)
      document.removeEventListener('pointerdown', dismiss, true)
      document.removeEventListener('focusin', dismiss)
    }
  }, [anchor])
  return createPortal(
    <div
      className={'control-pop ' + mode + ' ' + agent}
      aria-label={label}
      ref={popup}
      role="dialog"
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Escape' || e.key === 'Tab') {
          if (e.key === 'Escape') {
            e.preventDefault()
            close()
            anchor.current?.focus({ preventScroll: true })
          }
          return
        }
        const options = Array.from(popup.current!.querySelectorAll<HTMLButtonElement>('[role=menuitemradio]'))
        if (!options.length) return
        if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
          e.preventDefault()
          options[0].click()
          return
        }
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
        e.preventDefault()
        const i = options.indexOf(e.target as HTMLButtonElement)
        const delta = e.key === 'ArrowDown' ? 1 : -1
        options[
          i === -1 ? (delta === 1 ? 0 : options.length - 1) : (i + options.length + delta) % options.length
        ].focus()
      }}
    >
      {children}
    </div>,
    document.body,
  )
}

function Refresh({ busy, click, label }: { busy?: boolean; click: () => void; label: string }) {
  return (
    <Button label={label} className="quota-refresh" onClick={click} aria-busy={busy}>
      <ArrowsClockwise className={busy ? 'busy-wheel' : ''} size={15} />
    </Button>
  )
}

export function ModelPicker({
  ws,
  chat,
  openModels,
}: {
  ws: Workspace
  chat: Chat
  openModels?: RefObject<(() => void) | null>
}) {
  const { agent, model, effort } = chat
  const [active, show] = useState<'models' | 'effort' | null>(null)
  useImperativeHandle(openModels, () => () => show('models'), [])
  const [query, search] = useState('')
  const primary = useRef<HTMLButtonElement>(null)
  const reasoning = useRef<HTMLButtonElement>(null)
  const { data, refreshing, failed } = ws.local.catalog.items[agent] ?? {}
  const list: Model[] = ws.connected
    ? (data?.models ?? [])
    : models[agent].map((label) => ({
        id: label,
        label,
        efforts: ['low', 'medium', 'high', 'xhigh'],
        defaultEffort: 'medium',
      }))
  const follow = model === '默认模型'
  const current = list.find((m) => m.id === (follow ? data?.defaultId : model))
  const title = current?.label ?? (follow ? '默认模型' : model)
  const options = current?.efforts ?? []
  const level = effort || current?.defaultEffort || 'auto'
  const filtered = list.filter((m) =>
    (m.label + ' ' + m.id).toLowerCase().includes(query.trim().toLowerCase()),
  )
  const close = () => {
    show(null)
    search('')
  }
  function apply(next: string, value?: string) {
    ws.updateChat(chat.id, { model: next, effort: value })
    const button = active === 'effort' ? reasoning : primary
    close()
    button.current?.focus({ preventScroll: true })
  }
  useEffect(() => {
    if (active === 'effort' && !options.length) show(null)
  }, [options.length, active])
  const empty = failed
    ? '无法读取模型，请刷新重试'
    : refreshing
      ? '正在读取模型…'
      : ws.local.auth[agent] === 'missing'
        ? profileFor(agent)
          ? '该服务商已停用'
          : '未检测到本机 CLI'
        : '此 Agent 未提供可选模型，沿用其当前配置。'
  return (
    <div className="runtime-options">
      <button
        type="button"
        ref={primary}
        className="model"
        aria-haspopup="dialog"
        aria-expanded={active === 'models'}
        aria-label={names[agent] + ' 模型 · ' + title}
        title={follow ? '跟随 Agent · ' + title : title}
        onClick={() => (active === 'models' ? close() : show('models'))}
      >
        <span className="truncate">{title}</span>
        <CaretDown size={12} weight="bold" />
      </button>
      {!!options.length && (
        <>
          <span className="runtime-rule" />
          <button
            type="button"
            className="effort-button"
            ref={reasoning}
            aria-expanded={active === 'effort'}
            aria-haspopup="dialog"
            title={'推理强度 · ' + display(level)}
            aria-label={names[agent] + ' 推理强度 · ' + display(level)}
            onClick={() => (active === 'effort' ? close() : show('effort'))}
          >
            <Meter level={level} />
            <span>{display(level)}</span>
            <CaretDown size={12} weight="bold" />
          </button>
        </>
      )}
      {active === 'models' && (
        <Overlay mode="models" anchor={primary} agent={agent} label="选择模型" close={close}>
          <div className="control-heading">
            <AgentIcon agent={agent} size={18} />
            <strong>{names[agent]}</strong>
            {ws.connected && (
              <Refresh
                busy={refreshing}
                label="刷新模型"
                click={() => void ws.local.catalog.refresh(agent)}
              />
            )}
          </div>
          {list.length > 6 && (
            <label className="model-filter">
              <MagnifyingGlass size={16} />
              <input
                aria-label="搜索模型"
                placeholder="搜索模型"
                value={query}
                onChange={(e) => search(e.target.value)}
              />
            </label>
          )}
          <div className="control-list" role="menu" aria-label="可用模型">
            {ws.connected && !query && (
              <button role="menuitemradio" aria-checked={follow} onClick={() => apply('默认模型')}>
                <SlidersHorizontal size={17} />
                <span>跟随 Agent</span>
                <small className="truncate">
                  {list.find((m) => m.id === data?.defaultId)?.label || '默认模型'}
                </small>
                {follow && <Check weight="bold" size={16} />}
              </button>
            )}
            {filtered.map((m) => (
              <button
                key={m.id}
                role="menuitemradio"
                aria-checked={m.id === model}
                onClick={() => apply(m.id, m.efforts?.includes(effort || '') ? effort : undefined)}
                title={m.description || m.id}
              >
                <span className="truncate">{m.label}</span>
                {m.id === model && <Check weight="bold" size={16} />}
              </button>
            ))}
            {!filtered.length && <p>{query ? '没有匹配的模型' : empty}</p>}
          </div>
          {ws.connected && (
            <div className="control-hint">
              <span className="truncate" title={data?.source}>
                {data?.source || '本机 CLI'}
              </span>
              <span>{list.length} 个模型</span>
            </div>
          )}
        </Overlay>
      )}
      {active === 'effort' && (
        <Overlay mode="effort" agent={agent} anchor={reasoning} label="选择推理强度" close={close}>
          <div className="control-heading">
            <strong>推理强度</strong>
            <small className="truncate">{title}</small>
          </div>
          <div className="control-list" role="menu" aria-label="推理强度">
            {!current?.defaultEffort && !options.includes('auto') && (
              <button role="menuitemradio" aria-checked={!effort} onClick={() => apply(model)}>
                <SlidersHorizontal size={16} />
                <span>自动</span>
                {!effort && <Check weight="bold" size={16} />}
              </button>
            )}
            {options.map((v) => (
              <button
                key={v}
                role="menuitemradio"
                aria-checked={level === v}
                onClick={() => apply(current!.id, v)}
              >
                <Meter level={v} levels={options} />
                <span>{display(v)}</span>
                {v === current?.defaultEffort && <small>默认</small>}
                {level === v && <Check weight="bold" size={16} />}
              </button>
            ))}
          </div>
          <div className="control-hint">更高的强度可能需要更多时间和额度</div>
        </Overlay>
      )}
    </div>
  )
}

function pct(value: number) {
  return value > 0 && value < 1 ? '<1%' : value > 99 && value < 100 ? '>99%' : Math.round(value) + '%'
}
function resetText(reset: number) {
  if (reset <= Date.now()) return '等待刷新'
  const date = new Date(reset)
  return (
    date.toLocaleString('zh-CN', {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }) + ' 重置'
  )
}
function LimitRow({ quota: q }: { quota: Quota }) {
  return (
    <div className="limit-row" title={q.models?.join(' · ')}>
      <div>
        <span>{q.label}</span>
        <strong>{pct(q.remaining)}</strong>
      </div>
      <div className="limit-track">
        <i style={{ width: q.remaining + '%' }} />
      </div>
      {q.resetAt && (
        <small>
          <Clock size={12} />
          {resetText(q.resetAt)}
        </small>
      )}
    </div>
  )
}

function Usage({ agent, ws }: { agent: Agent; ws: Workspace }) {
  const button = useRef<HTMLButtonElement>(null)
  const [open, toggle] = useState(false)
  const { data, refreshing, failed } = ws.local.catalog.items[agent] ?? {}
  const auth = ws.local.auth[agent]
  const limits = (data?.quotas ?? []).filter((q) => !q.resetAt || q.resetAt > Date.now())
  const min = limits.reduce<Quota | undefined>((a, b) => (a && a.remaining <= b.remaining ? a : b), undefined)
  const fallback = failed
    ? '读取失败'
    : auth === 'login'
      ? '待登录'
      : auth === 'missing'
        ? profileFor(agent)
          ? '已停用'
          : '未安装'
        : refreshing && !data
          ? '读取中'
          : '未提供'
  const note =
    auth === 'login'
      ? '请先在设置中登录。'
      : auth === 'missing'
        ? profileFor(agent)
          ? '请前往设置启用此连接。'
          : '未检测到本机 CLI。'
        : profileFor(agent)
          ? '自定义服务商未提供统一的额度接口，请在对应服务商处查看。'
          : data?.note || '此 Agent 没有返回可读取的额度。'
  const value = min ? pct(min.remaining) : fallback
  const short = shortNames[agent]
  return (
    <>
      <button
        type="button"
        className={'usage-button ' + agent}
        ref={button}
        onClick={() => toggle(!open)}
        aria-label={names[agent] + ' 额度 · ' + value}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={
          names[agent] +
          ' · ' +
          (min ? limits.map((q) => q.label + ' 剩余 ' + pct(q.remaining)).join(' / ') : note)
        }
      >
        <AgentIcon agent={agent} size={15} />
        <span className="usage-name">{short}</span>
        <span className={min ? (min.remaining < 10 ? 'limit-value low' : 'limit-value') : 'unavailable'}>
          {value}
        </span>
      </button>
      {open && (
        <Overlay
          mode="quota"
          label={names[agent] + ' 额度详情'}
          agent={agent}
          anchor={button}
          close={() => toggle(false)}
        >
          <div className="control-heading">
            <AgentIcon agent={agent} size={19} />
            <strong>{names[agent]}</strong>
            <Refresh
              busy={refreshing}
              label="刷新此 Agent 额度"
              click={() => void ws.local.catalog.refresh(agent)}
            />
          </div>
          <div className="control-list">
            {limits.map((q, i) => (
              <LimitRow key={i} quota={q} />
            ))}
            {!limits.length && (
              <p>
                <Info size={16} />
                {note}
              </p>
            )}
          </div>
          {data && (
            <div className="control-hint">
              <span>{limits.length > 1 ? '底栏显示最低剩余额度' : '剩余额度'}</span>
              <span>
                {new Date(data.checkedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}{' '}
                更新
              </span>
            </div>
          )}
        </Overlay>
      )}
    </>
  )
}
export function QuotaBar({ ws, agents }: { ws: Workspace; agents: readonly Agent[] }) {
  const added = agents.filter((a) => ws.local.auth[a] !== 'missing' || !!ws.local.sync.counts[a])
  const strip = useHorizontal(added.join(','), false, true)
  if (!added.length) return null
  return (
    <footer className="quota-bar" aria-label="Agent 剩余额度">
      <span className="quota-label">
        <Gauge size={15} />
        <span>剩余额度</span>
      </span>
      <div className="usage-rail">
        {strip.back && (
          <Button className="quota-pager prev" label="查看左侧额度" onClick={() => strip.move(-1)}>
            <CaretLeft size={14} weight="bold" />
          </Button>
        )}
        <div ref={strip.ref} className="usage-items">
          {added.map((agent) => (
            <Usage agent={agent} ws={ws} key={agent} />
          ))}
        </div>
        {strip.next && (
          <Button className="quota-pager next" label="查看右侧额度" onClick={() => strip.move(1)}>
            <CaretRight size={14} weight="bold" />
          </Button>
        )}
      </div>
      <Refresh
        label="刷新全部额度"
        busy={added.some((a) => ws.local.catalog.items[a]?.refreshing)}
        click={() => added.forEach((a) => void ws.local.catalog.refresh(a))}
      />
    </footer>
  )
}
