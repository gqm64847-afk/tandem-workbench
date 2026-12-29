import { useSyncExternalStore } from 'react'
import { providerIds, builtins, acpIds, type Agent, type ApiAgent } from './store'
import { names, shortNames } from './data'

export type Protocol = 'chat' | 'messages' | 'responses'
export type Profile = {
  id: ApiAgent
  name: string
  alias: string
  color: string
  brand: string
  protocol: Protocol
  base: string
  auth: 'bearer' | 'x-api-key' | 'api-key' | 'none'
  hasKey: boolean
  model: string
  models: string[]
  system: string
  temperature: number | null
  maxTokens: number | null
  context: number
  stream: boolean
  reasoning: boolean
  enabled: boolean
}
export type AgentExtensions = {
  revision?: string
  profiles: Profile[]
  native: { id: (typeof acpIds)[number]; installed: boolean }[]
  warning?: string
  saved?: ApiAgent
  retained?: boolean
}
export const providerSupport =
  typeof document !== 'undefined' && !!document.querySelector('meta[name=tandem-providers]')
let data: AgentExtensions = { profiles: [], native: [] }
export const providersChanged = (revision: string | null) => !!revision && revision !== data.revision
const listeners = new Set<() => void>()
export const profileFor = (id: Agent) =>
  id.startsWith('api-') ? data.profiles.find((p) => p.id === id) : undefined
export const isAcp = (id: Agent) => acpIds.some((a) => a === id)
export function useProviderHub() {
  return useSyncExternalStore(
    (callback) => {
      listeners.add(callback)
      return () => {
        listeners.delete(callback)
      }
    },
    () => data,
  )
}

export function contrastInk(color: string) {
  const rgb = [1, 3, 5]
    .map((n) => parseInt(color.slice(n, n + 2), 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)))
  return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722 > 0.179 ? '#080808' : '#fff'
}
export function installProviders(next: AgentExtensions) {
  const agents: Agent[] = [...builtins]
  for (const item of next.native) if (acpIds.includes(item.id)) agents.push(item.id)
  const colors = []
  for (const p of next.profiles) {
    if (!/^api-[0-9a-f-]{36}$/.test(p.id) || !/^#[a-f0-9]{6}$/i.test(p.color)) throw Error('服务商数据无效。')
    agents.push(p.id)
    names[p.id] = p.name
    shortNames[p.id] = Array.from(p.name).slice(0, 14).join('')
    colors.push(
      '.' +
        p.id +
        '{--agent:' +
        p.color +
        ';--send:' +
        p.color +
        ';--tint:color-mix(in srgb,var(--agent) 13%,transparent);--arrow:' +
        contrastInk(p.color) +
        '}',
    )
  }
  const style =
    document.getElementById('provider-colors') ?? document.head.appendChild(document.createElement('style'))
  style.id = 'provider-colors'
  style.textContent = colors.join('\n')
  providerIds.splice(0, providerIds.length, ...agents)
  data = next
  listeners.forEach((fn) => fn())
}
export async function bootstrapProviders(request: <T>(path: string) => Promise<T>) {
  if (!providerSupport) return
  try {
    installProviders(await request<AgentExtensions>('providers'))
  } catch {
    data = { ...data, warning: '服务商设置读取失败，请重新打开工作台。' }
  }
}
