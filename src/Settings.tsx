import { sizeOf } from './attachments'
import { request } from './native'
import { remembersReading, changeReading } from './reading'
import { preferences } from './persistence'
import { PromptLibrary } from './Prompts'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Sun,
  Moon,
  Desktop,
  Rectangle,
  Columns,
  ArrowsClockwise,
  CaretUp,
  CaretDown,
  Plus,
  ArrowRight,
  PaintBrush,
  SlidersHorizontal,
  Keyboard,
  Plugs,
  ChatCircleDots,
  ShieldCheck,
  LockKey,
  ArrowCounterClockwise,
  CheckCircle,
  Clipboard,
  FolderOpen,
} from '@phosphor-icons/react'
import { isDesktop,macDesktop } from './desktop'
import { webEdition, lockBrowser } from './browser'
import { flushWebState } from './webState'
import { names } from './data'
import type { Actions, Workspace } from './App'
import { AgentIcon, Button, Modal } from './ui'
import { effortLabels } from './Controls'
import { providerIds, type Agent } from './store'
import { isAcp, providerSupport, profileFor } from './providers'
import { ProviderManager } from './ProviderManager'
import {
  commandIds,
  commands,
  comboOf,
  configure,
  defaults,
  options,
  orderedAgents,
  shortcutFor,
  shortcutText,
  useOptions,
  validateSettings,
  visibleAgents,
  type Command,
} from './customize'
const pages = [
  ['general', '常规', <SlidersHorizontal />],
  ['appearance', '外观与排版', <PaintBrush />],
  ['chat', '对话与输入', <ChatCircleDots />],
  ['agents', 'Agent 管理', <Plugs />],
  ['services', '服务商', <Plus />],
  ['keys', '快捷键', <Keyboard />],
  ['privacy', '数据与隐私', <ShieldCheck />],
] as const
export type SettingsPage = (typeof pages)[number][0]
type Theme = 'dark' | 'light' | 'system'
type Layout = 'split' | 'single'
type Send = 'enter' | 'ctrl'
type Props = {
  ws: Workspace
  actions: Actions
  close: () => void
  initial?: SettingsPage
  theme: Theme
  setTheme: (v: Theme) => void
  layout: Layout
  setLayout: (v: Layout) => void
  sendKey: Send
  setSendKey: (v: Send) => void
  saving: 'yes' | 'no'
  setSaving: (v: 'yes' | 'no') => void
}
function Row({ name, detail, children }: { name: string; detail?: string; children: ReactNode }) {
  return (
    <div className="pref-row">
      <div className="pref-copy">
        <strong>{name}</strong>
        {detail && <span>{detail}</span>}
      </div>
      {children}
    </div>
  )
}
function Switch({
  name,
  on,
  toggle,
  disabled,
}: {
  name: string
  on: boolean
  toggle: () => void
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={name}
      className="switch"
      disabled={disabled}
      onClick={toggle}
    >
      <span />
    </button>
  )
}
type Flag =
  | 'quota'
  | 'times'
  | 'wrap'
  | 'dense'
  | 'reduced'
  | 'activity'
  | 'mention'
  | 'slash'
  | 'dollar'
  | 'starters'
