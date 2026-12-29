import { browserRequest, webEdition, WebStateConflict } from './browser.ts'
import { bookmarks, readingKey } from '../server/reading.mjs'
import type { WorkspaceState } from './persistence'

type Fields = Record<string, unknown>
const labelsKey = 'tandem.native.labels.v1'
const pinsKey = 'tandem.native.pins.v1'
const byId = (items: WorkspaceState['drafts']) =>
  Object.fromEntries(items.map(({ id, agent, directory }) => [id, { agent, directory }]))
const fromPins = (list: string | undefined) =>
  Object.fromEntries((JSON.parse(list || '[]') as string[]).map((id) => [id, true]))
function diff(before: Fields, after: Fields, removed: null | false = null) {
  const updates: Fields = {}
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const value = after[key]
    if (JSON.stringify(before[key]) !== JSON.stringify(value))
      updates[key] = value === undefined ? removed : value
  }
  return updates
}

// Only a modified draft is transmitted, even when the profile contains years
// of session aliases. A tab never sends a whole stale workspace on close.
export function stateChanges(last: WorkspaceState, next: WorkspaceState) {
  const prefs = diff(last.preferences, next.preferences)
  const delta: Fields = {}
  if (readingKey in prefs) {
    delta.reading = diff(bookmarks(last.preferences[readingKey]), bookmarks(next.preferences[readingKey]))
    delete prefs[readingKey]
  }
  if (labelsKey in prefs) {
    delta.labels = diff(
      JSON.parse(last.preferences[labelsKey] || '{}'),
      JSON.parse(next.preferences[labelsKey] || '{}'),
      false,
    )
    delete prefs[labelsKey]
  }
  if (pinsKey in prefs) {
    delta.pins = diff(fromPins(last.preferences[pinsKey]), fromPins(next.preferences[pinsKey]), false)
    delete prefs[pinsKey]
  }
  if (Object.keys(prefs).length) delta.prefs = prefs
  const drafts = diff(byId(last.drafts), byId(next.drafts))
  if (Object.keys(drafts).length) delta.drafts = drafts
  const projects = next.projects.filter((dir) => !last.projects.includes(dir))
  if (projects.length) delta.projects = projects
  const edits: Fields = {}
  for (const id of new Set([...Object.keys(last.edits), ...Object.keys(next.edits)])) {
    const change = diff(last.edits[id] || {}, next.edits[id] || {})
    if (!Object.keys(change).length) continue
    if ('draft' in change) change.previous = last.edits[id]?.draft ?? null
    edits[id] = change
  }
  if (Object.keys(edits).length) delta.edits = edits
  return delta
}

let stored: WorkspaceState
let inFlight: Promise<void> | undefined
let timer: number, deadline: number
let pending:
  | {
      value: WorkspaceState
      resolve: () => void
      reject: (error: unknown) => void
      done: Promise<void>
    }
  | undefined
let failure: unknown
let largeWrite = false
type RemoteDraft = { id: string; remote: string | null }
type Reply = { saving: boolean; conflicts: RemoteDraft[] }
export type DraftConflict = RemoteDraft & { local: string }
const listeners = new Set<() => void>()
let conflicts: DraftConflict[] = []

export const draftConflicts = {
  subscribe(fn: () => void) {
    listeners.add(fn)
    return () => {
      listeners.delete(fn)
    }
  },
  snapshot: () => conflicts,
}

function changed(next: DraftConflict[]) {
  if (conflicts.length === next.length && conflicts.every((d, i) => d === next[i])) return
  conflicts = next
  for (const listener of listeners) listener()
}

const textOf = (value: WorkspaceState, id: string) => value.edits[id]?.draft || ''
const savingOff = () => new WebStateConflict('其他标签页已关闭草稿保存，请先复制当前输入再刷新。')

function updateConflicts(value: WorkspaceState, rejected: RemoteDraft[]) {
  if (value.preferences['tandem.saveDrafts'] === 'no') return changed([])
  const next = conflicts.map((item) => {
    const local = textOf(value, item.id)
    return local === item.local ? item : { ...item, local }
  })
  for (const item of rejected) next.push({ ...item, local: textOf(value, item.id) })
  changed(next)
}

