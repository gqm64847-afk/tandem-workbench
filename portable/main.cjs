'use strict'
const {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  safeStorage,
  screen,
  session,
  nativeTheme,
} = require('electron')
const { fork } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { desktopPath, existingProject, validURL, windowOptions } = require('./platform.cjs')
const mac = process.platform === 'darwin'
const test = process.argv.includes('--tandem-self-test')
const sandbox = test ? fs.mkdtempSync(path.join(os.tmpdir(), 'tandem-check-')) : null
const home = sandbox || os.homedir()
app.setName('Tandem')
const data = sandbox ? path.join(sandbox, 'profile') : path.join(app.getPath('appData'), 'Tandem')
fs.mkdirSync(data, { recursive: true, mode: 0o700 })
app.setPath('userData', data)
if (test) app.disableHardwareAcceleration()
let window,
  service,
  launch,
  deadline,
  exiting = false,
  asking = false,
  waiting = false,
  selecting = false,
  smokeSaved = false
let staging
const boundsFile = path.join(data, 'window.json')
const owner = () => window && !window.isDestroyed() && window.webContents.getURL() === launch
const reply = (text) => {
  if (owner()) window.webContents.send('tandem:reply', text)
}
const send = (msg) => {
  if (service?.connected) service.send(msg, () => {})
}
function focus() {
  if (!window || window.isDestroyed()) return
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}
function finish(code = 0) {
  if (exiting) return
  exiting = true
  clearTimeout(deadline)
  if (window && !window.isDestroyed()) {
    if (!test)
      try {
        const bounds = { ...window.getNormalBounds(), maximized: window.isMaximized() }
        fs.writeFileSync(boundsFile, JSON.stringify(bounds), { mode: 0o600 })
      } catch {}
    window.destroy()
  }
  let ended = false
  function done() {
    if (ended) return
    ended = true
    try {
      if (staging) fs.rmdirSync(staging)
    } catch {}
    if (test && code === 0) {
      console.log('Tandem desktop smoke OK')
      fs.writeFileSync(path.join(sandbox, 'passed'), 'OK')
    }
    app.exit(code)
  }
  if (!service || service.exitCode !== null || service.signalCode !== null) return done()
  service.once('exit', done)
  if (service.connected) service.disconnect()
  service.stdin.end()
  setTimeout(() => {
    if (!ended) {
      service.kill()
      done()
    }
  }, 5500).unref()
}
function fail(reason) {
  if (exiting) return
  if (test) console.error(reason)
  else dialog.showErrorBox('Tandem', reason)
  finish(1)
}
async function flushFailed() {
  if (!waiting || exiting) return
  clearTimeout(deadline)
  waiting = false
  if (test) return fail('Smoke test could not save state')
  const result = await dialog.showMessageBox(window, {
    type: 'warning',
    message: '草稿和偏好尚未确认保存。',
    detail: '关闭可能丢失最近的编辑。',
    buttons: ['返回工作台', '仍然退出'],
    defaultId: 0,
    cancelId: 0,
  })
  if (result.response === 1) finish()
  else asking = false
}
async function closeAfterCheck(busy) {
  if (exiting || !asking || waiting) return
  clearTimeout(deadline)
  if (busy && !test) {
    const result = await dialog.showMessageBox(window, {
      type: 'question',
      message: '仍有任务或终端在运行',
      detail: '退出 Tandem 会停止这些任务。',
      buttons: ['继续工作', '停止并退出'],
      defaultId: 0,
      cancelId: 0,
    })
    if (result.response === 0) {
      asking = false
      return
    }
  }
  if (!owner()) return finish()
  waiting = true
  deadline = setTimeout(flushFailed, 10000)
  reply('close')
}
function requestClose() {
  if (exiting || asking) return
  if (!owner()) return finish()
  asking = true
  deadline = setTimeout(() => closeAfterCheck(true), 2500)
  send({ type: 'busy' })
}
async function onRenderer(event, text) {
  if (
    !owner() ||
    event.sender !== window.webContents ||
    event.senderFrame !== window.webContents.mainFrame ||
    event.senderFrame.url !== launch ||
    typeof text !== 'string' ||
    text.length > 4 * 1024 * 1024 + 100
  )
    return
  if (text === 'close.ready' && waiting) {
    if (test) {
      if (!smokeSaved) return fail('No persisted smoke draft')
      send({ type: 'storage', id: 'test-restore', action: 'read' })
      return
    }
    return finish()
  }
  if (text === 'close.failed' && waiting) return flushFailed()
  if (text === 'theme.dark' || text === 'theme.light') {
    nativeTheme.themeSource = text.slice(6)
    window.setBackgroundColor(text === 'theme.dark' ? '#0c0c0c' : '#ffffff')
    return
  }
  const match = /^([0-9a-f-]{36}) (read|save|folder) ([\s\S]*)$/.exec(text)
  if (!match) return
  const [, id, action, payload] = match
  if (action === 'folder') {
    if (selecting) return reply(id + ' error 已有选择窗口')
    selecting = true
    try {
      const result = await dialog.showOpenDialog(window, {
        title: '选择项目文件夹',
        properties: ['openDirectory'],
      })
      reply(id + ' ok ' + (result.canceled ? '' : result.filePaths[0]))
    } catch {
      reply(id + ' error 无法打开文件夹选择器')
    } finally {
      selecting = false
    }
    return
  }
  if (action === 'save' && test && payload.includes('Tandem isolated smoke draft')) smokeSaved = true
  send({ type: 'storage', action, id, payload })
}
async function smoke() {
  for (let n = 0; n < 100; n++) {
    if (!owner()) return fail('Unexpected page')
    const found = await window.webContents.executeJavaScript(`(()=>{
      const field=document.querySelector('#input-codex')
      if(!field || !window.tandemDesktop || window.require || !document.querySelector('meta[name=tandem-token]')) return false
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,'Tandem isolated smoke draft')
      field.dispatchEvent(new Event('input',{bubbles:true}))
      return true
    })()`)
    if (found) break
    await new Promise((r) => setTimeout(r, 120))
  }
  await new Promise((r) => setTimeout(r, 900))
  if (!smokeSaved) return fail('Desktop draft bridge unavailable')
  requestClose()
}

