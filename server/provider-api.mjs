import { createReadStream } from 'node:fs'
import { TextDecoder } from 'node:util'
import { apiHeaders, providerError } from './provider-profile.mjs'
import { agentError, failureKind, isAgentError } from './agent-errors.mjs'
import { publicEnvelope } from './records.mjs'
import { plain } from './attachments.mjs'
import { RequestError } from './request.mjs'
import { extname } from 'node:path'

const streamKey = Symbol('file')
const mime = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}
function filePart(file, protocol) {
  const ext = extname(file.name).slice(1).toLowerCase()
  const type = file.image || mime[ext] || 'application/octet-stream'
  const raw = { [streamKey]: file, mime: type, url: protocol !== 'messages' }
  if (file.image) {
    if (protocol === 'messages')
      return { type: 'image', source: { type: 'base64', media_type: type, data: raw } }
    if (protocol === 'responses') return { type: 'input_image', image_url: raw }
    return { type: 'image_url', image_url: { url: raw } }
  }
  if (
    plain.has(ext) ||
    ['env', 'conf', 'properties', 'gradle', 'tsv', 'sh', 'bat', 'ps1', 'dockerfile', 'gitignore'].includes(
      ext,
    ) ||
    /^(?:dockerfile|makefile|readme|license|\.gitignore|\.env)$/i.test(file.name)
  ) {
    return {
      type: protocol === 'responses' ? 'input_text' : 'text',
      text: { [streamKey]: file, asText: true },
    }
  }
  if (protocol === 'messages') {
    if (ext !== 'pdf')
      throw new RequestError('此 Messages 接口只支持文本、图片和 PDF。工作台已保留全部附件。')
    return { type: 'document', source: { type: 'base64', media_type: type, data: raw }, title: file.name }
  }
  if (protocol === 'responses') return { type: 'input_file', filename: file.name, file_data: raw }
  return { type: 'file', file: { filename: file.name, file_data: raw } }
}

export function validateFiles(profile, files) {
  if (!profile?.enabled) throw new RequestError('服务商已停用，请在设置中启用。')
  for (const f of files) filePart(f, profile.protocol)
}
// Serialize files as the network consumes them. Never hold a whole binary
// or an unbounded base64 string in the renderer or the provider process.
async function* serialize(value, signal) {
  if (!value || typeof value !== 'object') {
    yield JSON.stringify(value)
    return
  }
  if (value[streamKey]) {
    const file = value[streamKey]
    const src = file.bytes ? [file.bytes] : createReadStream(file.path, { signal, highWaterMark: 192 * 1024 })
    yield '"'
    if (value.asText) {
      const decoder = new TextDecoder('utf-8', { fatal: true })
      yield JSON.stringify('【附件 ' + file.name + '】\n').slice(1, -1)
      for await (const chunk of src)
        yield JSON.stringify(decoder.decode(chunk, { stream: true })).slice(1, -1)
      yield JSON.stringify(decoder.decode() + '\n【附件结束】').slice(1, -1)
    } else {
      if (value.url) yield 'data:' + value.mime + ';base64,'
      let rest = Buffer.alloc(0)
      for await (const chunk of src) {
        const bytes = rest.length ? Buffer.concat([rest, chunk]) : chunk
        const end = bytes.length - (bytes.length % 3)
        if (end) yield bytes.toString('base64', 0, end)
        rest = bytes.subarray(end)
      }
      if (rest.length) yield rest.toString('base64')
    }
    yield '"'
    return
  }
  const array = Array.isArray(value)
  yield array ? '[' : '{'
  let next = false
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined) continue
    if (next) yield ','
    if (!array) yield JSON.stringify(k) + ':'
    yield* serialize(v, signal)
    next = true
  }
  yield array ? ']' : '}'
}
async function* encode(value, signal, active) {
  let buffer = ''
  for await (const part of serialize(value, signal)) {
    buffer += part
    if (buffer.length >= 32768) {
      active()
      yield Buffer.from(buffer)
      buffer = ''
    }
  }
  if (buffer) yield Buffer.from(buffer)
}

