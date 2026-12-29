import { bootstrapProviders } from './providers'
import { prepareDesktop } from './persistence'
import { connected, request } from './native'
import { createRoot } from 'react-dom/client'
import { IconContext } from '@phosphor-icons/react'
import App from './App'
import { Brand } from './ui'
import { webEdition, connectBrowser } from './browser'
import { BrowserGate } from './BrowserGate'
import './theme.css'
import './shell.css'
import './chat.css'
import './preview.css'
import './native.css'
import './rich.css'
import './controls.css'
import './workbench.css'
import './preferences.css'
import './commands.css'
import './browser.css'

async function start() {
  const root = createRoot(document.getElementById('root')!)
  if (webEdition) {
    const waiting = window.setTimeout(
      () =>
        root.render(
          <div className="native-loading" role="status">
            <Brand />
            <p>正在连接本机服务…</p>
          </div>,
        ),
      250,
    )
    const status = await connectBrowser()
    clearTimeout(waiting)
    if (status) {
      await new Promise<void>((resolve) => {
        root.render(<BrowserGate initial={status} enter={resolve} />)
      })
    }
  }
  if (connected) {
    const timer = window.setTimeout(
      () =>
        root.render(
          <div className="native-loading">
            <Brand />
            <p>正在恢复本机工作台…</p>
          </div>,
        ),
      240,
    )
    await bootstrapProviders(request)
    await prepareDesktop(request)
    clearTimeout(timer)
  }
  root.render(
    <IconContext.Provider value={{ size: 18, weight: 'regular', 'aria-hidden': true }}>
      <App />
    </IconContext.Provider>,
  )
}
void start()
