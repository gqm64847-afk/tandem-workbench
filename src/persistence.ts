import { useSyncExternalStore } from 'react'
import { isDesktop, loadDesktopState, saveDesktopState } from './desktop'
import { webEdition, WebStateConflict } from './browser'
import { loadWebState, saveWebState } from './webState'
import { providerIds, type Agent, type Chat, type Project } from './store'

export type ChatEdit = Partial<
  Pick<Chat, 'draft' | 'files' | 'model' | 'effort' | 'uploads' | 'composerEpoch'>
>
export type Edits = Record<string, ChatEdit>
type Draft = { id: string; agent: Agent; directory: string }
export type WorkspaceState = {
  version: 1
  preferences: Record<string, string>
  edits: Edits
  drafts: Draft[]
  projects: string[]
}
const state: WorkspaceState = { version: 1, preferences: {}, edits: {}, drafts: [], projects: [] }
const persistent = isDesktop || webEdition
export const labelsKey = 'tandem.native.labels.v1'
export const pinsKey = 'tandem.native.pins.v1'
const selectionKey = 'tandem.native.selection.v1'
const bindings = new Map<string, string>()
const watchers = new Set<() => void>()
let readError = false
let warning = ''
let writeError = ''
let retryAt = 0
function notify() {
  watchers.forEach((fn) => fn())
}
export function useSaveWarning() {
  return useSyncExternalStore(
    (fn) => {
      watchers.add(fn)
      return () => {
        watchers.delete(fn)
      }
    },
    () => writeError || warning,
  )
}

export const stableId = (chat: Chat) =>
  chat.sessionId && !chat.id.startsWith('agy:cli:')
    ? chat.agent + ':' + chat.sessionId.toLowerCase()
    : chat.id
const resolved = (id: string) => bindings.get(id) || id
function rekey<T>(record: Record<string, T>) {
  return Object.fromEntries(Object.entries(record).map(([id, value]) => [resolved(id), value]))
}

// Persist only composition settings and unsent text. Never serialize project.chats or message bodies.
function snapshot(): WorkspaceState {
  const preferences = { ...state.preferences }
  if (preferences[labelsKey])
    preferences[labelsKey] = JSON.stringify(rekey(JSON.parse(preferences[labelsKey])))
  if (preferences[pinsKey])
    preferences[pinsKey] = JSON.stringify([
      ...new Set<string>((JSON.parse(preferences[pinsKey]) as string[]).map(resolved)),
    ])
  if (preferences[selectionKey]) {
    const last = JSON.parse(preferences[selectionKey])
    for (const a of providerIds) if (last.active[a]) last.active[a] = resolved(last.active[a])
    preferences[selectionKey] = JSON.stringify(last)
  }
  const edits: Edits = {}
  for (const [id, { model, effort, draft }] of Object.entries(rekey(state.edits))) {
    const text = preferences['tandem.saveDrafts'] !== 'no' && draft ? draft : undefined
    if (text || model || effort) edits[id] = { draft: text, model, effort }
  }
  // Don't grow the registry forever with untouched new tabs.
  const named = JSON.parse(preferences[labelsKey] || '{}')
  const pins = new Set(JSON.parse(preferences[pinsKey] || '[]'))
  const active = new Set(Object.values(JSON.parse(preferences[selectionKey] || '{}').active || {}))
  const drafts = state.drafts.filter((d) => edits[d.id] || named[d.id] || pins.has(d.id) || active.has(d.id))
  return { version: 1, projects: state.projects, drafts, preferences, edits }
}
let scheduled = false
function persist() {
  if (!persistent || readError || scheduled) return
  scheduled = true
  queueMicrotask(async () => {
    scheduled = false
    try {
      if (webEdition) await saveWebState(snapshot())
      else await saveDesktopState(snapshot())
      if (writeError) {
        writeError = ''
        retryAt = 0
        notify()
      }
    } catch (error) {
      const conflict = error instanceof WebStateConflict
      retryAt = conflict ? Infinity : Date.now() + 3000
      writeError = conflict
        ? error.message
        : webEdition
          ? '暂时无法保存草稿和偏好。请保留此页面，恢复连接后会自动重试。'
          : '未能保存本机草稿和偏好。请保留当前窗口，并检查磁盘空间及草稿大小。'
      notify()
    }
  })
}

