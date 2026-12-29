export const builtins = ['codex', 'claude', 'agy', 'dsh', 'muse'] as const
export const acpIds = ['gemini', 'opencode', 'kimi', 'copilot'] as const
export type ApiAgent = `api-${string}`
export type NativeAgent = (typeof builtins)[number] | (typeof acpIds)[number]
export type Agent = NativeAgent | ApiAgent
export const providerIds: Agent[] = [...builtins]

export type Activity = { kind: 'tool' | 'summary' | 'status'; text: string }
export type Relay = {
  id: string
  projectId: string
  from: Agent
  fromId: string | null
  sourceMessageId?: string
  to: Agent
  toId: string
  started: number
  state: 'sending' | 'returning' | 'completed' | 'failed' | 'stopped'
  auto: boolean
  returned: boolean
  cancelled?: boolean
  reason?: string
}
export type Message = {
  retryFor?: string
  relay?: { id: string; from: Agent; fromId: string | null; returning: boolean }
  activity?: Activity[]
  id: string
  role: 'user' | 'assistant'
  text: string
  time: string
  changes?: { path: string; added: number; removed: number }[]
  durationMs?: number
  images?: { ref: string; alt: string }[]
  files?: string[]
  example?: 'code' | 'review'
}

export type Chat = {
  composerEpoch?: string
  agySource?: 'desktop' | 'cli' | 'archive'
  agyParent?: string
  continuedFrom?: string
  canContinue?: boolean
  failureCode?: string
  failedPromptId?: string
  failedTurnId?: string
  failedFileCount?: number
  permission?: { id: string; name: string; expires: number }
  compacting?: boolean
  inTerminal?: boolean
  uploads?: File[]
  startedAt?: number
  activity?: Activity[]
  effort?: string
  pending?: boolean
  failure?: string
  sessionId?: string
  revision?: string
  id: string
  agent: Agent
  title: string
  messages: Message[]
  draft: string
  files: string[]
  model: string
  updated: number
}

export type Project = {
  directory?: string
  id: string
  name: string
  branch: string
  chats: Chat[]
  active: Record<'codex' | 'claude', string> & Partial<Record<Agent, string>>
}

type ChatPatch = Partial<Pick<Chat, 'draft' | 'files' | 'model' | 'effort' | 'uploads'>>
type Persistence = Pick<Storage, 'getItem' | 'setItem'>

const key = 'tandem.workspace.v1'
const untitled = '新会话'
const agents: Agent[] = ['codex', 'claude']
const uid = () => crypto.randomUUID?.() ?? crypto.getRandomValues(new Uint32Array(4)).join('-')
const clock = () => new Date().toTimeString().slice(0, 5)

function blankChat(agent: Agent): Chat {
  const model = agent === 'codex' ? 'GPT-5.4' : 'Claude Sonnet 4.6'
  return {
    id: uid(),
    agent,
    title: untitled,
    model,
    updated: Date.now(),
    messages: [],
    draft: '',
    files: [],
  }
}

function blankProject(name: string): Project {
  const codex = blankChat('codex')
  const claude = blankChat('claude')
  return {
    id: uid(),
    name,
    branch: 'main',
    chats: [codex, claude],
    active: { codex: codex.id, claude: claude.id },
  }
}

function validProjects(projects: Project[]) {
  const ids = new Set<string>()
  function unique(id: string) {
    if (!id || typeof id !== 'string' || ids.has(id)) return false
    ids.add(id)
    return true
  }
  function filenames(files: unknown) {
    return Array.isArray(files) && files.every((file) => typeof file === 'string')
  }
  return (
    Array.isArray(projects) &&
    projects.length > 0 &&
    projects.every(
      (p) =>
        unique(p.id) &&
        typeof p.name === 'string' &&
        typeof p.branch === 'string' &&
        Array.isArray(p.chats) &&
        p.chats.every(
          (c) =>
            unique(c.id) &&
            agents.includes(c.agent) &&
            typeof c.draft === 'string' &&
            typeof c.title === 'string' &&
            typeof c.model === 'string' &&
            Number.isFinite(c.updated) &&
            filenames(c.files) &&
            Array.isArray(c.messages) &&
            c.messages.every(
              (m) =>
                typeof m.id === 'string' &&
                typeof m.text === 'string' &&
                typeof m.time === 'string' &&
                (m.role === 'user' || m.role === 'assistant') &&
                (!m.files || filenames(m.files)),
            ),
        ) &&
        agents.every((agent) => p.chats.some((c) => c.agent === agent && c.id === p.active[agent])),
    )
  )
}

