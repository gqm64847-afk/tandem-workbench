import { fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, isAbsolute } from 'node:path'
import { childEnv, resolveCli, stopTree } from './cli.mjs'
import { resolveAcp, acpAgents } from './acp.mjs'
import { extraCommand } from './extra.mjs'
import { binary as museBinary } from './muse.mjs'
import { check, RequestError } from './request.mjs'

const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i
function dshProfile() {
  for (const profile of ['dsh-tui', 'tui']) {
    const root = process.env.DSH_HOME || join(homedir(), '.dsh')
    try {
      if (statSync(join(root, 'profiles', profile)).isDirectory()) return profile
    } catch {}
  }
  throw new RequestError('未检测到 DeepSeek 终端配置，仍可使用 ACP 聊天。')
}

// No path, shell command, extra flags, session ID or environment can come from
// the renderer. Only resume the identity returned by the trusted chat registry.
export function consoleCommand({ agent, sessionId, externalId }, options = {}) {
  const acp = Object.hasOwn(acpAgents, agent)
  const id = acp ? externalId : sessionId
  if (sessionId) {
    check(
      typeof id === 'string' &&
        (acp
          ? /^[\w][\w:.-]{0,199}$/.test(id) && !/^(last|latest|\d+)$/i.test(id)
          : uuid.test(id) || (agent === 'dsh' && /^session-[\w-]{1,150}$/.test(id))),
      '无法确认原生会话标识。',
      409,
    )
  } else check(!id, '会话标识不匹配。', 409)
  let command,
    args = []
  if (agent === 'codex' || agent === 'claude') {
    command = (options.resolveCli || resolveCli)(agent)
    if (id) args = [agent === 'codex' ? 'resume' : '--resume', id]
  } else if (agent === 'agy' || agent === 'dsh') {
    command = (options.extraCommand || extraCommand)(agent)
    if (agent === 'dsh') args.push((options.dshProfile || dshProfile)())
    if (id) args.push(agent === 'agy' ? '--conversation' : '--resume', id)
  } else if (agent === 'muse') {
    command = { file: (options.museBinary || museBinary)(), prefix: [] }
    if (id) args = ['resume', id]
  } else if (acp) {
    const cli = (options.resolveAcp || resolveAcp)(agent)
    // The ACP entrypoint may be a JS shim; never run it as a shell command.
    if (cli)
      command = { file: cli.file, prefix: cli.args.length && isAbsolute(cli.args[0]) ? [cli.args[0]] : [] }
    if (id)
      args = [
        { gemini: '--resume', opencode: '--session', kimi: '--session', copilot: '--session-id' }[agent],
        id,
      ]
  } else throw new RequestError('当前服务商没有本机交互终端。')
  check(command?.file && isAbsolute(command.file), '未找到该 Agent 的原生命令行。')
  return { file: command.file, args: [...command.prefix, ...args] }
}

const size = ({ cols, rows }) => {
  check(
    Number.isInteger(cols) && cols >= 15 && cols <= 600 && Number.isInteger(rows) && rows >= 4 && rows <= 300,
    '无效的终端尺寸。',
  )
  return { cols, rows }
}
const limit = 2 * 1024 * 1024
const keys = (object, allowed) =>
  check(
    Object.keys(object).every((k) => allowed.includes(k)),
    '未知的终端参数。',
  )
