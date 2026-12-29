import { providerIds, type Agent, type Chat, type Message, type Project, type Relay } from './store.ts'

type Index = {
  version: string
  projects: Project[]
  counts: Record<'codex' | 'claude', number> & Partial<Record<Agent, number>>
  skipped: number
  relays?: Relay[]
}

type Snapshot = Omit<Index, 'version'> & {
  project: Project | null
  loading: boolean
  lastSync: number
  error: string
  expired: boolean
  loadingIds: ReadonlySet<string>
  failedIds: ReadonlySet<string>
}

function empty(): Snapshot {
  return {
    projects: [],
    project: null,
    counts: { codex: 0, claude: 0 },
    skipped: 0,
    loading: false,
    error: '',
    expired: false,
    lastSync: 0,
    loadingIds: new Set(),
    failedIds: new Set(),
  }
}

type Request = (path: string, signal: AbortSignal) => Promise<Response>
type BodyRequest = { controller: AbortController; revision: string | number }
type Selection = Pick<Project, 'id' | 'active'>
type SelectionStorage = Pick<Storage, 'getItem' | 'setItem'>
const selectionKey = 'tandem.native.selection.v1'
const revision = (chat: Chat) => chat.revision ?? chat.updated

function checkIndex(index: Index) {
  const ids = new Set<string>()
  function unique(id: string) {
    if (!id || typeof id !== 'string' || ids.has(id)) throw new Error('Invalid identifier')
    ids.add(id)
  }
  if (
    !index.version ||
    typeof index.version !== 'string' ||
    !Number.isInteger(index.counts.codex) ||
    !Number.isInteger(index.counts.claude) ||
    !Number.isInteger(index.skipped) ||
    !Array.isArray(index.projects)
  )
    throw new Error('Invalid index')
  for (const p of index.projects) {
    unique(p.id)
    if (typeof p.name !== 'string' || !p.active || !Array.isArray(p.chats)) throw new Error('Invalid project')
    for (const c of p.chats) {
      unique(c.id)
      if (!providerIds.includes(c.agent) || typeof c.title !== 'string' || !Number.isFinite(c.updated))
        throw new Error('Invalid session')
    }
  }
}

function validMessage(m: Message) {
  return (
    typeof m.id === 'string' &&
    typeof m.text === 'string' &&
    typeof m.time === 'string' &&
    (m.role === 'assistant' || m.role === 'user') &&
    (m.files === undefined || (Array.isArray(m.files) && m.files.every((f) => typeof f === 'string')))
  )
}

