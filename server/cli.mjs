import { publicEnvelope, publicUpdate } from './records.mjs'
import { agentError, cleanLine, diagnostics, failureKind, startError } from './agent-errors.mjs'
import { spawn } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'

const windows = process.platform === 'win32'
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const modelName = /^[\w][\w.:/\[\]-]{0,127}$/

function usable(file) {
  try {
    accessSync(file, constants.X_OK)
    return statSync(file).isFile()
  } catch {
    return false
  }
}

// Avoid cmd.exe / shell expansion on Windows, including for npm's .cmd shims.
export function resolveCli(agent) {
  if (agent !== 'codex' && agent !== 'claude') return null
  const directories = (process.env.PATH || '').split(delimiter).map((dir) => dir.replace(/^"|"$/g, ''))
  if (windows && process.env.APPDATA) directories.push(join(process.env.APPDATA, 'npm'))
  directories.push(join(homedir(), '.local', 'bin'))
  for (const dir of new Set(directories)) {
    if (!isAbsolute(dir)) continue
    const binary = join(dir, windows ? agent + '.exe' : agent)
    if (usable(binary)) return { file: binary, prefix: [] }
    if (!windows) continue
    const npm = join(dir, 'node_modules')
    const pkg = join(npm, agent === 'codex' ? '@openai/codex' : '@anthropic-ai/claude-code')
    const native = join(pkg, 'bin', agent + '.exe')
    if (usable(native)) return { file: native, prefix: [] }
    const script = join(pkg, agent === 'codex' ? 'bin/codex.js' : 'cli.js')
    if (usable(script)) return { file: process.execPath, prefix: [script] }
  }
  return null
}

export function available() {
  return { codex: !!resolveCli('codex'), claude: !!resolveCli('claude') }
}

// Inherited parent thread identifiers must never decide where a message is sent.
export function childEnv() {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.TANDEM_DATA_HOME
  for (const key of Object.keys(env)) {
    if (
      /^(?:CODEX_(?:THREAD_ID|TURN_ID|SESSION_ID|TOOL_CALL_ID)|CLAUDE_CODE_SESSION_ID|CLAUDECODE|(?:GEMINI_CLI|OPENCODE|KIMI|COPILOT|AGY|DSH|MUSE)_SESSION_ID|TANDEM_(?:OPEN_MESSAGE|WINDOW_CHILD|WEB_CHILD|PORT))$/i.test(
        key,
      )
    )
      delete env[key]
  }
  // A Windows GUI may inherit only Git's cmd directory, or the WSL bash.exe
  // alias. Select Git's own bash when the user hasn't configured one.
  if (windows && !env.CLAUDE_CODE_GIT_BASH_PATH) {
    const candidates = [env.ProgramFiles, env.ProgramW6432, env['ProgramFiles(x86)']]
      .filter(Boolean)
      .map((dir) => join(dir, 'Git', 'bin', 'bash.exe'))
    if (env.LOCALAPPDATA) candidates.push(join(env.LOCALAPPDATA, 'Programs', 'Git', 'bin', 'bash.exe'))
    for (const value of (env.PATH || '').split(delimiter)) {
      const dir = value.replace(/^"|"$/g, '')
      if (isAbsolute(dir) && /[\\/]Git[\\/](?:bin|cmd)$/i.test(dir) && usable(join(dir, 'git.exe')))
        candidates.push(join(dirname(dir), 'bin', 'bash.exe'))
    }
    const git = candidates.find(usable)
    if (git) env.CLAUDE_CODE_GIT_BASH_PATH = git
  }
  return env
}

export function stopTree(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  if (!windows) {
    // Unix agents run in a process group created exclusively for this turn.
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {
      child.kill()
    }
    return
  }
  const kill = spawn(
    join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'),
    ['/PID', String(child.pid), '/T', '/F'],
    { windowsHide: true, shell: false, stdio: 'ignore' },
  )
  kill.once('error', () => child.kill())
  kill.once('close', (code) => {
    if (code && child.exitCode === null && child.signalCode === null) child.kill()
  })
}

function rejectLaunch(error) {
  return { done: Promise.reject(error), stop() {} }
}

