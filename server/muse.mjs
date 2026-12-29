import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join, relative, resolve } from 'node:path'
import { childEnv } from './cli.mjs'
import { agentError, cleanLine, diagnostics, failureKind, isAgentError, startError } from './agent-errors.mjs'
import { publicEnvelope } from './records.mjs'

// Native Muse Session Protocol, stable v1 surface (checked against @muse-code/sdk 1.5.5).
// https://meta-models.github.io/muse-code-sdk/1.5/guides/msp-wire/
const windows = process.platform === 'win32'
const validId = (id) => typeof id === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id)
const validPath = (path) => typeof path === 'string' && !path.includes('\0') && isAbsolute(path)
const cleanPath = (path) => path.replace(/^\\\\\?\\(?=[a-z]:[\\/])/i, '')
const failure = () => agentError('PROTOCOL', { message: 'Muse Code 返回的数据无法识别，请检查 CLI 版本。' })
const stopped = () => Object.assign(new Error('已停止本轮回复。'), { name: 'AbortError' })
let verified
const usageByHome = new Map()
const tiers = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'])
const modelKey = (v) => typeof v === 'string' && /^[a-z0-9][\w.:@+/-]{0,191}$/i.test(v) && !v.includes('://')

// A fresh host may have observed no subscription usage yet. Keep the last
// explicit usage/changed event in memory, scoped to the reporting installation.
function rememberUsage(home, usage) {
  if (
    !home ||
    !Number.isFinite(usage?.observedAtMs) ||
    (usageByHome.get(home)?.observedAtMs ?? -1) >= usage.observedAtMs
  )
    return
  const pick = (value) =>
    value && {
      usedPercent: value.usedPercent,
      resetsAtMs: value.resetsAtMs,
      windowDurationMins: value.windowDurationMins,
    }
  usageByHome.set(home, {
    observedAtMs: usage.observedAtMs,
    window: pick(usage.window),
    weekly: pick(usage.weekly),
  })
}

function modelOptions(catalog) {
  if (
    !['providerCatalog', 'bundledCatalog', 'configCatalog'].includes(catalog?.source) ||
    !modelKey(catalog.providerId) ||
    !Array.isArray(catalog.models)
  )
    return []
  const models = []
  const seen = new Set()
  for (const row of catalog.models) {
    if (
      !modelKey(row?.modelId) ||
      row.providerId !== catalog.providerId ||
      row.profileId !== catalog.profileId ||
      seen.has(row.modelId)
    )
      continue
    seen.add(row.modelId)
    const model = {
      id: row.modelId,
      label:
        typeof row.displayLabel === 'string' && row.displayLabel.trim()
          ? row.displayLabel.trim().slice(0, 100)
          : row.modelId,
    }
    const efforts = Array.isArray(row.variants) ? row.variants.filter((v) => tiers.has(v)) : []
    if (efforts.length) model.efforts = [...new Set(efforts)]
    if (efforts.includes(row.defaultReasoningEffort)) model.defaultEffort = row.defaultReasoningEffort
    models.push(model)
  }
  return models
}

export function binary({ home = homedir(), path = process.env.PATH ?? '' } = {}) {
  const dirs = path.split(delimiter).map((s) => s.replace(/^"|"$/g, ''))
  if (windows && home === homedir() && process.env.LOCALAPPDATA)
    dirs.push(join(process.env.LOCALAPPDATA, 'Programs', 'muse'))
  dirs.push(join(home, '.local', 'bin'))
  for (const dir of new Set(dirs)) {
    if (!validPath(dir)) continue
    const file = join(dir, windows ? 'muse.exe' : 'muse')
    try {
      const stat = statSync(file)
      if (stat.isFile() && (windows || stat.mode & 0o111)) return file
    } catch {}
  }
}

// MSP does not provide an offline "signed in" assertion. Only a successful
// turn proves the active installation could actually use its configured model.
export function museStatus(config) {
  const file = binary(config)
  return !file ? 'missing' : verified === file ? 'ready' : 'unknown'
}

// MSP commandId must be UUIDv7, including on Node versions before randomUUIDv7.
function commandId() {
  const b = randomBytes(16)
  b.writeUIntBE(Date.now(), 0, 6)
  b[6] = (b[6] & 15) | 0x70
  b[8] = (b[8] & 63) | 0x80
  return [b.subarray(0, 4), b.subarray(4, 6), b.subarray(6, 8), b.subarray(8, 10), b.subarray(10)]
    .map((part) => part.toString('hex'))
    .join('-')
}