export function retryWebSave(manual = false) {
  if (!webEdition || !writeError || !Number.isFinite(retryAt) || (!manual && Date.now() < retryAt)) return
  retryAt = Date.now() + 6000
  persist()
}
if (webEdition) window.addEventListener('online', () => retryWebSave(true))

export const preferences = {
  getItem(key: string) {
    return persistent ? (state.preferences[key] ?? null) : localStorage.getItem(key)
  },
  setItem(key: string, value: string) {
    if (!persistent) {
      localStorage.setItem(key, value)
      return
    }
    if (state.preferences[key] === value) return
    state.preferences[key] = value
    persist()
  },
}
export const initialEdits = () => state.edits
export function rememberProject(directory: string) {
  if (!persistent || state.projects.includes(directory)) return
  state.projects = [directory, ...state.projects]
  persist()
}
export function rememberChats(edits: Edits, projects: Project[]) {
  if (!persistent || !projects.length) return
  const remaining = new Map(state.drafts.map((d) => [d.id, d]))
  let changed = edits !== state.edits
  state.edits = edits
  for (const project of projects) {
    for (const chat of project.chats) {
      if (!chat.id.startsWith(chat.agent + ':draft:')) continue
      if (chat.sessionId) {
        if (!bindings.has(chat.id)) changed = true
        bindings.set(chat.id, stableId(chat))
        remaining.delete(chat.id)
      } else if (project.directory) {
        // Blank tabs need registry entries on next launch, even when they only have a custom title.
        remaining.set(chat.id, { id: chat.id, agent: chat.agent, directory: project.directory })
      }
    }
  }
  const drafts = Array.from(remaining.values())
  if (changed || JSON.stringify(drafts) !== JSON.stringify(state.drafts)) {
    state.drafts = drafts
    persist()
  }
}

export async function prepareDesktop(request: <T>(path: string, data: object) => Promise<T>) {
  if (!persistent) return
  try {
    const saved = webEdition ? await loadWebState() : ((await loadDesktopState()) as WorkspaceState | null)
    if (!saved) return
    if (
      saved.version !== 1 ||
      !Array.isArray(saved.drafts) ||
      !Array.isArray(saved.projects) ||
      !saved.preferences ||
      !saved.edits
    )
      throw Error()
    for (const value of Object.values(saved.preferences)) if (typeof value !== 'string') throw Error()
    if (saved.preferences[pinsKey] && !Array.isArray(JSON.parse(saved.preferences[pinsKey]))) throw Error()
    if (saved.preferences[selectionKey] && !JSON.parse(saved.preferences[selectionKey]).active) throw Error()
    if (saved.preferences[labelsKey] && !JSON.parse(saved.preferences[labelsKey])) throw Error()
    for (const patch of Object.values(saved.edits)) {
      if (
        !patch ||
        typeof patch !== 'object' ||
        Object.entries(patch).some(
          ([k, v]) => !['effort', 'draft', 'model'].includes(k) || typeof v !== 'string',
        )
      )
        throw Error()
    }
    Object.assign(state, saved)
  } catch {
    readError = true
    warning = '无法读取 Windows 加密存档。已保护原文件，本次更改仅保留在当前窗口。'
    return
  }
  try {
    let skipped = 0
    for (let i = 0; i < Math.max(state.projects.length, state.drafts.length); i += 48) {
      const batch = { projects: state.projects.slice(i, i + 48), drafts: state.drafts.slice(i, i + 48) }
      const result = await request<{ skipped: number; alreadyOpen?: number }>('restore', batch)
      skipped += Math.max(0, result.skipped - (result.alreadyOpen || 0))
    }
    if (skipped) warning = skipped + ' 个项目或草稿目录暂时不可用，已保留本机存档。'
  } catch {
    warning = '未能恢复部分项目或草稿。存档仍在本机，可重启重试。'
  }
}
