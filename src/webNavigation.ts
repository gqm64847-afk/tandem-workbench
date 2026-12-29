import { useLayoutEffect, useRef, useState } from 'react'
import { webEdition } from './browser'
import { stableId } from './persistence'
import type { Chat, Agent } from './store'

export type Visit = { project: string; first: Agent; second: Agent; focus: Agent; active: string[] }
export type LinkTarget = { chat: string; message?: string }
type Entry = { tandem: string; position: number; visit: Visit }

function target(): LinkTarget | undefined {
  if (!webEdition || location.hash.length > 4096) return
  const params = new URLSearchParams(location.hash.slice(1))
  const chat = params.get('chat')
  const message = params.get('message') || undefined
  if (chat && /^[a-z][\w-]*:[^\s\x00-\x1f]+$/.test(chat)) return { chat, message }
}

function webLink(chat: Chat, message?: string) {
  const params = new URLSearchParams({ chat: stableId(chat) })
  if (message) params.set('message', message)
  return location.origin + '/#' + params
}

export function openWebChat(chat: Chat) {
  window.open(webLink(chat), '_blank', 'noopener,noreferrer')
}

export async function copyWebLink(chat: Chat, toast: (message: string) => void, message?: string) {
  try {
    await navigator.clipboard.writeText(webLink(chat, message))
    toast(message ? '已复制本机消息链接' : '已复制本机会话链接')
  } catch {
    toast('请允许访问剪贴板后重试')
  }
}

// Browser entries contain opaque ids and the two panel choices only. No
// conversation text, search strings or authorization appears in history.
export function useWebNavigation(visit: Visit, restore: (v: Visit) => void) {
  const ready = webEdition && !!visit.project
  const [link, setLink] = useState(target)
  const [cursor, setCursor] = useState({ index: 0, end: 0 })
  const latest = useRef(restore)
  latest.current = restore
  const flow = useRef('')
  const key = ready ? JSON.stringify(visit) : ''
  const first = useRef(true)
  const ignore = useRef(false)
  useLayoutEffect(() => {
    if (!ready) return
    const initial = history.state as Entry | null
    if (initial?.tandem && initial.visit && Number.isSafeInteger(initial.position)) {
      flow.current = initial.tandem
      let end = initial.position
      try {
        end = Math.max(end, Number(sessionStorage.getItem('tandem.history.' + flow.current)) || 0)
      } catch {}
      setCursor({ index: initial.position, end })
      if (!target()) {
        ignore.current = true
        latest.current(initial.visit)
      }
    } else flow.current = crypto.randomUUID()

    function back(event: PopStateEvent) {
      const item = event.state as Entry | null
      if (item?.tandem !== flow.current || !item.visit) return
      setCursor((previous) => ({ index: item.position, end: Math.max(item.position, previous.end) }))
      setLink(target())
      latest.current(item.visit)
    }
    function hashChange() {
      const next = target()
      if (!next) return
      setLink(next)
      if (!history.state) {
        setCursor((old) => ({ index: old.index + 1, end: old.index + 1 }))
      }
    }
    window.addEventListener('popstate', back)
    window.addEventListener('hashchange', hashChange)
    return () => {
      window.removeEventListener('popstate', back)
      window.removeEventListener('hashchange', hashChange)
    }
  }, [ready])

  useLayoutEffect(() => {
    if (!ready) return
    if (ignore.current) {
      ignore.current = false
      return
    }
    const entry: Entry = { tandem: flow.current, position: cursor.index, visit }
    if (!first.current && !link && history.state?.position !== cursor.index)
      history.replaceState(entry, '', '/')
    else history.replaceState(entry, '')
    first.current = false
  }, [ready, key, cursor.index, link])

  function record() {
    if (!ready || link) return
    const position = cursor.index + 1
    history.pushState({ tandem: flow.current, position, visit }, '', '/')
    setCursor({ index: position, end: position })
    try {
      sessionStorage.setItem('tandem.history.' + flow.current, String(position))
    } catch {}
  }
  return {
    record,
    link,
    consume: () => setLink(undefined),
    hasBack: cursor.index > 0,
    hasNext: cursor.index < cursor.end,
    travel(previous: boolean) {
      if (previous && cursor.index > 0) history.back()
      if (!previous && cursor.index < cursor.end) history.forward()
    },
  }
}