function content(value) {
  if (typeof value === 'string') return value
  if (Array.isArray(value))
    return value
      .filter(
        (row) =>
          publicEnvelope(row) &&
          (row.type === 'text' || row.type === 'output_text') &&
          typeof row.text === 'string',
      )
      .map((row) => row.text)
      .join('')
  return ''
}
function answer(json, protocol) {
  if (!publicEnvelope(json)) return ''
  if (protocol === 'responses') {
    if (json.status && json.status !== 'completed') return ''
    return (
      content(json.output_text) ||
      (json.output ?? [])
        .filter(
          (x) =>
            publicEnvelope(x) &&
            x.type === 'message' &&
            x.role === 'assistant' &&
            (!x.phase || x.phase === 'final_answer'),
        )
        .map((x) => content(x.content))
        .join('\n')
    )
  }
  if (protocol === 'messages') return content(json.content)
  const message = json.choices?.[0]?.message
  return publicEnvelope(message) ? content(message.content) : ''
}
function checkAnswer(row, protocol) {
  if (!row || typeof row !== 'object') throw agentError('PROTOCOL')
  const status = row.response?.status ?? row.status
  const finish =
    protocol === 'chat'
      ? row.choices?.[0]?.finish_reason
      : protocol === 'messages'
        ? (row.delta?.stop_reason ?? row.stop_reason)
        : (row.response?.incomplete_details?.reason ?? row.incomplete_details?.reason)
  if (['length', 'max_tokens', 'max_output_tokens'].includes(finish)) throw agentError('LIMIT')
  if (['content_filter', 'refusal'].includes(finish))
    throw agentError('PERMISSION', { message: '服务商拒绝了本轮输出，请检查请求内容和模型设置。' })
  if (['tool_calls', 'function_call', 'tool_use'].includes(finish))
    throw agentError('PROTOCOL', {
      message: '服务商要求调用工具，尚未返回完整答复。请检查服务商的工具设置。',
    })
  if (
    row.error ||
    row.response?.error ||
    ['error', 'response.failed', 'response.incomplete'].includes(row.type) ||
    ['failed', 'incomplete', 'cancelled'].includes(status)
  ) {
    const kind = failureKind([row.error, row.response?.error, row.code, row.message])
    throw agentError(kind && kind !== 'NO_SESSION' ? kind : 'INCOMPLETE', { stage: 'reply' })
  }
}

async function requestFailure(response) {
  const status = response.status
  const standard = {
    401: 'AUTH',
    403: 'PERMISSION',
    404: 'CONFIG',
    408: 'TIMEOUT',
    413: 'ATTACHMENT',
    429: 'QUOTA',
    502: 'UNAVAILABLE',
    503: 'UNAVAILABLE',
    504: 'TIMEOUT',
  }
  let kind = standard[status] || 'CONFIG'
  if ([400, 404, 409, 422].includes(status) && response.body) {
    // Only inspect a small error body. Free-form responses may contain secrets.
    try {
      let raw = ''
      const decoder = new TextDecoder()
      for await (const bytes of response.body) {
        raw += decoder.decode(bytes.subarray(0, 8192), { stream: true })
        if (raw.length >= 8192 || bytes.length > 8192) break
      }
      const detected = failureKind(raw)
      if (['MODEL', 'EFFORT', 'CONTEXT', 'ATTACHMENT', 'AUTH', 'QUOTA', 'PERMISSION'].includes(detected))
        return agentError(detected, { stage: 'request' })
    } catch {
      /* HTTP status still applies. */
    }
  } else await response.body?.cancel().catch(() => {})
  return agentError(kind, { message: providerError(status) })
}
async function readAnswer(response, protocol, onText, active) {
  if (!response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')) {
    const data = await response.json().catch(() => null)
    checkAnswer(data, protocol)
    return answer(data, protocol)
  }
  const decoder = new TextDecoder()
  let buffer = '',
    text = '',
    end = false,
    last = 0,
    data = []
  function event() {
    if (!data.length) return
    const raw = data.join('\n').trim()
    data = []
    if (raw === '[DONE]') {
      end = true
      return
    }
    let row
    try {
      row = JSON.parse(raw)
    } catch {
      throw agentError('PROTOCOL', { message: '服务商返回的流式消息格式错误，请核对接口协议。' })
    }
    checkAnswer(row, protocol)
    if (!publicEnvelope(row)) return
    if (protocol === 'chat') {
      const choice = row.choices?.[0]
      if (publicEnvelope(choice) && publicEnvelope(choice.delta)) text += content(choice.delta.content)
      if (choice?.finish_reason) end = true
    } else if (protocol === 'messages') {
      if (row.type === 'content_block_delta' && publicEnvelope(row.delta) && row.delta.type === 'text_delta')
        text += content(row.delta.text)
      if (row.type === 'message_stop') end = true
    } else {
      if (row.type === 'response.output_text.delta') text += content(row.delta)
      if (row.type === 'response.output_text.done' && !text) text = content(row.text)
      if (row.type === 'response.completed') {
        end = true
        if (row.response) text = answer(row.response, protocol) || text
      }
    }
    if (text && Date.now() - last > 95) {
      last = Date.now()
      onText(text)
    }
  }
  function consume(line) {
    if (!line.trim()) event()
    else if (line.startsWith('data:')) data.push(line.slice(5).trimStart())
  }
  for await (const chunk of response.body) {
    active()
    buffer += decoder.decode(chunk, { stream: true })
    const lines = buffer.split(/\r?\n/)
    buffer = lines.pop()
    for (const line of lines) {
      consume(line)
      // Some gateways keep the SSE socket open after the final event.
      // Returning here also cancels the remaining body via the iterator.
      if (end) return text
    }
  }
  consume(buffer + decoder.decode())
  event()
  if (!end) throw agentError('INCOMPLETE', { message: '模型连接提前中断，未将不完整的答复用于回传。' })
  return text
}