export function createConsoles({ context, command = consoleCommand }) {
  const sessions = new Map()
  let disposed = false
  const owns = (chatId) =>
    !!chatId && [...sessions.values()].some((s) => s.meta.chatId === chatId && s.exit == null)
  function close(s) {
    if (s.closing) return
    s.closing = true
    if (s.child.connected) s.child.send({ action: 'close' }, () => {})
    const timer = setTimeout(() => stopTree(s.child), 2000)
    timer.unref()
    s.child.once('close', () => clearTimeout(timer))
  }
  async function start(input) {
    keys(input, ['action', 'agent', 'projectId', 'chatId', 'cols', 'rows'])
    const { cols, rows } = size(input)
    const identity = context(input, true)
    const { agent, cwd, sessionId } = identity
    const { chatId, projectId } = input
    const other = [...sessions.values()].find(
      (s) =>
        s.meta.agent === agent &&
        s.meta.projectId === projectId &&
        s.meta.chatId === chatId &&
        s.exit == null,
    )
    if (other) {
      check(!other.closing, '原生终端正在退出，请稍后再试。', 409)
      return other.ready
    }
    check(!disposed, '工作台正在关闭。')
    check(sessions.size < 24, '请先关闭已结束的终端。', 409)
    const { file, args } = command(identity)
    const child = fork(new URL('./pty-host.mjs', import.meta.url), [], {
      silent: true,
      windowsHide: true,
      execArgv: [],
      env: process.versions.electron ? { ...childEnv(), ELECTRON_RUN_AS_NODE: '1' } : childEnv(),
      detached: process.platform !== 'win32',
    })
    child.stderr.resume()
    child.stdout.resume()
    let accept, reject
    const ready = new Promise((a, b) => {
      accept = a
      reject = b
    })
    const id = randomUUID()
    let release
    const stopped = new Promise((resolve) => {
      release = resolve
    })
    const meta = {
      id,
      agent,
      projectId,
      chatId,
      resumed: !!sessionId,
      ...(agent === 'agy' && !sessionId && uuid.test(identity.importId)
        ? { importId: identity.importId }
        : {}),
    }
    const s = {
      meta,
      child,
      ready,
      stopped,
      exit: null,
      buffer: [],
      length: 0,
      cursor: 0,
      waiters: new Set(),
      closing: false,
      started: false,
    }
    sessions.set(id, s)
    function wake() {
      for (const fn of [...s.waiters]) fn()
    }
    const deadline = setTimeout(() => {
      if (!s.started) {
        close(s)
        fail()
      }
    }, 11000)
    function fail(code = -1) {
      clearTimeout(deadline)
      if (s.exit !== null) return
      s.exit = Number.isInteger(code) ? code : -1
      release()
      if (!s.started) {
        reject(new RequestError('无法打开原生终端，请检查 CLI 安装、项目路径和终端组件。', 503))
        sessions.delete(id)
      }
      if (s.closing) sessions.delete(id)
      wake()
    }
    child.once('error', () => fail())
    child.once('close', () => fail())
    child.on('message', (m) => {
      if (s.exit !== null) return
      if (m.event === 'ready') {
        s.started = true
        clearTimeout(deadline)
        accept(meta)
      } else if (m.event === 'exit') fail(m.code)
      else if (m.event === 'data' && typeof m.data === 'string' && m.data) {
        s.buffer.push({ cursor: ++s.cursor, data: m.data })
        s.length += m.data.length
        while (s.length > limit && s.buffer.length > 1) s.length -= s.buffer.shift().data.length
        wake()
      }
    })
    child.send({ action: 'start', file, args, cwd, cols, rows }, (err) => {
      if (err) fail()
    })
    return ready
  }
  async function run(input, signal) {
    const { action, id } = input
    if (action === 'open') return start(input)
    if (action === 'list')
      return {
        items: [...sessions.values()]
          .filter((s) => s.started && !s.closing)
          .map((s) => ({ ...s.meta, exit: s.exit })),
      }
    const s = sessions.get(id)
    check(s && s.started, '终端已关闭。', 404)
    if (action === 'close') {
      if (s.exit === null) {
        close(s)
        await s.stopped
      } else sessions.delete(id)
      return { ok: true }
    }
    if (action === 'read') {
      keys(input, ['id', 'action', 'cursor'])
      const { cursor } = input
      check(Number.isSafeInteger(cursor) && cursor >= 0 && cursor <= s.cursor, '终端读写位置无效。')
      if (cursor === s.cursor && s.exit === null && !signal?.aborted)
        await new Promise((resolve) => {
          const done = () => {
            s.waiters.delete(done)
            clearTimeout(timer)
            signal?.removeEventListener('abort', done)
            resolve()
          }
          const timer = setTimeout(done, 12000)
          s.waiters.add(done)
          signal?.addEventListener('abort', done, { once: true })
        })
      const first = s.buffer[0]?.cursor ?? 1
      const parts = []
      let length = 0,
        next = cursor
      for (let index = Math.max(0, cursor - first + 1); index < s.buffer.length; index++) {
        const part = s.buffer[index]
        parts.push(part.data)
        next = part.cursor
        length += part.data.length
        if (length >= 131072) break
      }
      return {
        data: parts.join(''),
        cursor: next,
        reset: cursor < first - 1,
        exit: next === s.cursor ? s.exit : null,
      }
    }
    check(s.child.connected && s.exit === null && !s.closing, '终端已停止。', 409)
    let packet
    if (action === 'resize') {
      keys(input, ['id', 'action', 'cols', 'rows'])
      packet = { action, ...size(input) }
    } else {
      keys(input, ['id', 'action', 'data'])
      check(
        action === 'write' && typeof input.data === 'string' && input.data.length <= 65536,
        '无效的终端输入。',
      )
      packet = { action, data: input.data }
    }
    await new Promise((resolve, reject) =>
      s.child.send(packet, (err) => (err ? reject(new RequestError('终端连接中断。', 409)) : resolve())),
    )
    return { ok: true }
  }
  return {
    run,
    owns,
    busy: () => [...sessions.values()].some((s) => s.exit === null),
    shutdown() {
      disposed = true
      for (const s of sessions.values()) if (s.exit === null) close(s)
    },
  }
}
