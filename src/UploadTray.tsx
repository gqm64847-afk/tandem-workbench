import { useEffect, useState, type DragEvent } from 'react'
import { File, FileText, Images, X } from '@phosphor-icons/react'
import { names } from './data'
import { Button, Modal } from './ui'
import type { Chat } from './store'
import type { Workspace, Actions } from './App'
import { addFiles, isText, picture, sizeOf } from './attachments'

export function stageFiles(ws: Workspace, chat: Chat, actions: Actions, incoming: File[], paste = false) {
  const old = chat.uploads ?? []
  // Windows screenshots often arrive with the same clipboard filename.
  const names = new Set(old.map((file) => file.name.toLowerCase()))
  const inputs = paste
    ? incoming.map((file) => {
        if (!picture(file)) return file
        const ext = file.name.lastIndexOf('.')
        let name = file.name
        for (let i = 2; names.has(name.toLowerCase()); i++)
          name = file.name.slice(0, ext) + ' (' + i + ')' + file.name.slice(ext)
        names.add(name.toLowerCase())
        return name === file.name
          ? file
          : new window.File([file], name, { type: file.type, lastModified: file.lastModified })
      })
    : incoming
  const { added, reason } = addFiles(old, inputs)
  if (reason) actions.toast(reason)
  if (!added.length) return
  const uploads = [...old, ...added]
  const files = Array.from(new Set([...chat.files, ...added.map((f) => f.name)]))
  ws.updateChat(chat.id, { files, uploads })
  requestAnimationFrame(() => {
    const area = document.getElementById('input-' + chat.agent) as HTMLTextAreaElement | null
    if (area?.dataset.chat === chat.id) area.focus({ preventScroll: true })
  })
}

