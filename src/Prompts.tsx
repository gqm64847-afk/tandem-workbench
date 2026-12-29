import { useState } from 'react'
import { NotePencil, Plus, Trash, CaretUp, CaretDown, BookmarkSimple } from '@phosphor-icons/react'
import { configure, useOptions, type Prompt } from './customize'
import type { Actions, Workspace } from './App'
import { names } from './data'
import { providerIds, type Agent, type Chat } from './store'
import { Button, Menu } from './ui'
import { isDesktop } from './desktop'
import { webEdition } from './browser'

export function promptItems(list: Prompt[], agent: Agent) {
  return list.filter((p) => p.scope === 'all' || p.scope === agent)
}
export function insertPrompt(ws: Workspace, chat: Chat, text: string) {
  const area = document.getElementById('input-' + chat.agent) as HTMLTextAreaElement | null
  if (!area || area.dataset.chat !== chat.id) return
  const draft = area.value ? area.value + '\n\n' + text : text
  ws.updateChat(chat.id, { draft })
  requestAnimationFrame(() => {
    if (area.dataset.chat !== chat.id) return
    area.focus({ preventScroll: true })
    area.setSelectionRange(draft.length, draft.length)
    area.scrollTop = area.scrollHeight
  })
}
export function PromptMenu({ ws, chat, actions }: { ws: Workspace; chat: Chat; actions: Actions }) {
  const entries = promptItems(useOptions().prompts, chat.agent)
  if (!entries.length) return null
  return (
    <Menu
      label={names[chat.agent] + ' 常用提示词'}
      align="left"
      items={[
        ...entries.map((p) => ({
          text: p.label,
          icon: <BookmarkSimple size={16} />,
          onSelect: () => insertPrompt(ws, chat, p.text),
        })),
        {
          text: '管理常用提示词',
          icon: <NotePencil size={16} />,
          onSelect: () => actions.open({ kind: 'settings', page: 'chat' }),
        },
      ]}
    >
      <BookmarkSimple size={18} />
    </Menu>
  )
}
export function PromptLibrary({ mark }: { mark: (value: boolean) => void }) {
  const { prompts } = useOptions()
  const [draft, change] = useState<Prompt>()
  const [remove, confirm] = useState(false)
  function edit(p?: Prompt) {
    change(p)
    confirm(false)
    mark(false)
  }
  const save = (list: Prompt[]) => {
    configure({ prompts: list })
    edit()
  }
  function move(i: number, step: number) {
    const list = prompts.slice()
    list.splice(i + step, 0, ...list.splice(i, 1))
    save(list)
  }
  const update = (patch: Partial<Prompt>) => {
    if (draft) {
      mark(true)
      change({ ...draft, ...patch })
    }
  }
  return (
    <div className="prompt-library">
      <h4>常用提示词</h4>
      <p className="pref-help">
        可指定使用它的 Agent。点击输入框旁的书签即可插入草稿，由你确认发送。
        {isDesktop || webEdition ? '' : '保存在此浏览器，避免填写密码和密钥。'}
      </p>
      {draft ? (
        <form
          className="pref-card field-grid"
          onSubmit={(e) => {
            e.preventDefault()
            if (remove || !draft.label.trim() || !draft.text.trim()) return
            const item = { ...draft, label: draft.label.trim(), id: draft.id || crypto.randomUUID() }
            save(draft.id ? prompts.map((p) => (p.id === draft.id ? item : p)) : [...prompts, item])
          }}
        >
          <label className="pref-field">
            提示词名称
            <input
              autoFocus
              required
              maxLength={50}
              value={draft.label}
              placeholder="例如 代码复核"
              onChange={(e) => update({ label: e.target.value })}
            />
          </label>
          <label className="pref-field">
            适用范围
            <select
              aria-label="提示词适用范围"
              value={draft.scope}
              onChange={(e) => update({ scope: e.target.value as Prompt['scope'] })}
            >
              <option value="all">所有 Agent</option>
              {draft.scope !== 'all' && !providerIds.includes(draft.scope) && (
                <option value={draft.scope}>已移除的连接</option>
              )}
              {providerIds.map((a) => (
                <option key={a} value={a}>
                  {names[a]}
                </option>
              ))}
            </select>
          </label>
          <label className="pref-field full">
            提示词正文
            <textarea
              required
              rows={4}
              placeholder="输入要重复使用的内容"
              value={draft.text}
              onChange={(e) => update({ text: e.target.value })}
            />
          </label>
          <div className="prompt-actions full">
            {remove ? (
              <>
                <span>删除这条提示词？</span>
                <button className="pref-btn" type="button" onClick={() => confirm(false)}>
                  返回
                </button>
                <button
                  type="button"
                  className="pref-btn danger"
                  onClick={() => save(prompts.filter((p) => p.id !== draft.id))}
                >
                  确认删除
                </button>
              </>
            ) : (
              <>
                {draft.id && (
                  <Button label="删除这条提示词" onClick={() => confirm(true)}>
                    <Trash size={16} />
                  </Button>
                )}
                <button type="button" className="pref-btn" onClick={() => edit()}>
                  取消
                </button>
                <button className="pref-btn solid" disabled={!draft.label.trim() || !draft.text.trim()}>
                  保存提示词
                </button>
              </>
            )}
          </div>
        </form>
      ) : (
        <>
          {prompts.length > 0 && (
            <div className="pref-card">
              {prompts.map((p, i) => (
                <div className="pref-row" key={p.id}>
                  <BookmarkSimple size={17} />
                  <button className="pref-copy" onClick={() => edit(p)} aria-label={'编辑提示词 ' + p.label}>
                    <strong>{p.label}</strong>
                    <span>{p.scope === 'all' ? '所有 Agent' : names[p.scope] || '已移除的连接'}</span>
                  </button>
                  <Button label={'上移提示词 ' + p.label} disabled={!i} onClick={() => move(i, -1)}>
                    <CaretUp size={14} />
                  </Button>
                  <Button
                    label={'下移提示词 ' + p.label}
                    disabled={i === prompts.length - 1}
                    onClick={() => move(i, 1)}
                  >
                    <CaretDown size={14} />
                  </Button>
                </div>
              ))}
            </div>
          )}
          <button className="pref-btn" onClick={() => edit({ id: '', scope: 'all', label: '', text: '' })}>
            <Plus size={15} />
            新增提示词
          </button>
        </>
      )}
    </div>
  )
}
