// Only these categories, a stage and an integer exit status can leave the
// adapter. Never log, persist or pass through stderr, RPC messages or stdout.
const descriptions = {
  NO_SESSION: '原生工具找不到这条会话。续聊会保留原记录。',
  RESUME: '原生工具未能恢复这条会话。可先同步记录，或在新会话中继续。',
  BUSY: '会话正在使用中，请等另一窗口完成本轮操作。',
  MISMATCH: 'Agent 返回了不同的会话，已停止本次请求。',
  AUTH: '当前登录或凭据不可用，请重新登录或检查服务商配置。',
  PERMISSION: '当前账号或项目没有所需权限，请检查访问设置。',
  TERMINAL: '此操作需要人工确认，请在原生终端中继续。',
  QUOTA: '额度不足或请求过于频繁，请查看额度或稍后再试。',
  NETWORK: '无法连接模型服务，请检查网络、代理和服务地址。',
  TIMEOUT: '等待 Agent 响应超时。请先同步记录，确认是否已经回复。',
  UNAVAILABLE: '模型服务暂时不可用，请稍后再试。',
  MODEL: '当前模型不可用，请切换模型或恢复默认模型。',
  EFFORT: '当前模型不接受此推理强度，请恢复默认强度或切换模型。',
  CONTEXT: '上下文超过模型限制，请压缩上下文或新建会话。',
  LIMIT: '模型已到达本轮输出上限，未收到完整答复。',
  ATTACHMENT: '模型不接受本轮的附件格式或数据量，请调整附件或切换模型。',
  CWD: '项目目录不存在或无法访问，请重新选择项目。',
  MISSING: '未找到该 Agent 的 CLI，请先安装或检查安装位置。',
  GIT_BASH: 'Claude Code 未找到 Git Bash，请检查 Git for Windows 的安装位置。',
  CONFIG: '原生工具的本机配置无法加载，请在终端检查配置。',
  SANDBOX: '原生工具无法启动项目沙箱，请在原生终端完成沙箱设置。',
  VERSION: '本机 CLI 不支持此调用方式，请更新 CLI 或使用原生终端。',
  PROTOCOL: '无法识别 Agent 返回的数据，请检查接口协议或 CLI 版本。',
  INPUT: 'Agent 在读取请求时断开，请检查原生工具。',
  INCOMPLETE: '连接在回复完成前断开，未收到完整答复。请先同步记录。',
  EMPTY: '本轮已结束，但未收到完整的公开答复。',
  EXIT: '原生进程意外退出，请先同步记录。',
  FAILED: 'Agent 未能完成本轮请求，请在原生终端查看详情。',
  STOPPED: '已停止本次回复。',
}
const stages = {
  start: '启动',
  resume: '恢复会话',
  setup: '创建会话',
  model: '设置模型',
  request: '发送请求',
  reply: '接收回复',
  finish: '完成回复',
}

const classified = new WeakSet()
export function agentError(kind, options = {}) {
  if (!Object.hasOwn(descriptions, kind)) kind = 'FAILED'
  const { stage, exit, message } = options
  const status = []
  if (Object.hasOwn(stages, stage)) status.push(stages[stage])
  if (Number.isInteger(exit) && exit !== 0) status.push('退出码 ' + exit)
  const detail = status.length ? '（' + status.join(' · ') + '）' : ''
  const error = new Error((message || descriptions[kind]) + detail)
  error.code = 'AGENT_' + kind
  if (Object.hasOwn(stages, stage)) error.stage = stage
  classified.add(error)
  return error
}

export function isAgentError(error) {
  return (
    classified.has(error) &&
    typeof error?.code === 'string' &&
    error.code.startsWith('AGENT_') &&
    Object.hasOwn(descriptions, error.code.slice(6))
  )
}

export function cleanLine(text) {
  return text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').trim()
}

// Read error fields only. A user message, tool payload, model answer or
// arbitrary nested JSON must not influence the recovery path.
function reason(value, depth = 0, budget = { left: 64 }) {
  if (depth > 6 || value == null || budget.left-- <= 0) return ''
  if (typeof value === 'string') return value.slice(0, 4096)
  if (typeof value === 'number') return String(value)
  if (typeof value !== 'object') return ''
  const fields = Array.isArray(value)
    ? value.slice(0, 4)
    : [
        value.code,
        value.type,
        value.status,
        value.message,
        value.error,
        value.errors,
        value.reason,
        value.data?.message,
        value.data?.error,
        typeof value.data?.details === 'string' ? value.data.details : null,
      ]
  let result = ''
  for (const field of fields) {
    if (field == null) continue
    result += ' ' + reason(field, depth + 1, budget)
    if (result.length >= 8192) break
  }
  return result.slice(0, 8192)
}

