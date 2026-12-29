import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { childEnv, resolveCli, stopTree } from './cli.mjs'
import { RequestError, check } from './request.mjs'

// This is a native maintenance operation. Do not append "/compact" or a
// synthetic response to the chat, and do not treat an RPC acknowledgement
// or a successful process exit as evidence that compaction happened.
export function codexCompactProtocol({ sessionId, cwd }, write, finish) {
  let phase = 0,
    started = '',
    confirmed = false,
    accepted = false,
    completed = false
  const send = (id, method, params) => write({ id, method, params })
  const failure = 'Codex 未能压缩上下文，请检查登录和会话状态。'
  const verify = () => {
    if (confirmed && accepted && completed) finish()
  }
  return {
    start() {
      send(0, 'initialize', { clientInfo: { name: 'tandem', title: 'Tandem', version: '0.8.3' } })
    },
    receive(event) {
      if (!event || typeof event !== 'object') return
      if (event.method && event.id != null) {
        write({
          id: event.id,
          error: { code: -32601, message: 'Interactive requests require the native terminal' },
        })
        return
      }
      if (event.id === phase && !event.method) {
        if (event.error || !event.result) return finish(failure)
        if (phase === 0) {
          phase = 1
          write({ method: 'initialized', params: {} })
          send(1, 'thread/resume', { threadId: sessionId, cwd, excludeTurns: true })
        } else if (phase === 1) {
          const thread = event.result.thread
          if (thread?.id !== sessionId) return finish('会话标识不匹配，已停止压缩。')
          if (thread.status?.type === 'active') return finish('该会话仍在运行，请结束本轮后再压缩。')
          phase = 2
          send(2, 'thread/compact/start', { threadId: sessionId })
        } else if (phase === 2) {
          phase = 3
          accepted = true
          verify()
        }
        return
      }
      if (phase < 2 || event.params?.threadId !== sessionId) return
      const { turn, item, turnId } = event.params
      if (event.method === 'turn/started' && turn?.id) {
        if (started && turn.id !== started) return finish('会话已开始其他任务，压缩状态未确认。')
        started = turn.id
      }
      if (event.method === 'item/completed' && item?.type === 'contextCompaction' && turnId) {
        if (started && turnId !== started) return
        started = turnId
        confirmed = true
      }
      if (event.method === 'turn/completed' && turn?.id && (!started || turn.id === started)) {
        if (turn.status !== 'completed') return finish(failure)
        if (turn.items?.some((i) => i.type === 'contextCompaction')) confirmed = true
        if (!confirmed) return finish('尚未收到 Codex 的压缩结果，请在原生终端确认。')
        completed = true
        verify()
      }
    },
    cancel() {
      if (started && !completed) send(9, 'turn/interrupt', { threadId: sessionId, turnId: started })
    },
  }
}

export function claudeCompactProtocol({ sessionId }, write, finish) {
  let initialized = false,
    boundary = false
  return {
    start() {
      write('/compact')
    },
    receive(row) {
      if (!row || typeof row !== 'object') return
      if (row.session_id && row.session_id !== sessionId) return finish('Claude Code 返回的会话标识不匹配。')
      if (row.type === 'system' && row.subtype === 'init' && row.session_id === sessionId) initialized = true
      if (!initialized) return
      if (row.type === 'system' && row.subtype === 'compact_boundary') boundary = true
      if (row.type !== 'result') return
      if (row.is_error || row.subtype !== 'success')
        return finish('Claude Code 未能完成压缩，请检查登录和可用额度。')
      if (/no messages to compact|not enough messages|too short/i.test(row.result))
        return finish('当前会话过短，暂时无需压缩。')
      if (!boundary) return finish('没有收到 Claude Code 的压缩确认，请在原生终端查看上下文。')
      finish()
    },
  }
}

export async function compactChat(options, signal, resolve = resolveCli) {
  const { agent, cwd, sessionId } = options
  check(['codex', 'claude'].includes(agent) && sessionId, '当前会话无法直接压缩。')
  const cli = resolve(agent)
  check(cli, '未找到 Agent 命令行。')
  const codex = agent === 'codex'
  const args = codex
    ? ['app-server', '--listen', 'stdio://']
    : ['--print', '--verbose', '--output-format', 'stream-json', '--resume', sessionId]
  signal.throwIfAborted()
  const child = spawn(cli.file, [...cli.prefix, ...args], {
    cwd,
    env: childEnv(),
    shell: false,
    windowsHide: true,
    detached: process.platform !== 'win32',
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  return new Promise((resolve, reject) => {
    let closed = false
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    const protocol = (codex ? codexCompactProtocol : claudeCompactProtocol)(options, write, finish)
    function write(data) {
      if (!child.stdin.writable || closed) return
      if (typeof data === 'string') child.stdin.end(data, 'utf8')
      else child.stdin.write(JSON.stringify(data) + '\n')
    }
    const deadline = setTimeout(() => cancel('压缩超时，请在原生终端确认结果。'), 285000)
    const abort = () => cancel('已请求停止压缩，请刷新会话确认进度。')
    function cancel(message) {
      protocol.cancel?.()
      finish(message)
    }
    function finish(error) {
      if (closed) return
      closed = true
      clearTimeout(deadline)
      signal.removeEventListener('abort', abort)
      lines.close()
      if (child.stdin.writable) child.stdin.end()
      const timer = setTimeout(() => stopTree(child), 1000)
      timer.unref()
      child.once('close', () => clearTimeout(timer))
      if (error) reject(new RequestError(error, 409))
      else resolve({ ok: true })
    }
    const failed = () => finish('未收到原生压缩完成事件，请在终端核对会话状态。')
    lines.on('line', (line) => {
      if (closed) return
      let data
      try {
        data = JSON.parse(line)
      } catch {
        return
      }
      try {
        protocol.receive(data)
      } catch {
        failed()
      }
    })
    lines.on('error', failed)
    child.once('error', failed)
    child.once('close', failed)
    child.stdout.once('error', failed)
    child.stdin.once('error', failed)
    signal.addEventListener('abort', abort, { once: true })
    protocol.start()
  })
}
