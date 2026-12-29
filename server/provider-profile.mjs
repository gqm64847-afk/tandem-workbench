import { randomUUID } from 'node:crypto'
import { check } from './request.mjs'

export const apiAgent = (id) => typeof id === 'string' && /^api-[a-f\d-]{36}$/.test(id)
const protocols = ['chat', 'messages', 'responses']
const authTypes = ['bearer', 'x-api-key', 'api-key', 'none']
const modelId = (s) =>
  typeof s === 'string' && s.length <= 256 && !/[\p{C}]/u.test(s) && s.trim() === s && !!s
export function endpoint(value) {
  let url
  try {
    url = new URL(value)
  } catch {}
  check(
    url && value.length < 2048 && !url.username && !url.password && !url.search && !url.hash,
    '请输入完整的 API 基础地址，不要包含密钥、查询参数或账号信息。',
  )
  check(
    url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)),
    '远程地址需要 HTTPS。本机服务可使用 localhost 或 127.0.0.1 的 HTTP 地址。',
  )
  url.pathname = url.pathname
    .replace(/\/+$/, '')
    .replace(/\/(?:chat\/completions|responses|messages|models)$/, '')
  return url.href.replace(/\/+$/, '')
}
export function publicProfile(profile) {
  const { key, ...visible } = profile
  return { ...visible, hasKey: !!key }
}
export function profileFrom(input, old, probe = false) {
  const name = input.name?.trim?.() ?? ''
  const protocol = input.protocol
  const base = endpoint(input.base)
  const auth = input.auth ?? (protocol === 'messages' ? 'x-api-key' : 'bearer')
  check(protocols.includes(protocol) && authTypes.includes(auth), '不支持的服务商协议或认证方式。')
  check(
    probe || (name.length > 0 && name.length <= 42 && !/[\p{C}【】]/u.test(name)),
    '请填写 1 到 42 字的服务商名称。',
  )
  const alias = (input.alias ?? '').trim().toLowerCase()
  check(!alias || /^[a-z0-9][a-z0-9_-]{0,29}$/.test(alias), '快捷名使用英文、数字、连字符或下划线。')
  check(
    !old || (old.base === base && old.protocol === protocol),
    '为保护已有对话和密钥，切换服务地址或协议请新建服务商。',
  )
  const key = auth === 'none' ? '' : input.key === undefined ? (old?.key ?? '') : input.key
  check(typeof key === 'string' && /^[\x21-\x7e]{0,8192}$/.test(key), '密钥不可包含空白字符。')
  const model = input.model?.trim?.() ?? ''
  check(probe || modelId(model), '请填写默认模型 ID 或读取模型列表后选择。')
  check(!input.models || (Array.isArray(input.models) && input.models.every(modelId)), '模型列表格式无效。')
  const models = Array.from(new Set([model, ...(input.models || [])].filter(Boolean)))
  const system = input.system ?? ''
  check(typeof system === 'string' && system.length <= 32000, '系统提示词过长。')
  const ctx = input.context ?? 16
  const maxTokens = input.maxTokens ?? null
  const temperature = input.temperature ?? null
  check(Number.isSafeInteger(ctx) && ctx >= 0, '上下文轮数应为非负整数。')
  check(maxTokens === null || (Number.isSafeInteger(maxTokens) && maxTokens > 0), '输出上限应为正整数。')
  check(
    temperature === null ||
      (Number.isFinite(temperature) && temperature >= 0 && temperature <= (protocol === 'messages' ? 1 : 2)),
    '温度值超出协议范围。',
  )
  const color = /^#[0-9a-f]{6}$/i.test(input.color) ? input.color : '#869ee5'
  const brand = typeof input.brand === 'string' && /^[a-z]{1,24}$/.test(input.brand) ? input.brand : 'custom'
  return {
    id: old?.id ?? 'api-' + randomUUID(),
    name,
    alias,
    brand,
    base,
    protocol,
    auth,
    key,
    models,
    model,
    system,
    context: ctx,
    maxTokens,
    temperature,
    color,
    stream: input.stream !== false,
    reasoning: protocol !== 'messages' && input.reasoning === true,
    enabled: input.enabled !== false,
  }
}

export function apiHeaders(p) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }
  if (p.protocol === 'messages') headers['anthropic-version'] = '2023-06-01'
  if (p.key && p.auth !== 'none') {
    if (p.auth === 'bearer') headers.Authorization = 'Bearer ' + p.key
    else headers[p.auth] = p.key
  }
  return headers
}

export function providerError(status) {
  if (status === 401 || status === 403) return '服务商拒绝了认证，请核对密钥和访问权限。'
  if (status === 404) return '接口或模型不存在，请核对地址、协议和模型 ID。'
  if (status === 413) return '服务商拒绝了本轮数据量，请检查服务商的附件或上下文限制。'
  if (status === 429) return '服务商额度不足或请求过于频繁。'
  if (status >= 300 && status < 400) return '服务要求重定向，已阻止转发凭据。请填写最终 API 地址。'
  if (status === 400 || status === 422) return '服务商未接受请求，请检查模型参数、附件和上下文长度。'
  return '服务商请求失败（HTTP ' + status + '）。'
}
export async function discoverModels(p, signal) {
  let response
  try {
    response = await fetch(p.base + '/models', {
      headers: apiHeaders(p),
      redirect: 'manual',
      signal: AbortSignal.any([signal ?? new AbortController().signal, AbortSignal.timeout(20000)]),
    })
  } catch {
    check(false, '无法连接模型接口，请检查基础地址和网络。', 502)
  }
  if (!response.ok) {
    await response.body?.cancel()
    check(false, providerError(response.status), 502)
  }
  const json = await response.json().catch(() => null)
  const list = json?.data ?? json?.models ?? json
  check(Array.isArray(list), '接口没有返回模型列表。可手动填写模型 ID。', 502)
  const ids = Array.from(
    new Set(list.map((m) => (typeof m === 'string' ? m : (m?.id ?? m?.name))).filter(modelId)),
  )
  check(ids.length, '未发现可用模型。可手动填写模型 ID。', 502)
  return { models: ids }
}
