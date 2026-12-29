import { useSyncExternalStore } from 'react'
import type { Agent } from './store'
import { preferences } from './persistence'

export const commands = {
  search: ['搜索会话', 'Ctrl+KeyK'],
  palette: ['命令与技能', 'Ctrl+Slash'],
  terminal: ['原生终端', 'Alt+KeyT'],
  find: ['查找当前会话', 'Ctrl+KeyF'],
  newChat: ['新建会话', 'Alt+KeyN'],
  relay: ['转发选中文字或最近回复', 'Alt+KeyM'],
  split: ['切换单栏与分屏', 'Ctrl+Shift+KeyL'],
  left: ['聚焦左栏', 'Alt+Digit1'],
  right: ['聚焦右栏', 'Alt+Digit2'],
  back: ['后退', 'Alt+ArrowLeft'],
  next: ['前进', 'Alt+ArrowRight'],
  settings: ['打开设置', 'Ctrl+Comma'],
} as const
export type Command = keyof typeof commands
export const commandIds = Object.keys(commands) as Command[]
export type ModelDefaults = { model?: string; effort?: string }
export type Prompt = { id: string; scope: Agent | 'all'; label: string; text: string }
export type Options = {
  prompts: Prompt[]
  font: number
  code: number
  line: number
  width: number
  side: number
  dense: boolean
  wrap: boolean
  reduced: boolean
  times: boolean
  quota: boolean
  activity: boolean
  slash: boolean
  dollar: boolean
  mention: boolean
  starters: boolean
  poll: number
  hidden: Agent[]
  order: Agent[]
  models: Partial<Record<Agent, ModelDefaults>>
  keys: Partial<Record<Command, string>>
}
export const defaults: Options = {
  prompts: [],
  font: 0,
  code: 13,
  line: 1.76,
  width: 860,
  side: 0,
  dense: false,
  wrap: false,
  reduced: false,
  times: true,
  quota: true,
  activity: true,
  slash: true,
  dollar: true,
  mention: true,
  starters: true,
  poll: 2,
  hidden: [],
  order: [],
  models: {},
  keys: {},
}
const storage = 'tandem.custom.v1'
let value: Options | undefined
const subscribers = new Set<() => void>()
const keyPattern =
  /^(?:Ctrl\+(?:Alt\+)?|Alt\+)(?:Shift\+)?(?:Key[A-Z]|Digit[0-9]|Arrow(?:Left|Right|Up|Down)|Comma|Period|Slash|BracketLeft|BracketRight|Semicolon|Backslash|Minus|Equal)$/
const isAgent = (s: unknown): s is Agent => typeof s === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(s)
export function validateSettings(raw: unknown): Options {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('无效的偏好设置。')
  const v = raw as Options
  const result = { ...defaults, models: {} as Options['models'], keys: {} as Options['keys'] }
  const num = (n: number, min: number, max: number, fallback: number) =>
    Number.isFinite(n) && n >= min && n <= max ? n : fallback
  result.font = num(v.font, 12, 22, 0)
  result.code = num(v.code, 11, 20, 13)
  result.line = num(v.line, 1.35, 2.2, 1.76)
  result.width = num(v.width, 580, 1400, 860)
  result.side = num(v.side, 210, 368, 0)
  result.poll = [2, 5, 15, 30, 60].includes(v.poll) ? v.poll : 2
  for (const k of [
    'dense',
    'wrap',
    'reduced',
    'times',
    'quota',
    'activity',
    'mention',
    'slash',
    'dollar',
    'starters',
  ] as const)
    if (typeof v[k] === 'boolean') result[k] = v[k]
  for (const k of ['order', 'hidden'] as const)
    if (Array.isArray(v[k])) result[k] = [...new Set(v[k].filter(isAgent))]
  for (const [k, m] of Object.entries(v.models ?? {})) {
    if (!isAgent(k) || !m || typeof m !== 'object') continue
    result.models[k] = {
      model: typeof m.model === 'string' ? m.model : undefined,
      effort: typeof m.effort === 'string' ? m.effort : undefined,
    }
  }
  const seen = new Set<string>()
  if (Array.isArray(v.prompts))
    result.prompts = v.prompts.filter((p) => {
      if (
        !p ||
        typeof p.id !== 'string' ||
        !p.id ||
        seen.has(p.id) ||
        !isAgent(p.scope) ||
        typeof p.text !== 'string' ||
        !p.text.trim() ||
        typeof p.label !== 'string' ||
        !p.label.trim()
      )
        return false
      seen.add(p.id)
      return true
    })
  const used = new Set<string>()
  for (const k of commandIds) {
    const combo = v.keys?.[k]
    if (typeof combo === 'string' && keyPattern.test(combo)) result.keys[k] = combo
    const hotkey = result.keys[k] || commands[k][1]
    if (used.has(hotkey)) throw Error('快捷键有冲突。')
    used.add(hotkey)
  }
  return result
}
export function options() {
  if (!value) {
    try {
      value = validateSettings(JSON.parse(preferences.getItem(storage) || '{}'))
    } catch {
      value = defaults
    }
  }
  return value
}
export function configure(patch: Partial<Options>) {
  const next = validateSettings({ ...options(), ...patch })
  try {
    preferences.setItem(storage, JSON.stringify(next))
  } catch {
    /* Local storage may be disabled. */
  }
  value = next
  subscribers.forEach((fn) => fn())
}
export function useOptions() {
  return useSyncExternalStore((fn) => {
    subscribers.add(fn)
    return () => {
      subscribers.delete(fn)
    }
  }, options)
}
export function orderedAgents(ids: readonly Agent[], o = options()) {
  return [...new Set([...o.order.filter((id) => ids.includes(id)), ...ids])]
}
export function visibleAgents(ids: readonly Agent[], o = options()) {
  const all = orderedAgents(ids, o)
  const visible = all.filter((a) => !o.hidden.includes(a))
  return visible.length >= 2 ? visible : [...new Set([...visible, ...all.slice(0, 2)])].slice(0, 2)
}
export function revealAgent(a: Agent) {
  const old = options().hidden
  if (old.includes(a)) configure({ hidden: old.filter((id) => id !== a) })
}
export function shortcutFor(k: Command) {
  return options().keys[k] || commands[k][1]
}
export function comboOf(e: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'code'>) {
  const combo = [(e.ctrlKey || e.metaKey) && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.code]
    .filter(Boolean)
    .join('+')
  return keyPattern.test(combo) ? combo : ''
}
export function shortcutText(k: Command) {
  const labels: Record<string, string> = {
    ...(typeof navigator !== 'undefined' && /Mac/.test(navigator.platform) ? {Ctrl:'⌘',Alt:'⌥', Shift:'⇧'} : {}),
    ArrowLeft: '←',
    ArrowRight: '→',
    ArrowUp: '↑',
    ArrowDown: '↓',
    Comma: ',',
    Period: '.',
    Slash: '/',
    BracketLeft: '[',
    BracketRight: ']',
    Semicolon: ';',
    Backslash: '\\',
    Minus: '-',
    Equal: '=',
  }
  return shortcutFor(k)
    .split('+')
    .map((key) => labels[key] || key.replace(/^(Key|Digit)/, ''))
    .join(' ')
}