// Only the most recent selection's identifiers persist. Never put native logs in the demo workspace.
export function createSyncStore(
  request: Request,
  storage?: SelectionStorage,
  canSelect: (chat: Chat) => boolean = () => true,
) {
  const listeners = new Set<() => void>()
  const inFlight = new Map<string, BodyRequest>()
  const loaded = new Map<string, { revision: number | string; cost: number }>()
  const requested = new Set<string>()
  // A sibling pane can refresh the index before our POST /chats resolves.
  // Keep one desired draft per project and agent until its first appearance.
  // A late acknowledgement may refresh data but cannot move the selection.
  const drafts = new Map<string, string>()
  const slot = (projectId: string, agent: Agent) => projectId + ':' + agent
  let state = empty()
  let version = ''
  let visible: readonly Agent[] = providerIds
  let running = false
  let queued = false
  let saved: Selection | null = null
  let indexRequest: AbortController | null = null

  function publish(patch: Partial<Snapshot>) {
    state = { ...state, ...patch, loadingIds: new Set(inFlight.keys()) }
    if (patch.projects && loaded.size) trimHistories()
    listeners.forEach((notify) => notify())
  }

  // Preserve all visible sessions. Bound the inactive body cache independently of the
  // count of session titles, so a long day of switching projects doesn't retain every log.
  function trimHistories() {
    const active = new Set(visible.map((a) => state.project?.active[a]))
    let count = 0,
      cost = 0
    const evicted = new Set<string>()
    for (const [id, item] of Array.from(loaded).reverse()) {
      if (active.has(id)) continue
      if (count >= 10 || cost + item.cost > 8 * 1024 * 1024) {
        loaded.delete(id)
        evicted.add(id)
      } else {
        count++
        cost += item.cost
      }
    }
    if (!evicted.size) return
    const projects = state.projects.map((p) =>
      p.chats.some((c) => evicted.has(c.id))
        ? { ...p, chats: p.chats.map((c) => (evicted.has(c.id) ? { ...c, messages: [] } : c)) }
        : p,
    )
    state = { ...state, projects, project: projects.find((p) => p.id === state.project?.id) ?? null }
  }

  async function readBody(chat: Chat, job: BodyRequest) {
    const { id } = chat
    try {
      const response = await request('/api/sessions/' + encodeURIComponent(id), job.controller.signal)
      if (!response.ok) throw new Error('Read failed')
      const { messages, sessionId: bound } = await response.json()
      if (!Array.isArray(messages) || !messages.every(validMessage)) throw new Error('Invalid messages')
      // A selection, deletion or log update can supersede a request even after its fetch resolves.
      if (inFlight.get(id) !== job) return
      const current = state.project!
      const sessionId =
        typeof bound === 'string' && bound && id.startsWith(chat.agent + ':draft:') && !chat.sessionId
          ? bound
          : undefined
      const project = {
        ...current,
        chats: current.chats.map((c) =>
          c.id === id ? { ...c, messages, ...(sessionId ? { sessionId } : {}) } : c,
        ),
      }
      const failedIds = new Set(state.failedIds)
      failedIds.delete(id)
      loaded.delete(id)
      const cost = messages.reduce(
        (n, m) =>
          n +
          m.text.length +
          (m.files?.reduce((total: number, f: string) => total + f.length + 20, 0) ?? 0) +
          200 +
          (m.activity?.reduce((a: number, item: { text: string }) => a + item.text.length, 0) ?? 0),
        0,
      )
      loaded.set(id, { revision: job.revision, cost })
      inFlight.delete(id)
      publish({ project, projects: state.projects.map((p) => (p === current ? project : p)), failedIds })
    } catch {
      if (inFlight.get(id) !== job) return
      inFlight.delete(id)
      publish({ failedIds: new Set(state.failedIds).add(id) })
    }
  }

  function show(projects: Project[], project: Project | null, patch: Partial<Snapshot> = {}) {
    if (
      project &&
      (saved?.id !== project.id || providerIds.some((a) => saved?.active?.[a] !== project.active[a]))
    ) {
      saved = { id: project.id, active: { ...project.active } }
      try {
        storage?.setItem(selectionKey, JSON.stringify(saved))
      } catch {
        /* Browser storage is optional. */
      }
    }
    const active =
      project?.chats.filter((c) => visible.includes(c.agent) && c.id === project.active[c.agent]) ?? []
    for (const [id, job] of inFlight) {
      if (!active.some((c) => c.id === id && job.revision === revision(c))) {
        inFlight.delete(id)
        job.controller.abort()
      }
    }
    const failedIds = new Set<string>()
    for (const chat of active) {
      const cached = loaded.get(chat.id)
      if (cached?.revision === revision(chat)) {
        loaded.delete(chat.id)
        loaded.set(chat.id, cached)
        continue
      }
      if (state.failedIds.has(chat.id)) failedIds.add(chat.id)
      if (inFlight.has(chat.id)) continue
      const job = { revision: revision(chat), controller: new AbortController() }
      inFlight.set(chat.id, job)
      void readBody(chat, job)
    }
    publish({ ...patch, project, projects, failedIds })
  }

  function applyIndex(index: Index) {
    checkIndex(index)
    const previous = new Map(state.projects.map((p) => [p.id, p]))
    const retained = new Set<string>()
    const projects = index.projects.map((p) => {
      const old = previous.get(p.id)
      const oldChats = new Map(old?.chats.map((c) => [c.id, c]))
      const chats = p.chats.map((c) => {
        const cached = oldChats.get(c.id)
        if (cached?.agent !== c.agent) return { ...c, messages: [] }
        retained.add(c.id)
        return { ...c, messages: cached.messages }
      })
      const active = { ...p.active }
      const last = old?.active ?? (saved?.id === p.id ? saved.active : null)
      for (const agent of providerIds) {
        if (!(agent in active) && !chats.some((c) => c.agent === agent)) continue
        const owned = chats.filter((c) => c.agent === agent && (c.pending || canSelect(c)))
        active[agent] =
          owned.find(
            (c) =>
              c.id === last?.[agent] ||
              (c.sessionId && agent + ':' + c.sessionId.toLowerCase() === last?.[agent]),
          )?.id ??
          owned.find((c) => c.id === active[agent])?.id ??
          owned[0]?.id ??
          ''
      }
      return { ...p, chats, active }
    })
    for (const id of loaded.keys()) if (!retained.has(id)) loaded.delete(id)
    let selected = projects.find((p) => p.id === (state.project?.id ?? saved?.id)) ?? projects[0] ?? null
    for (const id of requested) {
      const owner = projects.find((p) => p.chats.some((c) => c.id === id))
      if (!owner) continue
      const chat = owner.chats.find((c) => c.id === id)!
      owner.active[chat.agent] = id
      selected = owner
      requested.delete(id)
    }
    if (!queued) requested.clear()
    if (drafts.size)
      for (const p of projects) {
        for (const chat of p.chats) {
          const key = slot(p.id, chat.agent)
          if (drafts.get(key) !== chat.id) continue
          if (chat.pending || canSelect(chat)) p.active[chat.agent] = chat.id
          drafts.delete(key)
        }
      }
    version = index.version
    show(projects, selected, {
      counts: index.counts,
      skipped: index.skipped,
      relays: index.relays ?? [],
      loading: false,
      error: '',
      expired: false,
      lastSync: Date.now(),
    })
  }

  async function pull(manual: boolean) {
    if (!running || indexRequest) return
    const controller = new AbortController()
    indexRequest = controller
    if (manual) publish({ loading: true })
    let error = '无法同步本地会话，请检查本地服务后重试。'
    let expired = false
    try {
      const query = version && !requested.size ? '?since=' + encodeURIComponent(version) : ''
      const response = await request('/api/sessions' + query, controller.signal)
      if (controller.signal.aborted) return
      if (response.status === 401 || response.status === 403) {
        expired = true
        error = '同步连接已失效，请刷新页面。'
      }
      if (!response.ok) throw new Error('Read failed')
      if (response.status === 204 && version) {
        const patch = { loading: false, error: '', expired: false, lastSync: Date.now() }
        if (state.failedIds.size) show(state.projects, state.project, patch)
        else publish(patch)
      } else {
        const index = await response.json()
        if (!controller.signal.aborted) applyIndex(index)
      }
    } catch {
      if (!controller.signal.aborted) publish({ loading: false, error, expired })
    } finally {
      if (indexRequest === controller) {
        indexRequest = null
        if (queued) {
          queued = false
          void pull(true)
        }
      }
    }
  }

  return {
    getSnapshot: () => state,
    subscribe(notify: () => void) {
      listeners.add(notify)
      return () => {
        listeners.delete(notify)
      }
    },
    start() {
      running = true
      try {
        storage ??= window.localStorage
        saved = JSON.parse(storage.getItem(selectionKey) ?? 'null')
      } catch {
        saved = null
      }
      void pull(true)
    },
    stop() {
      running = false
      saved = null
      drafts.clear()
      queued = false
      requested.clear()
      indexRequest?.abort()
      indexRequest = null
      for (const job of inFlight.values()) job.controller.abort()
      inFlight.clear()
      loaded.clear()
      version = ''
      publish(empty())
    },
    planDraft(projectId: string, agent: Agent, id?: string) {
      const key = slot(projectId, agent)
      if (id) drafts.set(key, id)
      else drafts.delete(key)
    },
    plannedDraft: (projectId: string, agent: Agent) => drafts.get(slot(projectId, agent)),
    poll() {
      void pull(false)
    },
    refresh(chatId?: string) {
      if (!running) return
      if (chatId) requested.add(chatId)
      // A POST can finish while a poll still represents an earlier filesystem view.
      if (indexRequest) queued = true
      else void pull(true)
    },
    setVisible(agents: Agent[]) {
      if (agents.length === visible.length && agents.every((a) => visible.includes(a))) return
      visible = agents
      if (running && state.project) show(state.projects, state.project)
    },
    selectProject(id: string) {
      const project = state.projects.find((p) => p.id === id)
      if (project) {
        requested.clear()
        show(state.projects, project)
      }
    },
    openChat(id: string) {
      for (const p of state.projects) {
        const chat = p.chats.find((c) => c.id === id)
        if (!chat) continue
        drafts.delete(slot(p.id, chat.agent))
        requested.clear()
        const project = { ...p, active: { ...p.active, [chat.agent]: id } }
        show(
          state.projects.map((other) => (other === p ? project : other)),
          project,
        )
        return
      }
    },
  }
}