// One in-flight RPC at a time. The host can send events before the RPC ack.
// Keep stdout framed. Only an allowlisted category can leave the stderr parser.
function connect(file, cwd, { home = homedir(), spawnHost = spawn } = {}) {
  const env = childEnv()
  if (resolve(home) !== resolve(homedir())) {
    env.HOME = env.USERPROFILE = home
    env.XDG_CONFIG_HOME = join(home, '.config')
    env.XDG_DATA_HOME = join(home, '.local', 'share')
  }
  const child = spawnHost(file, ['serve'], {
    cwd,
    env,
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const diagnostic = diagnostics()
  diagnostic.watch(child.stderr)
  let stage = 'start'
  let pending, listener, timer, force, error
  let museHome
  let sequence = 0
  let closing = false
  const closed = new Promise((resolve) =>
    child.once('close', (code) => {
      clearTimeout(force)
      if (!closing) abort(diagnostic.error(stage === 'reply' ? 'INCOMPLETE' : 'EXIT', { stage, exit: code }))
      resolve(code)
    }),
  )
  function close() {
    if (!closing) {
      closing = true
      clearTimeout(timer)
      pending?.reject(error ?? stopped())
      pending = listener = null
      // EOF asks Muse to cancel a live turn, flush the log and release the lease.
      child.stdin.end()
      if (child.exitCode === null && child.signalCode === null)
        force = setTimeout(() => child.kill('SIGKILL'), 31000).unref()
    }
    return closed
  }
  function abort(reason) {
    if (closing) return
    error = reason
    close()
  }
  function deadline(ms) {
    clearTimeout(timer)
    timer = setTimeout(() => abort(diagnostic.error('TIMEOUT', { stage })), ms).unref()
  }
  function send(data) {
    if (closing) throw error ?? failure()
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n')
  }
  function request(method, params, onEvent) {
    return new Promise((resolve, reject) => {
      if (closing || pending) return reject(error ?? failure())
      stage =
        method === 'session/resume'
          ? 'resume'
          : method === 'session/start'
            ? 'setup'
            : method === 'turn/start'
              ? 'reply'
              : method === 'model/list'
                ? 'model'
                : 'start'
      listener = onEvent
      pending = { id: ++sequence, resolve, reject }
      deadline(onEvent ? 15 * 60000 : method === 'session/resume' ? 90000 : 30000)
      send({ id: sequence, method, params })
    })
  }
  function complete(result) {
    if (!pending) throw failure()
    clearTimeout(timer)
    pending.resolve(result)
    pending = listener = null
  }
  function receive(frame) {
    if (frame?.jsonrpc !== '2.0') throw failure()
    if (frame.method) {
      if (frame.method === 'usage/changed') rememberUsage(museHome, frame.params)
      if (frame.id != null || /^(approval|userInput)\/request(ed)?$/.test(frame.method))
        throw agentError('TERMINAL', { message: 'Muse Code 需要人工确认，请在原生终端中继续。' })
      if (listener) {
        deadline(15 * 60000)
        listener(frame, complete)
      }
      return
    }
    if (!pending || frame.id !== pending.id) throw failure()
    if (frame.error) {
      diagnostic.report(frame.error)
      throw diagnostic.error('FAILED', { stage, message: 'Muse Code 未能完成此请求，请在原生终端查看详情。' })
    }
    if (!frame.result) throw failure()
    if (listener) listener(frame, complete)
    else complete(frame.result)
  }
  child.once('error', (e) => abort(startError(e, stage)))
  child.stdin.on('error', (e) => {
    if (e.code !== 'EPIPE') abort(diagnostic.error('INPUT', { stage }))
  })
  child.stdout.on('error', () => abort(diagnostic.error('INCOMPLETE', { stage })))
  let buffer = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    if (closing) return
    buffer += chunk
    try {
      let i
      while ((i = buffer.indexOf('\n')) !== -1) {
        const line = cleanLine(buffer.slice(0, i))
        buffer = buffer.slice(i + 1)
        if (!closing && line) {
          if (/^(?:warning|warn|info|debug|error|fatal)\b/i.test(line)) {
            if (/^(?:error|fatal)\b/i.test(line)) diagnostic.append(line + '\n')
            continue
          }
          let frame
          try {
            frame = JSON.parse(line)
          } catch {
            throw failure()
          }
          receive(frame)
        }
      }
      if (buffer.length > 16 * 1024 * 1024) throw failure()
    } catch (e) {
      abort(e)
    }
  })
  return {
    get closed() {
      return closing
    },
    close,
    abort,
    request,
    async initialize() {
      const hello = await request('initialize', { clientInfo: { name: 'tandem', version: '0.1.0' } })
      if (
        hello.schema?.version !== 1 ||
        !hello.schema.fingerprint ||
        !validPath(hello.museHome) ||
        (hello.sessionDurability && hello.sessionDurability !== 'durable')
      )
        throw failure()
      send({ method: 'initialized' })
      museHome = hello.museHome
      return hello
    },
  }
}

