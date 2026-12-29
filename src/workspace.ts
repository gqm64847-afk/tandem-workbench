import { useState, useSyncExternalStore } from 'react'
import { createWorkspace, type Project } from './store'
import { connected, useNative } from './native'

export type { Agent, Message, Chat, Project } from './store'

export function useWorkspace(seed: Project[]) {
  const [store] = useState(() => createWorkspace(seed))
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const local = useNative()
  return { ...(connected ? local.actions : { ...state, ...store.actions }), local, connected }
}
