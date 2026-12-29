import { useCallback, useEffect, useRef, useState } from 'react'
import { providerIds, type Agent } from './store'

export type Model = {
  id: string
  label: string
  description?: string
  efforts?: string[]
  defaultEffort?: string
}
export type Quota = { label: string; group?: string; models?: string[]; remaining: number; resetAt?: number }
export type Catalog = {
  models: Model[]
  defaultId?: string
  quotas: Quota[]
  note?: string
  source: string
  checkedAt: number
}
type Request = <T>(path: string) => Promise<T>
type State = { data?: Catalog; refreshing?: boolean; failed?: boolean }

export function useCatalogs(connected: boolean, request: Request) {
  const [items, setItems] = useState<Partial<Record<Agent, State>>>({})
  const inflight = useRef(new Set<Agent>())
  const refresh = useCallback(
    async (agent: Agent, force = true) => {
      if (!connected || inflight.current.has(agent)) return
      inflight.current.add(agent)
      setItems((old) => ({ ...old, [agent]: { ...old[agent], refreshing: true } }))
      try {
        const data = await request<Catalog>('catalog?agent=' + agent + (force ? '&refresh=1' : ''))
        setItems((old) => ({ ...old, [agent]: { data } }))
      } catch {
        setItems((old) => ({ ...old, [agent]: { failed: true } }))
      } finally {
        inflight.current.delete(agent)
      }
    },
    [connected, request],
  )
  useEffect(() => {
    if (!connected) return
    function load() {
      if (!document.hidden) for (const id of providerIds) void refresh(id, false)
    }
    load()
    const timer = setInterval(load, 125000)
    document.addEventListener('visibilitychange', load)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', load)
    }
  }, [connected, refresh])
  return { items, refresh }
}
