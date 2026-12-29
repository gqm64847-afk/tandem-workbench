import { randomUUID } from 'node:crypto'
import { check } from './request.mjs'

const control = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/
const secret =
  /(?:\b(?:authorization|x-api-key|password|passwd|private_key|secret|access_token|refresh_token|session_cookie|api_key)\b["']?\s*[:=]\s*["']?[^\s]|-----BEGIN [^-\n]*PRIVATE KEY-----|Bearer\s+[a-z0-9_.-]{12,}|\bsk-[\w-]{22,})/i
const clean = (v, n) =>
  typeof v === 'string' && v.trim() && v.length <= n && !control.test(v) && !secret.test(v) ? v.trim() : ''
const scopes = [
  'read',
  'edit',
  'delete',
  'move',
  'search',
  'execute',
  'think',
  'fetch',
  'other',
  'switch_mode',
]
const labels = {
  read: '读取',
  edit: '修改',
  delete: '删除',
  move: '移动',
  search: '查找',
  execute: '执行',
  fetch: '请求网络',
  other: '工具',
}

// No policy mutations or remembered grants. Opaque request IDs are unique
// even when independent agents reuse the same native tool-call IDs.
export function permissionInbox({ timeout = 120000 } = {}) {
  const waiting = new Map()
  function request(turn, details) {
    if (!turn?.running || turn.cancelled || !details) return Promise.resolve(false)
    const name = clean(details.name, 140)
    const title = clean(details.title, 1600)
    let text
    try {
      text = JSON.stringify(details.input, null, 2)
    } catch {
      return Promise.resolve(false)
    }
    if (
      !name ||
      !text ||
      text.length > 52000 ||
      control.test(text) ||
      secret.test(text) ||
      (!title && text === '{}')
    )
      return Promise.resolve(false)
    const id = randomUUID(),
      expires = Date.now() + timeout
    return new Promise((resolve) => {
      function finish(ok) {
        if (!waiting.delete(id)) return
        clearTimeout(timer)
        resolve(!!ok && turn.running && !turn.cancelled)
      }
      const timer = setTimeout(() => finish(false), timeout)
      timer.unref()
      waiting.set(id, { turn, meta: { id, name, expires }, title, text, finish })
    })
  }
  return {
    request,
    current(turn) {
      for (const item of waiting.values()) if (item.turn === turn) return item.meta
    },
    resolve(turn, { id, action }) {
      const w = waiting.get(id)
      check(
        w && w.turn === turn && turn.running && !turn.cancelled && w.meta.expires > Date.now(),
        '该权限请求已失效。',
        409,
      )
      if (action === 'inspect') {
        w.reviewed = true
        return { ...w.meta, title: w.title, text: w.text }
      }
      check(['once', 'deny'].includes(action), '无效的权限选项。')
      check(action === 'deny' || w.reviewed, '请先查看操作详情。', 409)
      w.finish(action === 'once')
      return { ok: true }
    },
    release(turn) {
      for (const w of waiting.values()) if (w.turn === turn) w.finish(false)
    },
  }
}

// ACP can send only an ID in request_permission. Join it with the preceding
// public tool_call for this specific active session, never with another tab.
export function acpPermissions({ ask, write, activity }) {
  const known = new Map()
  const cancelled = { outcome: 'cancelled' }
  function observe(tool) {
    if (!ask || !['tool_call', 'tool_call_update'].includes(tool?.sessionUpdate) || !tool.toolCallId) return
    if (['completed', 'failed'].includes(tool.status)) {
      known.delete(tool.toolCallId)
      return
    }
    if (known.size > 128) known.delete(known.keys().next().value)
    known.set(tool.toolCallId, { ...known.get(tool.toolCallId), ...tool })
  }
  function respond(row, session) {
    const reply = (outcome) => write({ jsonrpc: '2.0', id: row.id, result: { outcome } })
    const request = row.params
    const matches = !!session && request?.sessionId === session
    const opts = Array.isArray(request?.options) ? request.options : []
    const once = opts.find((o) => o?.kind === 'allow_once')
    const tool = { ...known.get(request?.toolCall?.toolCallId), ...request?.toolCall }
    if (
      !matches ||
      !ask ||
      !tool.toolCallId ||
      typeof once?.optionId !== 'string' ||
      !once.optionId ||
      opts.filter((o) => o?.optionId === once.optionId).length !== 1 ||
      (!tool.rawInput && !tool.title)
    ) {
      reply(cancelled)
      if (matches) activity?.({ kind: 'status', text: '已拒绝无法单次确认的权限请求，可在原生终端处理。' })
      return
    }
    const kind = scopes.includes(tool.kind) ? tool.kind : 'other'
    const details = {
      name: tool.name || labels[kind] || '工具',
      title: tool.title,
      input: tool.rawInput ?? { 操作: tool.title, 位置: tool.locations?.map((l) => l.path) },
    }
    void Promise.resolve(ask(details))
      .then((ok) => {
        if (ok) reply({ outcome: 'selected', optionId: once.optionId })
        else reply(cancelled)
        activity?.({ kind: 'status', text: ok ? '已允许本次工具调用' : '未授权本次工具调用' })
      })
      .catch(() => reply(cancelled))
  }
  return { observe, respond }
}
