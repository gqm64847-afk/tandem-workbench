// The native two-step transport lets us verify both thread and workspace
// before transmitting any prompt, including on histories created by the IDE.
import { spawn } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { isAbsolute, normalize } from 'node:path'
import { createInterface } from 'node:readline'
import { publicEnvelope, publicUpdate } from './records.mjs'
import { agentError, cleanLine, diagnostics, failureKind, isAgentError, startError } from './agent-errors.mjs'
import { childEnv, launch, resolveCli, stopTree } from './cli.mjs'

const windows = process.platform === 'win32'
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const meaningful = (value) => typeof value === 'string' && !!value.trim() && !value.includes('\0')
const toolNames = new Map([
  ['commandExecution', '终端命令'],
  ['fileChange', '文件编辑'],
  ['mcpToolCall', '外部工具'],
  ['webSearch', '联网检索'],
  ['plan', '任务计划'],
  ['collabAgentToolCall', '子任务'],
  ['imageView', '查看图片'],
  ['imageGeneration', '生成图片'],
  ['dynamicToolCall', '调用工具'],
])
function canonical(path) {
  if (!meaningful(path) || !isAbsolute(path)) return ''
  let actual
  try {
    actual = realpathSync.native(path)
  } catch {
    return ''
  }
  return windows
    ? normalize(actual)
        .replace(/^\\\\\?\\(?=[a-z]:)/i, '')
        .toLowerCase()
    : normalize(actual)
}
function validate({ agent, sessionId, cwd, text, images = [], model, effort }) {
  if (agent !== 'codex' || !meaningful(text) || !canonical(cwd)) return agentError('CWD')
  if (sessionId !== null && (typeof sessionId !== 'string' || !uuid.test(sessionId)))
    return agentError('MISMATCH')
  if (model && (typeof model !== 'string' || !/^[\w][\w.:/\[\]-]{0,127}$/.test(model)))
    return agentError('MODEL')
  if (effort && (typeof effort !== 'string' || !/^[a-z][a-z0-9_-]{0,32}$/.test(effort)))
    return agentError('EFFORT')
  if (!Array.isArray(images) || images.some((x) => !meaningful(x?.path) || !isAbsolute(x.path)))
    return agentError('ATTACHMENT')
}