export async function museMetadata(config = {}) {
  const file = binary(config)
  if (!file) return
  const host = connect(file, config.home ?? homedir(), config)
  try {
    const { museHome } = await host.initialize()
    const catalog = await host.request('model/list', {})
    const models = modelOptions(catalog)
    const current = catalog.models?.find((row) => row.isDefault && models.some((m) => m.id === row.modelId))
    const info = await host.request('usage/read', {}).catch(() => null)
    rememberUsage(museHome, info?.usage)
    return {
      models,
      defaultId: current?.modelId,
      usage: usageByHome.get(museHome),
      provider: models.length ? catalog.providerId : undefined,
    }
  } finally {
    void host.close()
  }
}

function checkSession(session, id, cwd) {
  if (
    session?.sessionId !== id ||
    !validPath(session.workspaceRoot) ||
    relative(cleanPath(cwd), cleanPath(session.workspaceRoot)) !== '' ||
    session.parentSessionId ||
    (session.kind && session.kind !== 'root')
  )
    throw agentError('MISMATCH', { message: 'Muse Code 会话或项目与选择不符，已停止。' })
}

function reply(item) {
  return (
    item?.kind === 'agentMessage' &&
    item.status === 'completed' &&
    (!item.messagePhase || item.messagePhase === 'finalAnswer') &&
    !item.cutOff &&
    !item.truncated &&
    typeof item.text === 'string' &&
    item.text.trim().length > 0
  )
}

