import { startUnixLogin } from './unix-login.mjs'
import { acpPermissions } from './permission.mjs'
import { agyFailure, validContinuation, needsContinuation } from './antigravity.mjs'
import { execFile, spawn } from 'node:child_process'
import { statSync } from 'node:fs'
import { lstat, mkdir, open, readdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { zstdDecompressSync } from 'node:zlib'
import { childEnv } from './cli.mjs'
import { agentError, cleanLine, diagnostics, rpcError, startError, stopReasonError } from './agent-errors.mjs'
import { publicEnvelope } from './records.mjs'

const run = promisify(execFile)
const windows = process.platform === 'win32'
const system = join(process.env.SystemRoot || 'C:\\Windows', 'System32')
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i
const valid = (agent, id) =>
  typeof id === 'string' && (uuid.test(id) || (agent === 'dsh' && /^session-[a-zA-Z0-9_-]{1,150}$/.test(id)))

function installed(file) {
  try {
    return statSync(file).isFile()
  } catch {
    return false
  }
}

export function extraCommand(agent) {
  if (!['agy', 'dsh', 'muse'].includes(agent)) return null
  const paths = (process.env.PATH || '').split(delimiter).map((dir) => dir.replace(/^"|"$/g, ''))
  if (windows && process.env.APPDATA) paths.push(join(process.env.APPDATA, 'npm'))
  if (windows && process.env.LOCALAPPDATA) paths.push(join(process.env.LOCALAPPDATA, 'agy', 'bin'))
  paths.push(join(homedir(), '.local', 'bin'))
  for (const dir of new Set(paths)) {
    if (!isAbsolute(dir)) continue
    const native = join(dir, windows ? agent + '.exe' : agent)
    if (installed(native)) return { file: native, prefix: [] }
    if (windows && agent === 'dsh') {
      const js = join(dir, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
      if (installed(js)) return { file: process.execPath, prefix: [js] }
    }
  }
  return null
}

export async function extraStatus() {
  const agy = extraCommand('agy')
  const status = {
    agy: 'missing',
    dsh: extraCommand('dsh') ? 'unknown' : 'missing',
    muse: extraCommand('muse') ? 'unknown' : 'missing',
  }
  if (agy) {
    try {
      await run(agy.file, ['login', '--status'], {
        cwd: homedir(),
        env: childEnv(),
        windowsHide: true,
        shell: false,
        timeout: 5500,
        maxBuffer: 65536,
      })
      status.agy = 'ready'
    } catch (error) {
      status.agy = error.code === 1 ? 'login' : 'unknown'
    }
  }
  return status
}

export async function startExtraLogin(agent) {
  if (agent !== 'agy') throw new Error('此 Agent 不支持在工作台启动登录。')
  const cli = extraCommand(agent)
  if (!cli) throw new Error('未找到 Antigravity CLI。')
  if (!windows) return startUnixLogin(agent,cli.file)
  try {
    await run(
      join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "Start-Process -FilePath $env:TANDEM_AGY_LOGIN -ArgumentList 'login' -WindowStyle Normal -ErrorAction Stop",
      ],
      {
        cwd: homedir(),
        env: { ...childEnv(), TANDEM_AGY_LOGIN: cli.file },
        shell: false,
        windowsHide: true,
        timeout: 10000,
      },
    )
  } catch {
    throw new Error('无法打开 Antigravity 登录窗口。')
  }
}

// The DSH ACP model selector is an opaque JSON tuple. Preserve both elements,
// since two configured providers can offer the same model with different terms.
export function dshRoute(value) {
  if (typeof value !== 'string' || value.length > 512) return
  try {
    const pair = JSON.parse(value)
    if (
      Array.isArray(pair) &&
      pair.length === 2 &&
      JSON.stringify(pair) === value &&
      pair.every(
        (v) => typeof v === 'string' && /^[\p{L}\d][\p{L}\d ._+@:/-]{0,240}$/u.test(v) && !v.includes('://'),
      )
    )
      return pair
  } catch {}
}

export function dshOption(options, id) {
  const field =
    Array.isArray(options) && options.find((option) => option?.id === id && option.type === 'select')
  if (!field || !Array.isArray(field.options)) return { choices: [] }
  const choices = field.options
    .flatMap((option) => (Array.isArray(option?.options) ? option.options : [option]))
    .filter((option) => typeof option?.value === 'string')
  return { current: field.currentValue, choices }
}

const toolLabel = (name) => {
  switch (name) {
    case 'run_command':
    case 'bash':
    case 'shell':
      return '执行命令'
    case 'view_file':
    case 'read':
    case 'read_file':
      return '读取文件'
    case 'write_to_file':
    case 'replace_file_content':
    case 'apply_patch':
    case 'edit':
      return '编辑文件'
    case 'grep_search':
    case 'find_by_name':
    case 'grep':
    case 'glob':
      return '搜索项目'
    case 'search_web':
    case 'web_search':
      return '搜索网络'
    default:
      return '调用工具'
  }
}

// Antigravity's stream-json schema: https://antigravity.google/docs/cli/headless/
// DSH's headless profile cannot resume sessions created with an agent preset.
// ACP explicitly adopts these sessions by ID and validates their working directory.
export function extraProtocol(
  { agent, cwd, sessionId, text, model, effort, onSession, onText, onActivity, onCommands, onPermission },
  send,
  finish,
) {
  let bound
  let response = ''
  let stage = 1
  let canLoad = false,
    loading = false
  let lastStep
  const announced = new Map()
  const permissions = acpPermissions({ ask: onPermission, write: send, activity: onActivity })
  const bind = (id) => {
    if (!valid(agent, id) || (sessionId !== null && sessionId !== id) || (bound && bound !== id))
      throw agentError('MISMATCH', { message: 'Agent 会话与选择不符，已停止本次请求。' })
    if (!bound) {
      bound = id
      onSession?.(id)
      if (announced.has(id)) onCommands?.(announced.get(id))
      announced.clear()
    }
  }
  const rpc = (id, method, params) => send({ jsonrpc: '2.0', id, method, params })
  const selections = [
    ['model', model],
    ['reasoning_effort', effort],
  ].filter(([, value]) => value)
  let selection = 0
  function configure(options) {
    // Each mutation returns the entire *new* option state. Efforts advertised
    // before a model switch do not authorize an effort for the target model.
    for (let i = 0; i < selection; i++) {
      const [id, expected] = selections[i]
      if (dshOption(options, id).current !== expected)
        throw agentError(id === 'model' ? 'MODEL' : 'EFFORT', {
          message: 'DeepSeek 未确认所选模型或推理强度，请刷新模型列表。',
        })
    }
    while (selection < selections.length) {
      const [configId, value] = selections[selection++]
      const { current, choices } = dshOption(options, configId)
      if (!choices.some((choice) => choice.value === value))
        throw agentError(configId === 'model' ? 'MODEL' : 'EFFORT', {
          message: 'DeepSeek 当前配置不提供所选模型或推理强度。',
        })
      if (current === value) continue
      stage = 3 + selection
      rpc(stage, 'session/set_config_option', { sessionId: bound, configId, value })
      return
    }
    stage = 3
    onActivity?.({ kind: 'status', text: '正在请求 DeepSeek' })
    rpc(3, 'session/prompt', { sessionId: bound, prompt: [{ type: 'text', text }] })
  }
  return {
    get stage() {
      if (stage === 0) return 'finish'
      if (stage === 2 || (!bound && agent === 'agy')) return sessionId ? 'resume' : 'setup'
      if (stage > 3) return 'model'
      return bound ? 'reply' : 'start'
    },
    start() {
      if (agent === 'agy') {
        send({ event: 'user', message: { content: text } })
        finish()
      } else rpc(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} })
    },
    receive(row) {
      if (!row || typeof row !== 'object') return
      if (agent === 'agy') {
        if (row.event === 'init' && row.conversation_id) {
          bind(row.conversation_id)
          onActivity?.({ kind: 'status', text: '已连接 Antigravity' })
        }
        const step = row.step_update
        if (
          row.event === 'step_update' &&
          bound &&
          step?.conversation_id === bound &&
          Number.isInteger(step.step_index) &&
          step.step_index !== lastStep
        ) {
          if (step.step_type === 'tool' && (step.state === 'ACTIVE' || step.state === 'DONE'))
            onActivity?.({ kind: 'tool', text: toolLabel(step.tool_name) })
          if (step.step_type === 'agent_response' && step.state === 'ACTIVE')
            onActivity?.({ kind: 'status', text: '正在生成回复' })
          lastStep = step.step_index
        }
        if (row.event !== 'result') return
        if (row.result?.status !== 'SUCCESS') throw agyFailure(row.result)
        if (!publicEnvelope(row) || !publicEnvelope(row.result)) throw agentError('EMPTY')
        bind(row.result.conversation_id)
        response = row.result.response
        stage = 0
        return
      }
      if (row.method) {
        if (row.method === 'session/update') {
          const update = row.params?.update
          const sid = row.params?.sessionId
          if (stage === 3 && sid === bound) permissions.observe(update)
          if (
            update?.sessionUpdate === 'available_commands_update' &&
            valid(agent, sid) &&
            Array.isArray(update.availableCommands)
          ) {
            if (!bound && announced.size < 16) announced.set(sid, update.availableCommands)
            else if (bound === sid) onCommands?.(update.availableCommands)
            return
          }
          if (stage === 3 && row.params?.sessionId === bound && update?.sessionUpdate === 'tool_call')
            onActivity?.({ kind: 'tool', text: toolLabel(update.title) })
          if (
            stage === 3 &&
            row.params?.sessionId === bound &&
            update?.sessionUpdate === 'agent_message_chunk' &&
            publicEnvelope(row) &&
            publicEnvelope(update) &&
            publicEnvelope(update.content) &&
            update.content?.type === 'text' &&
            typeof update.content.text === 'string'
          )
            response += update.content.text
        } else if (row.id != null) {
          // Never silently grant an agent a permission from another application.
          if (row.method === 'session/request_permission')
            permissions.respond(row, stage === 3 ? bound : null)
          else
            send({
              jsonrpc: '2.0',
              id: row.id,
              error: { code: -32601, message: 'Unsupported client request' },
            })
        }
        return
      }
      if (!stage || row.id !== stage) return
      if (row.error || !row.result) {
        if (stage === 2 && sessionId && canLoad && !loading && row.error?.code === -32601) {
          loading = true
          return rpc(2, 'session/load', { cwd, mcpServers: [], sessionId })
        }
        throw rpcError(row.error, this.stage, stage > 3 ? 'MODEL' : 'FAILED')
      }
      if (stage === 1) {
        stage = 2
        canLoad = row.result.agentCapabilities?.loadSession === true
        loading = canLoad && !row.result.agentCapabilities?.sessionCapabilities?.resume
        rpc(2, sessionId ? (loading ? 'session/load' : 'session/resume') : 'session/new', {
          cwd,
          mcpServers: [],
          ...(sessionId ? { sessionId } : {}),
        })
      } else if (stage === 2) {
        bind(row.result.sessionId ?? sessionId)
        configure(row.result.configOptions)
      } else if (stage > 3) {
        configure(row.result.configOptions)
      } else if (stage === 3) {
        if (row.result.stopReason !== 'end_turn') throw stopReasonError(row.result.stopReason)
        stage = 0
        finish()
      }
    },
    result() {
      if (!bound || stage !== 0 || typeof response !== 'string' || !response.trim())
        throw agentError(stage === 0 ? 'EMPTY' : 'INCOMPLETE', { stage: this.stage })
      onText?.(response.trim())
      return bound
    },
  }
}