export function codexProtocol(options, write, finish, compatible) {
  const {
    sessionId,
    cwd,
    text,
    images = [],
    model,
    effort,
    onSession,
    onText,
    onActivity,
    onPermission,
  } = options
  let thread = '',
    turn = '',
    answer = '',
    waiting = 0,
    closed = false,
    stage = 'start'
  const early = []
  const changes = new Map()
  const approvedRequests = new Set()
  const send = (id, method, params) => write({ id, method, params })
  function fail(kind, message) {
    if (closed) return
    closed = true
    finish(agentError(kind, { stage, message }))
  }
  function update(item, started = false) {
    if (!publicEnvelope(item) || (item.status === 'failed' && item.type === 'agentMessage')) return
    if (item.type === 'agentMessage') {
      if (started || !meaningful(item.text) || item.delivery === 'async') return
      if (item.phase === 'commentary') {
        const status = publicUpdate(item.text)
        if (status) onActivity?.({ kind: 'status', text: status })
      } else if (!item.phase || item.phase === 'final_answer') answer = item.text
      return
    }
    if (item.type === 'fileChange' && typeof item.id === 'string') {
      if (started && changes.size < 24 && Array.isArray(item.changes)) changes.set(item.id, item.changes)
      else changes.delete(item.id)
    }
    const label = toolNames.get(item.type)
    if (label)
      onActivity?.({
        kind: 'tool',
        text: label + (started ? ' · 进行中' : item.status === 'failed' ? ' · 失败' : ' · 已完成'),
      })
  }
  function permission(event) {
    const { params: p, id, method } = event
    const command = method === 'item/commandExecution/requestApproval'
    const file = method === 'item/fileChange/requestApproval'
    if (!command && !file) {
      write({ id, error: { code: -32601, message: 'Interactive request requires the native terminal' } })
      return
    }
    const allowed =
      turn &&
      p?.turnId === turn &&
      p.threadId === thread &&
      stage === 'reply' &&
      typeof p.itemId === 'string' &&
      !p.grantRoot &&
      !p.networkApprovalContext &&
      !approvedRequests.has(id) &&
      typeof onPermission === 'function'
    const input =
      command && meaningful(p?.command) && meaningful(p?.cwd)
        ? { command: p.command, cwd: p.cwd }
        : file && changes.get(p?.itemId)?.length
          ? { changes: changes.get(p.itemId) }
          : null
    if (!allowed || !input) return write({ id, result: { decision: 'decline' } })
    approvedRequests.add(id)
    // Only a single operation can be accepted, with a visible preview first.
    // Never accept session-wide approvals or policy amendments.
    const respond = (ok) => {
      if (closed || stage !== 'reply') return
      write({ id, result: { decision: ok === true ? 'accept' : 'decline' } })
      onActivity?.({ kind: 'status', text: ok === true ? '已允许本次工具调用' : '未授权本次工具调用' })
    }
    void Promise.resolve(
      onPermission({ name: command ? '终端命令' : '文件编辑', title: p.reason, input }),
    ).then(respond, () => respond(false))
  }
  function eventForTurn(method, p) {
    if (closed || !turn || p.threadId !== thread || !publicEnvelope(p)) return
    if (method === 'turn/completed') {
      if (p.turn?.id !== turn) return
      if (p.turn.status !== 'completed' || p.turn.error)
        return fail(failureKind(p.turn.error) || (p.turn.status === 'interrupted' ? 'STOPPED' : 'FAILED'))
      // A successful end is authoritative. Do not assemble an answer from
      // deltas, tool arguments, summaries, or partial messages.
      if (!answer && Array.isArray(p.turn.items)) {
        for (const item of p.turn.items) if (item?.type === 'agentMessage') update(item)
      }
      if (!meaningful(answer)) return fail('EMPTY')
      onText?.(answer)
      stage = 'finish'
      closed = true
      finish()
      return
    }
    if (p.turnId !== turn) return
    if (method === 'error' && !p.willRetry) return fail(failureKind(p.error) || 'FAILED')
    if (method === 'item/started' || method === 'item/completed') update(p.item, method === 'item/started')
  }
  function receive(packet) {
    if (closed || !publicEnvelope(packet)) return
    const { id, method, result, error, params } = packet
    if (method && id != null) return permission(packet)
    if (method) {
      if (!thread || params?.threadId !== thread) return
      if (!['item/started', 'item/completed', 'turn/completed', 'error'].includes(method)) return
      if (waiting === 2 && !turn) {
        if (early.length >= 48) return fail('PROTOCOL')
        early.push({ method, params })
      } else eventForTurn(method, params)
      return
    }
    if (id !== waiting || waiting < 0) return
    if (error || !result) {
      if (waiting === 0 && error?.code === -32601 && compatible) {
        closed = true
        return compatible()
      }
      return fail(failureKind(error) || (error?.code === -32601 ? 'VERSION' : 'FAILED'))
    }
    if (waiting === 0) {
      waiting = 1
      stage = sessionId ? 'resume' : 'setup'
      write({ method: 'initialized', params: {} })
      send(1, sessionId ? 'thread/resume' : 'thread/start', {
        ...(sessionId ? { threadId: sessionId, excludeTurns: true } : {}),
        cwd,
        sandbox: 'workspace-write',
        ...(model && { model }),
      })
      return
    }
    if (waiting === 1) {
      const row = result.thread
      const id = row?.id
      if (
        typeof id !== 'string' ||
        !uuid.test(id) ||
        (sessionId && id.toLowerCase() !== sessionId.toLowerCase())
      )
        return fail('MISMATCH')
      if (row.status?.type === 'active') return fail('BUSY')
      const dir = canonical(cwd)
      if (!dir || canonical(result.cwd || row.cwd) !== dir || (row.cwd && canonical(row.cwd) !== dir))
        return fail('MISMATCH', 'Codex 返回的项目目录与当前会话不一致，已停止发送。')
      if (!['workspaceWrite', 'readOnly'].includes(result.sandbox?.type)) return fail('SANDBOX')
      thread = id
      onSession?.(id)
      if (closed) return
      waiting = 2
      stage = 'request'
      send(2, 'turn/start', {
        threadId: id,
        cwd,
        input: [
          ...images.map((image) => ({ type: 'localImage', path: image.path })),
          { type: 'text', text, text_elements: [] },
        ],
        ...(model && { model }),
        ...(effort && { effort }),
      })
      return
    }
    const current = result.turn
    if (!meaningful(current?.id)) return fail('PROTOCOL')
    if (current.status === 'failed' || current.error) return fail(failureKind(current.error) || 'FAILED')
    waiting = -1
    stage = 'reply'
    turn = current.id
    for (const item of early.splice(0)) eventForTurn(item.method, item.params)
    if (!closed && current.status === 'completed')
      eventForTurn('turn/completed', { threadId: thread, turn: current })
  }
  return {
    get stage() {
      return stage
    },
    start() {
      send(0, 'initialize', { clientInfo: { name: 'tandem', title: 'Tandem', version: '0.8.2' } })
    },
    receive,
    cancel() {
      if (closed) return
      if (turn) send(9, 'turn/interrupt', { threadId: thread, turnId: turn })
      closed = true
    },
  }
}