export async function talk(profile, input, idleMs = 15 * 60 * 1000) {
  const timeout = new AbortController()
  const signal = input.signal ? AbortSignal.any([timeout.signal, input.signal]) : timeout.signal
  const timer = setTimeout(() => timeout.abort(agentError('TIMEOUT')), idleMs).unref()
  try {
    const result = await request(profile, { ...input, signal }, () => timer.refresh())
    signal.throwIfAborted()
    return result
  } catch (error) {
    signal.throwIfAborted()
    throw error
  } finally {
    clearTimeout(timer)
  }
}
async function request(profile, { text, files = [], model, effort, onText, history, signal }, active) {
  const p = profile,
    protocol = p.protocol
  const previous = (p.context ? history.slice(-2 * p.context) : history).map((x) => ({
    role: x.role,
    content: x.text,
  }))
  const current = {
    role: 'user',
    content: files.length
      ? [
          { type: protocol === 'responses' ? 'input_text' : 'text', text },
          ...files.map((file) => filePart(file, protocol)),
        ]
      : text,
  }
  const messages = [...previous, current]
  const body = { model: model || p.model, stream: p.stream }
  if (p.temperature !== null) body.temperature = p.temperature
  let route
  if (protocol === 'messages') {
    route = '/messages'
    body.max_tokens = p.maxTokens || 4096
    if (p.system) body.system = p.system
    body.messages = messages
  } else if (protocol === 'responses') {
    route = '/responses'
    body.store = false
    body.input = messages
    if (p.maxTokens) body.max_output_tokens = p.maxTokens
    if (p.system) body.instructions = p.system
    if (effort) body.reasoning = { effort }
  } else {
    route = '/chat/completions'
    body.messages = p.system ? [{ role: 'system', content: p.system }, ...messages] : messages
    if (p.maxTokens) body.max_tokens = p.maxTokens
    if (effort) body.reasoning_effort = effort
  }
  const options = { method: 'POST', headers: apiHeaders(p), signal, redirect: 'manual' }
  if (files.length) {
    options.duplex = 'half'
    options.body = encode(body, signal, active)
  } else options.body = JSON.stringify(body)
  let response
  try {
    response = await fetch(p.base + route, options)
  } catch (e) {
    signal?.throwIfAborted()
    throw agentError(failureKind(e?.cause) || 'NETWORK', {
      message: '无法连接服务商，请检查地址、网络、附件和文本编码。',
    })
  }
  if (!response.ok) throw await requestFailure(response)
  let output
  try {
    active()
    output = await readAnswer(response, protocol, onText, active)
  } catch (e) {
    signal?.throwIfAborted()
    if (isAgentError(e)) throw e
    throw agentError('INCOMPLETE', { message: '模型响应不完整，请检查接口协议或关闭流式输出后重试。' })
  }
  if (!output?.trim()) throw agentError('EMPTY', { message: '服务商没有返回公开的文本答复。' })
  return output
}
