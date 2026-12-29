import { constants } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import { basename, dirname, join, posix, resolve, win32 } from 'node:path'
import { crc32 } from 'node:zlib'

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const HEAD = 512 * 1024
const INDEX_LIMIT = 8 * 1024 * 1024
// Image uploads can be split across a number of base64 parts in one message.
const MAX_LINE = 32 * 1024 * 1024
const MAX_INLINE = 16 * 1024 * 1024
const CACHE_CHARS = 8 * 1024 * 1024
const HIDDEN = Symbol('subagent')
const wrapper =
  /<(environment_context|system-reminder|turn_aborted|skill|subagent_notification|agent_notification|task-notification|local-command-caveat|local-command-stdout|local-command-stderr|command-name|command-message|command-args|teammate-message|collaboration_mode|permissions|instructions|ide_opened_file|ide_selection|user_instructions|image|image_url|tool_result|thinking|reasoning)\b/i
const injected =
  /^(?:#\s*AGENTS\.md instructions\b|Message Type:\s*(?:MESSAGE|FINAL_ANSWER|NEW_TASK)\b|This session is being continued from a previous conversation|\[Request interrupted by user|\[(?:Image|Attached image)(?: #?\d+)?\]|<\|(?:im_start|im_end)\|>)/i

function visible(value) {
  if (typeof value !== 'string') return ''
  let text = value.trim()
  // An IDE may prepend an environment block to an actual user prompt.
  // Ignore incomplete wrappers too, rather than exposing their contents.
  const parts = []
  let match
  while ((match = wrapper.exec(text))) {
    const closing = '</' + match[1] + '>'
    const end = text.indexOf(closing, match.index)
    if (match.index) parts.push(text.slice(0, match.index))
    text = end < 0 ? '' : text.slice(end + closing.length)
  }
  if (parts.length) text = parts.join('') + text
  text = text.trim().replace(/^(?:<\/image>|\[(?:Image|Attached image)(?: #?\d+)?\])\s*/i, '')
  if (/^# Context from my IDE setup:/i.test(text)) {
    text = text.split(/^## My request for Codex:/im)[1]?.trim() || ''
  }
  if (!text || injected.test(text)) return ''
  return text
    .replace(/data:[^\s,]{0,256};base64,[A-Za-z0-9+/_=-]+/gi, '')
    .replace(/[A-Za-z0-9+/_-]{160,}={0,2}/g, '')
    .trim()
}

function titleOf(value) {
  const first = visible(value).split(/\r?\n/, 1)[0].trim()
  return Array.from(first.slice(0, 160)).slice(0, 80).join('')
}

function claudeEnvelope(row, sessionId) {
  return (
    !row.isSidechain &&
    !row.isApiErrorMessage &&
    !row.isApiError &&
    !row.isMeta &&
    !row.isCompactSummary &&
    (!row.sessionId || row.sessionId === sessionId)
  )
}

function claudeRow(row, sessionId) {
  return !row.toolUseResult && claudeEnvelope(row, sessionId)
}

// A change card is only a historical label. Never open a reported path or
// expose absolute home directories, non-file strings or credential paths.
function displayPath(value, cwd) {
  if (typeof value !== 'string' || !value || value.length > 768 || /[\x00-\x1f\x7f]/.test(value)) return
  const slash = (s) => s.replace(/^\\\\\?\\(?=[a-z]:[\\/])/i, '').replaceAll('\\', '/')
  let path = slash(value)
  if (path.includes('//') || path.split('/').includes('..') || path.endsWith('/')) return
  const platform = /^[a-z]:\//i.test(path) ? win32 : posix
  if (platform.isAbsolute(path)) {
    const root = slash(cwd)
    if (!platform.isAbsolute(root)) return
    path = slash(platform.relative(root, path))
  }
  path = path.replace(/^\.\//, '')
  if (!/^[\p{L}\p{M}\p{N} ._@+()\[\]{}/-]+$/u.test(path)) return
  const parts = path.split('/')
  const device = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])(?:\.|$)/i
  const secret =
    /(?:^|[_. -])(?:api[_.-]?keys?|tokens?|keychains?|credentials?|cookies?|passwords?|secrets?|keystore|private[_.-]?keys?|wallets?)(?:[_. -]|$)/i
  if (
    parts.some(
      (p) => !p || p !== p.trim() || p.endsWith('.') || p.length > 180 || device.test(p) || secret.test(p),
    )
  )
    return
  if (
    /(^|\/)(?:\.env(?:\.|$)|\.(?:git|ssh|aws|claude|codex|gnupg|npmrc|netrc)(?:\/|$)|id_(?:rsa|ecdsa|ed25519)(?:\.|$))|\.(?:key|pem|pfx|p12)$/i.test(
      path,
    )
  )
    return
  return path
}

// Validate hunk lengths, including unchanged context, before publishing
// counts. File headers and '\ No newline' markers are not edits.
function hunkCounts(lines, oldLines, newLines) {
  if (!Array.isArray(lines) || !Number.isSafeInteger(oldLines) || !Number.isSafeInteger(newLines)) return
  let added = 0,
    removed = 0,
    context = 0
  for (const line of lines) {
    if (typeof line !== 'string') return
    if (line.startsWith('+')) added++
    else if (line.startsWith('-')) removed++
    else if (line.startsWith(' ')) context++
    else if (line !== '\\ No newline at end of file') return
  }
  if (removed + context === oldLines && added + context === newLines) return { added, removed }
}

function patchCounts(hunks) {
  if (!Array.isArray(hunks) || !hunks.length) return
  let added = 0,
    removed = 0
  for (const hunk of hunks) {
    const count = hunk && hunkCounts(hunk.lines, hunk.oldLines, hunk.newLines)
    if (!count) return
    added += count.added
    removed += count.removed
  }
  return { added, removed }
}

function codexCounts(change) {
  if (!change || change.move_path) return
  if (change.type === 'add' || change.type === 'delete') {
    const content = change.content
    if (typeof content !== 'string' || !content || content.includes('\0')) return
    let count = content.endsWith('\n') ? 0 : 1
    for (let i = content.indexOf('\n'); i >= 0; i = content.indexOf('\n', i + 1)) count++
    return change.type === 'add' ? { added: count, removed: 0 } : { added: 0, removed: count }
  }
  const diff = change.unified_diff
  if (change.type !== 'update' || typeof diff !== 'string' || diff.length > 2 * 1024 * 1024) return
  const hunks = []
  for (const line of diff.replace(/\r?\n$/, '').split(/\r?\n/)) {
    const header = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line)
    if (header) hunks.push({ oldLines: Number(header[1] ?? 1), newLines: Number(header[2] ?? 1), lines: [] })
    else if (hunks.length) hunks.at(-1).lines.push(line)
    else if (!/^(?:--- |\+\+\+ |diff --git |index )/.test(line)) return
  }
  return patchCounts(hunks)
}

const activityId = (id) => (typeof id === 'string' && /^[a-z0-9_-]{1,160}$/i.test(id) ? id : '')
const progressState = () => ({ steps: [], calls: new Map(), live: false, byte: null, time: '' })
const turnState = (id = '') => ({
  id,
  target: -1,
  changes: new Map(),
  seen: new Set(),
  edits: new Set(),
  progress: progressState(),
})
const toolLabels = new Map([
  ['Bash', '运行命令'],
  ['PowerShell', '运行命令'],
  ['exec_command', '运行命令'],
  ['shell', '运行命令'],
  ['shell_command', '运行命令'],
  ['write_stdin', '查看命令进度'],
  ['Read', '读取文件'],
  ['read_file', '读取文件'],
  ['Glob', '查找文件'],
  ['Grep', '搜索内容'],
  ['Edit', '编辑文件'],
  ['MultiEdit', '编辑文件'],
  ['Write', '写入文件'],
  ['apply_patch', '修改文件'],
  ['WebSearch', '搜索网页'],
  ['web_search', '搜索网页'],
  ['WebFetch', '读取网页'],
  ['TodoWrite', '更新任务'],
  ['update_plan', '更新计划'],
  ['view_image', '查看图片'],
  ['Agent', '调用子 Agent'],
  ['Task', '调用子 Agent'],
  ['spawn_agent', '调用子 Agent'],
])
const eventTools = new Map([
  ['exec_command', '运行命令'],
  ['patch_apply', '修改文件'],
  ['mcp_tool_call', '调用外部工具'],
  ['web_search', '搜索网页'],
])
const itemTools = new Map([
  ['CommandExecution', '运行命令'],
  ['FileChange', '修改文件'],
  ['McpToolCall', '调用外部工具'],
  ['WebSearch', '搜索网页'],
])

export function publicEnvelope(value) {
  return (
    value &&
    !value.private &&
    !value.is_private &&
    !value.isPrivate &&
    !value.hidden &&
    !value.isHidden &&
    !value.isInternal &&
    !value.is_internal &&
    value.channel !== 'analysis' &&
    value.phase !== 'analysis' &&
    (value.visibility == null || value.visibility === 'public')
  )
}

function codexEnvelope(row, sessionId) {
  const p = row.payload
  return (
    publicEnvelope(row) &&
    publicEnvelope(p) &&
    (!row.session_id || row.session_id === sessionId) &&
    (!row.thread_id || row.thread_id === sessionId) &&
    (!p.thread_id || p.thread_id === sessionId) &&
    (!p.session_id || p.session_id === sessionId)
  )
}

const credentialHint =
  /(?:[a-z]{2,12}:\/\/[^/\s]+:[^/\s]+@|-----BEGIN |(?:bearer|basic)\s+\S+|api[_ -]?key|access[_ -]?token|authorization|password|private[_ -]?key|secret[_ -]?key|(?:token|secret|cookie|密码|密钥|口令)\s*[:=：]|(?:sk-|gh[pousr]_|github_pat_|AKIA|xox[baprs]-)[\w-]{8,}|[a-z0-9_+-]{48,})/i

export function publicUpdate(value) {
  if (typeof value !== 'string' || value.length > CACHE_CHARS) return ''
  const text = visible(value)
  return text && !credentialHint.test(text) ? text : ''
}
function publicStep(progress, kind, value) {
  const text = publicUpdate(value)
  if (!text || progress.steps.some((step) => step.text === text)) return
  progress.live = true
  progress.steps.push({ kind, text })
}

// Tool labels are fixed strings. Only the envelope ID and explicit status
// participate in matching. Never derive a label or result from a tool payload.
function toolStep(progress, id, label, status = '进行中') {
  const key = activityId(id)
  if (!key) return
  const previous = progress.calls.get(key)
  if (previous) {
    if (status === '进行中' || !['进行中', '已结束'].includes(previous.status)) return
    previous.status = status
    progress.steps[previous.index] = { kind: 'tool', text: previous.label + ' · ' + status }
  } else if (label) {
    if (status === '进行中') progress.live = true
    progress.calls.set(key, { index: progress.steps.length, label, status })
    progress.steps.push({ kind: 'tool', text: label + ' · ' + status })
  }
}

function toolStatus(event) {
  if (['cancelled', 'canceled', 'declined'].includes(event.status)) return '已取消'
  if (
    event.status === 'failed' ||
    event.success === false ||
    (Number.isInteger(event.exit_code) && event.exit_code !== 0)
  )
    return '失败'
  if (event.status === 'completed' || event.success === true || event.exit_code === 0) return '已完成'
  return '已结束'
}

function codexStep(progress, type, p) {
  if (type === 'response_item') {
    // Only Codex's designated public summary array is eligible. In particular
    // never inspect reasoning.content, event_msg reasoning, or Claude thinking.
    if (p.type === 'reasoning' && (p.role == null || p.role === 'assistant') && Array.isArray(p.summary)) {
      for (const part of p.summary) {
        if (part?.type === 'summary_text' && publicEnvelope(part)) publicStep(progress, 'summary', part.text)
      }
    } else if (
      p.type === 'message' &&
      p.role === 'assistant' &&
      p.phase === 'commentary' &&
      Array.isArray(p.content)
    ) {
      for (const part of p.content) {
        if (part?.type === 'output_text' && publicEnvelope(part)) publicStep(progress, 'status', part.text)
      }
    } else if (p.type === 'function_call' || p.type === 'custom_tool_call') {
      toolStep(progress, p.call_id, toolLabels.get(p.name) || '调用工具')
    } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
      toolStep(progress, p.call_id, null, toolStatus(p))
    }
    return
  }
  if (type !== 'event_msg') return
  if (p.type === 'agent_message' && p.phase === 'commentary') publicStep(progress, 'status', p.message)
  if (p.type === 'item_started' || p.type === 'item_completed') {
    const item = p.item
    const label = itemTools.get(item?.type)
    if (label && publicEnvelope(item))
      toolStep(progress, item.id, label, p.type === 'item_started' ? '进行中' : toolStatus(item))
    return
  }
  if (typeof p.type !== 'string') return
  const match = /^(.+)_(begin|end)$/.exec(p.type)
  const label = match && eventTools.get(match[1])
  if (label) toolStep(progress, p.call_id, label, match[2] === 'begin' ? '进行中' : toolStatus(p))
}

function messageTime(row) {
  const date = new Date(row.timestamp)
  return Number.isFinite(date.getTime()) ? date.toTimeString().slice(0, 5) : ''
}

// Cache only the public activity and the IDs needed to match later events.
// A completion may arrive in a later file snapshot than its public answer.
function activityTracker(record, items, previous) {
  let turn = previous ? structuredClone(previous) : turnState()
  function add(file, counts) {
    const path = displayPath(file, record.cwd)
    if (!path || !counts || !(counts.added || counts.removed)) return
    const last = turn.changes.get(path)
    if (!last && turn.changes.size >= 128) return
    turn.changes.set(path, {
      path,
      added: (last?.added || 0) + counts.added,
      removed: (last?.removed || 0) + counts.removed,
    })
  }
  function complete(ms) {
    if (turn.target >= 0 && Number.isSafeInteger(ms) && ms > 0)
      items[turn.target] = { ...items[turn.target], durationMs: ms }
    turn = turnState()
  }
  function codex(row) {
    const p = row.payload
    if (!codexEnvelope(row, record.sessionId)) return
    const id = activityId(p.turn_id)
    if (row.type === 'event_msg' && (p.type === 'task_started' || p.type === 'turn_started')) {
      turn = turnState(id)
      return
    }
    if (turn.id && p.turn_id != null && turn.id !== id) return
    if (id) turn.id = id
    codexStep(turn.progress, row.type, p)
    if (row.type !== 'event_msg') return
    if (p.type === 'turn_aborted' || p.type === 'task_aborted') return complete()
    if (p.type === 'task_complete' || p.type === 'turn_complete')
      return complete(!p.error ? p.duration_ms : undefined)
    let files, call
    if (p.type === 'item_completed' && p.item?.type === 'FileChange' && p.item.status === 'completed') {
      files = p.item.changes
      call = activityId(p.item.id)
    } else if (
      p.type === 'patch_apply_end' &&
      p.success === true &&
      (!p.status || p.status === 'completed')
    ) {
      files = p.changes
      call = activityId(p.call_id)
    }
    if (!files || typeof files !== 'object' || Array.isArray(files) || turn.seen.has(call)) return
    if (call && turn.seen.size < 1024) turn.seen.add(call)
    for (const path of Object.keys(files)) add(path, codexCounts(files[path]))
  }
  function claude(row) {
    if (!claudeEnvelope(row, record.sessionId) || !publicEnvelope(row)) return
    if (row.type === 'system' && row.subtype === 'turn_duration') return complete(row.durationMs)
    const parts = row.message?.content
    if (!Array.isArray(parts) || row.message.role !== row.type || !publicEnvelope(row.message)) return
    if (row.type === 'assistant') {
      for (const part of parts) {
        if (part?.type !== 'tool_use' || !publicEnvelope(part)) continue
        const id = activityId(part.id)
        toolStep(turn.progress, id, toolLabels.get(part.name) || '调用工具')
        if (!['Edit', 'Write', 'MultiEdit'].includes(part.name)) continue
        if (id && turn.edits.size < 128) turn.edits.add(id)
      }
    }
    if (row.type === 'user') {
      for (const part of parts) {
        if (part?.type === 'tool_result' && publicEnvelope(part)) {
          toolStep(turn.progress, part.tool_use_id, null, part.is_error ? '失败' : '已完成')
        }
      }
    }
    if (row.type !== 'user' || !row.toolUseResult || parts.length !== 1) return
    const result = parts[0]
    if (
      result?.type !== 'tool_result' ||
      !turn.edits.delete(activityId(result.tool_use_id)) ||
      result.is_error
    )
      return
    const patch = row.toolUseResult
    if (!patch.error && patch.success !== false) add(patch.filePath, patchCounts(patch.structuredPatch))
  }
  return {
    state: () => turn,
    pending() {
      const { byte, time, steps } = turn.progress
      if (byte == null) return
      return {
        id: record.agent + ':' + record.sessionId + ':activity:' + byte,
        role: 'assistant',
        text: '',
        time,
        activity: steps,
      }
    },
    observe(row, msg, byte) {
      if (record.agent === 'codex') {
        if (row.type === 'event_msg' || row.type === 'response_item') codex(row)
      } else claude(row)
      const progress = turn.progress
      if (progress.byte == null && progress.live) {
        progress.byte = byte
        progress.time = messageTime(row)
      }
      if (!msg) return
      if (msg.role === 'user') {
        turn = turnState(turn.target < 0 ? turn.id : '')
        return
      }
      if (
        record.agent === 'claude' &&
        Array.isArray(row.message?.content) &&
        row.message.content.some((p) => p?.type === 'tool_use')
      )
        return
      turn.target = items.length
      for (const call of progress.calls.values()) {
        if (call.status === '进行中') progress.steps[call.index].text = call.label + ' · 已调用'
      }
      const steps = progress.steps.filter((step) => step.kind === 'tool' || step.text !== msg.text)
      if (steps.length) msg.activity = steps
      turn.progress = progressState()
      if (turn.changes.size) msg.changes = [...turn.changes.values()]
      turn.changes.clear()
    },
  }
}

// Inspect the envelope only. Keep neither the source bytes nor a data URL in the
// message cache. Loading an image re-reads its one JSONL record at a known offset.
function imagePart(part, codex) {
  let mime
  let encoded
  if (codex && part?.type === 'input_image') {
    const url = typeof part.image_url === 'string' ? part.image_url : part.image_url?.url
    if (typeof url !== 'string') return
    const prefix = /^data:(image\/[a-z0-9.+-]+);base64,/i.exec(url)
    if (!prefix) return
    mime = prefix[1]
    encoded = url.slice(prefix[0].length)
  } else if (!codex && part?.type === 'image' && part.source?.type === 'base64') {
    mime = part.source.media_type
    encoded = part.source.data
  } else return
  if (typeof mime !== 'string' || !/^image\/(?:png|jpe?g|webp|gif|bmp|avif)$/i.test(mime)) return
  if (typeof encoded !== 'string' || !encoded || encoded.length > Math.ceil(MAX_INLINE / 3) * 4) return
  return { mime: mime.toLowerCase().replace('image/jpg', 'image/jpeg'), encoded }
}

function publicMessage(agent, row, sessionId) {
  const codex = agent === 'codex'
  if (codex) {
    if (row.type !== 'response_item' || row.payload?.type !== 'message' || !codexEnvelope(row, sessionId))
      return
  } else if (!claudeRow(row, sessionId) || !['assistant', 'user'].includes(row.type)) return
  const message = codex ? row.payload : row.message
  if (!codex && (!publicEnvelope(row) || !publicEnvelope(message))) return
  const role = message?.role
  if (role !== 'user' && role !== 'assistant') return
  if (!codex && row.type !== role) return
  if (codex && message.phase != null && message.phase !== 'final_answer') return
  const content = message.content
  const kind = codex ? (role === 'user' ? 'input_text' : 'output_text') : 'text'
  let text = ''
  const images = []
  if (Array.isArray(content)) {
    if (!codex && role === 'user' && content.some((part) => part?.type === 'tool_result')) return
    text = content
      .filter((part) => part?.type === kind && publicEnvelope(part))
      .map((part) => visible(part.text))
      .filter(Boolean)
      .join('\n')
    content.forEach((part, index) => {
      if (publicEnvelope(part) && imagePart(part, codex))
        images.push({ ref: 'inline:' + index, alt: '图片 ' + (images.length + 1) })
    })
  } else if (!codex) text = visible(content)
  if (!text && !images.length) return
  return {
    role,
    text,
    time: messageTime(row),
    ...(images.length ? { images } : {}),
  }
}

// Read a bounded snapshot and retain the start offset of an unfinished final
// line. Chunks are combined as bytes so UTF-8 across a read boundary survives.
async function rows(file, start, end, visit, atEOF = true, partial) {
  let pos = start
  let lineStart = start
  let pieces = []
  while (pos < end) {
    const buffer = Buffer.allocUnsafe(Math.min(64 * 1024, end - pos))
    const { bytesRead } = await file.read(buffer, 0, buffer.length, pos)
    if (!bytesRead) break
    const chunk = buffer.subarray(0, bytesRead)
    let begin = 0
    while (begin < bytesRead) {
      const newline = chunk.indexOf(10, begin)
      const until = newline < 0 ? bytesRead : newline
      const length = pos + until - lineStart
      if (length <= MAX_LINE) pieces.push(chunk.subarray(begin, until))
      if (newline < 0 && (!atEOF || pos + bytesRead !== end)) break
      let row
      if (length && length <= MAX_LINE) {
        const data = pieces.length === 1 ? pieces[0] : Buffer.concat(pieces)
        try {
          row = JSON.parse(data.toString('utf8').replace(/^\uFEFF/, ''))
        } catch {
          if (newline < 0) return lineStart
        }
      }
      if (row && typeof row === 'object' && visit(row, lineStart) === false) return lineStart
      pieces = []
      begin = until + (newline < 0 ? 0 : 1)
      lineStart = pos + begin
    }
    pos += bytesRead
  }
  if (!atEOF && partial && pieces.length) partial(Buffer.concat(pieces, Math.min(16 * 1024, pos - lineStart)))
  return lineStart
}

async function metadata(file, agent, path, size) {
  const codex = agent === 'codex'
  const meta = { agent, sessionId: codex ? '' : basename(path, '.jsonl'), cwd: '', branch: '', model: '' }
  let first = ''
  let custom = ''
  let subagent = false
  await rows(
    file,
    0,
    Math.min(HEAD, size),
    (row) => {
      if (codex) {
        const p = row.payload
        if (!meta.sessionId) {
          if (row.type !== 'session_meta' || !p) return false
          if (p.source?.subagent != null || p.source === 'subagent' || p.agent_role || p.parent_thread_id) {
            subagent = true
            return false
          }
          meta.sessionId = p.id || p.session_id
          meta.cwd = p.cwd
          meta.branch = p.git?.branch || ''
          meta.model = p.model || ''
          return
        }
        if (row.type === 'turn_context' && p?.model) meta.model = p.model
      } else {
        if (row.isSidechain) subagent = true
        if (!claudeRow(row, meta.sessionId)) return
        if (row.type === 'custom-title') custom = titleOf(row.customTitle) || custom
        if (row.cwd && !meta.cwd) meta.cwd = row.cwd
        if (row.gitBranch) meta.branch = row.gitBranch
        if (row.message?.model && row.message.model !== '<synthetic>') meta.model = row.message.model
      }
      if (!first) {
        const message = publicMessage(agent, row, meta.sessionId)
        if (message?.role === 'user') first = titleOf(message.text)
      }
      if (codex && first && meta.model) return false
    },
    size <= HEAD,
    (prefix) => {
      if (codex || meta.cwd) return
      // A first message containing a photo may span the entire scan budget.
      // Only read complete, top-level metadata before its content field.
      const first = prefix.toString('utf8').split(/,\s*"message"\s*:/, 1)[0]
      try {
        const row = JSON.parse(first + '}')
        if (row.isSidechain) subagent = true
        if (row.sessionId === meta.sessionId && claudeRow(row, meta.sessionId)) {
          meta.cwd = row.cwd
          meta.branch = row.gitBranch || ''
        }
      } catch {}
    },
  )
  if (subagent && (codex || !meta.cwd)) return HIDDEN
  if (
    typeof meta.sessionId !== 'string' ||
    !UUID.test(meta.sessionId) ||
    typeof meta.cwd !== 'string' ||
    !meta.cwd.trim()
  )
    return null
  meta.title = custom || first || (codex ? 'Codex' : 'Claude Code') + ' · ' + meta.sessionId.slice(0, 8)
  meta.model = visible(meta.model).slice(0, 128)
  meta.branch = visible(meta.branch).slice(0, 128)
  return meta
}

const identity = (stat) => [stat.dev, stat.ino, stat.birthtimeMs].join(':')
const revision = (stat) => [stat.size, stat.mtimeMs].join(':')

async function inspectFile(path, stat, read) {
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Not a regular file')
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
  try {
    const current = await file.stat()
    if (!current.isFile() || identity(current) !== identity(stat)) throw new Error('File changed')
    return await read(file)
  } finally {
    await file.close()
  }
}

async function directory(path) {
  const stat = await lstat(path)
  return stat.isDirectory() && !stat.isSymbolicLink()
}

async function* candidates(home, agent, skip) {
  const codex = agent === 'codex'
  async function* walk(folder, depth) {
    try {
      if (!(await directory(folder))) return
      for (const entry of await readdir(folder, { withFileTypes: true })) {
        if (entry.isSymbolicLink()) continue
        const path = join(folder, entry.name)
        if (entry.isDirectory() && (codex || depth === 0)) {
          yield* walk(path, depth + 1)
        } else if (
          entry.isFile() &&
          entry.name.endsWith('.jsonl') &&
          (codex
            ? entry.name.startsWith('rollout-')
            : depth === 1 && UUID.test(basename(entry.name, '.jsonl')))
        ) {
          yield path
        }
      }
    } catch (error) {
      if (error.code !== 'ENOENT') skip()
    }
  }
  yield* walk(join(home, codex ? 'sessions' : 'projects'), 0)
}

export function createRecords({ codexHome, claudeHome }) {
  const sources = new WeakMap()
  const heads = new Map()
  const histories = new Map()
  const loading = new Map()
  let titles = new Map()
  let indexRevision = ''
  let scanning

  async function readTitles(home) {
    const path = join(home, 'session_index.jsonl')
    const stat = await lstat(path)
    if (!stat.isFile()) return new Map()
    const key = identity(stat) + ':' + revision(stat)
    if (key === indexRevision) return titles
    const next = new Map()
    await inspectFile(path, stat, (file) =>
      rows(file, Math.max(0, stat.size - INDEX_LIMIT), stat.size, (row) => {
        if (!UUID.test(row.id)) return
        const title = titleOf(row.thread_name)
        const time = Date.parse(row.updated_at) || 0
        if (title && (next.get(row.id)?.time ?? 0) <= time) next.set(row.id, { title, time })
      }),
    )
    indexRevision = key
    titles = next
    return titles
  }

  async function collect() {
    let skipped = 0
    const skip = () => {
      skipped++
    }
    const seen = new Set()
    const bySession = new Map()
    for (const [agent, root] of [
      ['codex', codexHome],
      ['claude', claudeHome],
    ]) {
      if (!root) continue
      const home = resolve(root)
      try {
        if (!(await directory(home))) continue
      } catch (error) {
        if (error.code !== 'ENOENT') skip()
        continue
      }
      const index = agent === 'codex' ? await readTitles(home).catch(() => new Map()) : null
      // Read at most four file headers concurrently. Commit in discovery
      // order so duplicate timestamps and the order of chats stay stable.
      async function inspect(path) {
        try {
          const stat = await lstat(path)
          const key = identity(stat) + ':' + revision(stat)
          seen.add(path)
          let head = heads.get(path)
          if (head?.key !== key) {
            const meta = await inspectFile(path, stat, (file) => metadata(file, agent, path, stat.size))
            head = { key, meta }
            heads.set(path, head)
          }
          if (head.meta === HIDDEN) return
          if (!head.meta) return skip()
          return { meta: head.meta, source: { path, stat, home, key } }
        } catch {
          skip()
        }
      }
      const batch = []
      async function flush() {
        for (const result of await Promise.all(batch.splice(0))) {
          if (!result) continue
          const { meta, source } = result
          const id = agent + ':' + meta.sessionId
          if (bySession.get(id)?.updated >= source.stat.mtimeMs) continue
          const record = {
            ...meta,
            updated: source.stat.mtimeMs,
            revision: source.key,
            title: index?.get(meta.sessionId)?.title || meta.title,
          }
          bySession.set(id, record)
          sources.set(record, source)
        }
      }
      for await (const path of candidates(home, agent, skip)) {
        batch.push(inspect(path))
        if (batch.length >= 4) await flush()
      }
      if (batch.length) await flush()
    }
    for (const path of heads.keys()) {
      if (!seen.has(path)) {
        heads.delete(path)
        histories.delete(path)
      }
    }
    return { records: [...bySession.values()].sort((a, b) => b.updated - a.updated), skipped }
  }

  async function validateSource({ path, stat, home }) {
    for (let parent = dirname(path); ; parent = dirname(parent)) {
      if (!(await directory(parent))) throw new Error('Invalid session directory')
      if (parent === home) break
    }
    const current = await lstat(path)
    if (
      identity(stat) !== identity(current) ||
      !current.isFile() ||
      current.size < stat.size ||
      (current.size === stat.size && current.mtimeMs !== stat.mtimeMs)
    )
      throw new Error('Session changed')
  }

  async function readHistory(record, source) {
    const { path, stat, key } = source
    await validateSource(source)
    const old = histories.get(path)
    if (old?.key === key) return old.items
    return inspectFile(path, stat, async (file) => {
      const boundary = async (offset) => {
        const length = Math.min(256, offset)
        const data = Buffer.alloc(length)
        if (length) await file.read(data, 0, length, offset - length)
        return crc32(data)
      }
      // Resume appends from the last complete line, invalidating on truncation or replacement.
      const resume =
        old &&
        old.identity === identity(stat) &&
        old.size < stat.size &&
        old.sessionId === record.sessionId &&
        old.tail === (await boundary(old.offset))
      // The last row can be a temporary view of the current activity. Rebuild
      // it from the copied state, or fold it into the reply on the next read.
      const items = resume ? old.items.slice(0, old.pending ? -1 : undefined) : []
      const activity = activityTracker(record, items, resume ? old.activity : null)
      let chars = resume ? old.chars : 0
      let custom = resume ? old.custom : ''
      const offset = await rows(file, resume ? old.offset : 0, stat.size, (row, byte) => {
        if (record.agent === 'claude' && row.type === 'custom-title' && claudeRow(row, record.sessionId)) {
          custom = titleOf(row.customTitle) || custom
        }
        if (record.agent === 'codex' && row.type === 'session_meta') {
          const id = row.payload?.id || row.payload?.session_id
          if (id !== record.sessionId) return false
        }
        const msg = publicMessage(record.agent, row, record.sessionId)
        activity.observe(row, msg, byte)
        if (!msg) return
        chars += msg.text.length + (msg.images?.length || 0) * 64
        if (msg.changes) for (const change of msg.changes) chars += change.path.length + 64
        if (msg.activity) for (const step of msg.activity) chars += step.text.length + 64
        items.push({ id: record.agent + ':' + record.sessionId + ':' + byte, ...msg })
      })
      const pending = activity.pending()
      if (pending) items.push(pending)
      // A Claude rename may occur far past the metadata scan window.
      const head = heads.get(path)
      if (custom && head?.key === key) head.meta.title = custom
      histories.delete(path)
      if (chars <= CACHE_CHARS) {
        let total = chars
        for (const entry of histories.values()) total += entry.chars
        while (histories.size >= 8 || total > CACHE_CHARS) {
          const oldest = histories.keys().next().value
          total -= histories.get(oldest).chars
          histories.delete(oldest)
        }
        histories.set(path, {
          key,
          identity: identity(stat),
          sessionId: record.sessionId,
          size: stat.size,
          items,
          pending: !!pending,
          activity: activity.state(),
          chars,
          custom,
          offset,
          tail: await boundary(offset),
        })
      }
      return items
    })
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
      if (!source) throw new Error('Unknown session')
      const key = source.path + ':' + source.key
      if (!loading.has(key))
        loading.set(
          key,
          readHistory(record, source).finally(() => loading.delete(key)),
        )
      return loading.get(key)
    },
    async inlineImage(record, messageId, ref) {
      const source = sources.get(record)
      if (!source || typeof messageId !== 'string' || typeof ref !== 'string') return
      const prefix = record.agent + ':' + record.sessionId + ':'
      const offset = Number(messageId.slice(prefix.length))
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        messageId !== prefix + offset ||
        offset >= source.stat.size
      )
        return
      const messages = await this.messages(record)
      const message = messages.find((entry) => entry.id === messageId)
      if (!message?.images?.some((image) => image.ref === ref)) return
      return inspectFile(source.path, source.stat, async (file) => {
        let result
        await rows(file, offset, Math.min(source.stat.size, offset + MAX_LINE + 1), (raw, byte) => {
          if (byte !== offset) return false
          const msg = publicMessage(record.agent, raw, record.sessionId)
          if (msg?.role !== message.role || !msg.images?.some((image) => image.ref === ref)) return false
          const codex = record.agent === 'codex'
          const part = (codex ? raw.payload : raw.message).content[Number(ref.slice(7))]
          const image = imagePart(part, codex)
          if (!image || /[^A-Za-z0-9+\/=]/.test(image.encoded)) return false
          const data = Buffer.from(image.encoded, 'base64')
          if (data.length && data.length <= MAX_INLINE) result = { data, mime: image.mime }
          return false
        })
        return result
      })
    },
  }
}