export function launchCodex(options) {
  const rejected = (error) => ({ done: Promise.reject(error), stop() {} })
  const invalid = validate(options)
  if (invalid) return rejected(invalid)
  const cli = resolveCli('codex')
  if (!cli) return rejected(agentError('MISSING'))
  let child
  try {
    child = spawn(cli.file, [...cli.prefix, 'app-server', '--listen', 'stdio://'], {
      cwd: options.cwd,
      env: childEnv(),
      shell: false,
      windowsHide: true,
      detached: !windows,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
  } catch (e) {
    return rejected(startError(e))
  }
  const { promise, resolve, reject } = Promise.withResolvers()
  const diagnostic = diagnostics()
  diagnostic.watch(child.stderr)
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  let ended = false,
    timer,
    fallback,
    closing
  function write(packet) {
    if (!ended && child.stdin.writable) child.stdin.write(JSON.stringify(packet) + '\n')
  }
  function cleanup() {
    ended = true
    clearTimeout(timer)
    lines.close()
    if (child.stdin.writable) child.stdin.end()
    if (child.exitCode === null && child.signalCode === null)
      closing = setTimeout(() => stopTree(child), 4000).unref()
  }
  function finish(error) {
    if (ended) return
    cleanup()
    if (error) reject(error)
    else resolve()
  }
  function legacy() {
    if (ended || protocol.stage !== 'start') return
    cleanup()
    fallback = launch(options)
    fallback.done.then(resolve, reject)
  }
  const protocol = codexProtocol(options, write, finish, legacy)
  function reset() {
    clearTimeout(timer)
    if (ended) return
    const delay = ['reply', 'request'].includes(protocol.stage) ? 15 * 60000 : 90000
    timer = setTimeout(() => {
      const error = agentError('TIMEOUT', { stage: protocol.stage })
      protocol.cancel()
      finish(error)
    }, delay).unref()
  }
  function lost() {
    finish(diagnostic.error('INCOMPLETE', { stage: protocol.stage }))
  }
  child.on('error', (e) => finish(startError(e, protocol.stage)))
  child.stdin.on('error', (e) => {
    if (e.code !== 'EPIPE') lost()
  })
  child.stdout.on('error', lost)
  lines.on('error', lost)
  lines.on('line', (raw) => {
    if (ended) return
    const line = cleanLine(raw)
    if (!line.startsWith('{')) return
    let packet
    try {
      packet = JSON.parse(line)
    } catch {
      return
    }
    try {
      protocol.receive(packet)
      reset()
    } catch (e) {
      finish(isAgentError(e) ? e : agentError('PROTOCOL', { stage: protocol.stage }))
    }
  })
  child.once('close', (exit) => {
    clearTimeout(closing)
    if (ended) return
    // No user message or thread has been sent during initialize. Legacy exec
    // can safely take over only if this CLI lacks the app-server interface.
    if (
      protocol.stage === 'start' &&
      exit === 2 &&
      /(?:unrecognized subcommand|unknown command|unexpected argument)[^\n]{0,80}(?:app-server|--listen)/i.test(
        diagnostic.tail,
      )
    )
      return legacy()
    finish(
      diagnostic.error(protocol.stage === 'reply' ? 'INCOMPLETE' : 'EXIT', { stage: protocol.stage, exit }),
    )
  })
  reset()
  protocol.start()
  return {
    done: promise,
    stop() {
      if (fallback) return fallback.stop()
      if (ended) return
      protocol.cancel()
      finish(Object.assign(agentError('STOPPED'), { name: 'AbortError' }))
    },
  }
}
