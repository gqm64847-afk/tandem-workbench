import { streamBatch, type UploadProgress } from './transfer'
import { useDelivery, TransportFailure } from './delivery'
import { options } from './customize'
import { accessToken as token, webEdition } from './browser'
import { isAcp } from './providers'
import { useProviderHub } from './providers'
import { encodeAttachment } from './attachments'
import {
  initialEdits,
  labelsKey,
  preferences,
  rememberChats,
  rememberProject,
  stableId,
  type Edits,
  type ChatEdit as Patch,
} from './persistence'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useCatalogs } from './useCatalogs'
import { useSync } from './sync'
import { providerIds, type Agent, type Chat, type Project } from './store'

export const connected = webEdition || Boolean(token)
type Login = 'ready' | 'configured' | 'login' | 'unknown' | 'missing'
type Labels = Record<string, string | null>
const pendingProject: Project = {
  id: '',
  name: '同步中',
  branch: '',
  active: { codex: '', claude: '' },
  chats: [],
}
function labels(): Labels {
  try {
    return JSON.parse(preferences.getItem(labelsKey) || '{}') || {}
  } catch {
    return {}
  }
}

export async function request<T>(path: string, data?: object, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(
    path === 'compact' ? 300000 : path.startsWith('catalog?') ? 50000 : 35000,
  )
  const response = await fetch('/api/' + path, {
    method: data ? 'POST' : 'GET',
    body: data ? JSON.stringify(data) : undefined,
    mode: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
    headers: { 'X-Tandem': token ?? '', 'Content-Type': 'application/json' },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  }).catch(() => {
    throw new TransportFailure('本机服务未响应，请重新打开 Tandem。')
  })
  if (response.status === 403) throw new Error('本机服务已重启，请刷新页面。')
  if (response.ok && path === 'media' && response.headers.get('Content-Type')?.startsWith('image/'))
    return (await response.blob()) as T
  const json = await response.json().catch(() => {
    throw new TransportFailure('本机服务返回的数据不完整，请重新同步。')
  })
  if (path === 'turns' && response.ok && typeof json?.id !== 'string')
    throw new TransportFailure('未能读取发送回执。')
  if (!response.ok) throw new Error(json.error || '操作失败，请重试。')
  return json
}
export function accessMedia(
  chatId: string,
  messageId: string,
  ref: string,
  action: 'open' | 'preview' | 'reveal',
) {
  if (!connected) return Promise.reject(new Error('请在桌面版查看本地文件。'))
  return request<Blob | { ok: true }>('media', { chatId, messageId, ref, action })
}
export function placeholder(p: Project, agent: Agent): Chat {
  return {
    id: 'blank:' + p.id + ':' + agent,
    title: '新会话',
    agent,
    model: options().models[agent]?.model || '默认模型',
    effort: options().models[agent]?.effort,
    messages: [],
    draft: '',
    files: [],
    updated: 0,
  }
}