export function createWorkspace(seed: Project[], storage?: Persistence) {
  let projects = seed.length ? seed : [blankProject('Tandem')]
  let project = projects[0]!
  let storageError = false
  try {
    storage ??= window.localStorage
    const raw = storage.getItem(key)
    if (raw) {
      const saved = JSON.parse(raw)
      if (validProjects(saved.projects)) {
        projects = saved.projects
        project = projects.find((p) => p.id === saved.projectId) ?? projects[0]!
      }
    }
  } catch {
    storageError = true
  }

  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const listeners = new Set<() => void>()
  function snapshot() {
    const pending: ReadonlySet<string> = new Set(timers.keys())
    return { project, projects, pending, storageError }
  }
  let current = snapshot()

  function publish() {
    try {
      storage ??= window.localStorage
      storage.setItem(
        key,
        JSON.stringify({ projects, projectId: project.id }, (key, value) =>
          key === 'uploads' ? undefined : value,
        ),
      )
      storageError = false
    } catch {
      storageError = true
    }
    current = snapshot()
    listeners.forEach((notify) => notify())
  }

  function replace(next: Project, select = false) {
    projects = projects.map((p) => (p.id === next.id ? next : p))
    if (select || next.id === project.id) project = next
    publish()
  }

  // Timer callbacks must resolve the original chat, even after a project switch.
  function withChat(id: string, action: (owner: Project, chat: Chat) => void) {
    for (const owner of projects) {
      const chat = owner.chats.find((c) => c.id === id)
      if (chat) return action(owner, chat)
    }
  }

  function edit(id: string, patch: ChatPatch | Pick<Chat, 'title'>) {
    withChat(id, (owner, chat) => {
      replace({ ...owner, chats: owner.chats.map((c) => (c === chat ? { ...chat, ...patch } : c)) })
    })
  }

  function append(owner: Project, chat: Chat, message: Message, patch: Partial<Chat> = {}) {
    const next = { ...chat, ...patch, messages: [...chat.messages, message], updated: Date.now() }
    replace({ ...owner, chats: owner.chats.map((c) => (c === chat ? next : c)) })
  }

  function cancel(id: string) {
    clearTimeout(timers.get(id))
    return timers.delete(id)
  }

  const actions = {
    selectProject(id: string) {
      const next = projects.find((p) => p.id === id)
      if (!next || next === project) return
      project = next
      publish()
    },
    addProject(name: string) {
      if (!name.trim()) return
      project = blankProject(name.trim())
      projects = [project, ...projects]
      publish()
    },
    openChat(id: string) {
      withChat(id, (owner, chat) => {
        replace({ ...owner, active: { ...owner.active, [chat.agent]: id } }, true)
      })
    },
    newChat(agent: Agent) {
      const chat = blankChat(agent)
      replace({
        ...project,
        active: { ...project.active, [agent]: chat.id },
        chats: [chat, ...project.chats],
      })
    },
    renameChat(id: string, title: string) {
      if (title.trim()) edit(id, { title: title.trim() })
    },
    deleteChat(id: string) {
      withChat(id, (owner, { agent }) => {
        cancel(id)
        const chats = owner.chats.filter((c) => c.id !== id)
        const active = { ...owner.active }
        if (active[agent] === id) {
          const other = chats.filter((c) => c.agent === agent).sort((a, b) => b.updated - a.updated)[0]
          const next = other ?? blankChat(agent)
          if (!other) chats.unshift(next)
          active[agent] = next.id
        }
        replace({ ...owner, chats, active })
      })
    },
    updateChat(id: string, patch: ChatPatch) {
      edit(id, patch)
    },
    send(id: string) {
      withChat(id, (owner, chat) => {
        const text = chat.draft.trim()
        if (timers.has(id) || (!text && !chat.files.length)) return
        const message: Message = { id: uid(), role: 'user', text, time: clock() }
        if (chat.files.length) message.files = [...chat.files]
        const title =
          chat.title === untitled && !chat.messages.length
            ? Array.from(text.split('\n')[0] || chat.files[0] || untitled)
                .slice(0, 24)
                .join('')
            : chat.title
        timers.set(
          id,
          setTimeout(() => {
            timers.delete(id)
            withChat(id, (p, c) => {
              const agent = c.agent === 'codex' ? 'Codex' : 'Claude Code'
              append(p, c, {
                id: uid(),
                role: 'assistant',
                time: clock(),
                text: `这条消息已保存在当前 ${agent} 会话中。演示模式下，消息不会发送给模型，也不会修改项目文件。`,
              })
            })
          }, 1800),
        )
        append(owner, chat, message, { draft: '', files: [], uploads: [], title })
      })
    },
    stop(id: string) {
      if (cancel(id)) publish()
    },
  }

  return {
    actions,
    getSnapshot: () => current,
    subscribe(notify: () => void) {
      listeners.add(notify)
      return () => {
        listeners.delete(notify)
        if (!listeners.size && timers.size) {
          timers.forEach((_, id) => cancel(id))
          current = snapshot()
        }
      }
    },
  }
}
