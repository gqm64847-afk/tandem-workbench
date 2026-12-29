const meta = (name: string) =>
  typeof document === 'undefined'
    ? undefined
    : document.querySelector<HTMLMetaElement>('meta[name=' + name + ']')?.content

const epoch = meta('tandem-web')
export const webEdition = !!epoch
export const webPicker = webEdition && !!meta('tandem-folder')
export let accessToken = meta('tandem-token') || ''
const accessKey = 'tandem.web.access'
let received = ''
let authorized = false

function readGrant(): string | undefined {
  try {
    const active = JSON.parse(localStorage.getItem(accessKey) || 'null')
    if (active?.epoch === epoch && typeof active.grant === 'string') return active.grant
  } catch {
    // Storage may be unavailable in a private tab. The invitation still works.
  }
}

if (webEdition) {
  document.documentElement.dataset.edition = 'web'
  document.title = 'Tandem · 网页版'
  function consumeInvitation() {
    const fragment = new URLSearchParams(location.hash.slice(1))
    if (!fragment.has('open')) return
    received = fragment.get('open') || ''
    history.replaceState(history.state, '', location.pathname)
  }
  consumeInvitation()
  window.addEventListener('hashchange', () => {
    if (!new URLSearchParams(location.hash.slice(1)).has('open')) return
    consumeInvitation()
    if (!authorized) window.dispatchEvent(new Event('tandem:invite'))
    else void connectBrowser()
  })
  // A lock applies to the whole browser profile, including background tabs.
  window.addEventListener('storage', (event) => {
    if (event.key !== accessKey) return
    if (authorized && !event.newValue) location.reload()
    if (!authorized && readGrant()) location.reload()
  })
  window.addEventListener('pageshow', (event) => {
    if (event.persisted && authorized && !readGrant()) location.reload()
  })
}

export type ConnectionFailure = 'locked' | 'expired' | 'offline'
export class WebStateConflict extends Error {}
export function useInvitation(text: string) {
  const link = text.trim()
  const prefix = location.origin + '/#open='
  if (!link.startsWith(prefix) || !/^[\w-]{43}$/.test(link.slice(prefix.length))) return false
  received = link.slice(prefix.length)
  return true
}

export async function connectBrowser(): Promise<ConnectionFailure | null> {
  const grant = readGrant()
  if (!received && !grant) return 'locked'
  try {
    const res = await fetch('/api/web/connect', {
      method: 'POST',
      body: JSON.stringify({ ticket: received || undefined, grant }),
      headers: { 'Content-Type': 'application/json' },
      mode: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    })
    if (res.status === 403) {
      received = ''
      return 'expired'
    }
    if (!res.ok) return 'offline'
    const result: { token: string; grant: string } = await res.json()
    if (!result.token || !result.grant) return 'offline'
    received = ''
    authorized = true
    accessToken = result.token
    try {
      localStorage.setItem(accessKey, JSON.stringify({ epoch, grant: result.grant }))
    } catch {
      // Keep access in memory until this page closes.
    }
    return null
  } catch {
    return 'offline'
  }
}

export async function browserRequest<T>(path: string, data?: string, keepalive = false): Promise<T> {
  const res = await fetch('/api/web/' + path, {
    method: data ? 'POST' : 'GET',
    body: data,
    headers: { 'Content-Type': 'application/json', 'X-Tandem': accessToken },
    cache: 'no-store',
    mode: 'same-origin',
    redirect: 'error',
    keepalive,
    signal: AbortSignal.timeout(path === 'folder' ? 305000 : 20000),
  })
  const value = await res.json()
  if (!res.ok) {
    if (res.status === 409) throw new WebStateConflict(value.error)
    throw new Error('本机服务未能完成操作。')
  }
  return value as T
}

export async function lockBrowser() {
  await browserRequest('lock', '{}')
  authorized = false
  accessToken = ''
  try {
    localStorage.removeItem(accessKey)
  } finally {
    location.replace(location.origin + '/')
  }
}

export async function pickWebFolder() {
  const result = await browserRequest<{ directory: string }>('folder', '{}')
  return result.directory || null
}
