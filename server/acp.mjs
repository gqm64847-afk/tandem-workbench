import { acpPermissions } from './permission.mjs'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { statSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { homedir } from 'node:os'
import { childEnv, stopTree } from './cli.mjs'
import { agentError, cleanLine, diagnostics, rpcError, startError, stopReasonError } from './agent-errors.mjs'
import { publicEnvelope } from './records.mjs'

export const acpAgents = {
  gemini: 'Gemini CLI',
  opencode: 'OpenCode',
  kimi: 'Kimi Code',
  copilot: 'GitHub Copilot',
}
const flags = { gemini: ['--acp'], opencode: ['acp'], kimi: ['acp'], copilot: ['--acp', '--stdio'] }
const windows = process.platform === 'win32'
const executable = (path) => {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}
export function resolveAcp(agent) {
  if (!Object.hasOwn(flags, agent)) return null
  const dirs = (process.env.PATH || '').split(delimiter).map((x) => x.replace(/^"|"$/g, ''))
  if (windows && process.env.APPDATA) dirs.push(join(process.env.APPDATA, 'npm'))
  dirs.push(
    join(homedir(), '.local', 'bin'),
    join(homedir(), '.kimi-code', 'bin'),
    join(homedir(), '.opencode', 'bin'),
  )
  for (const dir of new Set(dirs)) {
    // VS Code also installs a bootstrapper named copilot. It can initiate a
    // download on first invocation, so it is not counted as a standalone CLI.
    if (!isAbsolute(dir) || /copilot-shim/i.test(dir)) continue
    const file = join(dir, agent + (windows ? '.exe' : ''))
    if (executable(file)) return { file, args: flags[agent] }
    if (!windows) continue
    const npm = join(dir, 'node_modules')
    if (agent === 'gemini') {
      for (const main of ['bundle/gemini.js', 'dist/index.js']) {
        const script = join(npm, '@google/gemini-cli', main)
        if (executable(script)) return { file: process.execPath, args: [script, ...flags[agent]] }
      }
    }
    const other =
      agent === 'opencode'
        ? join(npm, 'opencode-ai', 'bin', 'opencode.exe')
        : agent === 'copilot'
          ? join(npm, '@github', 'copilot', 'copilot.exe')
          : null
    if (other && executable(other)) return { file: other, args: flags[agent] }
  }
  return null
}

const validId = (id) => typeof id === 'string' && /^[\w:.-]{1,200}$/.test(id)
function modelsOf(row) {
  const legacy = row.models
  const option = row.configOptions?.find((x) => x.category === 'model' || x.id === 'model')
  const candidates = option?.options?.flatMap((x) => x.options || [x]) ?? legacy?.availableModels ?? []
  const models = candidates
    .map((x) => ({ id: x.value ?? x.modelId, label: x.name ?? x.value ?? x.modelId }))
    .filter((x) => validIdForModel(x.id) && typeof x.label === 'string')
  return { models, defaultId: option?.currentValue ?? legacy?.currentModelId, option }
}
const validIdForModel = (id) =>
  typeof id === 'string' && id.length > 0 && id.length <= 256 && !/[\x00-\x1F]/.test(id)

// One process handles a single turn. The on-disk ACP identity is bound to
// a specific Tandem chat and never taken from the user's prompt.
export async function runAcp({
  agent,
  cwd,
  externalId,
  text,
  model,
  onActivity,
  onText,
  signal,
  command,
  mode = 'turn',
  onCatalog,
  onCommands,
  onPermission,
}) {
  const cli = command ?? resolveAcp(agent)
  if (!cli) throw agentError('MISSING', { message: '未检测到独立的 ' + acpAgents[agent] + ' CLI。' })
  signal.throwIfAborted()
  const env = childEnv()
  let child
  try {
    child = spawn(cli.file, cli.args, {
      cwd,
      env,
      detached: !windows,
      windowsHide: true,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
  } catch (e) {
    throw startError(e)
  }
  const diagnostic = diagnostics()
  diagnostic.watch(child.stderr)
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  let next = 0,
    active = '',
    output = '',
    receiving = false,
    last = 0,
    broken = false,
    stage = 'start'
  const pending = new Map()
  const announced = new Map()
  function write(row) {
    if (child.stdin.writable) child.stdin.write(JSON.stringify(row) + '\n')
  }
  const permissions = acpPermissions({ ask: onPermission, write, activity: onActivity })
  function fail(error) {
    broken = true
    for (const job of pending.values()) {
      clearTimeout(job.timer)
      job.reject(error)
    }
    pending.clear()
  }
  function abort() {
    if (active && receiving)
      write({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: active } })
    fail(agentError('STOPPED', { message: '本机 Agent 连接已关闭。' }))
    stopTree(child)
  }
  function rpc(method, params, timeout = 40000) {
    if (broken || signal.aborted) throw agentError('STOPPED', { message: '连接已关闭。' })
    stage =
      method === 'initialize'
        ? 'start'
        : method === 'session/new'
          ? 'setup'
          : method === 'session/resume' || method === 'session/load'
            ? 'resume'
            : method === 'session/prompt'
              ? 'reply'
              : 'model'
    const id = ++next
    return new Promise((resolve, reject) => {
      const job = { resolve, reject }
      pending.set(id, job)
      if (timeout) {
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(diagnostic.error('TIMEOUT', { stage }))
        }, timeout)
        timer.unref()
        job.timer = timer
      }
      write({ jsonrpc: '2.0', id, method, params })
    }).finally(() => {
      clearTimeout(pending.get(id)?.timer)
      pending.delete(id)
    })
  }
  child.on('error', (error) => fail(startError(error, stage)))
  child.stdin.on('error', (error) => {
    if (error.code !== 'EPIPE') fail(diagnostic.error('INPUT', { stage }))
  })
  child.stdout.on('error', () => fail(diagnostic.error('INCOMPLETE', { stage })))
  lines.on('error', () => fail(diagnostic.error('INCOMPLETE', { stage })))
  child.once('close', (exit) => fail(diagnostic.error(receiving ? 'INCOMPLETE' : 'EXIT', { exit, stage })))
  signal.addEventListener('abort', abort, { once: true })
  lines.on('line', (line) => {
    let row
    try {
      row = JSON.parse(cleanLine(line))
    } catch {
      return
    }
    if (!row || broken || signal.aborted) return
    if (row.method === 'session/update') {
      const u = row.params?.update
      const sid = row.params?.sessionId
      if (
        u?.sessionUpdate === 'available_commands_update' &&
        validId(sid) &&
        Array.isArray(u.availableCommands)
      ) {
        if (!active && announced.size < 16) announced.set(sid, u.availableCommands)
        else if (active === sid) onCommands?.(u.availableCommands)
        return
      }
      if (!receiving || !active || sid !== active) return
      for (const job of pending.values()) job.timer?.refresh()
      permissions.observe(u)
      if (
        u?.sessionUpdate === 'agent_message_chunk' &&
        publicEnvelope(row) &&
        publicEnvelope(u) &&
        publicEnvelope(u.content) &&
        u.content?.type === 'text' &&
        typeof u.content.text === 'string'
      ) {
        output += u.content.text
        if (Date.now() - last > 120) {
          onText?.(output)
          last = Date.now()
        }
      } else if (u?.sessionUpdate === 'tool_call') onActivity?.({ kind: 'tool', text: '调用本机工具' })
      return
    }
    if (row.method && row.id != null) {
      if (row.method === 'session/request_permission') {
        permissions.respond(row, receiving ? active : '')
      } else
        write({ jsonrpc: '2.0', id: row.id, error: { code: -32601, message: 'Unsupported client request' } })
      return
    }
    const job = pending.get(row.id)
    if (!job) return
    clearTimeout(job.timer)
    pending.delete(row.id)
    if (row.error || !row.result)
      job.reject(rpcError(row.error, stage, stage === 'model' ? 'MODEL' : 'PROTOCOL'))
    else job.resolve(row.result)
  })
  try {
    const hello = await rpc('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'Tandem', version: '0.8.2' },
    })
    if (hello.protocolVersion !== 1)
      throw agentError('VERSION', { message: '本机 Agent 的 ACP 版本暂不兼容。' })
    const capabilities = hello.agentCapabilities ?? {}
    const resume = !!capabilities.sessionCapabilities?.resume
    if (mode === 'check') return { version: 1, load: !!capabilities.loadSession, resume }
    let setup
    if (externalId) {
      if (!validId(externalId)) throw agentError('MISMATCH')
      if (!resume && !capabilities.loadSession)
        throw agentError('NO_SESSION', { message: '此工具无法恢复旧会话，可带上下文续聊。' })
      const params = { sessionId: externalId, cwd, mcpServers: [] }
      try {
        setup = await rpc(resume ? 'session/resume' : 'session/load', params)
      } catch (error) {
        // Some clients advertise resume but only implement load. No prompt
        // has been written yet. Keep the exact same workspace and session.
        if (!resume || !capabilities.loadSession || error.code !== 'AGENT_VERSION') throw error
        setup = await rpc('session/load', params)
      }
      if (setup.sessionId && setup.sessionId !== externalId)
        throw agentError('MISMATCH', { message: 'Agent 返回了不匹配的会话，已停止。' })
      active = externalId
    } else {
      setup = await rpc('session/new', { cwd, mcpServers: [] })
      active = setup.sessionId
    }
    if (!validId(active)) throw agentError('PROTOCOL', { message: '未能确定 Agent 会话，未发送消息。' })
    if (announced.has(active)) onCommands?.(announced.get(active))
    announced.clear()
    const { models, defaultId, option } = modelsOf(setup)
    if (models.length) onCatalog?.({ models, defaultId })
    if (model && model !== defaultId) {
      if (!models.some((x) => x.id === model)) throw agentError('MODEL')
      if (option)
        await rpc('session/set_config_option', { sessionId: active, configId: option.id, value: model })
      else await rpc('session/set_model', { sessionId: active, modelId: model })
    }
    onActivity?.({ kind: 'status', text: externalId ? '已恢复独立会话' : '已创建独立会话' })
    receiving = true
    const done = await rpc(
      'session/prompt',
      { sessionId: active, prompt: [{ type: 'text', text }] },
      15 * 60000,
    )
    if (done.stopReason !== 'end_turn') throw stopReasonError(done.stopReason)
    if (!output.trim()) throw agentError('EMPTY')
    receiving = false
    return { externalId: active, text: output }
  } finally {
    signal.removeEventListener('abort', abort)
    lines.close()
    child.stdin.end()
    if (child.exitCode === null && !child.killed) {
      const timer = setTimeout(() => stopTree(child), 1200)
      timer.unref()
      child.once('close', () => clearTimeout(timer))
    }
  }
}
