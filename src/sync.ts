import { useOptions } from './customize'
import type { Chat } from './store'
import { preferences } from './persistence'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createSyncStore } from './sync-state'
import { accessToken, webEdition } from './browser'
import { providersChanged, installProviders } from './providers'

async function localRequest(path: string, signal: AbortSignal) {
  const init: RequestInit = {
    headers: { 'X-Tandem': accessToken },
    mode: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
  }
  const result = await fetch(path, init)
  // Register agents added in another tab before validating the new index.
  if (webEdition && result.ok && providersChanged(result.headers.get('X-Tandem-Providers'))) {
    const profiles = await fetch('/api/providers', init)
    if (profiles.ok && !signal.aborted) installProviders(await profiles.json())
  }
  return result
}

export function useSync(enabled: boolean, canSelect: (chat: Chat) => boolean) {
  const { poll } = useOptions()
  const test = useRef(canSelect)
  test.current = canSelect
  const [store] = useState(() => createSyncStore(localRequest, preferences, (c) => test.current(c)))
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const working = snapshot.project?.chats.some((chat) => chat.pending) ?? false
  useEffect(() => {
    if (!enabled) return
    store.start()
    return () => store.stop()
  }, [enabled, store])
  useEffect(() => {
    if (!enabled) return
    function refresh() {
      if (!webEdition || !document.hidden) store.poll()
    }
    const timer = window.setInterval(refresh, working ? 750 : poll * 1000)
    if (webEdition) {
      document.addEventListener('visibilitychange', refresh)
      window.addEventListener('online', refresh)
      window.addEventListener('pageshow', refresh)
    }
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('online', refresh)
      window.removeEventListener('pageshow', refresh)
    }
  }, [working, enabled, store, poll])
  return {
    ...snapshot,
    setVisible: store.setVisible,
    selectProject: store.selectProject,
    openChat: store.openChat,
    planDraft: store.planDraft,
    plannedDraft: store.plannedDraft,
    refresh: store.refresh,
  }
}
