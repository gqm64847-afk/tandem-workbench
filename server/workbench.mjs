import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import { stat } from 'node:fs/promises'

import { createUploads } from './uploads.mjs'
import {
  canContinue,
  compactContinuation,
  continueAGY,
  continuationFor,
  isAgyFailure,
  needsContinuation,
} from './antigravity.mjs'
import { agentError, failureKind, isAgentError } from './agent-errors.mjs'
import { createRelayHub } from './relay.mjs'
import { mediaFor } from './media.mjs'
import { capabilities, nativeCommands } from './capabilities.mjs'
import { compactChat } from './compact.mjs'
import { createConsoles } from './console.mjs'
import { permissionInbox } from './permission.mjs'
import { createHistorySearch } from './search.mjs'
import { check, RequestError } from './request.mjs'
import { decodeAttachments, prepareAttachments, compactAttachments } from './attachments.mjs'
export { RequestError }
const defaults = ['codex', 'claude', 'agy', 'dsh', 'muse']
const digest = (str) => createHash('sha256').update(str).digest('hex').slice(0, 24)
const isUUID = (value) =>
  typeof value === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value)
const validId = (agent, value) =>
  isUUID(value) ||
  (agent === 'dsh' && typeof value === 'string' && /^session-[A-Za-z0-9_-]{1,150}$/.test(value))
const stamp = (ms) => new Date(ms).toTimeString().slice(0, 5)
const promptMessage = (turn) => ({
  id: turn.id + '-q',
  role: 'user',
  text: turn.text,
  time: stamp(turn.time),
  ...(turn.files?.length ? { files: turn.files } : {}),
})
function releaseFiles(turn) {
  const cleanup = turn.cleanup
  turn.cleanup = undefined
  return cleanup?.()
}
const sessionKey = (agent, id) => agent + ':' + id.toLowerCase()
const tidy = (value) =>
  path.normalize(value.replace(/^\\\\\?\\(?=[a-z]:)/i, '')).replace(/[/\\]+$/, '') || path.parse(value).root
function projectId(cwd) {
  const dir = tidy(cwd)
  return 'p-' + digest(process.platform === 'win32' ? dir.toLowerCase() : dir)
}
function projectFor(cwd) {
  return {
    id: projectId(cwd),
    name: path.basename(cwd) || cwd,
    directory: cwd,
    branch: '',
    chats: [],
    active: { codex: '', claude: '' },
  }
}
function allowedDirectory(dir) {
  if (!dir || typeof dir !== 'string' || !path.isAbsolute(dir) || dir.includes('\0')) return false
  return process.platform !== 'win32' || /^[a-z]:[\\/]/i.test(dir.replace(/^\\\\\?\\/, ''))
}
function chatInfo(id, agent, title) {
  return { id, agent, title, messages: [], draft: '', files: [], model: '默认模型', updated: Date.now() }
}

