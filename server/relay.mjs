import { createHash } from 'node:crypto'
import { check } from './request.mjs'
import { needsContinuation } from './antigravity.mjs'
import { relayText, maxRelay } from './relay-text.mjs'

const fields = (o, allow) =>
  o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).every((k) => allow.includes(k))
const active = (r) => r.state === 'sending' || r.state === 'returning'
const unavailable = '会话与项目或 Agent 不匹配，请重新选择。'

// One explicit request creates at most two turns. Only a successful final result
// from the first turn can start the second. Never react to text in a transcript.
export function createRelayHub({ providers, isUUID, lookup, snapshot, busy, modelFor, send, stop }) {
  const entries = new Map()
  const links = new Map()
  let closed = false
  function validateEndpoint(side, pid) {
    check(
      fields(side, ['agent', 'chatId', 'model', 'effort']) &&
        providers.includes(side.agent) &&
        (side.chatId === null || typeof side.chatId === 'string') &&
        [side.model, side.effort].every((v) => v === undefined || (typeof v === 'string' && v.length <= 256)),
      '请选择有效的会话和 Agent。',
    )
    if (side.chatId === null) return
    const entry = lookup(side.chatId)
    check(entry.info.agent === side.agent && entry.p.id === pid, unavailable, 409)
    return entry
  }
  function list() {
    const recent = []
    for (const { row } of [...entries.values()].reverse()) {
      if (row && (recent.length < 48 || active(row))) recent.push({ ...row })
    }
    return recent
  }
  function trim() {
    for (const [id, entry] of entries) {
      if (entries.size <= 256) break
      if (!entry.row || active(entry.row)) continue
      entries.delete(id)
      for (const [chatId, map] of links) {
        for (const [key, meta] of map) if (meta.id === id) map.delete(key)
        if (!map.size) links.delete(chatId)
      }
    }
  }
  function mark(chatId, turnId, row, returning) {
    const meta = {
      id: row.id,
      from: returning ? row.to : row.from,
      fromId: returning ? row.toId : row.fromId,
      returning,
    }
    if (!links.has(chatId)) links.set(chatId, new Map())
    const map = links.get(chatId)
    map.set(turnId + '-q', meta)
    map.set(turnId + '-a', meta)
  }
  function reconcile(chatId, temp, saved) {
    if (temp !== saved) {
      for (const { row } of entries.values()) {
        if (row?.fromId === chatId && row.sourceMessageId === temp) row.sourceMessageId = saved
      }
    }
    const map = links.get(chatId)
    if (temp === saved || !map?.has(temp)) return
    map.set(saved, map.get(temp))
    map.delete(temp)
  }
  function decorate(chatId, messages) {
    const map = links.get(chatId)
    if (!map) return messages
    return messages.map((m) => (map.has(m.id) ? { ...m, relay: { ...map.get(m.id) } } : m))
  }
  const waiting = (chatId) =>
    [...entries.values()].find(
      ({ row }) => row?.state === 'sending' && row.fromId === chatId && row.auto && !row.cancelled,
    )?.row
  function cancelOnNewTurn(chatId) {
    const row = waiting(chatId)
    if (row) {
      row.cancelled = true
      row.reason = '原会话有新消息，已取消自动回传。'
    }
  }
  function terminal(row, turn) {
    if (turn.cancelled || turn.failure) {
      row.state = turn.failure && !turn.stopped ? 'failed' : 'stopped'
      row.reason = turn.stopped ? '已停止回复。' : '请求未完成，请查看对应会话。'
      return true
    }
    if (!turn.output?.trim()) {
      row.state = 'failed'
      row.reason = '未收到公开答复。'
      return true
    }
    return false
  }
  function interrupted(row, reason) {
    row.state = 'completed'
    row.cancelled = true
    row.reason = reason
  }
  async function returnAnswer(row, from, revision, selection, answer) {
    if (answer.length > maxRelay) return interrupted(row, '答复过长，请选中部分内容手动回传。')
    const text = relayText({ agent: row.to, label: providers.label(row.to), quote: answer, returning: true })
    if (text.length > maxRelay) return interrupted(row, '答复过长，请选中部分内容手动回传。')
    await snapshot()
    if (closed || row.cancelled || row.state !== 'sending') {
      if (row.state === 'sending') row.state = 'completed'
      return
    }
    const source = validateEndpoint(from, row.projectId)
    if (busy(from.chatId) || source.row?.revision !== revision)
      return interrupted(row, '原会话已更新，请确认内容后手动回传。')
    await send(
      { ...from, projectId: row.projectId, text },
      {
        selection,
        start(chatId, turn) {
          turn.relayId = row.id
          row.state = 'returning'
          row.returned = true
          mark(chatId, turn.id, row, true)
        },
        finish(turn) {
          if (!terminal(row, turn)) row.state = 'completed'
        },
      },
    )
  }

  async function start(entry, input) {
    const { id, from, to, projectId, quote, note, returnOnce, sourceMessageId } = input
    check(
      fields(input, ['id', 'from', 'to', 'projectId', 'quote', 'note', 'returnOnce', 'sourceMessageId']) &&
        (sourceMessageId === undefined ||
          (typeof sourceMessageId === 'string' && /^[\w:.@-]{1,256}$/.test(sourceMessageId))) &&
        typeof projectId === 'string' &&
        typeof returnOnce === 'boolean' &&
        [quote, note].every((v) => typeof v === 'string' && v.length <= maxRelay && !v.includes('\0')) &&
        (quote.trim() || note.trim()),
      '请填写消息或选择要转发的内容。',
    )
    validateEndpoint(from, projectId)
    validateEndpoint(to, projectId)
    check(from.agent !== to.agent, '请选择另一位 Agent。')
    check(!returnOnce || from.chatId, '自动回传需要已有的原会话。')
    const text = relayText({ agent: from.agent, label: providers.label(from.agent), note, quote })
    check(text.length <= maxRelay, '内容过长，请缩短后发送。')
    const [targetModel, sourceModel] = await Promise.all([
      modelFor(to),
      returnOnce ? modelFor(from) : undefined,
    ])
    // The catalog lookup can take time. Pin both endpoints again at dispatch.
    check(!closed, '工作台正在关闭。', 409)
    const source = validateEndpoint(from, projectId)
    const recipient = validateEndpoint(to, projectId)
    check(!needsContinuation(recipient?.info), '请先续聊该记录，或选择一个新的接收会话。', 409)
    check(!returnOnce || !needsContinuation(source?.info), '请在续聊会话中使用自动回传。', 409)
    check(
      !returnOnce || (!busy(from.chatId) && !waiting(from.chatId)),
      '原会话正在工作，暂时无法自动回传。',
      409,
    )
    const revision = source?.row?.revision
    const row = {
      id,
      projectId,
      from: from.agent,
      fromId: from.chatId,
      to: to.agent,
      toId: to.chatId,
      ...(sourceMessageId && quote.trim() ? { sourceMessageId } : {}),
      started: Date.now(),
      state: 'sending',
      auto: returnOnce,
      returned: false,
    }
    await send(
      { ...to, projectId, text },
      {
        selection: targetModel,
        start(chatId, turn) {
          turn.relayId = row.id
          row.toId = chatId
          entry.row = row
          mark(chatId, turn.id, row, false)
        },
        finish(turn) {
          if (terminal(row, turn)) return
          if (!returnOnce || row.cancelled || closed) {
            row.state = 'completed'
            return
          }
          void returnAnswer(row, from, revision, sourceModel, turn.output).catch(() => {
            interrupted(row, '自动回传未能开始，请检查原会话并手动回传。')
          })
        },
      },
    )
    trim()
    return row
  }

  async function relay(input) {
    check(isUUID(input?.id), '无效的互通编号。')
    const signature = createHash('sha256').update(JSON.stringify(input)).digest('hex')
    let entry = entries.get(input.id)
    if (entry) {
      check(signature === entry.signature, '已发送的内容发生了变化，请重新打开互通。', 409)
    } else {
      entry = { signature }
      entries.set(input.id, entry)
      entry.request = start(entry, input).catch((e) => {
        if (!entry.row) entries.delete(input.id)
        throw e
      })
    }
    return { ...(await entry.request) }
  }

  function cancel(input) {
    check(
      fields(input, ['id', 'projectId', 'mode']) && ['return', 'stop'].includes(input.mode),
      '请选择有效的操作。',
    )
    const row = entries.get(input.id)?.row
    check(row && row.projectId === input.projectId, '找不到这次互通。', 404)
    if (!active(row)) return { ...row }
    if (input.mode === 'return') {
      check(row.auto && row.state === 'sending', '回传已开始，请在对应会话停止。', 409)
      row.cancelled = true
      row.reason = '已取消自动回传。'
    } else {
      const back = row.state === 'returning'
      stop(
        { chatId: back ? row.fromId : row.toId, agent: back ? row.from : row.to, projectId: row.projectId },
        row.id,
      )
      if (active(row)) {
        row.state = 'stopped'
        row.cancelled = true
        row.reason = '已停止互通。'
      }
    }
    return { ...row }
  }
  return {
    relay,
    cancel,
    list,
    decorate,
    reconcile,
    cancelOnNewTurn,
    close() {
      closed = true
    },
  }
}