async function converse(host, { cwd, sessionId, text, onSession, onActivity, model, effort }) {
  const hello = await host.initialize()
  if (hello.sandboxAvailability !== 'available')
    throw agentError('SANDBOX', { message: '请先在 Muse Code 中启用并检查沙箱。' })
  const id = sessionId ?? commandId()
  let catalog
  if (model || effort) {
    catalog = await host.request('model/list', {})
    const choice = modelOptions(catalog).find((m) => m.id === model)
    if (!choice || (effort && !choice.efforts?.includes(effort)))
      throw agentError('MODEL', { message: 'Muse Code 当前配置不支持所选模型或推理强度。' })
    if (sessionId) {
      const read = await host.request('session/read', { sessionId, excludeItems: true })
      checkSession(read.session, id, cwd)
      if (read.session.providerId !== catalog.providerId)
        throw agentError('MODEL', { message: 'Muse Code 会话的提供方与当前配置不同，请使用会话默认模型。' })
    }
  }
  const selection = model ? { modelId: model } : {}
  const opening = sessionId
    ? await host.request('session/resume', {
        commandId: commandId(),
        sessionId: id,
        excludeItems: true,
        ...selection,
      })
    : await host.request('session/start', {
        commandId: commandId(),
        sessionId: id,
        workspaceRoot: cwd,
        ...selection,
        approvalMode: 'promptUnmatched',
      })
  const session = opening.session
  checkSession(session, id, cwd)
  if (model && (session.modelId !== model || session.providerId !== catalog.providerId))
    throw agentError('MODEL', { message: 'Muse Code 未确认所选模型，请刷新后重试。' })
  if (
    session.status !== 'idle' ||
    session.activeTurnId !== null ||
    opening.pendingRequests?.length ||
    opening.blockedPrompt
  )
    throw agentError('BUSY', { message: 'Muse Code 会话正忙或有待确认的操作，请在原生终端中检查。' })
  if (!['promptUnmatched', 'onRequest', 'denyUnmatched'].includes(session.approvalMode?.mode))
    throw agentError('TERMINAL', { message: '无法确认 Muse Code 的审批设置，请在原生 CLI 中检查。' })
  onSession?.(id)
  onActivity?.({ kind: 'status', text: '已连接 Muse Code' })
  const command = commandId()
  let turn
  // The ack owns turn identity. Keep a bounded set of relevant facts when
  // the corresponding events beat it to the client.
  const seen = new Map()
  return host.request(
    'turn/start',
    {
      commandId: command,
      sessionId: id,
      input: [{ type: 'text', text }],
      ...(effort ? { reasoningEffort: effort } : {}),
    },
    ({ method, params, result }, complete) => {
      if (!method) {
        if (
          turn ||
          result.commandId !== command ||
          result.status !== 'accepted' ||
          result.disposition !== 'started' ||
          !validId(result.turnId)
        )
          throw failure()
        turn = result.turnId
      } else if (params?.sessionId === id) {
        if (turn && method === 'turn/modelAttemptStarted' && params.turnId === turn)
          onActivity?.({ kind: 'status', text: '正在请求模型' })
        if (turn && method === 'item/started' && params.item?.turnId === turn) {
          if (params.item.kind === 'toolCall') onActivity?.({ kind: 'tool', text: '调用工具' })
          if (params.item.kind === 'webSearch') onActivity?.({ kind: 'tool', text: '搜索网络' })
          if (params.item.kind === 'subagent') onActivity?.({ kind: 'tool', text: '委派子任务' })
        }
        const isAnswer =
          method === 'item/completed' &&
          publicEnvelope(params) &&
          publicEnvelope(params.item) &&
          reply(params.item)
        if (!isAnswer && method !== 'turn/completed') return
        const key = isAnswer ? params.item.turnId : params.turnId
        if (!validId(key) || (turn && turn !== key)) return
        const facts = seen.get(key) ?? {}
        if (isAnswer) facts.answer = params.item.text.trim()
        else {
          facts.terminal = params.terminal
          facts.kind = failureKind(params.error)
        }
        seen.set(key, facts)
        if (seen.size > 16) throw failure()
      }
      const { terminal, answer, kind } = seen.get(turn) ?? {}
      if (!terminal || !turn) return
      if (terminal !== 'completed' || !answer)
        throw kind
          ? agentError(kind, { stage: 'reply' })
          : agentError(terminal === 'completed' ? 'EMPTY' : 'INCOMPLETE', {
              message: 'Muse Code 未返回完整答复，请先同步记录。',
            })
      complete(answer)
    },
  )
}

export function launchMuse(options, config = {}) {
  const { agent, sessionId, cwd, text, model, effort, onText } = options
  let host, cancelled
  const done = (async () => {
    if (
      agent !== 'muse' ||
      !validPath(cwd) ||
      typeof text !== 'string' ||
      !text.trim() ||
      text.length > 120000 ||
      (sessionId !== null && !validId(sessionId)) ||
      (model && !modelKey(model)) ||
      (effort && (!model || !tiers.has(effort)))
    )
      throw agentError('CONFIG', { message: '无效的 Muse Code 项目、会话或消息，请使用默认模型。' })
    const file = binary(config)
    if (!file) throw agentError('MISSING', { message: '未安装 Muse Code CLI。' })
    try {
      host = connect(file, cwd, config)
      const result = await converse(host, options)
      const exit = await host.close()
      if (exit !== 0) throw agentError('EXIT', { stage: 'finish', exit })
      if (cancelled) throw stopped()
      verified = file
      onText?.(result)
    } catch (e) {
      if (verified === file && !cancelled) verified = undefined
      await host?.close()
      throw cancelled ? stopped() : isAgentError(e) ? e : !host || e.code ? startError(e) : e
    }
  })()
  return {
    done,
    stop() {
      cancelled = true
      host?.abort(stopped())
    },
  }
}

