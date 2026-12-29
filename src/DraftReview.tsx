import { useState, useSyncExternalStore } from 'react'
import { ArrowsLeftRight, Check, Copy, PencilSimple } from '@phosphor-icons/react'
import type { Workspace } from './App'
import { names } from './data'
import { stableId } from './persistence'
import { AgentIcon, Button, Modal } from './ui'
import { draftConflicts, resolveDraft, type DraftConflict } from './webState'
import { WebStateConflict } from './browser'

type Props = { ws: Workspace; toast: (message: string) => void }

export function DraftReview({ ws, toast }: Props) {
  const items = useSyncExternalStore(draftConflicts.subscribe, draftConflicts.snapshot)
  const [open, setOpen] = useState(false)
  if (!items.length) return null
  const close = () => setOpen(false)
  return (
    <>
      <div className="storage-error draft-warning" role="alert">
        <ArrowsLeftRight size={16} />
        <span>另一标签页修改了同一份草稿。此页的版本尚未保存。</span>
        <button type="button" onClick={() => setOpen(true)}>
          对比草稿{items.length > 1 && ' (' + items.length + ')'}
        </button>
      </div>
      {open && <Compare key={items[0].id} item={items[0]} ws={ws} toast={toast} close={close} />}
    </>
  )
}

function Compare({ item, ws, toast, close }: Props & { item: DraftConflict; close: () => void }) {
  const { id, local, remote } = item
  const project = ws.projects.find((p) => p.chats.some((c) => stableId(c) === id))
  const chat = project?.chats.find((c) => stableId(c) === id)
  const [busy, setBusy] = useState(false)
  const [merged, setMerged] = useState<string>()
  const [copied, setCopied] = useState('')
  const [error, setError] = useState('')
  async function choose(text: string) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      if (await resolveDraft(item, text, ws.local.replaceDraft)) {
        if (!draftConflicts.snapshot().length) close()
        toast(text ? '草稿已保存' : '草稿已清空')
      } else {
        setError('对比期间草稿又有变化。请核对最新内容，再选择版本。')
      }
    } catch (reason) {
      setError(
        reason instanceof WebStateConflict ? reason.message : '保存失败，两个版本仍在。请检查连接后重试。',
      )
    } finally {
      setBusy(false)
    }
  }
  function card(label: string, text: string, submit: string) {
    return (
      <section>
        <header>
          <strong>{label}</strong>
          <small>{text.length} 字符</small>
          <Button
            label={'复制' + label}
            disabled={!text}
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(text)
                setCopied(label)
              } catch {
                setError('未能访问剪贴板，请选中文字后复制。')
              }
            }}
          >
            {copied === label ? <Check /> : <Copy />}
          </Button>
        </header>
        <div className="draft-text" tabIndex={0} dir="auto">
          {text || <em>空草稿</em>}
        </div>
        {merged === undefined && (
          <button disabled={busy} type="button" onClick={() => choose(text)}>
            {text ? submit : '采用空白并清除草稿'}
          </button>
        )}
      </section>
    )
  }
  return (
    <Modal
      className="draft-compare"
      title="对比草稿"
      onClose={() => {
        if (!busy) close()
      }}
    >
      {chat && (
        <div className="draft-source">
          <AgentIcon agent={chat.agent} size={17} />
          <b>{names[chat.agent]}</b>
          <span>
            {project?.name} / {chat.title}
          </span>
        </div>
      )}
      <p>选择一个版本或合并文字，保存后更新这条会话的输入框。附件保留在当前页。</p>
      <div className="draft-pair">
        {card('当前页', local, '保留当前页')}
        {card('已保存版本', remote || '', '使用已保存版本')}
      </div>
      {merged !== undefined && (
        <label>
          合并后的草稿
          <textarea
            aria-label="合并后的草稿"
            value={merged}
            autoFocus
            disabled={busy}
            onChange={(e) => setMerged(e.target.value)}
            spellCheck={false}
            rows={4}
          />
        </label>
      )}
      {error && (
        <p className="draft-problem" role="alert">
          {error}
        </p>
      )}
      <div className="form-btns">
        <button type="button" disabled={busy} onClick={close}>
          稍后处理
        </button>
        {merged === undefined ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => setMerged([remote, local].filter(Boolean).join('\n\n'))}
          >
            <PencilSimple size={15} />
            合并编辑
          </button>
        ) : (
          <button
            type="button"
            className="primary"
            disabled={busy || !merged.trim()}
            onClick={() => choose(merged)}
          >
            保存合并结果
          </button>
        )}
      </div>
    </Modal>
  )
}