function stopTree(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  if (!windows) {
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {
      child.kill()
    }
    return
  }
  execFile(
    join(system, 'taskkill.exe'),
    ['/PID', String(child.pid), '/T', '/F'],
    { windowsHide: true, shell: false },
    (error) => {
      if (error && !child.killed) child.kill()
    },
  )
}

export function agyArguments({ sessionId, model, effort }) {
  const args = ['--input-format', 'stream-json', '--output-format', 'stream-json']
  if (sessionId) args.push('--conversation', sessionId)
  if (model) {
    // Each adjustable family returned by "agy models" enumerates its exact
    // slugs, e.g. gemini-4-neon-high and gemini-4-neon-xhigh.
    const slug = effort ? model.replace(/-(none|low|medium|high|xhigh|max)$/, '-' + effort) : model
    args.push('--model', slug)
  }
  if (effort) args.push('--effort', effort)
  return args
}

export function launchExtra(options) {
  const { agent, sessionId, cwd, text, model, effort } = options
  const failed = (reason) => ({
    done: Promise.reject(reason),
    stop() {},
  })
  if (!['agy', 'dsh'].includes(agent)) return failed(agentError('MISSING', { message: '尚未支持此 Agent。' }))
  if (needsContinuation(options))
    return failed(agentError('NO_SESSION', { message: 'Antigravity 桌面记录须在新会话中续聊。' }))
  if (
    typeof cwd !== 'string' ||
    !isAbsolute(cwd) ||
    typeof text !== 'string' ||
    !text.trim() ||
    (sessionId !== null && !valid(agent, sessionId))
  )
    return failed(agentError('MISMATCH', { message: '无效的项目、会话或消息。' }))
  if (
    model &&
    (typeof model !== 'string' ||
      (agent === 'agy' ? !/^[a-zA-Z0-9][\w .:/-]{0,125}$/.test(model) : !dshRoute(model)))
  )
    return failed(agentError('MODEL', { message: '无效的模型，请刷新模型列表。' }))
  if (
    effort &&
    (typeof effort !== 'string' ||
      (agent === 'agy'
        ? !/^(none|low|medium|high|xhigh|max)$/.test(effort)
        : !/^[a-z][a-z0-9_-]{0,39}$/i.test(effort)))
  )
    return failed(agentError('EFFORT', { message: '无效的推理强度，请重新选择。' }))
  const cli = extraCommand(agent)
  if (!cli) return failed(agentError('MISSING'))
  const args = agent === 'agy' ? agyArguments(options) : ['acp']
  let child
  try {
    child = spawn(cli.file, [...cli.prefix, ...args], {
      cwd,
      env: childEnv(),
      shell: false,
      detached: !windows,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
  } catch (e) {
    return failed(startError(e))
  }
  let error
  const diagnostic = diagnostics()
  let mapping
  let timer
  let finished = false
  function abort(reason) {
    if (error || finished) return
    error = reason
    clearTimeout(timer)
    stopTree(child)
  }
  function timeout(ms) {
    clearTimeout(timer)
    timer = setTimeout(() => abort(diagnostic.error('TIMEOUT')), ms)
    timer.unref()
  }
  const done = new Promise((resolve, reject) => {
    const protocol = extraProtocol(
      agent === 'agy' && !sessionId
        ? {
            ...options,
            onSession(id) {
              options.onSession?.(id)
              // Bind the directory before the transcript can be indexed under a
              // fallback workspace. Never overwrite an existing association.
              if (!error) mapping ??= rememberProject(id, cwd, options.agyLink).catch(() => {})
            },
          }
        : options,
      (payload) => {
        if (!error) child.stdin.write(JSON.stringify(payload) + '\n')
      },
      () => child.stdin.end(),
    )
    child.on('error', (e) => abort(startError(e)))
    child.stdin.on('error', (e) => {
      if (e.code !== 'EPIPE') abort(diagnostic.error('INPUT', { stage: protocol.stage }))
    })
    diagnostic.watch(child.stderr)
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    lines.on('error', () => abort(diagnostic.error('INCOMPLETE', { stage: protocol.stage })))
    child.stdout.on('error', () => abort(diagnostic.error('INCOMPLETE', { stage: protocol.stage })))
    lines.on('line', (raw) => {
      if (error) return
      const line = cleanLine(raw)
      if (!line.startsWith('{')) {
        if (/^(?:error|fatal|failed)\b/i.test(line)) diagnostic.append(line + '\n')
        return
      }
      let row
      try {
        row = JSON.parse(line)
      } catch {
        return
      }
      timeout(15 * 60000)
      try {
        protocol.receive(row)
      } catch (e) {
        abort(e)
      }
    })
    child.once('close', async (code) => {
      clearTimeout(timer)
      finished = true
      await mapping
      if (error?.code === 'AGY_UNKNOWN' && diagnostic.tail) error = agyFailure(null, diagnostic.tail)
      if (['AGY_UNKNOWN', 'AGENT_FAILED'].includes(error?.code) && diagnostic.kind)
        error = diagnostic.error('FAILED', { stage: protocol.stage })
      if (error) return reject(error)
      if (agent === 'agy' && code !== 0) {
        const problem = agyFailure(null, diagnostic.tail)
        if (problem.code !== 'AGY_UNKNOWN') return reject(problem)
      }
      if (code !== 0)
        return reject(
          diagnostic.error(protocol.stage === 'reply' ? 'INCOMPLETE' : 'EXIT', {
            stage: protocol.stage,
            exit: code,
          }),
        )
      try {
        protocol.result()
        resolve()
      } catch (e) {
        reject(
          diagnostic.kind && e.code === 'AGENT_INCOMPLETE'
            ? diagnostic.error('INCOMPLETE', { stage: protocol.stage })
            : e,
        )
      }
    })
    timeout(90000)
    protocol.start()
  })
  return {
    done,
    stop() {
      abort(Object.assign(new Error('已停止本轮回复。'), { name: 'AbortError' }))
    },
  }
}

// This sidecar contains the local project and optional opaque linkage only.
// History, attachments and drafts are never copied into it.
export async function rememberProject(id, cwd, link, home = homedir()) {
  if (!valid('agy', id) || !isAbsolute(cwd)) return
  const root = join(home, '.tandem')
  const dir = join(root, 'agy')
  for (const folder of [root, dir]) {
    await mkdir(folder, { recursive: true, mode: 0o700 })
    if (!(await directory(folder))) return
  }
  const agyLink = validContinuation(link) ? { parent: link.parent, marker: link.marker } : undefined
  await writeFile(join(dir, id + '.json'), JSON.stringify({ cwd, agyLink }), { flag: 'wx', mode: 0o600 })
}

const sliceTitle = (text) => Array.from(text.split(/\r?\n/)[0].slice(0, 160)).slice(0, 80).join('')
const stamp = (time) => new Date(time).toTimeString().slice(0, 5)
const revision = (s) => [s.dev, s.ino, s.birthtimeMs, s.mtimeMs, s.size].join(':')
const clean = (text) =>
  typeof text === 'string'
    ? text
        .replace(/<(thinking|reasoning|system-reminder|ADDITIONAL_METADATA)\b[^>]*>[\s\S]*?(<\/\1>|$)/gi, '')
        .replace(/data:[^\s,]{0,200};base64,\S+/gi, '')
        .trim()
    : ''

async function directory(path) {
  const stat = await lstat(path).catch(() => null)
  return stat?.isDirectory() && !stat.isSymbolicLink()
}
async function folders(path) {
  if (!(await directory(path))) return []
  return (await readdir(path, { withFileTypes: true }).catch(() => []))
    .filter((d) => d.isDirectory() && !d.isSymbolicLink())
    .map((d) => d.name)
}
async function regular(path, limit) {
  const stat = await lstat(path).catch(() => null)
  return stat?.isFile() && !stat.isSymbolicLink() && stat.size <= limit ? stat : null
}
async function read(path, stat, max) {
  const file = await open(path, 'r')
  try {
    if (revision(stat) !== revision(await file.stat())) throw new Error('会话已更新，请重新同步。')
    const bytes = Buffer.alloc(Math.min(max, stat.size))
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    return bytes.subarray(0, offset)
  } finally {
    await file.close()
  }
}

// DSH appends independently compressed Zstandard frames. Decode precisely
// the bytes consumed by each complete frame, ignoring an unfinished tail.
function* jsonLines(bytes, compressed) {
  let offset = 0
  let budget = 128 * 1024 * 1024
  while (offset < bytes.length && budget > 0) {
    let chunk = bytes
    if (compressed) {
      let decoded
      try {
        decoded = zstdDecompressSync(bytes.subarray(offset), {
          info: true,
          maxOutputLength: Math.min(budget, 32 * 1024 * 1024),
        })
      } catch {
        return
      }
      if (!decoded.engine.bytesWritten) return
      offset += decoded.engine.bytesWritten
      chunk = decoded.buffer
    } else offset = bytes.length
    budget -= chunk.length
    if (budget < 0) return
    for (const line of chunk.toString('utf8').split('\n')) {
      if (line[0] !== '{') continue
      try {
        yield JSON.parse(line)
      } catch {}
    }
  }
}

function decode(bytes, agent, id, metadataOnly = false) {
  const dsh = agent === 'dsh'
  const messages = []
  let cwd,
    title = '',
    model = '',
    first = '',
    header = false
  for (const row of jsonLines(bytes, dsh)) {
    let role, text, created
    if (dsh) {
      if (!header) {
        if (
          row.type !== 'session' ||
          row.id !== id ||
          row.origin === 'subagent' ||
          row.delegationDepth > 0 ||
          typeof row.cwd !== 'string' ||
          !isAbsolute(row.cwd)
        )
          return null
        cwd = row.cwd
        header = true
        continue
      }
      if (row.type === 'session') break
      if (row.type === 'session/title') title = sliceTitle(clean(row.data?.title)) || title
      if (row.type === 'request/context') model = clean(row.data?.model).slice(0, 100)
      if (row.surfaceOp && row.surfaceOp !== 'append') continue
      if (row.type !== 'user/message' && row.type !== 'assistant/message') continue
      role = row.type === 'user/message' ? 'user' : 'assistant'
      const payload = role === 'user' ? row.data : row.data?.message
      if (payload?.role !== role) continue
      if (role === 'user' && payload.source?.kind && payload.source.kind !== 'user') continue
      if (!Array.isArray(payload.content) || payload.content.some((c) => c?.type === 'tool-call')) continue
      text = payload.content
        .filter((c) => c?.type === 'text' && typeof c.text === 'string')
        .map((c) => c.text)
        .join('\n')
      created = row.time
    } else {
      if (row.status !== 'DONE' || typeof row.content !== 'string') continue
      if (row.type === 'USER_INPUT' && row.source === 'USER_EXPLICIT') {
        role = 'user'
        text = row.content.includes('<USER_REQUEST>')
          ? row.content.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/)?.[1]
          : row.content
      } else if (row.type === 'PLANNER_RESPONSE' && row.source === 'MODEL' && !row.tool_calls?.length) {
        role = 'assistant'
        text = row.content
        model = clean(row.model).slice(0, 100) || model
      } else continue
      created = Date.parse(row.created_at)
    }
    text = clean(text)
    if (!text) continue
    if (role === 'user' && !first) first = sliceTitle(text)
    if (metadataOnly && first && (!dsh || title)) break
    if (!metadataOnly)
      messages.push({
        id: agent + ':' + id + ':' + messages.length,
        role,
        text,
        time: Number.isFinite(created) ? stamp(created) : '',
      })
  }
  if (dsh && !header) return null
  return { cwd, title: title || first, model, messages }
}

function indexedAGY(base) {
  const db = new DatabaseSync(join(base, 'conversation_summaries.db'), {
    readOnly: true,
    allowExtension: false,
  })
  try {
    const records = db
      .prepare(
        "SELECT conversation_id, title, workspace_uris FROM conversation_summaries WHERE nesting_depth=0 AND coalesce(parent_conversation_id,'')=''",
      )
      .all()
    return new Map(records.map((row) => [row.conversation_id, row]))
  } finally {
    db.close()
  }
}
function workspaceUri(value) {
  if (!value) return
  try {
    const first = value.startsWith('[') ? JSON.parse(value)[0] : value
    if (!first || typeof first !== 'string') return
    if (first.startsWith('file:')) return fileURLToPath(first)
    if (isAbsolute(first)) return first
  } catch {}
}
async function agyProject(home, base, id, info, desktop) {
  const fallback = workspaceUri(info?.workspace_uris) || join(base, 'scratch')
  if (desktop) return { cwd: fallback, agySource: 'desktop' }
  const store = join(base, 'conversations')
  const local =
    (await directory(store)) &&
    ((await regular(join(store, id + '.db'), Infinity))?.size ||
      (await regular(join(store, id + '.pb'), Infinity))?.size)
  const agySource = local ? 'cli' : 'archive'
  const folder = join(home, '.tandem', 'agy')
  const file = join(folder, id + '.json')
  if ((await directory(join(home, '.tandem'))) && (await directory(folder))) {
    const stat = await regular(file, 16384)
    if (stat) {
      try {
        const mapping = JSON.parse((await read(file, stat, 16384)).toString())
        if (typeof mapping.cwd === 'string' && isAbsolute(mapping.cwd))
          return {
            cwd: mapping.cwd,
            agySource,
            ...(validContinuation(mapping.agyLink) ? { agyLink: mapping.agyLink } : {}),
          }
      } catch {}
    }
  }
  return { cwd: fallback, agySource }
}

export function extraRecords({ home = homedir() } = {}) {
  const dshRoot = resolve((home === homedir() && process.env.DSH_HOME) || join(home, '.dsh'))
  const sources = new WeakMap()
  const heads = new Map()
  const histories = new Map()
  let scanning
  async function collect() {
    const entries = new Map()
    const seen = new Set()
    let skipped = 0
    async function insert(agent, id, dirs, file, base, info) {
      const path = join(...dirs, file)
      const stat = await regular(path, 64 * 1024 * 1024)
      if (!stat) return
      seen.add(path)
      const key = revision(stat)
      let item = heads.get(path)
      if (item?.key !== key) {
        const bytes = await read(path, stat, 512 * 1024)
        const meta = decode(bytes, agent, id, true)
        item = { key, meta }
        heads.set(path, item)
      }
      if (!item.meta) return
      const { title, model } = item.meta
      const location =
        agent === 'agy'
          ? await agyProject(home, base, id, info, dirs[2] === 'antigravity')
          : { cwd: item.meta.cwd }
      const record = {
        agent,
        sessionId: id,
        ...location,
        title:
          sliceTitle(clean(info?.title)) ||
          title ||
          (agent === 'agy' ? 'Antigravity' : 'DeepSeek') + ' · ' + id.slice(-8),
        model,
        branch: '',
        updated: stat.mtimeMs,
        revision: key,
      }
      // An official CLI import may reuse the desktop UUID. Keep both sources
      // even if the desktop app subsequently appends newer messages.
      let name = agent + ':' + id
      if (agent === 'agy' && entries.get(name)?.agySource === 'desktop' && location.agySource !== 'desktop') {
        record.cliDuplicate = true
        name = 'agy:cli:' + id
      }
      if (entries.get(name)?.updated >= stat.mtimeMs) return
      entries.set(name, record)
      sources.set(record, { dirs, path, stat })
    }
    const sessions = join(dshRoot, 'sessions')
    if (await directory(dshRoot)) {
      for (const scope of await folders(sessions)) {
        const parent = join(sessions, scope)
        for (const id of await folders(parent)) {
          if (!valid('dsh', id)) continue
          const dirs = [dshRoot, 'sessions', scope, id]
          try {
            for (const file of ['session.v4.jsonl.zstd', 'session.jsonl.zstd']) {
              await insert('dsh', id, dirs, file)
              if (entries.has('dsh:' + id)) break
            }
          } catch {
            skipped++
          }
        }
      }
    }
    if (await directory(join(home, '.gemini'))) {
      for (const app of ['antigravity', 'antigravity-cli']) {
        const base = join(home, '.gemini', app)
        if (!(await directory(base))) continue
        let info
        if (await regular(join(base, 'conversation_summaries.db'), 1024 * 1024 * 1024)) {
          try {
            info = indexedAGY(base)
          } catch {
            skipped++
            continue
          }
        }
        const brain = join(base, 'brain')
        for (const id of await folders(brain)) {
          if (!valid('agy', id) || (info && !info.has(id))) continue
          const generated = join(brain, id, '.system_generated')
          if (!(await directory(generated)) || !(await directory(join(generated, 'logs')))) continue
          try {
            await insert(
              'agy',
              id,
              [home, '.gemini', app, 'brain', id, '.system_generated', 'logs'],
              'transcript.jsonl',
              base,
              info?.get(id),
            )
          } catch {
            skipped++
          }
        }
      }
    }
    for (const path of heads.keys())
      if (!seen.has(path)) {
        heads.delete(path)
        histories.delete(path)
      }
    return { records: [...entries.values()].sort((a, b) => b.updated - a.updated), skipped }
  }
  return {
    scan() {
      scanning ??= collect().finally(() => {
        scanning = undefined
      })
      return scanning
    },
    async messages(record) {
      const source = sources.get(record)
      if (!source) throw new Error('未知会话。')
      const { dirs, path, stat } = source
      for (let n = 1; n <= dirs.length; n++)
        if (!(await directory(join(...dirs.slice(0, n))))) throw new Error('会话目录已变更。')
      const current = await regular(path, 64 * 1024 * 1024)
      if (!current || revision(current) !== record.revision) throw new Error('请重新同步会话。')
      const old = histories.get(path)
      if (old?.key === record.revision) return old.messages
      const { messages } = decode(await read(path, stat, stat.size), record.agent, record.sessionId) || {
        messages: [],
      }
      if (histories.size >= 5) histories.delete(histories.keys().next().value)
      histories.set(path, { key: record.revision, messages })
      return messages
    },
  }
}
