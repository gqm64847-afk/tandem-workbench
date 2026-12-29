import {
  ArrowClockwise,
  ArrowUUpLeft,
  GitBranch,
  Info,
  PauseCircle,
  WarningCircle,
} from '@phosphor-icons/react'
import { names } from './data'
import { canContinue } from './agy-context'
import type { Chat } from './store'
import type { Actions, Workspace } from './App'

type Props = {
  ws: Workspace
  chat: Chat
  actions: Actions
  review: () => void
  openModels: () => void
}

export function TurnFailure({ ws, chat, actions, review, openModels }: Props) {
  const { agent } = chat
  const category = (chat.failureCode || '').replace(/^(AGENT|AGY)_/, '')
  const branch = canContinue(chat)
  const remote = agent.startsWith('api-')
  const model = ['MODEL', 'EFFORT'].includes(category)
  const login =
    category === 'AUTH' &&
    ws.local.auth[agent] !== 'configured' &&
    ['codex', 'claude', 'agy', 'kimi'].includes(agent)
  const terminal =
    !remote &&
    !login &&
    [
      'AUTH',
      'TERMINAL',
      'UNKNOWN',
      'PERMISSION',
      'SANDBOX',
      'VERSION',
      'FAILED',
      'PROTOCOL',
      'CONFIG',
      'EXIT',
      'GIT_BASH',
    ].includes(category)
  const sync = [
    'RESUME',
    'NETWORK',
    'TIMEOUT',
    'INCOMPLETE',
    'EXIT',
    'EMPTY',
    'BUSY',
    'INPUT',
    'UNAVAILABLE',
    'PROTOCOL',
    'MISMATCH',
  ].includes(category)
  const stopped = category === 'STOPPED'
  const input = ws.local.failedInput(chat)
  const empty = !chat.draft && !chat.files.length
  const ready =
    !ws.pending.has(chat.id) &&
    !ws.local.sync.loadingIds.has(chat.id) &&
    !ws.local.sync.failedIds.has(chat.id)
  const raw = chat.failure || ''
  const detail = raw.match(/（([^（）]{1,42})）$/)
  const content = detail ? raw.slice(0, detail.index) : raw
  const Icon = stopped ? PauseCircle : branch ? GitBranch : WarningCircle
  function restore() {
    if (!empty || !input || !ready) return
    input.restore()
    if (input.missing) actions.toast('已恢复文字，请重新添加附件')
    else if (input.count) actions.toast('已恢复本轮消息和 ' + input.count + ' 个附件')
    document.getElementById('input-' + agent)?.focus({ preventScroll: true })
  }
  function refresh() {
    ws.local.sync.refresh()
    actions.toast('正在同步会话记录')
  }
  return (
    <div
      className="turn-error"
      role="alert"
      aria-label={names[agent] + (stopped ? ' 已停止' : ' 回复未完成')}
    >
      <Icon className="turn-symbol" size={18} aria-hidden />
      <div className="turn-description">
        <div id={'turn-failure-' + agent}>{content}</div>
        {input?.missing && empty && (
          <div className="turn-attachment-hint">原附件不在当前窗口，请重新添加。</div>
        )}
      </div>
      {detail && (
        <span className="turn-detail" aria-label={detail[1]} tabIndex={0}>
          <Info size={16} aria-hidden />
          <span role="tooltip">{detail[1]}</span>
        </span>
      )}
      <div className="turn-recovery">
        {branch && (
          <button
            type="button"
            className="primary"
            disabled={!ready}
            onClick={() => {
              restore()
              review()
            }}
          >
            <GitBranch size={15} /> 带上下文续聊
          </button>
        )}
        {login && (
          <button
            type="button"
            className="primary"
            onClick={() => {
              restore()
              void ws.local.login(agent)
            }}
          >
            重新登录
          </button>
        )}
        {model && (
          <button
            type="button"
            className="primary"
            onClick={() => {
              restore()
              void ws.local.catalog.refresh(agent)
              openModels()
            }}
          >
            重选模型
          </button>
        )}
        {remote && !stopped && (
          <button type="button" onClick={() => actions.open({ kind: 'settings', page: 'services' })}>
            服务商设置
          </button>
        )}
        {category === 'CWD' && (
          <button type="button" onClick={() => actions.open({ kind: 'project' })}>
            选择项目
          </button>
        )}
        {terminal && (
          <button type="button" onClick={() => actions.terminal(chat)}>
            打开原生终端
          </button>
        )}
        {sync && (
          <button
            type="button"
            disabled={ws.pending.has(chat.id) || ws.local.sync.loadingIds.has(chat.id)}
            onClick={refresh}
          >
            <ArrowClockwise size={14} />
            同步记录
          </button>
        )}
        {category === 'QUOTA' && (
          <button type="button" onClick={() => void ws.local.catalog.refresh(agent)}>
            刷新额度
          </button>
        )}
        {input && empty && (
          <button type="button" onClick={restore} disabled={!ready}>
            <ArrowUUpLeft size={14} /> {input.count ? '恢复消息和附件' : '放回输入框'}
          </button>
        )}
      </div>
    </div>
  )
}
