import { useState, useRef } from 'react'
import { createPortal } from 'react-dom'
import { ArrowsInLineVertical, FileText, TerminalWindow } from '@phosphor-icons/react'
import { Modal, AgentIcon } from './ui'
import { names } from './data'
import { request } from './native'
import type { Chat } from './store'
import type { Actions, Workspace } from './App'
import { extractContext } from './commands'

export function CompactDialog({
  ws,
  chat,
  actions,
  extract,
  close,
}: {
  ws: Workspace
  chat: Chat
  actions: Actions
  extract: boolean
  close: () => void
}) {
  const { id, agent } = chat
  const direct = !extract && !!chat.sessionId && (agent === 'codex' || agent === 'claude')
  const [local, choose] = useState(!direct)
  const [content, edit] = useState(() => extractContext(chat.messages))
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const controller = useRef<AbortController | null>(null)
  const projectId = ws.project.id
  async function run() {
    if (busy || controller.current) return
    if (local) {
      if (!content.trim()) return
      close()
      actions.create(agent, content)
      return
    }
    wait(true)
    fail('')
    const token = new AbortController()
    controller.current = token
    try {
      await request('compact', { chatId: id, agent, projectId, confirm: true }, token.signal)
      close()
      actions.toast(names[agent] + ' 已完成上下文压缩')
    } catch (e) {
      fail(token.signal.aborted ? '已请求停止，请在原生终端确认当前进度。' : (e as Error).message)
    } finally {
      wait(false)
      controller.current = null
      ws.local.sync.refresh()
    }
  }
  return createPortal(
    <Modal
      className="compact-dialog"
      title={extract ? '提取上下文' : '压缩上下文'}
      onClose={() => {
        if (!busy) close()
      }}
    >
      <div className="compact-owner">
        <AgentIcon agent={agent} size={18} />
        <b>{names[agent]}</b>
        <span className="truncate">{chat.title}</span>
      </div>
      {direct && (
        <div className="compact-pick">
          <button aria-pressed={!local} disabled={busy} onClick={() => choose(false)}>
            <ArrowsInLineVertical />
            原生压缩
          </button>
          <button aria-pressed={local} disabled={busy} onClick={() => choose(true)}>
            <FileText />
            本地摘录
          </button>
        </div>
      )}
      {local ? (
        <>
          <p>在本机提取首条需求与近期消息。可编辑后放入同一 Agent 的新会话草稿，保留原会话，不附带文件。</p>
          <textarea
            autoFocus
            aria-label="编辑上下文摘录"
            value={content}
            placeholder="当前没有可提取的文字，你也可以直接写下接下来的任务。"
            onChange={(e) => edit(e.target.value)}
          />
          <small>{content.length.toLocaleString()} 字符 · 创建后由你确认发送</small>
        </>
      ) : (
        <>
          <p>
            {names[agent]}{' '}
            将在当前会话中归纳上下文，供后续回复使用。历史消息在工作台中保留，压缩可能消耗模型额度并略去部分细节。
          </p>
          {busy && (
            <div className="compact-progress" role="status">
              <span className="spin" />
              正在等待 {names[agent]} 确认压缩结果…
            </div>
          )}
          {error && (
            <div className="compact-error" role="alert">
              {error}
              <button
                onClick={() => {
                  close()
                  actions.terminal(chat)
                }}
              >
                <TerminalWindow size={16} />
                打开原生终端
              </button>
            </div>
          )}
        </>
      )}
      <div className="compact-actions">
        <button type="button" onClick={() => (busy ? controller.current?.abort() : close())}>
          {busy ? '停止压缩' : '取消'}
        </button>
        <button className="primary" disabled={busy || (local && !content.trim())} onClick={() => void run()}>
          {local ? '放入新会话草稿' : busy ? '正在压缩…' : '确认压缩'}
        </button>
      </div>
    </Modal>,
    document.body,
  )
}
