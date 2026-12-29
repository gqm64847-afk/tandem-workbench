import type { Chat, Message } from './store.ts'
import { names } from './data.ts'

export function needsContinuation(chat?: Chat) {
  return (
    (chat?.agent === 'agy' && (chat.agySource === 'desktop' || chat.agySource === 'archive')) ||
    (chat?.failureCode === 'AGENT_NO_SESSION' && !!chat.sessionId)
  )
}
export function canContinue(chat: Chat) {
  return needsContinuation(chat) || (!!chat.sessionId && chat.canContinue === true)
}

// Use only the already rendered conversation, never records from the active
// project, the opposite pane, tool events or any referenced file contents.
export function continuationOptions(chat: Chat) {
  const agent = (names[chat.agent] || 'Agent') + '\n'
  const rows = chat.messages.filter(
    (m) =>
      m.id !== chat.failedPromptId &&
      (!chat.failedTurnId || (m.id !== chat.failedTurnId + '-a' && m.retryFor !== chat.failedTurnId)) &&
      (m.role === 'user' || m.role === 'assistant') &&
      !m.example &&
      m.text.trim(),
  )
  const quote = (m: Message, max: number) => {
    const head = m.role === 'user' ? '我\n' : agent
    const text = m.text.trim()
    if (head.length + text.length <= max) return head + text
    const room = max - head.length - 8
    const start = Math.ceil(room * 0.35)
    return (
      head +
      text.slice(0, start).replace(/[\ud800-\udbff]$/, '') +
      '\n…（节选）\n' +
      text.slice(start - room).replace(/^[\udc00-\udfff]/, '')
    )
  }
  let used = 0
  const recent: string[] = []
  for (let i = rows.length - 1; i >= 0 && recent.length < 10 && used < 15500; i--) {
    const text = quote(rows[i], Math.min(5500, 16000 - used))
    recent.unshift(text)
    used += text.length + 2
  }
  // Don't build a second enormous string for an exceptionally long transcript.
  const fullLength = rows.reduce(
    (n, r) => n + r.text.trim().length + (r.role === 'user' ? '我\n' : agent).length + 2,
    -2,
  )
  const all = fullLength > 96000 ? '' : rows.map((r) => quote(r, Infinity)).join('\n\n')
  return {
    count: rows.length,
    all,
    recent: recent.join('\n\n'),
    recentCount: recent.length,
    initial: all && all.length <= 32000 ? ('all' as const) : ('recent' as const),
  }
}