function metadata(session) {
  const { sessionId, workspaceRoot, updatedAt, turnCount, itemCount, logBytes } = session
  const updated = Date.parse(updatedAt)
  if (!validId(sessionId) || !validPath(workspaceRoot) || !Number.isFinite(updated)) throw failure()
  const title =
    [session.name, session.title, session.generatedName, session.firstUserPrompt].find(
      (s) => typeof s === 'string' && s.trim(),
    ) || 'Muse Code · ' + sessionId.slice(-8)
  return {
    agent: 'muse',
    sessionId,
    cwd: cleanPath(workspaceRoot),
    title: Array.from(title.trim().split(/\r?\n/, 1)[0]).slice(0, 80).join(''),
    branch: typeof session.branch === 'string' ? session.branch : '',
    model: typeof session.modelId === 'string' ? session.modelId : '',
    updated,
    revision: [updatedAt, turnCount, itemCount, logBytes].join(':'),
  }
}

function messagesFor(history, id) {
  const items =
    history?.mode === 'inline'
      ? history.items
      : ['snapshot', 'anchoredSnapshot'].includes(history?.mode)
        ? history.snapshot?.state?.items
        : null
  if (!Array.isArray(items)) throw new Error('Muse Code 未能提供历史记录，请在原生 CLI 中检查。')
  const messages = []
  const seen = new Set()
  for (const item of items) {
    const user = item?.kind === 'userMessage' && item.status === 'completed' && !item.retracted
    if ((!user && !reply(item)) || !validId(item.itemId) || seen.has(item.itemId)) continue
    const text = user && typeof item.displayText === 'string' ? item.displayText : item.text
    if (typeof text !== 'string' || !text.trim()) continue
    const timestamp = Date.parse(item.recordedAt)
    seen.add(item.itemId)
    messages.push({
      id: 'muse:' + id + ':' + item.itemId,
      role: user ? 'user' : 'assistant',
      text: text.trim(),
      time: Number.isFinite(timestamp) ? new Date(timestamp).toTimeString().slice(0, 5) : '',
    })
  }
  return messages
}

// A separate, read-only MSP connection serves all history polling. It never
// acquires a writer lease, attaches to a session or copies transcripts to disk.
export function museRecords(config = {}) {
  const { home = homedir() } = config
  const sources = new WeakMap()
  let host, idle, scanning
  let queue = Promise.resolve()
  function read(fn) {
    const job = queue.then(async () => {
      clearTimeout(idle)
      try {
        if (!host || host.closed) {
          const file = binary(config)
          if (!file) throw failure()
          host = connect(file, home, config)
          await host.initialize()
        }
        return await fn(host)
      } catch (e) {
        host?.close()
        throw e.code ? failure() : e
      } finally {
        idle = setTimeout(() => host?.close(), 6000).unref()
      }
    })
    queue = job.catch(() => {})
    return job
  }
  async function scan() {
    if (!binary(config)) return { records: [], skipped: 0 }
    return read(async (host) => {
      const sessions = new Map()
      const pages = new Set()
      let cursor = null
      let skipped = 0
      do {
        if (pages.has(cursor) || pages.size >= 500) throw failure()
        pages.add(cursor)
        const page = await host.request('session/list', { limit: 200, cursor })
        if (
          !Array.isArray(page.sessions) ||
          (page.nextCursor !== null && (typeof page.nextCursor !== 'string' || !page.nextCursor))
        )
          throw failure()
        for (const s of page.sessions) {
          if (s?.parentSessionId || s?.sideFrom || (s?.kind && s.kind !== 'root')) continue
          try {
            const row = metadata(s)
            if (sessions.get(row.sessionId)?.updated >= row.updated) continue
            sessions.set(row.sessionId, row)
            sources.set(row, { sessionId: row.sessionId, cwd: row.cwd })
          } catch {
            skipped++
          }
        }
        cursor = page.nextCursor
      } while (cursor)
      return { records: Array.from(sessions.values()).sort((a, b) => b.updated - a.updated), skipped }
    })
  }
  return {
    scan() {
      scanning ??= scan().finally(() => {
        scanning = undefined
      })
      return scanning
    },
    async messages(row) {
      const source = sources.get(row)
      if (!source) throw new Error('未知 Muse Code 会话。')
      return read(async (host) => {
        const result = await host.request('session/read', {
          sessionId: source.sessionId,
          excludeItems: false,
        })
        checkSession(result.session, source.sessionId, source.cwd)
        return messagesFor(result.history, source.sessionId)
      })
    },
    close() {
      clearTimeout(idle)
      return host?.close()
    },
  }
}
