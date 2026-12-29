import { ShieldCheck } from '@phosphor-icons/react'
import { createPortal } from 'react-dom'
import { useState, useEffect } from 'react'
import { request } from './native'
import { Modal, AgentIcon } from './ui'
import type { Workspace } from './App'
import type { Chat } from './store'
import { names } from './data'

export function PermissionCard({ ws, chat }: { ws: Workspace; chat: Chat }) {
  const entry = chat.permission!
  const [details, show] = useState<{ id: string; name: string; title: string; text: string }>()
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const [seconds, tick] = useState(() => Math.ceil((entry.expires - Date.now()) / 1000))
  useEffect(() => {
    const timer = setInterval(() => tick(Math.ceil((entry.expires - Date.now()) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [entry.expires])
  async function respond(action: 'inspect' | 'once' | 'deny') {
    if (busy) return
    wait(true)
    fail('')
    try {
      const result = await request<NonNullable<typeof details>>('permission', {
        action,
        id: entry.id,
        agent: chat.agent,
        projectId: ws.project.id,
        chatId: chat.id,
      })
      if (action === 'inspect') {
        if (result.id !== entry.id) throw Error('工具请求已变化，请重新查看。')
        show(result)
      } else {
        show(undefined)
        ws.local.sync.refresh()
      }
    } catch (e) {
      fail((e as Error).message)
      ws.local.sync.refresh()
    } finally {
      wait(false)
    }
  }
  return (
    <div className="authorize-card" role="status">
      <ShieldCheck size={18} />
      <span className="truncate" title={entry.name}>
        {entry.name} 等待授权
      </span>
      <button disabled={busy} onClick={() => void respond('deny')}>
        拒绝
      </button>
      <button className="authorize-more" disabled={busy} onClick={() => void respond('inspect')}>
        查看操作
      </button>
      {error && <small>{error}</small>}
      {details &&
        createPortal(
          <Modal className="authorize-dialog" title="工具授权" onClose={() => show(undefined)}>
            <div className="compact-owner">
              <AgentIcon agent={chat.agent} size={19} />
              <b>{names[chat.agent]}</b>
              <span className="truncate">{chat.title}</span>
            </div>
            <div className="authorize-summary">
              <strong>{details.name}</strong>
              {details.title && <span>{details.title}</span>}
              <small>{ws.project.directory}</small>
            </div>
            <pre tabIndex={0} aria-label="本次调用参数">
              {details.text}
            </pre>
            <p>请核对目标和参数。允许后仅执行这次请求。{Math.max(0, seconds)} 秒后自动拒绝。</p>
            {error && (
              <div className="compact-error" role="alert">
                {error}
              </div>
            )}
            <div className="compact-actions">
              <button disabled={busy} onClick={() => void respond('deny')}>
                拒绝
              </button>
              <button
                className="primary"
                disabled={busy || seconds <= 0}
                onClick={() => void respond('once')}
              >
                仅允许这一次
              </button>
            </div>
          </Modal>,
          document.body,
        )}
    </div>
  )
}