export function failureKind(value) {
  const s = cleanLine(reason(value)).replace(/_/g, ' ')
  if (!s) return ''
  if (/\b(?:sessionNotFound|threadNotFound|conversationNotFound|trajectoryNotFound)\b/i.test(s))
    return 'NO_SESSION'
  if (/\b(?:session|thread|conversation) (?:is )?not resumable\b|\binvalid session identifier\b/i.test(s))
    return 'NO_SESSION'
  if (/\b(?:usageLimitExceeded|rateLimitExceeded|insufficientQuota)\b/i.test(s)) return 'QUOTA'
  if (
    /\b(?:missing credential|invalid credential|authentication required|auth required|invalid api key|authenticationError)\b/i.test(
      s,
    )
  )
    return 'AUTH'
  if (/\b(?:contextWindowExceeded|contextLengthExceeded)\b/i.test(s)) return 'CONTEXT'
  if (/\b(?:modelNotFound|invalidModel|unsupportedModel)\b/i.test(s)) return 'MODEL'
  if (/\b(?:sessionLocked|sessionBusy|threadBusy)\b/i.test(s)) return 'BUSY'
  if (
    /no (?:saved )?(?:rollout|conversation|thread|session) (?:with|found|exists)|(?:rollout|conversation|thread|trajectory|session)[^\r\n]{0,130}(?:not found|does not exist|no such file|cannot be found|has been deleted)|(?:cannot|could not|failed to|unable to) (?:find|locate) (?:the |a )?(?:rollout|conversation|thread|session)|(?:unknown|missing) (?:conversation|thread|session) (?:id|identifier)|会话不存在|找不到(?:指定)?会话/i.test(
      s,
    )
  )
    return 'NO_SESSION'
  if (
    /already in use|(?:session|thread|database|conversation)[^\n]{0,70}(?:busy|already (?:active|running)|locked)|already running|active turn in progress|another process is using|会话正[忙在]/i.test(
      s,
    )
  )
    return 'BUSY'
  if (
    /(?:requires|cannot find|not find|missing|could not locate)[^\n]{0,70}git[ -]?bash|CLAUDE CODE GIT BASH PATH|git[ -]?bash[^\n]{0,60}(?:not found|is required)/i.test(
      s,
    )
  )
    return 'GIT_BASH'
  if (
    /unexpected argument|unrecognized (?:option|argument)|unknown (?:option|flag|argument)|no such option|invalid command line|flag provided but not defined|unknown subcommand|unsupported protocol version/i.test(
      s,
    )
  )
    return 'VERSION'
  if (
    /context (?:length|window|limit)|too many (?:input )?tokens|prompt (?:is )?too long|input (?:is )?too long|contextlength|上下文.{0,8}超/i.test(
      s,
    )
  )
    return 'CONTEXT'
  if (/max (?:output )?tokens|max turns|output limit|error max budget usd/i.test(s)) return 'LIMIT'
  if (
    /\b413\b|request (?:entity|body) too large|payload too large|image (?:is )?(?:too large|invalid|unsupported)|(?:invalid|unsupported) (?:image|file|media type)|does not support image/i.test(
      s,
    )
  )
    return 'ATTACHMENT'
  if (
    /\b(?:401|unauthenticated|unauthorized|invalid grant)\b|authentication (?:required|failed|error)|not (?:logged|signed) in|(?:login|log in|sign in) (?:required|again|to continue)|please (?:log ?in|sign ?in|run [\/'"]?login)|(?:incorrect|missing|invalid|expired|no) (?:[a-z]+ )?(?:api[ -]?key|credentials?|access token|auth token)|api[ -]?key[^\n]{0,50}(?:not (?:set|found|configured)|invalid|is required)|token (?:has )?expired|未登录|登录已失效|认证失败/i.test(
      s,
    )
  )
    return 'AUTH'
  if (
    /\b429\b|rate.?limit|quota|usage limit|resource exhausted|insufficient (?:balance|credits)|credit balance|billing hard limit|余额不足|额度不足|请求过于频繁/i.test(
      s,
    )
  )
    return 'QUOTA'
  if (
    /(?:reasoning )?effort[^\n]{0,100}(?:not (?:available|supported|valid|allowed)|invalid|unsupported|must be)|(?:invalid|unsupported|unknown)[^\n]{0,70}effort|does not support[^\n]{0,45}reasoning/i.test(
      s,
    )
  )
    return 'EFFORT'
  if (
    /(?:unknown|unsupported|unavailable|invalid|no such|unrecognized|cannot find|could not find) model|model[^\n]{0,100}(?:does not exist|not (?:available|found|supported|enabled|allowed)|unsupported|unavailable|invalid|not recognized|don't have access)|(?:access to|permission to use) (?:the |this )?model|模型不存在|模型不可用/i.test(
      s,
    )
  )
    return 'MODEL'
  if (
    /(?:working directory|project directory|cwd)[^\n]{0,100}(?:does not exist|no such|not found|invalid|not a directory)|(?:not a directory|cannot chdir|failed to change directory)|\bENOTDIR\b/i.test(
      s,
    )
  )
    return 'CWD'
  if (
    /(?:sandbox[^\n]{0,60}(?:failed|not (?:available|initialized)|unavailable|setup required)|(?:unable|failed) to (?:start|initialize|create|set up)[^\n]{0,40}sandbox)/i.test(
      s,
    )
  )
    return 'SANDBOX'
  if (
    /permission (?:request|prompt) required|requires? (?:an? )?(?:approval|confirmation|user input|interactive|terminal)|awaiting (?:approval|input)|only (?:available|supported) in interactive mode|trust (?:this|the) (?:folder|project|workspace)|not (?:a )?trusted directory/i.test(
      s,
    )
  )
    return 'TERMINAL'
  if (
    /permission denied|access (?:is )?denied|forbidden|not authorized|\b403\b|insufficient permissions?|\b(?:EACCES|EPERM)\b|拒绝访问|没有权限/i.test(
      s,
    )
  )
    return 'PERMISSION'
  if (
    /error (?:loading|parsing) config|failed to (?:load|parse|read) (?:the )?(?:config|settings)|invalid (?:config|settings)|toml parse error|not configured|missing environment variable/i.test(
      s,
    )
  )
    return 'CONFIG'
  if (
    /cannot find module|ERR MODULE NOT FOUND|missing optional dependency|cannot find package|executable file not found|\bENOENT\b/i.test(
      s,
    )
  )
    return 'MISSING'
  if (/timed? ?out|deadline exceeded|ETIMEDOUT|请求超时/i.test(s)) return 'TIMEOUT'
  if (/\b(?:50[0234]|529)\b|overloaded|service unavailable|internal server error|服务繁忙/i.test(s))
    return 'UNAVAILABLE'
  if (
    /network|ECONN|socket hang up|fetch failed|connection (?:error|failed|refused|reset|closed)|cannot connect|unable to connect|ENOTFOUND|no such host|tls handshake|certificate verify failed|error sending request|stream disconnected|网络错误|连接失败/i.test(
      s,
    )
  )
    return 'NETWORK'
  return ''
}

// Handle split multibyte / ANSI diagnostic lines and retain only a small tail
// plus a category for the lifetime of a single process.
export function diagnostics() {
  let tail = '',
    detected = '',
    structured = ''
  function append(chunk) {
    if (typeof chunk !== 'string') return
    const first = chunk.length > 4096 && failureKind(tail.slice(-256) + chunk.slice(0, 3840))
    tail = (tail + chunk).slice(-8192)
    detected = first || failureKind(tail.slice(-4096)) || detected
  }
  return {
    append,
    watch(stream) {
      if (!stream) return
      stream.setEncoding('utf8')
      stream.on('data', append)
      stream.on('error', () => {})
    },
    report(detail) {
      structured = failureKind(detail) || structured
    },
    get kind() {
      return structured || detected
    },
    get tail() {
      return cleanLine(tail)
    },
    error(fallback, options = {}) {
      const kind = structured || detected
      return agentError(kind || fallback, kind ? { ...options, message: undefined } : options)
    },
  }
}

export function startError(e, stage = 'start') {
  const kind = {
    ENOENT: 'MISSING',
    ENOTDIR: 'CWD',
    EACCES: 'PERMISSION',
    EPERM: 'PERMISSION',
    E2BIG: 'ATTACHMENT',
    EBUSY: 'BUSY',
  }[e?.code]
  return agentError(kind || 'EXIT', { stage })
}

export function rpcError(row, stage, fallback = 'FAILED') {
  const kind = failureKind(row) || { '-32000': 'AUTH', '-32601': 'VERSION' }[row?.code]
  if (kind === 'NO_SESSION' && /not resumable/i.test(row?.message))
    return agentError(kind, { stage, message: '原生工具不支持直接恢复这条会话。续聊会保留原记录。' })
  return agentError(kind || (stage === 'resume' && row?.code === -32603 ? 'RESUME' : fallback), { stage })
}

export function stopReasonError(stopReason) {
  const kind = {
    max_tokens: 'LIMIT',
    max_turn_requests: 'LIMIT',
    cancelled: 'STOPPED',
    refused: 'PERMISSION',
  }[stopReason]
  return agentError(kind || 'INCOMPLETE', { stage: 'reply' })
}