function Chip({
  name,
  file,
  remove,
  locked,
}: {
  name: string
  file?: File
  remove: () => void
  locked: boolean
}) {
  const [url, setUrl] = useState('')
  const [preview, open] = useState(false)
  const [zoom, enlarge] = useState(false)
  const [text, read] = useState('')
  const [broken, fail] = useState(false)
  useEffect(() => {
    if (!file || !picture(file)) return
    const src = URL.createObjectURL(file)
    fail(false)
    setUrl(src)
    return () => URL.revokeObjectURL(src)
  }, [file])
  useEffect(() => {
    if (!preview || !file || !isText(file)) return
    let live = true
    file
      .slice(0, 32768)
      .text()
      .then(
        (s) => {
          if (live) read(s + (file.size > 32768 ? '\n… 仅预览前 32 KB' : ''))
        },
        () => {
          if (live) read('暂时无法预览文件')
        },
      )
    return () => {
      live = false
    }
  }, [preview, file])
  const canPreview = !!file && ((!!url && !broken) || isText(file))
  const body = (
    <>
      {url && !broken ? (
        <img draggable={false} alt={name} src={url} onError={() => fail(true)} />
      ) : file && isText(file) ? (
        <FileText size={20} />
      ) : (
        <File size={20} />
      )}
      <span className="upload-details">
        <strong className="truncate">{name}</strong>
        {file && <small>{broken ? '图片无法预览' : sizeOf(file.size)}</small>}
      </span>
    </>
  )
  return (
    <span className="attachment upload-chip" title={name}>
      {canPreview ? (
        <button
          type="button"
          className="upload-view"
          aria-label={'预览 ' + name}
          onClick={() => {
            enlarge(false)
            open(true)
          }}
        >
          {body}
        </button>
      ) : (
        <span className="upload-view">{body}</span>
      )}
      <Button label={'移除 ' + name} disabled={locked} onClick={remove}>
        <X size={14} />
      </Button>
      {preview && (
        <Modal wide title={name} onClose={() => open(false)}>
          {url ? (
            <div className={'image-canvas' + (zoom ? ' zoom' : '')}>
              <button aria-label="切换图片缩放" onClick={() => enlarge(!zoom)}>
                <img src={url} alt={name} />
              </button>
            </div>
          ) : (
            <pre className="upload-preview">{text}</pre>
          )}
        </Modal>
      )}
    </span>
  )
}
export function DraftFiles({ chat, ws }: { chat: Chat; ws: Workspace }) {
  const [expanded, show] = useState(false)
  const [page, choose] = useState(0)
  if (!chat.files.length) return null
  const uploads = chat.uploads || []
  const data = ws.local.transfers[chat.id]
  const byName = new Map(uploads.map((f) => [f.name, f]))
  const large = chat.files.length > 5
  const pageSize = 48
  const pages = Math.ceil(chat.files.length / pageSize)
  const position = Math.min(page, pages - 1)
  const shown = large
    ? expanded
      ? chat.files.slice(position * pageSize, (position + 1) * pageSize)
      : chat.files.slice(0, 4)
    : chat.files
  const size = uploads.reduce((s, f) => s + f.size, 0)
  const transfer =
    uploads.some(
      (f) => (picture(f) && chat.agent !== 'codex' && chat.agent !== 'claude') || (!picture(f) && !isText(f)),
    ) || uploads.reduce((n, f) => (isText(f) ? n + f.size : n), 0) > 96 * 1024
  return (
    <>
      {(large || data || size > 1024 * 1024) && (
        <div className="batch-bar">
          {data ? (
            <div className="transfer-row">
              <span className="truncate" role="status" title={data.name}>
                {data.paused
                  ? '已暂停，最多保留 20 分钟'
                  : data.checking
                    ? '正在核对进度'
                    : data.count + 1 + ' / ' + data.total}{' '}
                · {data.name}
              </span>
              <small>
                {sizeOf(data.written)} / {sizeOf(data.size)}
              </small>
              <button onClick={data.toggle} aria-label={data.paused ? '继续传输' : '暂停传输'}>
                {data.paused ? '继续' : '暂停'}
              </button>
              <button onClick={() => ws.stop(chat.id)}>取消传输</button>
              <progress
                aria-label="传输进度"
                value={data.size ? data.written : data.count}
                max={data.size || data.total}
              />
            </div>
          ) : (
            <>
              <span>
                {chat.files.length} 个文件 · {sizeOf(size)}
              </span>
              {large && (
                <button
                  aria-expanded={expanded}
                  onClick={() => {
                    choose(0)
                    show(!expanded)
                  }}
                >
                  {expanded ? '收起' : '查看全部'}
                </button>
              )}
              <button onClick={() => ws.updateChat(chat.id, { uploads: [], files: [] })}>清空附件</button>
            </>
          )}
        </div>
      )}
      <div className="files" aria-label="待发送附件">
        {shown.map((name) => (
          <Chip
            key={chat.id + name}
            name={name}
            file={byName.get(name)}
            locked={!!data}
            remove={() =>
              ws.updateChat(chat.id, {
                files: chat.files.filter((n) => n !== name),
                uploads: uploads.filter((f) => f.name !== name),
              })
            }
          />
        ))}
      </div>
      {expanded && pages > 1 && (
        <div className="batch-pages">
          <button disabled={!position} onClick={() => choose(position - 1)}>
            上一页
          </button>
          <span>
            {position + 1} / {pages}
          </span>
          <button disabled={position === pages - 1} onClick={() => choose(position + 1)}>
            下一页
          </button>
        </div>
      )}
      <div className="attachment-note">
        {chat.agent.startsWith('api-')
          ? '确认发送后，附件将随本轮消息交给 ' + names[chat.agent] + '。'
          : !ws.connected
            ? '演示模式仅保存附件名'
            : transfer
              ? '文件通过临时副本提供，能否读取取决于 Agent 的权限与格式支持'
              : '附件仅保留在当前窗口，发送后交给 ' + names[chat.agent]}
      </div>
    </>
  )
}
export function useFileDrop(ws: Workspace, chat: Chat, actions: Actions) {
  const [target, setTarget] = useState('')
  useEffect(() => {
    function reset() {
      setTarget('')
    }
    window.addEventListener('drop', reset)
    window.addEventListener('dragend', reset)
    return () => {
      window.removeEventListener('drop', reset)
      window.removeEventListener('dragend', reset)
    }
  }, [])
  function hover(e: DragEvent<HTMLElement>) {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    setTarget(chat.id)
  }
  const handlers = {
    onDragOver: hover,
    onDragEnter: hover,
    onDragLeave(e: DragEvent<HTMLElement>) {
      if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setTarget('')
    },
    onDrop(e: DragEvent<HTMLElement>) {
      e.preventDefault()
      setTarget('')
      if (!e.dataTransfer.types.includes('Files')) return
      const files = Array.from(e.dataTransfer.files)
      if (!files.length || Array.from(e.dataTransfer.items).some((i) => i.webkitGetAsEntry?.()?.isDirectory))
        return actions.toast('请选择文件，暂不支持整个文件夹')
      stageFiles(ws, chat, actions, files)
    },
  }
  const overlay =
    target === chat.id ? (
      <div className="file-target" role="status">
        <Images size={32} />
        <strong>添加到 {names[chat.agent]}</strong>
        <span>任意格式 · 数量和大小不限</span>
      </div>
    ) : null
  return { handlers, overlay }
}
