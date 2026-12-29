import { useState, useEffect } from 'react'
import { ArrowRight, ArrowClockwise, LinkSimple, ShieldCheck } from '@phosphor-icons/react'
import { Brand, AgentIcon } from './ui'
import { connectBrowser, useInvitation, webPicker, type ConnectionFailure } from './browser'

export function BrowserGate({ initial, enter }: { initial: ConnectionFailure; enter: () => void }) {
  const [status, setStatus] = useState(initial)
  const [input, show] = useState(false)
  const [invalid, report] = useState(false)
  const [busy, setBusy] = useState(false)
  async function retry() {
    setBusy(true)
    const result = await connectBrowser()
    if (!result) return enter()
    setStatus(result)
    setBusy(false)
  }
  useEffect(() => {
    window.addEventListener('tandem:invite', retry)
    return () => window.removeEventListener('tandem:invite', retry)
  })
  const error = invalid
    ? '请粘贴这台电脑刚生成的完整连接链接。'
    : status === 'expired'
      ? '链接已使用或已过期，请重新生成。'
      : status === 'offline'
        ? '无法连接，请确认本机服务正在运行。'
        : ''
  return (
    <div className="browser-gate">
      <header>
        <Brand />
        <span className="web-tag">网页版</span>
        <span className="gate-badge">
          <ShieldCheck size={17} />
          仅限本机
        </span>
      </header>
      <main>
        <div className="gate-network" aria-hidden="true">
          <svg viewBox="0 0 328 132" fill="none">
            <g stroke="currentColor" strokeWidth="1.2">
              <path d="M37 27H78C110 27 92 66 124 66H204C236 66 218 27 250 27H291" />
              <path d="M37 105H78C110 105 92 66 124 66H204C236 66 218 105 250 105H291" />
            </g>
            <g fill="currentColor">
              <circle cx="100" cy="47" r="2.5" />
              <circle cx="228" cy="85" r="2.5" />
            </g>
          </svg>
          <span>
            <AgentIcon agent="codex" size={25} />
          </span>
          <span>
            <AgentIcon agent="claude" size={25} />
          </span>
          <span>
            <AgentIcon agent="agy" size={25} />
          </span>
          <span>
            <AgentIcon agent="gemini" size={25} />
          </span>
          <Brand />
        </div>
        <h1>连接本机工作台</h1>
        <p>
          {webPicker
            ? '双击桌面的「Tandem 网页版」，即可在默认浏览器中继续使用你的 Agent、项目和会话。'
            : '在运行 Tandem 的终端按回车，打开新生成的一次性链接，即可使用本机服务。'}
        </p>
        {input ? (
          <form
            onSubmit={(event) => {
              event.preventDefault()
              const field = event.currentTarget.elements.namedItem('invitation') as HTMLInputElement
              const valid = useInvitation(field.value)
              report(!valid)
              field.value = ''
              if (valid) void retry()
              else field.focus()
            }}
          >
            <p className="gate-help">
              {webPicker
                ? '右键单击任务栏托盘中的 Tandem 图标，选择「复制一次性链接」。请在 90 秒内使用。'
                : '链接有效期为 90 秒，仅能使用一次。'}
            </p>
            <div className="gate-entry">
              <input
                name="invitation"
                type="password"
                aria-label="一次性链接"
                autoComplete="off"
                autoFocus
                required
                placeholder="粘贴本机一次性链接"
                onChange={() => report(false)}
              />
              <button disabled={busy} className="gate-primary" type="submit">
                连接
                <ArrowRight size={16} />
              </button>
            </div>
          </form>
        ) : (
          <button className="gate-primary" onClick={() => show(true)}>
            <LinkSimple size={18} />
            使用一次性链接
          </button>
        )}
        {error && <div role="alert">{error}</div>}
        {status === 'offline' && (
          <button type="button" className="gate-retry" onClick={retry} disabled={busy}>
            <ArrowClockwise size={16} />
            重试连接
          </button>
        )}
      </main>
      <footer>
        <span>{location.host}</span>
        <span>服务退出后，本次授权自动失效</span>
      </footer>
    </div>
  )
}