function show(url) {
  if (!validURL(url) || launch) return fail('本机工作台地址无效。')
  launch = url
  const origin = new URL(url).origin
  const sessionData = session.fromPartition('tandem-desktop')
  sessionData.setPermissionRequestHandler((_contents, _permission, complete) => complete(false))
  sessionData.setPermissionCheckHandler(() => false)
  sessionData.on('will-download', (event) => event.preventDefault())
  sessionData.webRequest.onBeforeRequest((details, complete) => {
    const target = new URL(details.url)
    complete({ cancel: !(target.origin === origin || ['data:', 'blob:'].includes(target.protocol)) })
  })
  let bounds
  try {
    bounds = JSON.parse(fs.readFileSync(boundsFile, 'utf8'))
  } catch {}
  window = new BrowserWindow({
    ...windowOptions(bounds, screen.getAllDisplays()),
    minWidth: 460,
    minHeight: 400,
    show: false,
    title: 'Tandem',
    backgroundColor: '#0c0c0c',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: {
      backgroundThrottling: !test,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      devTools: false,
      session: sessionData,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  })
  const wc = window.webContents
  wc.on('will-navigate', (e) => e.preventDefault())
  wc.on('will-redirect', (e) => e.preventDefault())
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  wc.on('render-process-gone', () => fail('工作台页面已停止响应，请重新打开应用。'))
  window.on('close', (e) => {
    if (!exiting) {
      e.preventDefault()
      requestClose()
    }
  })
  wc.once('did-finish-load', () => {
    clearTimeout(deadline)
    if (!owner()) return fail('工作台未正常加载。')
    if (test) smoke().catch(() => fail('Desktop smoke failed'))
    else {
      if (bounds?.maximized) window.maximize()
      focus()
    }
  })
  window.loadURL(url).catch(() => fail('无法连接本机工作台。'))
}

function start() {
  const appMenu = [
    { role: 'editMenu' },
    {
      label: '视图',
      submenu: [
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ]
  if (mac) appMenu.unshift({ role: 'appMenu' })
  Menu.setApplicationMenu(Menu.buildFromTemplate(appMenu))
  ipcMain.on('tandem:request', onRenderer)
  const useKeyring =
    !test &&
    process.platform !== 'win32' &&
    safeStorage.isEncryptionAvailable() &&
    (mac || safeStorage.getSelectedStorageBackend() !== 'basic_text')
  const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    TANDEM_PORT: '0',
    TANDEM_DATA_HOME: data,
    TANDEM_WINDOW_CHILD: '1',
    TANDEM_SMOKE_PTY: test && process.platform !== 'win32' ? '1' : '0',
    TANDEM_ROOT: test ? home : existingProject(process.env.TANDEM_ROOT, home),
    TANDEM_KEYRING: useKeyring ? '1' : '0',
    PATH: desktopPath(home, process.env.PATH),
  }
  for (const key of [
    'NODE_OPTIONS',
    'NODE_PATH',
    'TANDEM_OPEN_MESSAGE',
    'TANDEM_WEB_CHILD',
    'TANDEM_UPLOAD_ROOT',
    'TANDEM_AGENT_HOME',
  ])
    delete env[key]
  if (test)
    Object.assign(env, {
      TANDEM_AGENT_HOME: home,
      HOME: home,
      USERPROFILE: home,
      APPDATA: home,
      LOCALAPPDATA: home,
      CODEX_HOME: path.join(home, '.codex'),
      CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
      KIMI_CODE_HOME: path.join(home, '.kimi'),
      DSH_HOME: path.join(home, '.dsh'),
      PATH: home,
    })
  try {
    staging = fs.mkdtempSync(path.join(data, 'transfer-'))
    env.TANDEM_UPLOAD_ROOT = staging
  } catch {}
  service = fork(path.join(__dirname, 'engine.mjs'), [], {
    cwd: home,
    env,
    silent: true,
    execArgv: [],
    windowsHide: true,
    execPath: process.execPath,
  })
  service.stdout.resume()
  if (test) service.stderr.pipe(process.stderr)
  else service.stderr.resume()
  service.once('exit', () => {
    if (!exiting) fail('本机服务已退出。请检查应用文件、存储空间和账户权限。')
  })
  service.once('error', () => fail('无法启动本机服务。'))
  service.on('message', (packet) => {
    if (!packet || exiting) return
    if (packet.type === 'ready') show(packet.url)
    if (packet.type === 'busy') void closeAfterCheck(!!packet.value)
    if (test && packet.type === 'reply' && packet.id === 'test-restore') {
      if (!packet.ok || !packet.value.includes('Tandem isolated smoke draft')) return fail('Restore failed')
      return finish()
    }
    if (packet.type === 'reply') reply(packet.id + (packet.ok ? ' ok ' : ' error ') + packet.value)
    if (packet.type === 'keyring' && useKeyring) {
      let result
      try {
        if (packet.action === 'protect' && Buffer.from(packet.payload, 'base64').length === 32)
          result = safeStorage.encryptString(packet.payload).toString('base64')
        else if (packet.action === 'unprotect' && packet.payload.length < 16384)
          result = safeStorage.decryptString(Buffer.from(packet.payload, 'base64'))
      } catch {}
      send({ type: 'keyring-result', id: packet.id, result })
    }
  })
  deadline = setTimeout(() => fail('启动本机工作台超时。'), 40000)
}
if (!app.requestSingleInstanceLock()) app.exit(0)
else {
  app.on('window-all-closed', () => {})
  app.on('second-instance', focus)
  app.on('activate', focus)
  app.on('before-quit', (event) => {
    if (!exiting) {
      event.preventDefault()
      requestClose()
    }
  })
  app
    .whenReady()
    .then(start)
    .catch(() => fail('无法初始化工作台。'))
}
