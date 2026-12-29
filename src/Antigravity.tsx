import { macDesktop } from './desktop'
import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowBendUpLeft,
  ArrowRight,
  ArrowUpRight,
  GitBranch,
  PaperPlaneTilt,
  TerminalWindow,
} from '@phosphor-icons/react'
import type { Actions, Workspace } from './App'
import { AgentIcon, Modal } from './ui'
import { names } from './data'
import type { Chat } from './store'
import { canContinue, continuationOptions } from './agy-context'
import './antigravity.css'

type Props = { ws: Workspace; chat: Chat; actions: Actions }
export function AntigravityBar({ ws, chat, actions, review }: Props & { review: () => void }) {
  if (!ws.connected || chat.inTerminal) return null
  const candidates = ws.project.chats
  const child = candidates.find(
    (c) => c.agent === chat.agent && (c.agyParent || c.continuedFrom) === chat.id && !c.failure,
  )
  if (canContinue(chat) || child) {
    if (chat.failure && !child) return null
    return (
      <div className="agy-origin" role="group" aria-label={names[chat.agent] + ' 续聊'}>
        <GitBranch size={15} />
        <span className="truncate" title="续聊和原会话分别保存">
          {chat.agySource === 'desktop' ? '桌面端记录' : '历史记录'}
        </span>
        {canContinue(chat) && !chat.failure && (
          <button
            type="button"
            onClick={review}
            disabled={ws.pending.has(chat.id)}
            title="在新会话中继续，发送前可以编辑带入的历史"
          >
            带上下文续聊 <ArrowUpRight size={13} />
          </button>
        )}
        {child && (
          <button className="agy-go" type="button" title={child.title} onClick={() => actions.select(child)}>
            最近续聊 <ArrowRight size={13} />
          </button>
        )}
      </div>
    )
  }
  const parentId = chat.agyParent || chat.continuedFrom
  const parent = parentId && candidates.find((c) => c.agent === chat.agent && c.id === parentId)
  if (!parent) return null
  return (
    <div className="agy-origin" role="group" aria-label="续聊来源">
      <GitBranch size={15} />
      <span>独立续聊</span>
      <button type="button" title={parent.title} onClick={() => actions.select(parent)}>
        <ArrowBendUpLeft size={14} />
        <span className="truncate">返回原会话 · {parent.title}</span>
      </button>
    </div>
  )
}

export function AntigravityDialog({ ws, chat, actions, close }: Props & { close: () => void }) {
  const [preview] = useState(() => ({ ...continuationOptions(chat), revision: chat.revision }))
  type Scope = 'all' | 'recent' | 'none'
  const [scope, change] = useState<Scope>(preview.count ? preview.initial : 'none')
  const [edits, edit] = useState<Partial<Record<Scope, string>>>({})
  const current = scope === 'none' ? '' : (edits[scope] ?? preview[scope])
  const changed = preview.revision !== chat.revision || !canContinue(chat)
  const large =
    current.length > 96000 || current.length + chat.draft.trim().length + (current ? 200 : 0) > 120000
  const auth = ws.local.auth[chat.agent]
  const label = names[chat.agent]
  const missing = auth === 'missing'
  const locked = ws.pending.has(chat.id) || chat.inTerminal || ws.local.sync.failedIds.has(chat.id)
  const sent = useRef(false)
  const disabled =
    missing ||
    changed ||
    locked ||
    large ||
    (!chat.draft.trim() && !chat.files.length) ||
    (scope !== 'none' && !current.trim())
  function confirm() {
    if (sent.current || disabled || !preview.revision) return
    if (auth === 'login') {
      void ws.local.login(chat.agent)
      return
    }
    sent.current = true
    close()
    void ws.local.actions.send(chat.id, { confirmed: true, context: current, revision: preview.revision })
  }
  return createPortal(
    <Modal className={'compact-dialog agy-dialog ' + chat.agent} title="继续这段对话" onClose={close}>
      <div className="compact-owner">
        <AgentIcon agent={chat.agent} size={18} />
        <b>{label}</b>
        <span className="truncate" title={chat.title}>
          {chat.title}
        </span>
      </div>
      <p>将在同一项目新建 {label} 会话，原记录保留。只带入下方文字，历史附件和工具状态不会复制。</p>
      <div className="compact-pick" role="group" aria-label="带入范围">
        <button
          aria-pressed={scope === 'all'}
          disabled={!preview.all}
          title={preview.all ? '带入全部可见消息的文字' : '历史过长或为空，可选择近期摘录'}
          onClick={() => change('all')}
        >
          全部 {preview.count} 条
        </button>
        <button aria-pressed={scope === 'recent'} disabled={!preview.recent} onClick={() => change('recent')}>
          近期摘录
        </button>
        <button aria-pressed={scope === 'none'} onClick={() => change('none')}>
          不带历史
        </button>
      </div>
      {scope !== 'none' && (
        <>
          <div className="agy-caption">
            <label htmlFor="agy-history">
              {scope === 'all' ? '历史文字' : '最近 ' + preview.recentCount + ' 条摘录'} · 可编辑
            </label>
            <span>{current.length.toLocaleString()} 字符</span>
            {edits[scope] !== undefined && (
              <button type="button" onClick={() => edit({ ...edits, [scope]: undefined })}>
                还原
              </button>
            )}
          </div>
          <textarea
            id="agy-history"
            key={scope}
            spellCheck={false}
            aria-label="编辑要带入的历史"
            value={current}
            onChange={(e) => edit({ ...edits, [scope]: e.target.value })}
          />
        </>
      )}
      <div className="agy-caption">
        <label htmlFor="agy-next">本轮消息</label>
        {chat.files.length > 0 && <span>附带本轮 {chat.files.length} 个文件</span>}
      </div>
      {!!chat.failedFileCount && !chat.files.length && (
        <div className="compact-error" role="status">
          本轮未附带原文件。需要附件时，请取消预览并重新添加。
        </div>
      )}
      <textarea
        id="agy-next"
        className="agy-next"
        aria-label="本轮消息"
        data-autofocus
        placeholder={'接下来想让 ' + label + ' 做什么？'}
        rows={2}
        value={chat.draft}
        onChange={(e) => ws.updateChat(chat.id, { draft: e.target.value })}
        onKeyDown={(e) => {
          if (
            e.key === 'Enter' &&
            (e.ctrlKey || e.metaKey) &&
            !e.nativeEvent.isComposing &&
            e.keyCode !== 229
          ) {
            e.preventDefault()
            confirm()
          }
        }}
      />
      {(changed || large || missing) && (
        <div role="alert" className="compact-error">
          {changed
            ? '原记录已更新，请重新打开续聊预览。'
            : large
              ? '带入内容过长，请选近期摘录或编辑历史。'
              : '请先安装 ' + label + ' CLI。'}
        </div>
      )}
      <div className="compact-actions">
        {chat.agySource === 'desktop' && !missing && (
          <button
            type="button"
            className="agy-terminal"
            title="在内置终端使用官方 /resume 导入完整会话副本"
            onClick={() => {
              close()
              actions.terminal(chat, '/resume')
            }}
          >
            <TerminalWindow size={16} />
            原生导入
          </button>
        )}
        <button type="button" onClick={close}>
          取消
        </button>
        <button type="button" className="primary" disabled={disabled} onClick={confirm} title={macDesktop?'⌘ + Enter':'Ctrl + Enter'}>
          <PaperPlaneTilt size={15} />
          {auth === 'login' ? '登录后继续' : scope === 'none' ? '新建并发送' : '续聊并发送'}
        </button>
      </div>
    </Modal>,
    document.body,
  )
}
