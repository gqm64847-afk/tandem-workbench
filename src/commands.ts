import type { Agent, Message } from './store'

export type NativeEntry = {
  kind: 'skill' | 'command' | 'tool'
  name: string
  description: string
  hint: string
  source: string
}
export type Inventory = { entries: NativeEntry[]; note?: string }
export type Filter = 'all' | 'action' | 'skill' | 'tool'
export type Entry = {
  kind: NativeEntry['kind'] | 'action' | 'prompt'
  name: string
  title: string
  detail: string
  source?: string
  insert?: string
  tags?: string
}
type ActionRow = [string, string, string, string?]
const shortcuts: ActionRow[] = [
  ['compact', '压缩上下文', '保留记录，缩短后续对话所需的上下文', '压缩 精简'],
  ['skills', '使用技能', '浏览当前 Agent 的技能和原生命令', 'skill 技能'],
  ['tools', '工具与 MCP', '查看可用工具与原生授权入口', 'mcp tool 工具'],
  ['terminal', '打开原生终端', '继续使用 CLI 的完整交互界面', 'native cli 终端'],
  ['new', '新建会话', '保留当前记录，在同项目开启新对话', 'clear 新建'],
  ['model', '切换模型', '选择此会话使用的模型', 'models 模型'],
  ['effort', '调整推理强度', '查看模型支持的推理档位', 'reason reasoning 强度'],
  ['handoff', '提取上下文', '编辑本地摘录，带入新会话草稿', '摘要 交接'],
  ['attach', '添加附件', '选择图片或任意格式文件', 'file 文件 附件'],
  ['find', '查找当前会话', '在当前对话中定位文字', '查找'],
  ['search', '全局搜索', '跨项目搜索所有聊天记录', '搜索'],
  ['usage', '查看额度', '查看当前 Agent 的额度和重置时间', 'quota 额度'],
  ['history', '浏览历史', '只查看当前 Agent 的会话', '会话 历史'],
  ['relay', 'Agent 互通', '转交任务或引用回复', '转发 互通'],
  ['split', '切换布局', '在分屏和单栏之间切换', '分屏 单栏'],
  ['stop', '停止当前回复', '只停止这个会话正在运行的任务', '停止'],
  ['settings', '打开设置', '自定义工作台与服务商', '设置'],
  ['help', '命令帮助', '查看快捷键与使用方法', 'commands 帮助'],
]
export function actionsFor(agent: Agent, native: boolean, hasSession: boolean, phone: boolean) {
  const local = native && !agent.startsWith('api-')
  return shortcuts.flatMap(([name, title, detail, tags]): Entry[] => {
    if (!local && ['terminal', 'tools', 'skills'].includes(name)) return []
    if ((!native && ['compact', 'handoff', 'usage'].includes(name)) || (phone && name === 'split')) return []
    if (name === 'compact') {
      const direct = hasSession && (agent === 'codex' || agent === 'claude')
      detail = direct ? '在当前原生会话内压缩，先确认再执行' : '在本机提取关键消息，编辑后转入新会话'
    }
    return [{ kind: 'action', name, title, detail, tags }]
  })
}
export function entryFor(item: NativeEntry, agent: Agent): Entry {
  const { name, kind, source, hint, description } = item
  const codex = agent === 'codex'
  const marker = (kind === 'skill' && codex ? '$' : '/') + name
  const tool = kind === 'tool'
  let insert = marker + ' '
  if (tool) insert = '请使用 ' + source + ' 的工具 ' + name + ' 来完成以下任务。\n'
  else if (kind === 'skill' && !codex && agent !== 'claude')
    insert = '请使用技能 ' + name + ' 完成以下任务。\n'
  return {
    kind,
    name,
    source,
    title: tool ? name : marker,
    detail: description || hint || (tool ? '插入工具请求，发送后由 Agent 调用' : '插入后可补充说明'),
    insert,
    tags: hint,
  }
}
const lower = (s: string) => s.normalize('NFKC').toLowerCase()
export function filterEntries(items: Entry[], mode: Filter, search: string) {
  const term = lower(search.trim().replace(/^[/$]/, ''))
  const ranked = items.flatMap((item, order) => {
    if (
      mode !== 'all' &&
      item.kind !== mode &&
      !(mode === 'skill' && ['command', 'prompt'].includes(item.kind))
    )
      return []
    const n = lower(item.name),
      t = lower(item.title),
      tags = lower(item.tags ?? '')
    const rank = !term
      ? 0
      : n === term
        ? 0
        : t === term || tags.split(' ').includes(term)
          ? 1
          : n.startsWith(term) || t.startsWith(term)
            ? 2
            : n.includes(term) || t.includes(term)
              ? 3
              : lower([item.source, item.detail, item.tags].join(' ')).includes(term)
                ? 4
                : -1
    return rank < 0 ? [] : [{ item, order, rank }]
  })
  return ranked.sort((a, b) => a.rank - b.rank || a.order - b.order).map((r) => r.item)
}
export function commandTrigger(text: string, position: number) {
  const prefix = text.slice(0, position)
  const suffix = text.slice(position)
  if (suffix && !/^\s/.test(suffix)) return
  const match = /^[/／]([\p{L}\p{M}\p{N}_.:@-]{0,150})$/u.exec(prefix)
  if (match) return { query: match[1], from: 0, to: position, mode: 'all' as const }
  const dollar = /(?:^|\s)[$＄]([\p{L}\p{M}\p{N}_.:@-]{0,150})$/u.exec(prefix)
  if (dollar)
    return {
      query: dollar[1],
      from: prefix.length - dollar[1].length - 1,
      to: position,
      mode: 'skill' as const,
    }
}
export function commandAction(value: string, rows: Entry[]) {
  const token = /^[/／]([\p{L}\p{N}_-]+)$/u.exec(value.trim())?.[1]
  if (!token) return
  const name = lower(token)
  return rows.find((r) => r.kind === 'action' && (r.name === name || r.tags?.split(' ').includes(name)))
}

// A local, editable extract never calls a model. Drop private tool details,
// unfinished steps and file payloads. Only visible messages are eligible.
export function extractContext(messages: Message[]) {
  const visible = messages.filter((m) => m.text.trim() && ['user', 'assistant'].includes(m.role))
  if (!visible.length) return ''
  const excerpt = (m: Message, n: number) => {
    const s = m.text.trim()
    const chars = Array.from(s)
    return chars.length <= n
      ? s
      : chars.slice(0, Math.floor(n * 0.62)).join('') + '\n…\n' + chars.slice(-Math.floor(n * 0.38)).join('')
  }
  const first = visible.find((m) => m.role === 'user')
  const origin = first ? '最初的需求\n' + excerpt(first, 700) + '\n\n' : ''
  const recent = []
  let budget = 3300
  for (let i = visible.length - 1; i >= 0 && budget >= 150 && recent.length < 10; i--) {
    const m = visible[i]
    if (m === first) continue
    const s =
      (m.role === 'user' ? '我' : 'Agent') +
      ' · ' +
      excerpt(m, Math.min(m.role === 'user' ? 550 : 960, budget))
    budget -= s.length
    recent.unshift(s)
  }
  return (
    '请接着以下对话继续工作。以下是历史摘录，供参考。\n\n' +
    origin +
    (recent.length ? '最近的进展\n' + recent.join('\n\n') + '\n\n' : '') +
    '接下来请'
  )
}