// All operations resolve an opaque chat id through this registry. A caller cannot
// point a resume request at an arbitrary directory, file or CLI session.
export function createWorkbench({
  records,
  launch,
  loadCatalog,
  root = process.cwd(),
  integrations,
  home,
  uploadRoot,
  loadCapabilities = capabilities,
  consoleCommand,
  compact = compactChat,
}) {
  const providers = {
    includes: (id) => defaults.includes(id) || !!integrations?.imported(id),
    label: (id) => integrations?.label(id),
  }
  const body = (row) =>
    integrations?.imported(row.agent) ? integrations.messages(row) : records.messages(row)
  // Cache per agent. An unsupported provider must never delay reading another's history.
  const catalogs = new Map()
  function catalog(agent, refresh = false) {
    check(providers.includes(agent), '请选择 Agent。')
    if (integrations?.imported(agent))
      return Promise.resolve({ ...integrations.catalog(agent), checkedAt: Date.now() })
    const old = catalogs.get(agent)
    if (old && (old.busy || Date.now() - old.time < (refresh ? 5000 : agent === 'dsh' ? 900000 : 120000)))
      return old.promise
    const entry = { busy: true, time: Date.now() }
    entry.promise = Promise.resolve()
      .then(() => loadCatalog?.(agent))
      .then((data) => {
        if (!data || !Array.isArray(data.models)) throw Error()
        const models = data.models.filter(
          (m) => typeof m.id === 'string' && m.id && typeof m.label === 'string',
        )
        const quotas = (data.quotas || []).filter(
          (q) =>
            Number.isFinite(q.remaining) &&
            q.remaining >= 0 &&
            q.remaining <= 100 &&
            (!q.resetAt || q.resetAt > Date.now()),
        )
        return { ...data, models, quotas, checkedAt: Date.now() }
      })
      .catch(() => ({
        models: [],
        quotas: [],
        note: '暂时无法读取，请稍后刷新。',
        source: '未连接',
        checkedAt: Date.now(),
      }))
      .finally(() => {
        entry.busy = false
        entry.time = Date.now()
      })
    catalogs.set(agent, entry)
    return entry.promise
  }
  const primary = projectFor(path.resolve(root))
  const added = new Map([[primary.id, primary.directory]])
  const drafts = new Map()
  const bindings = new Map()
  const turns = new Map()
  const continuations = new Map()
  let index = new Map()
  let projects = new Map()
  let scanning
  let seq = 0
  const commands = new Map()
  const toolLists = new Map()
  const permissions = permissionInbox()
  const inventories = new Map()
  const compacting = new Map()
  const consoles = createConsoles({ context: commandContext, command: consoleCommand })
  function commandContext({ chatId, agent, projectId: pid }, interactive = false) {
    check(
      typeof agent === 'string' && providers.includes(agent) && projects.has(pid),
      '请先选定项目和 Agent。',
    )
    const p = projects.get(pid)
    const target = chatId === null ? null : lookup(chatId)
    if (target)
      check(target.p.id === pid && target.info.agent === agent, '当前会话不属于该 Agent 或项目。', 409)
    const sessionId = turns.get(chatId)?.sessionId ?? target?.info.sessionId ?? null
    if (sessionId) check(validId(agent, sessionId), '无效的会话标识。')
    if (interactive) {
      check(!integrations?.remote(agent), '自定义服务商没有本机交互终端。')
      check(!turns.get(chatId)?.running && !compacting.has(chatId), '当前会话正在处理任务，请稍候。', 409)
    }
    const imported = needsContinuation(target?.info)
    return {
      agent,
      cwd: p.directory,
      sessionId: imported ? null : sessionId,
      ...(imported && target.info.agySource === 'desktop' ? { importId: sessionId } : {}),
      externalId: imported ? undefined : target?.row?.externalId,
      home,
    }
  }
  async function options(input) {
    const { agent, cwd } = commandContext(input)
    const { tools = false, refresh = false, chatId } = input
    check(typeof tools === 'boolean' && typeof refresh === 'boolean', '无效的命令目录请求。')
    const remote = !!integrations?.remote(agent)
    if (remote) return { entries: [], note: '当前服务商使用独立 API，无法调用本机 CLI 技能。' }
    const key = JSON.stringify([agent, cwd, chatId])
    const prior = inventories.get(key)
    if (prior && (!tools || prior.tools) && (prior.busy || (!refresh && Date.now() - prior.at < 90000)))
      return prior.promise
    const entry = { tools, busy: true, at: Date.now() }
    inventories.set(key, entry)
    const discovered = commands.get(chatId) ?? index.get(chatId)?.row?.commands ?? []
    entry.promise = Promise.resolve()
      .then(() =>
        loadCapabilities({
          agent,
          cwd,
          home,
          tools,
          refresh,
          commands: discovered,
          observed: toolLists.get(chatId) ?? [],
          remote,
        }),
      )
      .catch(() => ({ entries: [], note: '未能读取命令目录，可稍后刷新。' }))
      .finally(() => {
        entry.busy = false
      })
    if (inventories.size > 96) inventories.delete(inventories.keys().next().value)
    return entry.promise
  }
  function permission(input) {
    const { agent, projectId, chatId } = input
    const entry = lookup(chatId)
    check(entry.info.agent === agent && entry.p.id === projectId, '权限请求与会话不匹配。', 409)
    return permissions.resolve(turns.get(chatId), input)
  }
  async function compress(input, signal) {
    const ctx = commandContext(input, true)
    const { chatId } = input
    check(
      ctx.sessionId && ['codex', 'claude'].includes(ctx.agent) && input.confirm === true,
      '请先确认要压缩的原生会话。',
    )
    check(!consoles.owns(chatId), '请先结束当前会话的原生终端。', 409)
    check(!signal?.aborted, '已取消。', 409)
    const controller = new AbortController()
    compacting.set(chatId, controller)
    hub.cancelOnNewTurn(chatId)
    const abort = () => controller.abort()
    signal?.addEventListener('abort', abort, { once: true })
    try {
      return await compact(ctx, controller.signal)
    } finally {
      signal?.removeEventListener('abort', abort)
      compacting.delete(chatId)
    }
  }
  const uploads = createUploads(({ projectId, chatId, agent }) => {
    check(providers.includes(agent) && projects.has(projectId), '请先选定项目和 Agent。')
    if (chatId !== null) {
      const { info, p } = lookup(chatId)
      check(info.agent === agent && p.id === projectId, '会话与附件不匹配。', 409)
    }
  }, uploadRoot)
  const hub = createRelayHub({
    providers,
    isUUID,
    lookup,
    snapshot,
    busy: (id) => turns.get(id)?.running || compacting.has(id) || consoles.owns(id),
    modelFor,
    send,
    stop,
  })
  const searchIndex = createHistorySearch({
    history: (id) => history(id, false),
    version(id) {
      const entry = index.get(id)
      if (!entry) return
      // Streaming turns can change between two /sessions snapshots.
      return [entry.p.id, entry.row?.revision ?? entry.info.updated, turns.get(id)?.revision].join('|')
    },
  })
  const bump = (turn) => {
    turn.revision = ++seq
  }

  async function scan() {
    if (scanning) return scanning
    scanning = records.scan().finally(() => {
      scanning = undefined
    })
    return scanning
  }
  async function snapshot() {
    const { records: localRows, skipped } = await scan()
    const rows = integrations ? [...localRows, ...integrations.records()] : localRows
    const next = new Map()
    const groups = new Map()
    const counts = { codex: 0, claude: 0 }
    function group(dir) {
      const id = projectId(dir)
      if (!groups.has(id)) groups.set(id, projectFor(dir))
      return groups.get(id)
    }
    for (const cwd of added.values()) group(cwd)
    for (const row of rows) {
      if (!providers.includes(row.agent) || !validId(row.agent, row.sessionId) || !allowedDirectory(row.cwd))
        continue
      const key =
        row.agent === 'agy' && row.cliDuplicate
          ? 'agy:cli:' + row.sessionId.toLowerCase()
          : sessionKey(row.agent, row.sessionId)
      const id = bindings.get(key) ?? key
      if (next.has(id) && next.get(id).info.updated >= row.updated) continue
      const p = group(row.cwd)
      const link = integrations?.continuation?.(key)
      if (
        link &&
        link.agent === row.agent &&
        link.projectId === p.id &&
        link.parent?.startsWith(row.agent + ':') &&
        validId(row.agent, link.parent.slice(row.agent.length + 1)) &&
        link.parent !== key &&
        isUUID(link.marker)
      )
        continuations.set(id, link)
      const info = {
        ...chatInfo(id, row.agent, row.title || '未命名会话'),
        updated: row.updated,
        revision: row.revision,
        sessionId: row.sessionId,
        ...(row.agent === 'agy' && row.agySource ? { agySource: row.agySource } : {}),
        ...(row.agent === 'agy' && row.agyLink ? { agyParent: row.agyLink.parent } : {}),
      }
      next.set(id, { info, row, p })
    }
    for (const [id, draft] of drafts) {
      if (next.has(id)) {
        drafts.delete(id)
        continue
      }
      next.set(id, { info: { ...draft.info }, p: group(draft.cwd) })
    }
    for (const [id, turn] of turns) {
      if (!next.has(id)) {
        if (!turn.running && !turn.failure && !turn.output) {
          turns.delete(id)
          continue
        }
        next.set(id, { info: { ...turn.info }, p: group(turn.cwd) })
      }
      const entry = next.get(id)
      entry.info.pending = turn.running
      const prompt = permissions.current(turn)
      if (prompt) entry.info.permission = prompt
      else delete entry.info.permission
      if (turn.running || turn.failure) {
        entry.info.activity = turn.activity
        entry.info.startedAt = turn.time
      }
      entry.info.failure = turn.failure
      delete entry.info.canContinue
      if (turn.failure) {
        entry.info.failureCode = turn.failureCode
        entry.info.failedPromptId = turn.savedPromptId || turn.id + '-q'
        entry.info.failedTurnId = turn.id
        if (
          turn.sessionId &&
          !integrations?.remote(entry.info.agent) &&
          /^(?:AGENT_(?:RESUME|CONTEXT|EXIT|VERSION|PROTOCOL|FAILED)|AGY_LENGTH)$/.test(turn.failureCode)
        )
          entry.info.canContinue = true
        if (turn.files.length) entry.info.failedFileCount = turn.files.length
      } else {
        delete entry.info.failureCode
        delete entry.info.failedPromptId
        delete entry.info.failedTurnId
        delete entry.info.failedFileCount
      }
      if (entry.info.agent === 'agy') {
        if (turn.agyLink) entry.info.agyParent = turn.agyLink.parent
        if (turn.failureCode === 'AGY_NO_SESSION' && entry.row) entry.info.agySource = 'archive'
      }
      entry.info.updated = Math.max(entry.info.updated, turn.time)
      entry.info.sessionId = turn.sessionId || entry.info.sessionId
      entry.info.revision = (entry.info.revision || '') + '-' + turn.revision
    }
    for (const id of commands.keys()) if (!next.has(id)) commands.delete(id)
    for (const id of toolLists.keys()) if (!next.has(id)) toolLists.delete(id)
    for (const [id, link] of continuations) {
      const entry = next.get(id)
      if (!entry || entry.info.agent !== link.agent || entry.p.id !== link.projectId) continuations.delete(id)
      else entry.info.continuedFrom = bindings.get(link.parent) ?? link.parent
    }
    for (const { info, row, p } of next.values()) {
      // Native IDs are durable. A newly created branch can still be addressed
      // by its temporary draft ID until this instance exits.
      if (info.agyParent) info.agyParent = bindings.get(info.agyParent) ?? info.agyParent
      if (compacting.has(info.id)) info.compacting = true
      if (consoles.owns(info.id)) info.inTerminal = true
      if (row) counts[info.agent] = (counts[info.agent] || 0) + 1
      p.chats.push(info)
      if (!p.branch && row?.branch) p.branch = row.branch
    }
    for (const p of groups.values()) {
      p.chats.sort((a, b) => b.updated - a.updated || a.id.localeCompare(b.id))
      for (const chat of p.chats) p.active[chat.agent] ||= chat.id
    }
    const list = Array.from(groups.values()).sort(
      (a, b) =>
        Number(b.id === primary.id) - Number(a.id === primary.id) ||
        (b.chats[0]?.updated ?? 0) - (a.chats[0]?.updated ?? 0),
    )
    projects = groups
    index = next
    searchIndex.prune()
    const data = { projects: list, counts, skipped, relays: hub.list() }
    return { ...data, version: digest(JSON.stringify(data)) }
  }

  function lookup(id) {
    const entry = index.get(id)
    check(entry, '该会话已不可用，请重新同步。', 404)
    return entry
  }
  async function history(id, reconcile = true) {
    return hub.decorate(id, await readHistory(id, reconcile))
  }
  async function readHistory(id, reconcile) {
    const { row } = lookup(id)
    const turn = turns.get(id)
    const original = row ? (await body(row)).map(compactAttachments) : []
    if (row && original.length) {
      const runtime = continuations.get(id)
      const link = runtime || row.agyLink || turn?.agyLink
      if (link) {
        const first = original.findIndex((m) => m.role === 'user')
        if (first !== -1) original[first] = compactContinuation(original[first], link, !!runtime)
      }
    }
    if (!turn) return original
    // Until the CLI has flushed its log, keep only this request's additional
    // messages in memory. Never append them to a native log ourselves.
    const transient = [...(turn.earlier || []), promptMessage(turn)]
    if (turn.output)
      transient.push({
        id: turn.id + '-a',
        role: 'assistant',
        text: turn.output,
        time: stamp(turn.finished || turn.time),
        ...(turn.activity.length ? { activity: turn.activity } : {}),
      })
    let cursor = turn.before
    const missing = []
    for (const m of transient) {
      const saved = original.findIndex(
        (s, i) => i >= cursor && s.role === m.role && s.text.trim() === m.text.trim(),
      )
      if (saved >= 0) {
        hub.reconcile(id, m.id, original[saved].id)
        if (m.id === turn.id + '-q' && turn.failure && reconcile) {
          turn.savedPromptId = original[saved].id
          // The renderer may hold the preceding snapshot's temporary ID.
          // Attach the association to this response without mutating the log
          // or waiting for a second poll before offering recovery.
          original[saved] = { ...original[saved], retryFor: turn.id }
        }
        cursor = saved + 1
      } else missing.push(m)
    }
    // A completed native reply can be written after the client received an
    // error. Clear only the failed request immediately followed by its reply,
    // never an unrelated message that arrived later in the same conversation.
    const recovered =
      (turn.info.agent === 'agy' || turn.sessionConfirmed) &&
      turn.failure &&
      /^(?:AGY_(?:NETWORK|UNKNOWN)|AGENT_(?:NETWORK|EXIT|TIMEOUT|INCOMPLETE|EMPTY|PROTOCOL))$/.test(
        turn.failureCode,
      ) &&
      !turn.stopped &&
      !turn.output &&
      original[cursor]?.role === 'assistant' &&
      original[cursor].text?.trim()
    if (!turn.running && !missing.length && (!turn.failure || recovered)) {
      if (reconcile && turns.get(id) === turn) turns.delete(id)
      return original
    }
    return [...original, ...missing]
  }

  async function search({ query, ids }, signal) {
    check(typeof query === 'string' && query.trim() && query.length <= 512, '请输入 1 至 512 个搜索字符。')
    check(
      Array.isArray(ids) &&
        ids.length <= 128 &&
        ids.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 200) &&
        new Set(ids).size === ids.length,
      '每次可搜索最多 128 个不同的会话。',
    )
    return searchIndex.run(query.trim(), ids, signal)
  }

  function create({ projectId: pid, agent, draftId }) {
    const p = projects.get(pid)
    check(p && providers.includes(agent), '请先选定项目和 Agent。')
    if (draftId !== undefined) {
      const prefix = agent + ':draft:'
      check(
        typeof draftId === 'string' && draftId.startsWith(prefix) && isUUID(draftId.slice(prefix.length)),
        '新会话标识无效。',
      )
      const old = index.get(draftId)
      if (old || drafts.has(draftId) || turns.has(draftId)) {
        check(
          old?.p.id === pid &&
            old.info.agent === agent &&
            !old.info.sessionId &&
            !turns.has(draftId) &&
            drafts.has(draftId),
          '会话已绑定，无法重新创建。',
          409,
        )
        return { id: draftId }
      }
      check(![...bindings.values()].includes(draftId), '会话已绑定。', 409)
    }
    return createDraft(p, agent, draftId)
  }
  function createDraft(p, agent, id = agent + ':draft:' + randomUUID()) {
    const info = chatInfo(id, agent, '新会话')
    drafts.set(id, { info, cwd: p.directory })
    index.set(id, { info, p })
    return { id }
  }
  async function projectDirectory(directory) {
    check(allowedDirectory(directory), '请输入本机已有文件夹的绝对路径。')
    const dir = path.resolve(directory)
    check((await stat(dir).catch(() => null))?.isDirectory(), '找不到该文件夹，请检查路径。')
    return projectFor(dir)
  }
  function register(p) {
    added.set(p.id, p.directory)
    if (!projects.has(p.id)) projects.set(p.id, p)
  }
  async function add({ directory, agent = 'codex' }) {
    check(providers.includes(agent), '请选择 Agent。')
    const p = await projectDirectory(directory)
    register(p)
    return createDraft(p, agent)
  }
  // Restore only empty local associations. Text, credentials and native session
  // bindings are never accepted here. One missing folder must not block others.
  async function restore(input) {
    const { drafts: saved = [], projects: folders = [] } = input
    check(
      Object.keys(input).every((key) => ['drafts', 'projects'].includes(key)) &&
        Array.isArray(saved) &&
        saved.length <= 128 &&
        Array.isArray(folders) &&
        folders.length <= 128,
      '每次最多恢复 128 个空会话和 128 个项目。',
    )
    const checked = new Map()
    async function resolveProject(directory) {
      if (!checked.has(directory)) checked.set(directory, await projectDirectory(directory).catch(() => null))
      return checked.get(directory)
    }
    let skipped = 0,
      alreadyOpen = 0
    for (const directory of folders) {
      const p = await resolveProject(directory)
      if (p) register(p)
      else skipped++
    }
    for (const item of saved) {
      const { id, agent, directory } = item ?? {}
      if (
        !providers.includes(agent) ||
        typeof id !== 'string' ||
        !id.startsWith(agent + ':draft:') ||
        !isUUID(id.slice(agent.length + ':draft:'.length)) ||
        Object.keys(item).some((key) => !['id', 'agent', 'directory'].includes(key))
      ) {
        skipped++
        continue
      }
      const p = await resolveProject(directory)
      const old = index.get(id)
      if (!p || (old && old.p.id !== p.id)) skipped++
      else if (turns.has(id) || [...bindings.values()].includes(id)) {
        // Never recreate or replace a live binding when the renderer reloads.
        if (old?.p.id === p.id && old.info.agent === agent) alreadyOpen++
        skipped++
      } else if (!old && !drafts.has(id)) {
        register(p)
        createDraft(p, agent, id)
      }
    }
    return alreadyOpen ? { skipped, alreadyOpen } : { skipped }
  }
  async function modelFor({ agent, model, effort }) {
    const requested = model && model !== '默认模型'
    let selection
    if (requested || effort) {
      const info = await catalog(agent)
      selection = info.models.find((m) => m.id === (requested ? model : info.defaultId))
      check(selection, '该模型当前不可用，请刷新模型列表。')
      check(
        !effort || (typeof effort === 'string' && selection.efforts?.includes(effort)),
        '该模型不支持此推理强度，请重新选择。',
      )
    }
    return selection
  }
  async function send(input, hooks) {
    check(
      !('upload' in input) || (!('attachments' in input) && typeof input.upload === 'string'),
      '附件传输方式无效。',
    )
    const batch = input.upload ? await uploads.claim(input.upload, input) : undefined
    try {
      return await dispatch(input, hooks, batch)
    } catch (e) {
      await batch?.temporary.cleanup()
      throw e
    }
  }
  async function dispatch(
    { chatId, projectId: pid, agent, text, model, effort, attachments, continuation },
    hooks,
    batch,
  ) {
    check(
      providers.includes(agent) && typeof text === 'string' && text.length <= 120000,
      '请输入 1 至 120000 个字符。',
    )
    const files = batch?.files ?? decodeAttachments(attachments, agent)
    if (integrations?.remote(agent)) integrations.validateFiles(agent, files)
    check(text.trim() || files.length, '请输入 1 至 120000 个字符。')
    if (!text.trim())
      text = files.every((file) => file.image) ? '请查看我附上的图片。' : '请查看我附上的文件。'
    const selection = hooks ? hooks.selection : await modelFor({ agent, model, effort })
    let branch
    if (continuation !== undefined) {
      const source = lookup(chatId)
      check(
        !hooks &&
          source.info.agent === agent &&
          source.p.id === pid &&
          canContinue(source.info) &&
          (source.row || source.info.sessionId) &&
          !integrations?.remote(agent),
        '续聊来源与当前 Agent 或项目不匹配。',
        409,
      )
      check(!turns.get(chatId)?.running && !consoles.owns(chatId), '原会话正在使用，请稍后再试。', 409)
      const origin = source.info.id.startsWith(agent + ':draft:')
        ? { ...source.info, id: sessionKey(agent, source.row?.sessionId || source.info.sessionId) }
        : source.info
      branch = (agent === 'agy' ? continueAGY : continuationFor)(origin, continuation, text)
      // Reserve a distinct thread. Never send a stale ID or alias the result
      // over the original transcript.
      chatId = null
    }
    const creating = chatId === null
    if (creating) chatId = create({ projectId: pid, agent }).id
    const entry = lookup(chatId)
    const { info, p, row } = entry
    check(p.id === pid && info.agent === agent, '会话与项目或 Agent 不匹配，请重新选择。', 409)
    check(!needsContinuation(info), '这条记录无法直接恢复。请先确认续聊内容，或在原生终端导入。', 409)
    const previous = turns.get(chatId)
    check(!previous?.running, '这条会话正在回复中。', 409)
    check(!compacting.has(chatId), '当前会话正在压缩上下文。', 409)
    check(!consoles.owns(chatId), '当前会话正在原生终端使用，请先结束终端。', 409)
    const sessionId = previous?.sessionId ?? info.sessionId ?? null
    const cwd = p.directory
    if (sessionId) check(validId(agent, sessionId), '无效的会话标识。')
    const known = sessionId ? null : new Set(index.keys())
    const earlier =
      previous && !previous.failure
        ? [
            ...(previous.earlier || []),
            promptMessage(previous),
            {
              id: previous.id + '-a',
              role: 'assistant',
              text: previous.output,
              time: stamp(previous.finished || previous.time),
            },
          ]
        : []
    const turn = {
      id: randomUUID(),
      info: { ...info },
      text,
      files: files.map((file) => file.name),
      time: Date.now(),
      cwd,
      sessionId,
      output: '',
      activity: [],
      running: true,
      before: 0,
      earlier,
      ...(branch && agent === 'agy' ? { agyLink: branch.link } : {}),
    }
    turn.cleanup = batch?.temporary.cleanup
    bump(turn)
    turns.set(chatId, turn)
    if (branch && agent !== 'agy') continuations.set(chatId, { ...branch.link, agent, projectId: pid })
    hooks?.start(chatId, turn)
    hub.cancelOnNewTurn(chatId)
    turn.finish = hooks?.finish
    const originalTitle = drafts.get(chatId)?.info.title
    if (drafts.has(chatId) && !sessionId) {
      const title = Array.from(text.trim().split(/\r?\n/)[0]).slice(0, 48).join('')
      drafts.get(chatId).info.title = title
      turn.info.title = title
    }
    const fail = (message, code = 'AGENT_FAILED') => {
      if (!turn.running) return
      turn.running = false
      turn.failure = message
      turn.failureCode = code
      if (code === 'AGENT_NO_SESSION' && !turn.sessionId) {
        turn.failureCode = 'AGENT_FAILED'
        turn.failure = '原生工具没有建立新会话，请检查本机配置。'
      }
      turn.control = undefined
      void releaseFiles(turn)
      bump(turn)
      settle(turn)
    }
    const rejectTurn = (e) => {
      if (turn.cancelled) return
      if (isAgentError(e) || (agent === 'agy' && isAgyFailure(e))) {
        fail(e.message, e.code)
        return
      }
      if (e instanceof RequestError) return fail(e.message)
      // Untrusted exceptions can include command lines, URLs or credentials.
      const safe = agentError(failureKind(e) || 'FAILED')
      fail(safe.message, safe.code)
    }
    try {
      if (!(await stat(cwd).catch(() => null))?.isDirectory()) throw agentError('CWD')
      if (earlier.length) turn.before = previous.before
      else if (row) turn.before = (await body(row)).length
      if (turn.cancelled) return { id: chatId }
      const remote = integrations?.remote(agent)
      const prompt = branch?.prompt ?? text
      const prepared = files.length && !remote ? await prepareAttachments(files, prompt, agent, batch) : null
      turn.cleanup = prepared?.cleanup ?? batch?.temporary.cleanup
      if (turn.cancelled) {
        await releaseFiles(turn)
        return { id: chatId }
      }
      const integrated = integrations?.imported(agent)
      const child = (integrated ? integrations.launch : launch)({
        ...(integrated ? { files, userText: text } : {}),
        agent,
        cwd,
        sessionId,
        text: prepared?.text ?? prompt,
        ...(branch && agent === 'agy' ? { agyLink: branch.link } : {}),
        ...(row?.agySource ? { agySource: row.agySource } : {}),
        ...(prepared?.images.length ? { images: prepared.images } : {}),
        model: selection?.id,
        effort: effort || undefined,
        onPermission(details) {
          if (turns.get(chatId) !== turn) return Promise.resolve(false)
          return permissions.request(turn, details)
        },
        onTools(list) {
          if (!turn.running || turn.cancelled || turns.get(chatId) !== turn || !Array.isArray(list)) return
          toolLists.set(
            chatId,
            list.filter((t) => typeof t === 'string' && t.length <= 180),
          )
          inventories.delete(JSON.stringify([agent, cwd, chatId]))
        },
        onCommands(list) {
          if (!turn.running || turn.cancelled || turns.get(chatId) !== turn) return
          commands.set(chatId, nativeCommands(list))
          inventories.delete(JSON.stringify([agent, cwd, chatId]))
        },
        onActivity(item) {
          if (
            !turn.running ||
            turn.cancelled ||
            !['tool', 'status', 'summary'].includes(item?.kind) ||
            typeof item.text !== 'string' ||
            !item.text.trim()
          )
            return
          turn.activity.push({ kind: item.kind, text: item.text.trim() })
          bump(turn)
        },
        onSession(uuid) {
          if (turn.cancelled || !turn.running || turns.get(chatId) !== turn) return
          const key = validId(agent, uuid)
            ? agent === 'agy' && row?.cliDuplicate
              ? 'agy:cli:' + uuid.toLowerCase()
              : sessionKey(agent, uuid)
            : ''
          const bound = bindings.get(key)
          const appeared = index.get(key)
          if (
            !key ||
            (turn.sessionId && turn.sessionId.toLowerCase() !== uuid.toLowerCase()) ||
            (bound && bound !== chatId) ||
            known?.has(key) ||
            (appeared && appeared.p.id !== pid)
          ) {
            turn.cancelled = true
            turn.control?.stop()
            fail('CLI 返回了其他会话的标识，已停止本次请求。', 'AGENT_MISMATCH')
            return
          }
          if (appeared && key !== chatId) index.delete(key)
          bindings.set(key, chatId)
          turn.sessionId = uuid
          turn.sessionConfirmed = true
          const link = continuations.get(chatId)
          if (link && !turn.savingLink && integrations?.rememberContinuation)
            turn.savingLink = integrations.rememberContinuation(key, link).catch(() => {
              // The link remains usable in this window if local storage is
              // unavailable. Never repeat a model request to save metadata.
            })
          if (drafts.has(chatId)) drafts.get(chatId).info.sessionId = uuid
          bump(turn)
        },
        onText(result) {
          if (turn.cancelled || !turn.running) return
          turn.output = result
          bump(turn)
        },
      })
      turn.control = child
      if (turn.cancelled) child.stop()
      child.done
        .then(async () => {
          if (turn.savingLink) await turn.savingLink
          if (turn.cancelled) return
          if (!turn.sessionId) {
            fail('没有收到原生会话 ID，无法继续此会话。')
            return
          }
          turn.finished = Date.now()
          turn.running = false
          turn.control = undefined
          void releaseFiles(turn)
          bump(turn)
          settle(turn)
        })
        .catch(rejectTurn)
    } catch (e) {
      // A rejected preparation stays in the composer. Undo its temporary
      // reservation so a retry never leaves a duplicate unsent message.
      if (!hooks && e instanceof RequestError && turns.get(chatId) === turn && !turn.cancelled) {
        await releaseFiles(turn)
        if (previous) turns.set(chatId, previous)
        else turns.delete(chatId)
        if (creating) {
          index.delete(chatId)
          drafts.delete(chatId)
          continuations.delete(chatId)
        } else if (originalTitle && drafts.has(chatId)) drafts.get(chatId).info.title = originalTitle
        throw e
      }
      rejectTurn(e)
    }
    return { id: chatId, turnId: turn.id }
  }
  function settle(turn) {
    permissions.release(turn)
    const finish = turn.finish
    turn.finish = undefined
    finish?.(turn)
  }
  function stop({ chatId, projectId: pid, agent }, relayId) {
    const { info, p } = lookup(chatId)
    check(p.id === pid && info.agent === agent, '会话不匹配。', 409)
    const turn = turns.get(chatId)
    if (turn?.running && (!relayId || turn.relayId === relayId)) {
      turn.stopped = true
      turn.cancelled = true
      turn.running = false
      turn.failure = '已停止本次回复。'
      turn.failureCode = 'AGENT_STOPPED'
      turn.control?.stop()
      turn.control = undefined
      void releaseFiles(turn)
      bump(turn)
      settle(turn)
    }
    return { id: chatId }
  }
  function shutdown() {
    hub.close()
    consoles.shutdown()
    for (const job of compacting.values()) job.abort()
    integrations?.close()
    void uploads.shutdown()
    searchIndex.close()
    for (const t of turns.values())
      if (t.running) {
        t.cancelled = true
        permissions.release(t)
        t.control?.stop()
        void releaseFiles(t)
      }
  }
  function busy() {
    return consoles.busy() || compacting.size > 0 || [...turns.values()].some((t) => t.running)
  }
  async function media({ chatId, messageId, ref, action }) {
    const { row, p } = lookup(chatId)
    check(
      typeof messageId === 'string' &&
        typeof ref === 'string' &&
        ref.length <= 8192 &&
        ['preview', 'open', 'reveal'].includes(action),
      '无效的文件引用。',
    )
    try {
      return await mediaFor({
        row: row || { cwd: p.directory },
        records,
        messages: await history(chatId),
        messageId,
        ref,
        action,
      })
    } catch (e) {
      throw new RequestError(e.code ? '无法访问此文件。' : e.message)
    }
  }
  return {
    snapshot,
    catalog,
    options,
    permission,
    compress,
    terminal: consoles.run,
    media,
    history,
    // A first reply can arrive between the index scan and the detail read.
    // Return the validated binding with the message body in that same response.
    sessionOf: (id) => turns.get(id)?.sessionId || index.get(id)?.info.sessionId,
    search,
    create,
    add,
    restore,
    uploads,
    integrations,
    manageProvider: (action, input) =>
      integrations.manage(
        action,
        input,
        input.retain === true || [...drafts.values()].some((d) => d.info.agent === input.id),
      ),
    send: (input) => send(input),
    stop: (input) => stop(input),
    relay: hub.relay,
    cancelRelay: hub.cancel,
    shutdown,
    busy,
  }
}