export function useNative() {
  const hub = useProviderHub()
  const delivery = useDelivery(request)
  const [overrides, rename] = useState<Labels>(labels)
  const sync = useSync(connected, (c) => overrides[c.id] !== null && overrides[stableId(c)] !== null)
  const catalog = useCatalogs(connected, request)
  const knownHub = useRef(hub)
  useEffect(() => {
    if (!webEdition || knownHub.current === hub) return
    knownHub.current = hub
    for (const profile of hub.profiles) void catalog.refresh(profile.id, false)
  }, [hub, catalog.refresh])
  const acpCounts = useRef<Partial<Record<Agent, number>>>({})
  useEffect(() => {
    for (const id of providerIds) {
      if (!isAcp(id)) continue
      const count = sync.counts[id] || 0
      if (count > 0 && count !== acpCounts.current[id]) void catalog.refresh(id, false)
      acpCounts.current[id] = count
    }
  }, [sync.counts, catalog.refresh])
  const [edits, edit] = useState<Edits>(initialEdits)
  const [bound, setBound] = useState<{ from: string; to: string }>()
  const [blanks, showBlank] = useState<Record<string, boolean>>({})
  const [staged, stage] = useState<{ id: string; agent: Agent; projectId: string; updated: number }[]>([])
  const reservations = useRef(new Map<string, Promise<void>>())
  useLayoutEffect(() => {
    if (!staged.length) return
    const known = new Set(sync.projects.flatMap((p) => p.chats.map((c) => c.id)))
    const waiting = staged.filter((d) => !known.has(d.id))
    if (waiting.length === staged.length) return
    for (const d of staged) if (known.has(d.id)) reservations.current.delete(d.id)
    stage(waiting)
  }, [sync.projects, staged])
  const [error, setError] = useState('')
  const [statuses, setAuth] = useState<Record<Agent, Login>>({
    codex: 'unknown',
    claude: 'unknown',
    agy: 'unknown',
    dsh: 'unknown',
    muse: 'unknown',
    gemini: 'unknown',
    opencode: 'unknown',
    kimi: 'unknown',
    copilot: 'unknown',
  })
  const auth = useMemo(() => {
    const current = { ...statuses }
    for (const p of hub.profiles) current[p.id] = p.enabled ? 'ready' : 'missing'
    return current
  }, [statuses, hub])
  const [loginHint, hint] = useState('')
  const active = useRef(new Set<string>())
  const batches = useRef(new Map<string, AbortController>())
  // Browser File handles stay in this window only. A failed upload must
  // match all four identifiers before a retry can use these handles again.
  const submittedFiles = useRef(
    new Map<
      string,
      {
        turnId: string
        agent: Agent
        projectId: string
        uploads: File[]
        before?: string
        seen: boolean
      }
    >(),
  )
  useEffect(() => {
    const saved = submittedFiles.current
    if (!saved.size) return
    for (const owner of sync.projects) {
      for (const chat of owner.chats) {
        const previous = saved.get(chat.id)
        if (!previous || previous.projectId !== owner.id || previous.agent !== chat.agent) continue
        if (previous.before === chat.revision && !previous.seen) continue
        if (chat.pending || chat.failedTurnId === previous.turnId) previous.seen = true
        else if (previous.seen || !chat.failure) saved.delete(chat.id)
      }
    }
  }, [sync.projects])
  const [transfers, track] = useState<Record<string, UploadProgress>>({})
  function clearTransfer(id: string) {
    if (!batches.current.delete(id)) return
    track((old) => {
      if (!old[id]) return old
      const next = { ...old }
      delete next[id]
      return next
    })
  }
  useEffect(() => {
    if (!webEdition) return
    const protect = (event: BeforeUnloadEvent) => {
      if (!batches.current.size) return
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', protect)
    return () => window.removeEventListener('beforeunload', protect)
  }, [])
  const [sending, setSending] = useState(new Set<string>())
  const selection = useRef(0)
  const logged = useRef<Agent | null>(null)
  async function checkLogin() {
    try {
      const result = await request<Record<Agent, Login>>('status')
      setAuth({
        ...result,
        agy: result.agy ?? 'missing',
        dsh: result.dsh ?? 'missing',
        muse: result.muse ?? 'missing',
      })
      if (logged.current && ['ready', 'configured'].includes(result[logged.current])) hint('')
    } catch {
      /* 同步状态栏单独显示连接错误 */
    }
  }
  useEffect(() => {
    if (!connected) return
    void checkLogin()
    const timer = window.setInterval(() => {
      if (!document.hidden) void checkLogin()
    }, 30000)
    window.addEventListener('focus', checkLogin)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', checkLogin)
    }
  }, [])
  const projects = useMemo(
    () =>
      sync.projects.map((p) => {
        const active = { ...p.active }
        const chats = p.chats.flatMap((c) => {
          const other = stableId(c)
          const title = Object.hasOwn(overrides, c.id) ? overrides[c.id] : overrides[other]
          return title === null && !c.pending
            ? []
            : [{ ...c, ...(edits[c.id] ?? edits[other]), title: title || c.title }]
        })
        for (const d of staged) {
          if (d.projectId !== p.id || overrides[d.id] === null || chats.some((c) => c.id === d.id)) continue
          chats.unshift({
            ...placeholder(p, d.agent),
            id: d.id,
            updated: d.updated,
            ...edits[d.id],
            title: overrides[d.id] || '新会话',
          })
          if (sync.plannedDraft(p.id, d.agent) === d.id) active[d.agent] = d.id
        }
        for (const agent of providerIds) {
          const blank = placeholder(p, agent)
          const patch = edits[blank.id]
          if (
            overrides[blank.id] !== null &&
            (patch?.draft || patch?.model || patch?.effort || patch?.files?.length)
          ) {
            chats.push({ ...blank, ...patch, title: overrides[blank.id] || blank.title })
            if (blanks[blank.id] || !active[agent]) active[agent] = blank.id
          }
          if (active[agent] && !chats.some((c) => c.id === active[agent]))
            active[agent] = chats.find((c) => c.agent === agent)?.id || ''
        }
        return { ...p, active, chats }
      }),
    [sync.projects, edits, overrides, blanks, hub, staged],
  )
  useLayoutEffect(
    () => rememberChats(edits, staged.length ? projects : sync.projects),
    [edits, projects, sync.projects, staged],
  )
  const project = projects.find((p) => p.id === sync.project?.id) ?? pendingProject
  const pending: ReadonlySet<string> = new Set([
    ...sending,
    ...projects.flatMap((p) => p.chats.filter((c) => c.pending).map((c) => c.id)),
  ])
  function selected(agent: Agent) {
    const chat = project.chats.find((c) => c.id === project.active[agent])
    if (chat) return chat
    const blank = placeholder(project, agent)
    return { ...blank, ...edits[blank.id] }
  }
  function updateChat(id: string, patch: Patch) {
    const chat = project.chats.find((c) => c.id === id)
    const key = chat ? stableId(chat) : id
    edit((old) => ({ ...old, [id]: { ...(old[id] ?? old[key]), ...patch } }))
  }
  // Compare uses persisted keys, including a newly bound native session. The
  // active project may have changed during review. Keep its attachments intact.
  function replaceDraft(key: string, expected: string, text: string) {
    const ids = new Set([key])
    for (const p of sync.projects) for (const c of p.chats) if (stableId(c) === key) ids.add(c.id)
    edit((old) => {
      const next = { ...old }
      for (const id of ids) {
        if (id !== key && !old[id]) continue
        if ((old[id]?.draft ?? '') !== expected && id !== key) continue
        next[id] = { ...old[id], draft: text }
      }
      return next
    })
  }
  function failedInput(chat: Chat) {
    if (!chat.failure || !chat.failedPromptId) return
    const msg = chat.messages.find(
      (m) =>
        m.role === 'user' &&
        (m.id === chat.failedPromptId || (!!chat.failedTurnId && m.retryFor === chat.failedTurnId)),
    )
    if (!msg) return
    const saved = submittedFiles.current.get(chat.id)
    const uploads =
      saved &&
      saved.turnId === chat.failedTurnId &&
      saved.agent === chat.agent &&
      saved.projectId === project.id
        ? saved.uploads
        : []
    const missing = !!chat.failedFileCount && uploads.length !== chat.failedFileCount
    return {
      missing,
      count: uploads.length,
      restore() {
        if (chat.draft || chat.files.length || active.current.has(chat.id)) return
        updateChat(chat.id, { draft: msg.text, uploads, files: uploads.map((f) => f.name) })
      },
    }
  }
  function alias(next: Labels) {
    rename(next)
    try {
      preferences.setItem(labelsKey, JSON.stringify(next))
    } catch {
      setError('无法在此浏览器中保存会话别名。')
    }
  }
  function focusSelection() {
    selection.current++
    setError('')
  }
  async function addProject(directory: string, agent: Agent = 'codex') {
    focusSelection()
    const result = await request<{ id: string }>('projects', { directory, agent })
    rememberProject(directory)
    sync.refresh(result.id)
  }
  function reserve(id: string, agent: Agent, projectId: string) {
    const job = reservations.current.get(id)
    if (job) return job
    const ready = request<{ id: string }>('chats', { agent, projectId, draftId: id })
      .then((result) => {
        if (result.id !== id) throw Error('新会话标识不一致，请重新打开工作台。')
      })
      .catch((error) => {
        reservations.current.delete(id)
        throw error
      })
    reservations.current.set(id, ready)
    return ready
  }
  async function newChat(agent: Agent, draft?: string) {
    // Use an isolated composer immediately, even when the filesystem scan or
    // the creation RPC is slow. Never let a fast Enter land in the old tab.
    const id = agent + ':draft:' + crypto.randomUUID()
    const projectId = project.id
    focusSelection()
    sync.planDraft(projectId, agent, id)
    const prefs = options().models[agent]
    if (prefs?.model || prefs?.effort || draft) updateChat(id, { ...prefs, ...(draft ? { draft } : {}) })
    stage((old) => [...old, { id, agent, projectId, updated: Date.now() }])
    showBlank((old) => ({ ...old, [placeholder(project, agent).id]: false }))
    try {
      await reserve(id, agent, projectId)
      sync.refresh()
    } catch (e) {
      setError((e as Error).message)
      sync.refresh()
    }
  }
  function bindBlank(id: string, next: string) {
    setBound({ from: id, to: next })
    showBlank((old) => ({ ...old, [id]: false }))
    if (overrides[id]) {
      const migrated = { ...overrides, [next]: overrides[id] }
      delete migrated[id]
      alias(migrated)
    }
  }
  function receiveRelay(agent: Agent, id: string, original?: string, append?: string, background = false) {
    if (!background) focusSelection()
    const blank = placeholder(project, agent).id
    const move = original === blank
    if (move) bindBlank(blank, id)
    else showBlank((old) => ({ ...old, [blank]: false }))
    const chat = project.chats.find((c) => c.id === id)
    if (append || move)
      edit((old) => {
        const value = move ? old[blank] : (old[id] ?? (chat ? old[stableId(chat)] : undefined))
        const draft = value?.draft ?? chat?.draft ?? ''
        return {
          ...old,
          ...(move ? { [blank]: {} } : {}),
          [id]: { ...value, ...(append ? { draft: (draft ? draft + '\n\n' : '') + append } : {}) },
        }
      })
    if (background) return
    sync.planDraft(project.id, agent)
    if (chat) sync.openChat(id)
    sync.refresh(id)
  }
  async function send(id: string, continuation?: { context: string; revision: string; confirmed: true }) {
    const chat = providerIds.map(selected).find((c) => c.id === id)
    if (!chat || (!chat.draft.trim() && !chat.uploads?.length) || active.current.has(id) || chat.pending)
      return
    if (logged.current === chat.agent) {
      logged.current = null
      hint('')
    }
    setError('')
    active.current.add(id)
    setSending(new Set(active.current))
    const position = selection.current
    const creating = id.startsWith('blank:')
    const controller = new AbortController()
    let upload: string | undefined
    let handed = false
    try {
      if (staged.some((d) => d.id === id)) await reserve(id, chat.agent, project.id)
      const uploads = chat.uploads ?? []
      const size = uploads.reduce((s, f) => s + f.size, 0)
      // Tiny messages stay on the direct path. Other selections stream to
      // disk with a fixed memory footprint independent of the file size.
      const storage = preferences.getItem('tandem.attachmentStorage') === 'app' ? 'app' : 'system'
      const streaming =
        (storage === 'app' && !!uploads.length) ||
        uploads.length > 6 ||
        size > 1024 * 1024 ||
        uploads.some((f) => !f.size) ||
        (chat.agent.startsWith('api-') && !!uploads.length)
      if (streaming) {
        batches.current.set(id, controller)
        const scope = { agent: chat.agent, projectId: project.id, chatId: creating ? null : id }
        upload = (
          await request<{ id: string }>('uploads', { count: uploads.length, total: size, storage, ...scope })
        ).id
        await streamBatch({ ...scope, id: upload }, uploads, controller.signal, (p) =>
          track((old) => ({ ...old, [id]: p })),
        )
        controller.signal.throwIfAborted()
        clearTransfer(id)
      }
      const attachments =
        !upload && uploads.length ? await Promise.all(uploads.map(encodeAttachment)) : undefined
      const result = await delivery.submit(id, {
        continuation,
        attachments,
        upload,
        chatId: creating ? null : id,
        projectId: project.id,
        agent: chat.agent,
        model: chat.model,
        effort: chat.effort,
        text: chat.draft.trim(),
      })
      handed = true
      submittedFiles.current.delete(result.id)
      if (result.turnId && uploads.length) {
        submittedFiles.current.set(result.id, {
          turnId: result.turnId,
          agent: chat.agent,
          projectId: project.id,
          uploads,
          before: creating || continuation ? undefined : chat.revision,
          seen: false,
        })
      }
      if (creating) bindBlank(id, result.id)
      edit((old) => {
        const patch = old[id] ?? old[stableId(chat)] ?? {}
        // Drop only the attachments included in this request. A new draft can
        // already be under construction while a large file is being encoded.
        const submitted = new Set(uploads)
        const remaining = (patch.uploads || []).filter((file) => !submitted.has(file))
        const next = {
          ...(creating ? { model: chat.model, effort: chat.effort } : {}),
          ...patch,
          draft: patch.draft === chat.draft ? '' : (patch.draft ?? ''),
          // Drop Chromium's shared undo buffer only when the submitted
          // text was cleared. A newer edit (including IME) stays mounted.
          composerEpoch: patch.draft === chat.draft ? result.turnId : patch.composerEpoch,
          uploads: remaining,
          files: remaining.map((f) => f.name),
        }
        if (continuation) {
          // Preserve edits made to the source during an upload. Only the model
          // choice follows the branch. Pins and aliases belong to the source.
          return { ...old, [id]: next, [result.id]: { model: chat.model, effort: chat.effort } }
        }
        return creating ? { ...old, [id]: {}, [result.id]: next } : { ...old, [id]: next }
      })
      sync.refresh((creating || continuation) && position === selection.current ? result.id : undefined)
    } catch (e) {
      if (!controller.signal.aborted) setError((e as Error).message)
    } finally {
      clearTransfer(id)
      if (upload && !handed) void request('uploads/cancel', { id: upload }).catch(() => {})
      active.current.delete(id)
      setSending(new Set(active.current))
    }
  }
  async function stop(id: string) {
    const transfer = batches.current.get(id)
    if (transfer) {
      transfer.abort()
      return
    }
    const chat = project.chats.find((c) => c.id === id)
    if (!chat) return
    try {
      await request('stop', { chatId: id, agent: chat.agent, projectId: project.id })
      sync.refresh()
    } catch (e) {
      setError((e as Error).message)
    }
  }
  async function login(agent: Agent) {
    try {
      hint('正在启动登录…')
      await request('login', { agent })
      logged.current = agent
      hint('请在打开的官方登录窗口中完成授权，然后返回工作台。')
      void checkLogin()
    } catch (e) {
      hint((e as Error).message)
    }
  }
  const hidden = Object.values(overrides).filter((title) => title === null).length
  return {
    sync,
    hub,
    catalog,
    auth,
    login,
    loginHint,
    checkLogin,
    error,
    clearError: () => {
      setError('')
      hint('')
    },
    hidden,
    bound,
    selected,
    receiveRelay,
    failedInput,
    replaceDraft,
    checking: delivery.checking,
    transfers,
    restore: () => alias(Object.fromEntries(Object.entries(overrides).filter(([, v]) => v !== null))),
    actions: {
      project,
      projects,
      pending,
      storageError: false,
      addProject,
      newChat,
      updateChat,
      send,
      stop,
      selectProject: (id: string) => {
        focusSelection()
        sync.selectProject(id)
      },
      openChat: (id: string) => {
        focusSelection()
        const owner = projects.find((p) => p.chats.some((c) => c.id === id))
        const chat = owner?.chats.find((c) => c.id === id)
        if (!owner || !chat) return
        const blank = placeholder(owner, chat.agent).id
        showBlank((old) => ({ ...old, [blank]: id === blank }))
        const local = staged.some((d) => d.id === id)
        sync.planDraft(owner.id, chat.agent, local ? id : undefined)
        if (id === blank || local) sync.selectProject(owner.id)
        else sync.openChat(id)
      },
      renameChat: (id: string, title: string) => alias({ ...overrides, [id]: title }),
      deleteChat(id: string) {
        if (pending.has(id)) return
        submittedFiles.current.delete(id)
        if (id.startsWith('blank:')) {
          alias({ ...overrides, [id]: null })
          return
        }
        alias({ ...overrides, [id]: null })
        const chat = project.chats.find((c) => c.id === id)
        if (chat && project.active[chat.agent] === id) {
          sync.planDraft(project.id, chat.agent)
          const next = project.chats.find((c) => c.agent === chat.agent && c.id !== id)
          if (next?.id.startsWith('blank:')) showBlank((old) => ({ ...old, [next.id]: true }))
          else if (next) sync.openChat(next.id)
          else void newChat(chat.agent)
        }
      },
    },
  }
}
