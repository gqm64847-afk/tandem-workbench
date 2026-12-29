import { createVault } from './vault.mjs'
import { isBookmark, mergeBookmarks, readingKey, resumeKey } from './reading.mjs'
import { check } from './request.mjs'

const key = 'browser:workspace:v1'
const labelsKey = 'tandem.native.labels.v1'
const pinsKey = 'tandem.native.pins.v1'
const saveKey = 'tandem.saveDrafts'
const empty = () => ({ version: 1, preferences: {}, projects: [], edits: {}, drafts: [] })
const record = (obj) => obj && typeof obj === 'object' && !Array.isArray(obj)
const id = (s) => typeof s === 'string' && /^[a-z][\w-]*:[^\s\x00-\x1f]{1,1024}$/.test(s)
const directory = (s) => typeof s === 'string' && s.length > 0 && s.length <= 32768 && !s.includes('\x00')
const valid = (test) => check(test, '工作台更改格式无效。')
const preferences = new Set(
  [
    'theme',
    'layout',
    'ratio',
    'send',
    'collapsed',
    'left',
    'right',
    'focus',
    'saveDrafts',
    'resumeReading',
    'attachmentStorage',
    'historyScope',
    'foldedAgents',
    'custom.v1',
    'native.selection.v1',
  ].map((s) => 'tandem.' + s),
)

// The state is independent from the WebView profile. Apply only changed
// fields so a background tab cannot roll back edits to other agents.
export function applyWebChanges(before, changes, conflicts) {
  valid(record(changes))
  const { prefs = {}, projects = [], drafts = {}, edits = {}, labels = {}, pins = {}, reading = {} } = changes
  valid(
    Object.keys(changes).every((s) =>
      ['prefs', 'projects', 'drafts', 'edits', 'labels', 'pins', 'reading'].includes(s),
    ),
  )
  valid([prefs, drafts, edits, labels, pins, reading].every(record) && Array.isArray(projects))
  const state = structuredClone(before)
  const settings = state.preferences
  for (const [k, v] of Object.entries(prefs)) {
    valid(preferences.has(k) && typeof v === 'string')
    if (k === 'tandem.attachmentStorage') valid(v === 'app' || v === 'system')
    if (k === saveKey || k === resumeKey) valid(v === 'yes' || v === 'no')
    if (k === 'tandem.native.selection.v1' || k === 'tandem.custom.v1') {
      let value
      try {
        value = JSON.parse(v)
      } catch {}
      valid(record(value) && (k !== 'tandem.native.selection.v1' || record(value.active)))
    }
    settings[k] = v
  }
  if (settings[resumeKey] !== 'yes') delete settings[readingKey]
  else if (Object.keys(reading).length) {
    for (const [k, v] of Object.entries(reading)) valid(id(k) && (v === null || isBookmark(v)))
    settings[readingKey] = mergeBookmarks(settings[readingKey], reading)
  }
  if (Object.keys(labels).length) {
    const names = JSON.parse(settings[labelsKey] || '{}')
    for (const [k, v] of Object.entries(labels)) {
      valid(id(k) && (v === null || typeof v === 'string' || v === false))
      if (v === false) delete names[k]
      else names[k] = v
    }
    settings[labelsKey] = JSON.stringify(names)
  }
  if (Object.keys(pins).length) {
    const pinned = new Set(JSON.parse(settings[pinsKey] || '[]'))
    for (const [k, v] of Object.entries(pins)) {
      valid(id(k) && typeof v === 'boolean')
      if (v) pinned.add(k)
      else pinned.delete(k)
    }
    settings[pinsKey] = JSON.stringify([...pinned])
  }
  valid(projects.every(directory))
  state.projects = [...new Set([...projects, ...state.projects])]
  for (const [k, delta] of Object.entries(edits)) {
    valid(id(k) && record(delta))
    const entry = (state.edits[k] ??= {})
    for (const [field, value] of Object.entries(delta)) {
      valid(
        ['model', 'effort', 'draft', 'previous'].includes(field) &&
          (value === null || typeof value === 'string'),
      )
      if (field === 'previous') continue
      if (field === 'draft') {
        if (settings[saveKey] === 'no') continue
        const current = entry.draft ?? null
        if (current !== value && current !== (delta.previous ?? null)) {
          // Older callers expect an all-or-nothing write. Only the compare
          // dialog client opts into an independent result for each draft.
          check(conflicts, '另一标签页修改了同一份草稿。请先复制当前输入，再刷新页面。', 409)
          conflicts.push({ id: k, remote: current })
          continue
        }
      }
      if (value === null) delete entry[field]
      else entry[field] = value
    }
    if (!Object.keys(entry).length) delete state.edits[k]
  }
  if (settings[saveKey] === 'no') {
    for (const [k, v] of Object.entries(state.edits)) {
      delete v.draft
      if (!Object.keys(v).length) delete state.edits[k]
    }
  }
  const registered = new Map(state.drafts.map((d) => [d.id, d]))
  for (const [k, v] of Object.entries(drafts)) {
    valid(id(k))
    if (v === null) {
      if (!state.edits[k]) registered.delete(k)
      continue
    }
    valid(
      record(v) &&
        directory(v.directory) &&
        /^[a-z][a-z0-9-]{0,63}$/.test(v.agent) &&
        k.startsWith(v.agent + ':draft:') &&
        /^[a-f0-9-]{36}$/i.test(k.slice(v.agent.length + 7)),
    )
    registered.set(k, { id: k, agent: v.agent, directory: v.directory })
  }
  state.drafts = [...registered.values()]
  return state
}

export function createWebState(directory) {
  const vault = createVault(directory)
  async function open() {
    await vault.ready()
  }
  function read() {
    const snapshot = vault.get(key) ?? empty()
    check(snapshot.version === 1, '本机存档版本无法识别，已保留原始数据。', 409)
    return snapshot
  }
  return {
    async load() {
      await open()
      return read()
    },
    async update(delta) {
      valid(record(delta))
      const { separateDrafts, ...changes } = delta
      valid(separateDrafts === undefined || separateDrafts === true)
      const conflicts = separateDrafts ? [] : undefined
      await open()
      // Read and merge under the SQLite write lock, even if a separate
      // development server happens to use the same Windows profile.
      let saving
      vault.save(() => {
        const state = applyWebChanges(read(), changes, conflicts)
        saving = state.preferences[saveKey] !== 'no'
        return { [key]: state }
      })
      return { ok: true, saving, ...(conflicts ? { conflicts } : {}) }
    },
    close: () => vault.close(),
  }
}