export function launch(options) {
  return attempt(options)
}
function attempt(options, legacy = false) {
  const {
    agent,
    cwd,
    sessionId,
    text,
    model,
    effort,
    images = [],
    interactive = false,
    onPermission,
    onCommands,
    onTools,
    onActivity,
    onSession,
    onText,
  } = options
  if (typeof cwd !== 'string' || !isAbsolute(cwd) || typeof text !== 'string' || !text.trim())
    return rejectLaunch(agentError('CWD', { message: '需要有效的项目目录和消息。' }))
  if (sessionId !== null && (typeof sessionId !== 'string' || !uuid.test(sessionId)))
    return rejectLaunch(agentError('MISMATCH', { message: '会话标识无效，未发送消息。' }))
  if (model != null && model !== '' && (typeof model !== 'string' || !modelName.test(model)))
    return rejectLaunch(agentError('MODEL', { message: '模型名称无效，请重新选择。' }))
  if (effort != null && (typeof effort !== 'string' || !/^[a-z][a-z0-9_-]{0,32}$/.test(effort)))
    return rejectLaunch(agentError('EFFORT', { message: '推理强度无效，请重新选择。' }))
  if (!Array.isArray(images))
    return rejectLaunch(agentError('ATTACHMENT', { message: '图片参数无效，未发送消息。' }))
  const cli = resolveCli(agent)
  if (!cli) return rejectLaunch(agentError('MISSING'))
  const args = [...cli.prefix]
  let input = text
  const bridge = agent === 'claude' && interactive && typeof onPermission === 'function'
  if (agent === 'codex') {
    args.push('exec', '--sandbox', 'workspace-write', '--skip-git-repo-check', '--json')
    if (model) args.push('--model', model)
    if (effort) {
      if (legacy) args.push('--config', 'model_reasoning_effort=' + JSON.stringify(effort))
      else args.push('--effort', effort)
    }
    if (sessionId) args.push('resume')
    for (const image of images) {
      // Codex also accepts comma-separated files. Never let one path name
      // expand into several attachments. Only use the workbench's temp paths.
      if (typeof image?.path !== 'string' || !isAbsolute(image.path) || /[,\0]/.test(image.path))
        return rejectLaunch(agentError('ATTACHMENT', { message: '图片临时路径无效，未发送消息。' }))
      args.push('--image', image.path)
    }
    // exec --image takes a variable number of values. End its arguments
    // before the explicit session ID and stdin prompt marker.
    if (images.length) args.push('--')
    if (sessionId) args.push(sessionId)
    args.push('-')
  } else {
    // Keep Claude's configured permissions and session persistence in effect.
    args.push('--print', '--output-format', 'stream-json', '--verbose')
    if (model) args.push('--model', model)
    if (effort) args.push('--effort', effort)
    if (sessionId) args.push('--resume', sessionId)
    if (images.length || bridge) {
      args.push('--input-format', 'stream-json')
      if (bridge)
        args.push(...(legacy ? ['--permission-prompts', 'host'] : ['--permission-prompt-tool', 'stdio']))
      const content = [{ type: 'text', text }]
      for (const image of images) {
        if (
          typeof image?.type !== 'string' ||
          !/^image\/(png|jpeg|webp|gif)$/.test(image.type) ||
          typeof image.data !== 'string' ||
          !image.data
        )
          return rejectLaunch(agentError('ATTACHMENT', { message: '图片数据无效，未发送消息。' }))
        content.push({ type: 'image', source: { type: 'base64', media_type: image.type, data: image.data } })
      }
      // Exactly one SDK user message, regardless of line breaks in the text.
      input =
        JSON.stringify({
          type: 'user',
          message: { role: 'user', content: images.length ? content : text },
          parent_tool_use_id: null,
        }) + '\n'
    }
  }

  let child
  try {
    child = spawn(cli.file, args, {
      cwd,
      env: childEnv(),
      shell: false,
      windowsHide: true,
      detached: !windows,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
  } catch (e) {
    return rejectLaunch(startError(e))
  }

  let failure
  const diagnostic = diagnostics()
  let reportedFailure = false
  let hadOutput = false
  let inputError = false
  let replacement
  let timer
  let stage = sessionId ? 'resume' : 'start'
  let boundId
  let answer = ''
  let complete = false
  function deadline(ms) {
    clearTimeout(timer)
    timer = setTimeout(() => abort(diagnostic.error('TIMEOUT', { stage })), ms)
    timer.unref()
  }
  function abort(error) {
    if (failure) return
    clearTimeout(timer)
    failure = error
    if (
      bridge &&
      boundId &&
      child.stdin.writable &&
      !complete &&
      (error.name === 'AbortError' ||
        ['AGENT_AUTH', 'AGENT_PERMISSION', 'AGENT_TIMEOUT'].includes(error.code))
    ) {
      // Interrupt in the native stream before closing stdin. Enumerating the
      // process tree on Windows can outlast the next several retry intervals.
      // Give Claude time to flush the transcript and exit normally.
      const interrupt = {
        type: 'control_request',
        request_id: 'tandem-stop',
        request: { subtype: 'interrupt' },
      }
      child.stdin.end(JSON.stringify(interrupt) + '\n')
      timer = setTimeout(() => stopTree(child), 1200).unref()
      return
    }
    stopTree(child)
  }
  function bind(id) {
    if (
      typeof id !== 'string' ||
      !uuid.test(id) ||
      (sessionId && sessionId.toLowerCase() !== id.toLowerCase()) ||
      (boundId && boundId.toLowerCase() !== id.toLowerCase())
    ) {
      abort(agentError('MISMATCH'))
      return
    }
    if (!boundId) {
      boundId = id
      stage = 'reply'
      onSession?.(id)
    }
  }
  function consume(event) {
    if (!event || typeof event !== 'object' || failure || !publicEnvelope(event)) return
    if (reportedFailure) return
    if (agent === 'codex') {
      if (event.type === 'thread.started') bind(event.thread_id)
      if (failure) return
      if (event.thread_id && boundId && event.thread_id !== boundId) return
      if (event.type === 'error' || event.type === 'turn.failed') {
        diagnostic.report([event.error, event.message])
        if (event.type === 'turn.failed') reportedFailure = true
        return
      }
      if (!boundId || complete) return
      if (
        boundId &&
        !failure &&
        publicEnvelope(event) &&
        publicEnvelope(event.item) &&
        (!event.thread_id || event.thread_id === boundId) &&
        (event.type === 'item.started' || event.type === 'item.completed')
      ) {
        const item = event.item
        const tool = new Map([
          ['command_execution', '终端命令'],
          ['file_change', '文件编辑'],
          ['mcp_tool_call', '外部工具'],
          ['web_search', '联网检索'],
          ['todo_list', '任务计划'],
          ['collab_tool_call', '子任务'],
        ]).get(item?.type)
        if (tool)
          onActivity?.({
            kind: 'tool',
            text:
              tool +
              (event.type === 'item.started'
                ? ' · 进行中'
                : item.status === 'failed'
                  ? ' · 失败'
                  : ' · 已完成'),
          })
        if (
          event.type === 'item.completed' &&
          item?.type === 'agent_message' &&
          item.phase === 'commentary' &&
          typeof item.text === 'string'
        ) {
          const text = publicUpdate(item.text)
          if (text) onActivity?.({ kind: 'status', text })
        }
      }
      if (
        event.type === 'item.completed' &&
        publicEnvelope(event.item) &&
        (!event.item.thread_id || event.item.thread_id === boundId) &&
        (!event.item.session_id || event.item.session_id === boundId)
      ) {
        const item = event.item
        if (
          item?.type === 'agent_message' &&
          (!item.phase || item.phase === 'final_answer') &&
          typeof item.text === 'string'
        )
          answer = item.text
      }
      if (event.type === 'turn.completed') {
        complete = true
        stage = 'finish'
      }
    } else {
      if (event.type === 'system' && event.subtype === 'init') {
        bind(event.session_id)
        if (boundId && !failure) {
          if (Array.isArray(event.tools)) onTools?.(event.tools)
          if (Array.isArray(event.slash_commands)) onCommands?.(event.slash_commands)
        }
      }
      if (
        event.type === 'system' &&
        event.subtype === 'api_retry' &&
        boundId &&
        !failure &&
        !complete &&
        (!event.session_id || event.session_id === boundId)
      ) {
        // A rejected credential cannot be fixed by retrying the same request
        // with that credential. Claude can schedule ten long backoffs here.
        const kind = failureKind([event.error_status, event.error])
        if (
          (event.error_status === 401 && kind === 'AUTH') ||
          (event.error_status === 403 && kind === 'PERMISSION')
        ) {
          abort(agentError(kind, { stage: 'request' }))
          return
        }
        if (Number.isSafeInteger(event.attempt) && event.attempt > 0 && event.attempt <= 100) {
          const why = kind === 'QUOTA' ? '请求受限' : kind === 'UNAVAILABLE' ? '服务繁忙' : '连接暂时中断'
          onActivity?.({ kind: 'status', text: why + '，Claude Code 正在第 ' + event.attempt + ' 次重试' })
        }
        return
      }
      if (bridge && event.type === 'control_request') {
        const item = event.request
        const matches =
          boundId &&
          !failure &&
          (!event.session_id || event.session_id === boundId) &&
          typeof event.request_id === 'string'
        const supported =
          matches &&
          item?.subtype === 'can_use_tool' &&
          item.input &&
          typeof item.input === 'object' &&
          !['AskUserQuestion', 'ExitPlanMode', 'EnterPlanMode'].includes(item.tool_name)
        const respond = (ok) => {
          if (!child.stdin.writable || failure || complete) return
          const response = ok
            ? { behavior: 'allow', updatedInput: item.input }
            : { behavior: 'deny', message: '本次操作未获授权。需要完整交互时请使用原生终端。' }
          child.stdin.write(
            JSON.stringify({
              type: 'control_response',
              response: { subtype: 'success', request_id: event.request_id, response },
            }) + '\n',
          )
          onActivity?.({ kind: 'status', text: ok ? '已允许本次工具调用' : '未授权本次工具调用' })
        }
        if (!supported) {
          respond(false)
          return
        }
        void Promise.resolve(
          onPermission({
            name: item.tool_name,
            title: item.description || item.display_name,
            input: item.input,
          }),
        ).then(respond, () => respond(false))
        return
      }
      if (
        boundId &&
        !failure &&
        publicEnvelope(event) &&
        publicEnvelope(event.message) &&
        (!event.session_id || event.session_id === boundId) &&
        event.type === 'assistant' &&
        Array.isArray(event.message?.content)
      ) {
        for (const block of event.message.content) {
          if (!publicEnvelope(block) || block.type !== 'tool_use') continue
          const label = new Map([
            ['Read', '读取文件'],
            ['Grep', '搜索文本'],
            ['Glob', '查找文件'],
            ['Edit', '编辑文件'],
            ['Write', '写入文件'],
            ['Bash', '运行终端命令'],
            ['WebSearch', '搜索网页'],
            ['WebFetch', '浏览网页'],
            ['Agent', '执行子任务'],
          ]).get(block.name)
          onActivity?.({ kind: 'tool', text: label || '调用工具' })
        }
      }
      if (event.type !== 'result' || complete) return
      if (bridge && child.stdin.writable) child.stdin.end()
      if (event.is_error || event.subtype !== 'success') {
        diagnostic.report([event.errors, event.error, event.result, event.subtype])
        reportedFailure = true
        return
      }
      if (event.session_id) bind(event.session_id)
      if (failure) return
      answer = typeof event.result === 'string' ? event.result : ''
      complete = true
      stage = 'finish'
    }
  }
  const done = new Promise((resolve, reject) => {
    deadline(90000)
    child.on('error', (error) => {
      failure ??= startError(error, stage)
    })
    diagnostic.watch(child.stderr)
    child.stdin.on('error', () => {
      // Some CLI versions close stdin before writing a structured error.
      inputError = true
    })
    child.stdout.on('error', () => abort(diagnostic.error('INCOMPLETE', { stage })))
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    lines.on('error', () => abort(diagnostic.error('INCOMPLETE', { stage })))
    lines.on('line', (raw) => {
      if (failure) return
      const line = cleanLine(raw)
      if (!line) return
      hadOutput = true
      if (!line.startsWith('{')) {
        if (/^(?:error|fatal|failed)\b/i.test(line)) diagnostic.append(line + '\n')
        return
      }
      let event
      try {
        event = JSON.parse(line)
      } catch {
        return
      }
      try {
        consume(event)
        if (!failure) deadline(complete || reportedFailure ? 15000 : 15 * 60000)
      } catch {
        abort(new Error('无法关联本次回复，请刷新会话。'))
      }
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      if (failure) return reject(failure)
      // Retry only a known parser rejection, before any protocol output or
      // session binding. Never replay a prompt after an ambiguous failure.
      if (
        !legacy &&
        !hadOutput &&
        !boundId &&
        !reportedFailure &&
        diagnostic.kind === 'VERSION' &&
        ((agent === 'codex' &&
          effort &&
          code === 2 &&
          /^error: (?:unexpected argument|unknown option) ['"]--effort['"]/i.test(diagnostic.tail)) ||
          (bridge &&
            (code === 1 || code === 2) &&
            /^error: (?:unknown option|unexpected argument) ['"]--permission-prompt-tool['"]/i.test(
              diagnostic.tail,
            )))
      ) {
        replacement = attempt(options, true)
        replacement.done.then(resolve, reject)
        return
      }
      if (reportedFailure || !complete || code !== 0) {
        const kind = reportedFailure
          ? 'FAILED'
          : boundId
            ? 'INCOMPLETE'
            : inputError
              ? 'INPUT'
              : code === 0
                ? 'PROTOCOL'
                : 'EXIT'
        return reject(diagnostic.error(kind, { stage, exit: code }))
      }
      if (!boundId || !answer.trim()) return reject(agentError('EMPTY', { stage }))
      try {
        onText?.(answer)
        resolve()
      } catch {
        reject(new Error('无法显示回复，请刷新会话。'))
      }
    })
    if (bridge) child.stdin.write(input, 'utf8')
    else child.stdin.end(input, 'utf8')
  })
  return {
    done,
    stop() {
      if (replacement) return replacement.stop()
      const error = new Error('已停止本轮回复。')
      error.name = 'AbortError'
      abort(error)
    },
  }
}