// Keep conflicting text in this tab only. Other drafts, filenames excluded,
// and model changes in the same chat can still reach the encrypted archive.
export function isolateDrafts(delta: Fields, blocked: RemoteDraft[]) {
  const edits = delta.edits as Record<string, Fields> | undefined
  if (!edits) return
  for (const { id } of blocked) {
    const patch = edits[id]
    if (!patch) continue
    delete patch.draft
    delete patch.previous
    if (!Object.keys(patch).length) delete edits[id]
  }
  if (!Object.keys(edits).length) delete delta.edits
}

export async function loadWebState() {
  const state = await browserRequest<WorkspaceState>('state')
  stored = structuredClone(state)
  return state
}

function commit() {
  if (!pending || inFlight) return
  window.clearTimeout(deadline)
  window.clearTimeout(timer)
  const job = pending
  pending = undefined
  inFlight = (async () => {
    const delta = stateChanges(stored, job.value)
    isolateDrafts(delta, conflicts)
    let rejected: RemoteDraft[] = []
    if (Object.keys(delta).length) {
      const json = JSON.stringify({ separateDrafts: true, ...delta })
      largeWrite = new TextEncoder().encode(json).byteLength > 60000
      const reply = await browserRequest<Reply>('state', json, !largeWrite)
      if (!reply.saving && job.value.preferences['tandem.saveDrafts'] !== 'no') throw savingOff()
      rejected = reply.conflicts
    }
    stored = job.value
    updateConflicts(stored, rejected)
    failure = undefined
  })()
    .then(job.resolve, (reason) => {
      failure = reason
      job.reject(reason)
    })
    .finally(() => {
      largeWrite = false
      inFlight = undefined
      if (pending) commit()
    })
}

export function saveWebState(value: WorkspaceState) {
  if (!pending) {
    let resolve!: () => void
    let reject!: (error: unknown) => void
    const done = new Promise<void>((ok, no) => {
      resolve = ok
      reject = no
    })
    pending = { value, resolve, reject, done }
    deadline = window.setTimeout(commit, 850)
  }
  pending.value = value
  const done = pending.done
  window.clearTimeout(timer)
  if (document.hidden) commit()
  else timer = window.setTimeout(commit, 120)
  return done
}

async function drain() {
  while (pending || inFlight) {
    commit()
    await inFlight
  }
  if (failure) throw failure
}

export async function flushWebState() {
  await drain()
  if (conflicts.length) throw new WebStateConflict('请先处理草稿冲突。')
}

function withText(value: WorkspaceState, id: string, draft: string) {
  const entry = { ...value.edits[id], draft: draft || undefined }
  return { ...value, edits: { ...value.edits, [id]: entry } }
}

const queueBusy = () => !!(inFlight || pending)

export async function resolveDraft(
  item: DraftConflict,
  choice: string,
  apply: (id: string, expected: string, text: string) => void,
) {
  await drain()
  if (queueBusy() || !conflicts.includes(item)) return false
  const { id, remote, local } = item
  let resolved = false
  // Both choices compare against the exact version on screen, including a
  // deletion. No local content is discarded before the server acknowledges.
  const save = (async () => {
    const body = JSON.stringify({
      separateDrafts: true,
      edits: { [id]: { previous: remote, draft: choice || null } },
    })
    const reply = await browserRequest<Reply>('state', body)
    if (!reply.saving) throw savingOff()
    const updated = reply.conflicts[0]
    const current = textOf(pending?.value ?? stored, id)
    if (updated || current !== local) {
      const latest = updated ?? { id, remote: choice || null }
      changed(conflicts.map((c) => (c === item ? { ...latest, local: current } : c)))
      return
    }
    stored = withText(stored, id, choice)
    if (pending) pending.value = withText(pending.value, id, choice)
    apply(id, local, choice)
    changed(conflicts.filter((c) => c !== item))
    resolved = true
  })()
  inFlight = save
    .catch(() => {})
    .finally(() => {
      inFlight = undefined
      if (pending) commit()
    })
  await save
  return resolved
}

if (webEdition) {
  window.addEventListener('beforeunload', (event) => {
    commit()
    // Only interrupt navigation if the browser cannot carry the remaining
    // write after unloading or a previous save has actually failed.
    if (failure || largeWrite || pending || conflicts.length) {
      event.preventDefault()
      event.returnValue = true
    }
  })
  window.addEventListener('pagehide', commit)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) commit()
  })
}
