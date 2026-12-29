// The host only accepts these operations from the app's own top-level launch URL.
type WebView = {
  postMessage(message: string): void
  addEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void
}

const host =
  typeof window !== 'undefined' &&
  window.location.origin.startsWith('http://127.0.0.1:') &&
  window.location.pathname === '/' &&
  /^\?launch=[\w-]{43}$/.test(window.location.search)
    ? ((window as Window & { tandemDesktop?: WebView }).tandemDesktop ??
      (window as Window & { chrome?: { webview?: WebView } }).chrome?.webview)
    : undefined

export const isDesktop = !!host
export const macDesktop = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform)
const requests = new Map<string, (ok: boolean, value: string) => void>()
const maxBytes = 4 * 1024 * 1024

function invoke(action: 'read' | 'save' | 'folder', data = '') {
  return new Promise<string>((resolve, reject) => {
    if (!host) return reject(new Error('请在 Tandem 桌面版中使用此功能。'))
    const id = crypto.randomUUID()
    const timer =
      action === 'folder'
        ? undefined
        : setTimeout(() => {
            requests.delete(id)
            reject(new Error('本地存储未响应，请重新打开工作台。'))
          }, 6000)
    requests.set(id, (ok, value) => {
      clearTimeout(timer)
      requests.delete(id)
      if (ok) resolve(value)
      else reject(new Error(value))
    })
    try {
      host.postMessage(id + ' ' + action + ' ' + data)
    } catch {
      requests.get(id)?.(false, '无法与桌面窗口通信。')
    }
  })
}

export async function chooseFolder(): Promise<string | null> {
  return host ? (await invoke('folder')) || null : null
}

export async function loadDesktopState(): Promise<unknown> {
  if (!host) return null
  const data = await invoke('read')
  return data ? JSON.parse(data) : null
}

// Keep just the latest immutable snapshot while typing. Each batch gets the
// acknowledgement of the actual atomic write, including during window close.
let pending: { state: object; resolve: () => void; reject: (error: unknown) => void } | undefined
let saved = Promise.resolve()
let timer: ReturnType<typeof setTimeout>
let deadline: ReturnType<typeof setTimeout>

function flush() {
  if (!pending) return
  const batch = pending
  pending = undefined
  clearTimeout(timer)
  clearTimeout(deadline)
  try {
    const data = JSON.stringify(batch.state)
    if (!data?.startsWith('{')) throw new Error('无法保存此格式的工作台数据。')
    if (data.length > maxBytes || new TextEncoder().encode(data).length > maxBytes)
      throw new Error('本机草稿和偏好已超过 4 MB，请清理不用的草稿。')
    invoke('save', data).then(batch.resolve, batch.reject)
  } catch (error) {
    batch.reject(error)
  }
}

export function saveDesktopState(state: object): Promise<void> {
  if (!host) return Promise.resolve()
  if (!pending) {
    saved = new Promise<void>((resolve, reject) => {
      pending = { state, resolve, reject }
    })
    deadline = setTimeout(flush, 1000)
  } else {
    pending.state = state
  }
  clearTimeout(timer)
  timer = setTimeout(flush, 150)
  return saved
}

async function close() {
  try {
    let committing: Promise<void>
    do {
      flush()
      committing = saved
      await committing
    } while (committing !== saved)
    host?.postMessage('close.ready')
  } catch {
    host?.postMessage('close.failed')
  }
}

host?.addEventListener('message', ({ data }) => {
  if (typeof data !== 'string') return
  if (data === 'close') return void close()
  const [id, status] = data.split(' ', 2)
  if (status !== 'ok' && status !== 'error') return
  requests.get(id)?.(status === 'ok', data.slice(id.length + status.length + 2))
})

if (host && typeof MutationObserver !== 'undefined') {
  const root = document.documentElement
  const syncTheme = () => host.postMessage(root.dataset.theme === 'light' ? 'theme.light' : 'theme.dark')
  new MutationObserver(syncTheme).observe(root, { attributeFilter: ['data-theme'] })
  syncTheme()
}
