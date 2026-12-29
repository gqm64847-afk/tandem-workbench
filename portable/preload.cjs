'use strict'
const { contextBridge, ipcRenderer } = require('electron')
if (
  process.isMainFrame &&
  location.protocol === 'http:' &&
  location.hostname === '127.0.0.1' &&
  location.pathname === '/' &&
  /^\?launch=[\w-]{43}$/.test(location.search)
) {
  const listeners = new Set()
  ipcRenderer.on('tandem:reply', (_event, data) => {
    if (typeof data === 'string') for (const fn of listeners) fn({ data })
  })
  contextBridge.exposeInMainWorld('tandemDesktop', {
    postMessage(text) {
      if (typeof text === 'string' && text.length <= 4 * 1024 * 1024 + 100)
        ipcRenderer.send('tandem:request', text)
    },
    addEventListener(name, fn) {
      if (name === 'message' && typeof fn === 'function' && !listeners.size) listeners.add(fn)
    },
  })
}