function Toggle({ name, detail, id }: { name: string; detail?: string; id: Flag }) {
  const v = options()[id]
  return (
    <Row name={name} detail={detail}>
      <Switch name={name} on={v} toggle={() => configure({ [id]: !v })} />
    </Row>
  )
}
function Slider({
  id,
  name,
  min,
  max,
  step = 1,
}: {
  id: 'font' | 'line' | 'code' | 'side' | 'width'
  name: string
  min: number
  max: number
  step?: number
}) {
  const v = options()[id]
  const s = id === 'line' ? '' : ' px'
  return (
    <Row name={name}>
      <div className="pref-num">
        <input
          aria-label={name}
          type="range"
          min={min}
          max={max}
          step={step}
          value={v || (id === 'side' ? 260 : 15)}
          onChange={(e) => configure({ [id]: Number(e.target.value) })}
        />
        <output>{v ? v + s : '自动'}</output>
        <Button
          label={'还原' + name}
          disabled={v === defaults[id]}
          onClick={() => configure({ [id]: defaults[id] })}
        >
          <ArrowCounterClockwise size={14} />
        </Button>
      </div>
    </Row>
  )
}
function AgentList({ ws, close, services }: { ws: Workspace; close: () => void; services: () => void }) {
  const { local } = ws
  const opts = useOptions()
  const agents = orderedAgents(providerIds, opts)
  const shown = visibleAgents(providerIds, opts)
  const [expanded, open] = useState<Agent>()
  const [loading, set] = useState(false)
  function move(index: number, step: number) {
    const result = agents.slice()
    result.splice(index + step, 0, ...result.splice(index, 1))
    configure({ order: result })
  }
  function toggle(a: Agent) {
    const next = shown.includes(a) ? shown.filter((id) => id !== a) : [...shown, a]
    if (next.length >= 2) configure({ hidden: agents.filter((id) => !next.includes(id)) })
  }
  const model = (a: Agent, id?: string, effort?: string) =>
    configure({ models: { ...opts.models, [a]: { model: id || undefined, effort: effort || undefined } } })
  async function refresh() {
    set(true)
    try {
      local.sync.refresh()
      await local.checkLogin()
    } finally {
      set(false)
    }
  }
  return (
    <>
      <div className="pref-title group">
        <div>
          <h3>Agent 管理</h3>
          <p>调整显示顺序与新会话默认值。分屏至少保留两个 Agent。</p>
        </div>
        <button className="pref-btn" onClick={() => void refresh()} disabled={loading}>
          <ArrowsClockwise size={15} />
          重新检测
        </button>
      </div>
      <div className="pref-card agent-settings">
        {agents.map((a, i) => {
          const profile = profileFor(a)
          const status = local.auth[a] ?? 'unknown'
          const title = profile
            ? profile.enabled
              ? '已配置'
              : '已停用'
            : {
                ready: '已登录',
                configured: '使用 CLI 配置的服务商',
                login: '需登录',
                missing: '未安装',
                unknown: isAcp(a) || a === 'muse' || a === 'dsh' ? '已检测 CLI' : '状态待确认',
              }[status]
          const current = opts.models[a]
          const catalog = local.catalog.items[a]
          const list = catalog?.data?.models ?? []
          const picked = list.find((m) => m.id === (current?.model || catalog?.data?.defaultId))
          const visible = shown.includes(a)
          return (
            <div className="agent-option" key={a}>
              <div className="pref-row">
                <AgentIcon agent={a} size={24} />
                <button
                  className="pref-copy"
                  aria-label={names[a] + ' 默认设置'}
                  aria-expanded={expanded === a}
                  onClick={() => open(expanded === a ? undefined : a)}
                >
                  <strong>
                    {names[a]} <CaretDown size={13} />
                  </strong>
                  <span>
                    {title} · {local.sync.counts[a] || 0} 条会话
                    {current?.model ? ' · ' + (picked?.label || current.model) : ''}
                  </span>
                </button>
                {(status === 'login' || (a === 'kimi' && status === 'unknown')) && (
                  <button
                    className="pref-btn login"
                    onClick={() => {
                      void local.login(a)
                      close()
                    }}
                  >
                    登录
                  </button>
                )}
                <Button disabled={!i} label={'上移 ' + names[a]} onClick={() => move(i, -1)}>
                  <CaretUp size={15} />
                </Button>
                <Button
                  disabled={i === agents.length - 1}
                  label={'下移 ' + names[a]}
                  onClick={() => move(i, 1)}
                >
                  <CaretDown size={15} />
                </Button>
                <Switch
                  name={'显示 ' + names[a]}
                  on={visible}
                  disabled={visible && shown.length <= 2}
                  toggle={() => toggle(a)}
                />
              </div>
              {expanded === a && (
                <div className="agent-defaults field-grid">
                  <label className="pref-field">
                    新会话模型
                    <select
                      aria-label={names[a] + ' 新会话模型'}
                      value={current?.model ?? ''}
                      onChange={(e) => model(a, e.target.value)}
                    >
                      <option value="">跟随 Agent 默认模型</option>
                      {current?.model && !picked && (
                        <option value={current.model}>{current.model} · 待确认</option>
                      )}
                      {list.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="pref-field">
                    默认推理强度
                    <select
                      aria-label={names[a] + ' 默认推理强度'}
                      disabled={!picked?.efforts?.length}
                      value={current?.effort || ''}
                      onChange={(e) => model(a, current?.model, e.target.value)}
                    >
                      <option value="">{picked?.efforts?.length ? '自动' : '未提供'}</option>
                      {picked?.efforts?.map((id) => (
                        <option key={id} value={id}>
                          {effortLabels[id] || id}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p className="pref-help full">
                    {profile
                      ? '可在服务商设置中维护模型列表和参数。'
                      : isAcp(a)
                        ? '请先在独立 CLI 登录。仅管理从 Tandem 发起的会话，连接后会显示工具提供的可用模型。'
                        : catalog?.data?.note ||
                          '模型列表由本机 Agent 提供。已有会话保留自己的模型和推理强度。'}
                  </p>
                  <button
                    className="pref-link"
                    onClick={() => void local.catalog.refresh(a)}
                    disabled={catalog?.refreshing}
                  >
                    <ArrowsClockwise size={14} />
                    刷新本机列表
                  </button>
                  {profile && (
                    <button className="pref-link" onClick={services}>
                      服务商设置
                      <ArrowRight size={14} />
                    </button>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
      <div className="pref-inline">
        {providerSupport && (
          <button className="pref-btn" onClick={services}>
            <Plus size={15} />
            添加服务商
          </button>
        )}
        <button className="pref-link" onClick={() => configure({ order: [], hidden: [] })}>
          还原顺序并显示全部
        </button>
      </div>
      <p className="pref-help">
        隐藏只影响工作台中的显示。历史记录仍保留在本机。点击 Agent 名称可设置默认模型。
      </p>
    </>
  )
}
function Keys() {
  const opts = useOptions()
  const [active, record] = useState<Command>()
  const [error, notice] = useState('')
  useEffect(() => {
    if (!active) return
    function listen(e: KeyboardEvent) {
      if (!active || e.isComposing) return
      if (e.key === 'Tab') {
        record(undefined)
        return
      }
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') {
        record(undefined)
        notice('')
        return
      }
      if (e.repeat || ['Shift', 'Control', 'Meta', 'Alt'].includes(e.key)) return
      const combo = comboOf(e)
      if (
        !combo ||
        [
          'Ctrl+KeyA',
          'Ctrl+KeyC',
          'Ctrl+KeyX',
          'Ctrl+KeyZ',
          'Ctrl+KeyY',
          'Ctrl+KeyV',
          'Ctrl+Shift+KeyV',
          'Ctrl+KeyR',
          'Ctrl+KeyW',
          'Ctrl+KeyT',
          'Ctrl+KeyN',
          'Ctrl+KeyP',
          'Ctrl+KeyS',
          'Ctrl+KeyO',
        ].includes(combo)
      ) {
        notice('请使用带 Ctrl 或 Alt 的组合键，避开系统或编辑快捷键。')
        return
      }
      const other = commandIds.find((k) => k !== active && shortcutFor(k) === combo)
      if (other) {
        notice('快捷键已用于「' + commands[other][0] + '」，请更换组合。')
        return
      }
      configure({ keys: { ...opts.keys, [active]: combo } })
      notice('')
      record(undefined)
    }
    window.addEventListener('keydown', listen, true)
    return () => window.removeEventListener('keydown', listen, true)
  }, [active, opts.keys])
  return (
    <>
      <div className="pref-title group">
        <div>
          <h3>快捷键</h3>
          <p>点击按键后录入新组合，按 Esc 取消录入。</p>
        </div>
        <button
          className="pref-btn"
          onClick={() => {
            configure({ keys: {} })
            record(undefined)
            notice('')
          }}
        >
          恢复默认
        </button>
      </div>
      <div className="pref-card">
        {commandIds.map((id) => (
          <Row key={id} name={commands[id][0]} detail={active === id && error ? error : undefined}>
            <button
              className="pref-key"
              aria-label={'设置快捷键 ' + commands[id][0]}
              aria-pressed={active === id}
              onClick={() => {
                notice('')
                record(id === active ? undefined : id)
              }}
            >
              {id === active
                ? '按下组合键…'
                : shortcutText(id)
                    .split(' ')
                    .map((s) => <kbd key={s}>{s}</kbd>)}
            </button>
          </Row>
        ))}
      </div>
      <p className="pref-help">
        发送键和 /、$、@ 入口可在「对话与输入」中更改。部分快捷键由操作系统优先处理。
      </p>
    </>
  )
}
type Drive = { drive: string; free: number | null }
type Volumes = { app: Drive | null; system: Drive }
function AttachmentLocation() {
  const key = 'tandem.attachmentStorage'
  const [place, setPlace] = useState<'system' | 'app'>(() =>
    preferences.getItem(key) === 'app' ? 'app' : 'system',
  )
  const [storage, show] = useState<Volumes>()
  const [loading, load] = useState(false)
  const [sequence, reload] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    load(true)
    request<Volumes>('uploads/storage', undefined, controller.signal)
      .then((info) => {
        if (!controller.signal.aborted) show(info)
      })
      .catch(() => {
        if (!controller.signal.aborted) show(undefined)
      })
      .finally(() => {
        if (!controller.signal.aborted) load(false)
      })
    return () => controller.abort()
  }, [sequence])
  function choose(location: 'app' | 'system') {
    preferences.setItem(key, location)
    setPlace(location)
  }
  const current = storage?.[place]
  return (
    <Row
      name="附件临时位置"
      detail={
        loading
          ? '正在检查可用空间…'
          : !storage
            ? '暂时无法读取磁盘信息。'
            : !current
              ? '当前应用目录不可用，请改用系统临时目录。'
              : current.drive +
                ' · ' +
                (current.free === null ? '可用空间未知' : sizeOf(current.free) + ' 可用') +
                ' · 下次传输生效'
      }
    >
      <div className="storage-choice">
        <div className="toggle" role="group" aria-label="附件临时位置">
          <button aria-pressed={place === 'system'} onClick={() => choose('system')}>
            系统临时目录
          </button>
          <button
            aria-pressed={place === 'app'}
            disabled={!storage?.app}
            onClick={() => choose('app')}
            title={
              storage?.app
                ? '使用本机应用目录下的独立临时文件夹'
                : '此位置需要支持独立临时目录的桌面启动器'
            }
          >
            应用目录
          </button>
        </div>
        <Button label="刷新磁盘空间" disabled={loading} onClick={() => reload((n) => n + 1)}>
          <ArrowsClockwise size={16} />
        </Button>
      </div>
    </Row>
  )
}

function Privacy({ props }: { props: Props }) {
  const { ws, theme, layout, sendKey } = props
  const [text, put] = useState('')
  const [mode, choose] = useState<'paste' | 'reset' | 'copy'>()
  const [message, tell] = useState('')
  function exportPrefs() {
    const payload = {
      ...options(),
      prompts: undefined,
      models: undefined,
      order: undefined,
      hidden: undefined,
    }
    const data = JSON.stringify(
      { tandem: 'preferences/1', theme, layout, sendKey, options: payload },
      null,
      2,
    )
    put(data)
    choose('copy')
    tell('')
    void navigator.clipboard?.writeText(data).then(
      () => tell('偏好设置已复制。'),
      () => tell('可从下方手动复制。'),
    )
  }
  function apply(reset = false) {
    try {
      const obj = reset
        ? { tandem: 'preferences/1', options: defaults, theme: 'dark', layout: 'split', sendKey: 'enter' }
        : JSON.parse(text)
      if (
        obj.tandem !== 'preferences/1' ||
        !['dark', 'light', 'system'].includes(obj.theme) ||
        !['split', 'single'].includes(obj.layout) ||
        !['enter', 'ctrl'].includes(obj.sendKey)
      )
        throw Error()
      const v = validateSettings(obj.options)
      v.prompts = options().prompts
      if (!reset) {
        v.models = options().models
        v.order = options().order
        v.hidden = options().hidden
      }
      configure(v)
      props.setTheme(obj.theme)
      props.setLayout(obj.layout)
      props.setSendKey(obj.sendKey)
      choose(undefined)
      put('')
      tell(reset ? '偏好设置已还原。' : '已应用偏好设置。')
    } catch {
      tell('无法应用，请检查复制的文本是否完整。')
    }
  }
  return (
    <>
      <div className="pref-title">
        <h3>数据与隐私</h3>
        <p>
          {webEdition
            ? '网页草稿和偏好在这台电脑上加密保存，与桌面版分开。两端读取相同的本机 Agent 会话。'
            : isDesktop
              ? '工作台偏好和草稿保存在当前系统账户下，与网页版分开。'
              : ws.connected
                ? '网页中的偏好保存在本机浏览器，草稿只保留到关闭页面。'
                : '本地演示会话保存在此浏览器中。'}
        </p>
      </div>
      {ws.connected && (
        <>
          <div className="pref-card">
            {webEdition && (
              <Row name="本机浏览器" detail="锁定后，当前浏览器的所有工作台标签页都需要重新连接。">
                <button
                  className="pref-btn"
                  onClick={async () => {
                    try {
                      await flushWebState()
                      await lockBrowser()
                    } catch {
                      tell('无法锁定。请先保留草稿并检查本机服务。')
                    }
                  }}
                >
                  <LockKey size={14} />
                  锁定网页版
                </button>
              </Row>
            )}
            <AttachmentLocation />
            <Row name="已隐藏会话" detail="恢复会话在工作台中的显示，保留原文和自定义名称。">
              <button className="pref-btn" disabled={!ws.local.hidden} onClick={ws.local.restore}>
                全部恢复 ({ws.local.hidden})
              </button>
            </Row>
            <Row
              name="本机会话索引"
              detail={
                ws.projects.length +
                ' 个项目 · ' +
                (ws.local.sync.skipped
                  ? '跳过 ' + ws.local.sync.skipped + ' 条不可读记录'
                  : '按 Agent 独立同步')
              }
            >
              <button
                className="pref-btn"
                disabled={ws.local.sync.loading}
                onClick={() => ws.local.sync.refresh()}
              >
                <ArrowsClockwise size={14} />
                重新同步
              </button>
            </Row>
          </div>
          <div className="pref-note">
            <LockKey size={17} />
            <p>
              原生会话保留在各 Agent 的目录。新增的 API 和 ACP
              对话独立加密存储。草稿只恢复文本，附件需要重新选择。临时附件在本轮处理结束后清理。
            </p>
          </div>
        </>
      )}
      <h4>迁移偏好</h4>
      <div className="pref-card">
        <Row name="界面、输入与快捷键" detail="不包含密钥、提示词、Agent 配置、文件或会话。">
          <button className="pref-btn" onClick={exportPrefs}>
            <Clipboard size={14} />
            复制
          </button>
          <button
            className="pref-btn"
            onClick={() => {
              choose('paste')
              put('')
              tell('')
            }}
          >
            导入
          </button>
        </Row>
        <Row name="重置偏好" detail="还原界面、快捷键和 Agent 默认值，保留服务商、提示词及会话。">
          <button
            className="pref-btn"
            onClick={() => {
              choose('reset')
              tell('')
            }}
          >
            恢复默认
          </button>
        </Row>
      </div>
      {mode && (
        <div className="pref-transfer">
          {mode === 'reset' ? (
            <p>确认还原工作台偏好？此操作不会更改草稿保存选项。</p>
          ) : (
            <textarea
              aria-label="偏好设置文本"
              readOnly={mode === 'copy'}
              rows={5}
              value={text}
              onChange={(e) => put(e.target.value)}
              placeholder="在这里粘贴 Tandem 偏好设置"
            />
          )}
          <div className="pref-inline">
            <button
              className="pref-btn"
              onClick={() => {
                choose(undefined)
                tell('')
                put('')
              }}
            >
              {mode === 'copy' ? '完成' : '取消'}
            </button>
            {mode !== 'copy' && (
              <button className="pref-btn solid" onClick={() => apply(mode === 'reset')}>
                {mode === 'reset' ? '确认还原' : '应用偏好'}
              </button>
            )}
          </div>
        </div>
      )}
      {message && (
        <p className="pref-help" role="status">
          {message}
        </p>
      )}
    </>
  )
}
export function Settings(props: Props) {
  const [resume, setResume] = useState(remembersReading)
  const { ws, actions, theme, setTheme, layout, setLayout, sendKey, setSendKey, saving, setSaving, close } =
    props
  const [page, visit] = useState<SettingsPage>(props.initial || 'general')
  const [dirty, mark] = useState(false)
  const [writing, flag] = useState(false)
  const [ask, confirm] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  const v = useOptions()
  function navigate(next: SettingsPage) {
    visit(next)
    confirm(false)
    if (body.current) body.current.scrollTop = 0
  }
  useEffect(() => {
    const showTab = () =>
      body.current?.parentElement
        ?.querySelector('.pref-tab[aria-pressed=true]')
        ?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
    showTab()
    window.addEventListener('resize', showTab)
    return () => window.removeEventListener('resize', showTab)
  }, [page])
  const enabled = pages.filter(([id]) =>
    id === 'services' ? providerSupport : id !== 'agents' || ws.connected,
  )
  return (
    <Modal
      title="工作台设置"
      onClose={() => (dirty || writing ? confirm(true) : close())}
      className="preferences-dialog"
    >
      <div className="pref-shell">
        <nav aria-label="设置分类">
          {enabled.map(([id, title, icon]) => (
            <button
              data-autofocus={page === id ? 'true' : undefined}
              className="pref-tab"
              key={id}
              aria-pressed={page === id}
              onClick={() => navigate(id)}
            >
              {icon}
              {title}
              {((id === 'services' && dirty) || (id === 'chat' && writing)) && <span aria-label="未保存" />}
            </button>
          ))}
          <div className="pref-version">
            <span>Tandem</span> {webEdition ? 'Web 0.8.3' : '0.8.3'}
          </div>
        </nav>
        <div className="pref-body" data-page={page} ref={body}>
          {ask && (
            <div className="pref-confirm" role="alert">
              <span>{dirty ? '服务商' : '提示词'}还有未保存的更改。</span>
              <button className="pref-btn" onClick={() => navigate(dirty ? 'services' : 'chat')}>
                继续编辑
              </button>
              <button className="pref-btn danger" onClick={close}>
                放弃更改
              </button>
            </div>
          )}
          {page === 'general' && (
            <>
              <div className="pref-title">
                <h3>常规</h3>
                <p>设置即时生效，服务商连接单独保存。</p>
              </div>
              <div className="pref-card">
                <Row name="外观">
                  <div className="toggle">
                    <button aria-pressed={theme === 'system'} onClick={() => setTheme('system')}>
                      <Desktop size={15} />
                      跟随系统
                    </button>
                    <button aria-pressed={theme === 'light'} onClick={() => setTheme('light')}>
                      <Sun size={15} />
                      浅色
                    </button>
                    <button aria-pressed={theme === 'dark'} onClick={() => setTheme('dark')}>
                      <Moon size={15} />
                      深色
                    </button>
                  </div>
                </Row>
                <Row name="默认布局" detail="窗口较窄时自动切换为单栏">
                  <div className="toggle">
                    <button aria-pressed={layout === 'single'} onClick={() => setLayout('single')}>
                      <Rectangle size={15} />
                      单栏
                    </button>
                    <button aria-pressed={layout === 'split'} onClick={() => setLayout('split')}>
                      <Columns size={15} />
                      分屏
                    </button>
                  </div>
                </Row>
                {ws.connected && <Toggle name="底部额度栏" detail="显示各 Agent 提供的剩余额度" id="quota" />}
                {(isDesktop || webEdition) && (
                  <Row
                    name="加密保存草稿"
                    detail={
                      saving === 'yes'
                        ? '关闭后移除本机草稿存档，本窗口中的输入仍然保留'
                        : '未发送的文字仅保留在本窗口中'
                    }
                  >
                    <Switch
                      name="加密保存草稿"
                      on={saving === 'yes'}
                      toggle={() => setSaving(saving === 'yes' ? 'no' : 'yes')}
                    />
                  </Row>
                )}
                {(isDesktop || webEdition) && (
                  <Row
                    name="记住阅读位置"
                    detail={
                      resume
                        ? '最近 48 个会话可接着读。关闭后清除已保存的位置'
                        : '重新打开长对话时，回到上次阅读的消息'
                    }
                  >
                    <Switch
                      name="记住阅读位置"
                      on={resume}
                      toggle={() => {
                        changeReading(!resume)
                        setResume(!resume)
                      }}
                    />
                  </Row>
                )}
                {ws.connected && (
                  <Row name="会话同步间隔" detail="Agent 回复期间保持实时更新">
                    <select
                      aria-label="会话同步间隔"
                      value={v.poll}
                      onChange={(e) => configure({ poll: Number(e.target.value) })}
                    >
                      {[2, 5, 15, 30, 60].map((t) => (
                        <option key={t} value={t}>
                          {t} 秒
                        </option>
                      ))}
                    </select>
                  </Row>
                )}
              </div>
              {ws.connected && (
                <>
                  <h4>接入与管理</h4>
                  <div className="pref-card">
                    <button className="pref-row pref-forward" onClick={() => navigate('agents')}>
                      <FolderOpen size={20} />
                      <div className="pref-copy">
                        <strong>管理 Agent</strong>
                        <span>
                          {ws.local.hub.profiles.length
                            ? ws.local.hub.profiles.length + ' 个自定义连接 · '
                            : ''}
                          {ws.projects.length} 个本地项目
                        </span>
                      </div>
                      <ArrowRight size={17} />
                    </button>
                    {providerSupport && (
                      <button className="pref-row pref-forward" onClick={() => navigate('services')}>
                        <Plus size={20} />
                        <div className="pref-copy">
                          <strong>添加服务商</strong>
                          <span>OpenAI 兼容接口、Anthropic 或本机模型</span>
                        </div>
                        <ArrowRight size={17} />
                      </button>
                    )}
                  </div>
                </>
              )}
              {!ws.connected && (
                <div className="pref-note">
                  <CheckCircle size={17} />
                  <p>本地演示不会调用模型。打开桌面版可使用本机命令行和自定义服务商。</p>
                </div>
              )}
            </>
          )}
          {page === 'appearance' && (
            <>
              <div className="pref-title">
                <h3>外观与排版</h3>
                <p>拖动滑块预览字号和行距。单项可随时还原。</p>
              </div>
              <div className="pref-preview">
                <p>
                  用适合自己的节奏阅读回复。
                  <br />
                  函数 <code>render()</code> 的结果会在这里显示。
                </p>
              </div>
              <div className="pref-card">
                <Slider name="正文字号" id="font" min={12} max={22} />
                <Slider name="代码字号" id="code" min={11} max={20} />
                <Slider name="正文行距" id="line" min={1.35} max={2.2} step={0.01} />
                <Slider name="对话最大宽度" id="width" min={580} max={1400} step={20} />
                <Slider name="侧栏宽度" id="side" min={210} max={368} step={2} />
              </div>
              <h4>阅读体验</h4>
              <div className="pref-card">
                <Toggle name="紧凑间距" id="dense" />
                <Toggle name="代码自动换行" id="wrap" />
                <Toggle name="显示消息时间" id="times" />
                <Toggle name="减少动画" detail="关闭分屏过渡和界面动效，始终尊重系统设置" id="reduced" />
              </div>
            </>
          )}
          <div hidden={page !== 'chat'}>
            <div className="pref-title">
              <h3>对话与输入</h3>
              <p>输入与阅读偏好适用于所有 Agent。</p>
            </div>
            <div className="pref-card">
              <Row name="发送快捷键" detail="Shift + Enter 始终换行">
                <div className="toggle">
                  <button aria-pressed={sendKey === 'enter'} onClick={() => setSendKey('enter')}>
                    Enter
                  </button>
                  <button aria-pressed={sendKey === 'ctrl'} onClick={() => setSendKey('ctrl')}>
                    {macDesktop?'⌘ + Enter':'Ctrl + Enter'}
                  </button>
                </div>
              </Row>
              <Toggle name="输入 / 打开命令菜单" detail="关闭后仍可点输入框下方的 / 按钮" id="slash" />
              <Toggle name="输入 $ 搜索技能" detail="在正文中输入技能名，可先补充参数再发送" id="dollar" />
              <Toggle name="输入 @ 选择 Agent" detail="关闭后将 @ 开头的文字作为普通消息发送" id="mention" />
              <Toggle name="自动展开执行过程" detail="显示运行进度及 Agent 提供的公开摘要" id="activity" />
              <Toggle name="新会话提示词" detail="在空白会话中显示快捷提问" id="starters" />
            </div>
            <PromptLibrary mark={flag} />
            <h4>附件</h4>
            <div className="pref-card">
              <Row
                name="拖放、粘贴或选择文件"
                detail="工作台不限制文件类型、数量或大小。实际传输受可用磁盘和接收方能力影响。"
              >
                <CheckCircle size={19} />
              </Row>
            </div>
            {ws.connected && (
              <div className="pref-note">
                <Plugs size={17} />
                <p>每个 Agent 的默认模型和推理强度可在「Agent 管理」中单独调整。不同会话保留各自的选择。</p>
              </div>
            )}
          </div>
          {page === 'agents' && <AgentList ws={ws} close={close} services={() => navigate('services')} />}
          {providerSupport && (
            <div hidden={page !== 'services'}>
              <ProviderManager ws={ws} actions={actions} active={page === 'services'} onDirty={mark} />
            </div>
          )}
          {page === 'keys' && <Keys />}
          {page === 'privacy' && <Privacy props={props} />}
        </div>
      </div>
    </Modal>
  )
}
