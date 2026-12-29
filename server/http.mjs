import { createReceipts } from './receipts.mjs'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { RequestError } from './request.mjs'

async function readMessage(req, limit) {
  if (req.headers['content-type'] !== 'application/json') throw new RequestError('请求格式错误。', 415)
  function tooLarge() {
    req.resume()
    throw new RequestError('内容过长，请分段发送。', 413)
  }
  if (Number(req.headers['content-length']) > limit) tooLarge()
  const chunks = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > limit) tooLarge()
    chunks.push(chunk)
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch {}
  throw new RequestError('未能读取请求。')
}

export function buildServer({ html, workbench, authStatus, startLogin, launchKey, onActivity, web }) {
  const receipts = createReceipts((input) => workbench.send(input))
  const token = randomBytes(32).toString('base64url')
  let statusJob,
    checkedAt = 0
  let loginAt = 0
  const server = createServer(async (req, res) => {
    const host = '127.0.0.1:' + server.address().port
    const origin = 'http://' + host
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; connect-src 'self'; img-src data: blob:; font-src data:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
    )
    function reply(value, status = 200) {
      res.statusCode = status
      res.end(JSON.stringify(value))
    }
    try {
      if (req.headers.host !== host) return reply({ error: '仅可通过本机地址访问。' }, 403)
      const { pathname, searchParams } = new URL(req.url, origin)
      if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        if (!web && launchKey && searchParams.get('launch') !== launchKey)
          return reply({ error: '请通过 Tandem 打开专用窗口。' }, 403)
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        const page = typeof html === 'function' ? await html() : html
        const enabled =
          (workbench.integrations ? '<meta name="tandem-providers" content="1">' : '') +
          (workbench.options ? '<meta name="tandem-commands" content="1">' : '')
        // The browser shell is public and contains no credentials, initial
        // session target, project names or user data. Pair before mounting.
        const meta = web
          ? '<meta name="tandem-web" content="' +
            web.access.epoch +
            '">' +
            (web.native ? '<meta name="tandem-folder" content="1">' : '')
          : '<meta name="tandem-token" content="' + token + '">'
        return res.end(page.replace('<head>', '<head>' + meta + enabled))
      }
      const site = req.headers['sec-fetch-site']
      if (
        (site && site !== 'same-origin') ||
        ((req.method !== 'GET' || req.headers.origin) && req.headers.origin !== origin)
      )
        return reply({ error: '请刷新工作台后重试。' }, 403)
      if (web && req.method === 'POST' && pathname === '/api/web/connect')
        return reply(web.access.connect(await readMessage(req, 1024)))
      const credential = req.headers['x-tandem']
      if (web ? !web.access.accepts(credential) : credential !== token)
        return reply({ error: '请刷新工作台后重试。' }, 403)
      onActivity?.()
      if (
        web &&
        workbench.integrations &&
        (pathname === '/api/sessions' ||
          pathname.startsWith('/api/providers') ||
          pathname === '/api/turns' ||
          pathname === '/api/relay')
      ) {
        await workbench.integrations.refresh?.()
        if (workbench.integrations.revision)
          res.setHeader('X-Tandem-Providers', workbench.integrations.revision)
      }
      if (req.method === 'GET') {
        if (web && pathname === '/api/web/state') return reply(await web.state.load())
        if (pathname === '/api/terminals' && workbench.terminal)
          return reply(await workbench.terminal({ action: 'list' }))
        if (pathname === '/api/providers' && workbench.integrations)
          return reply(workbench.integrations.list())
        if (pathname === '/api/sessions') {
          const result = await workbench.snapshot()
          if (searchParams.get('since') === result.version) {
            res.statusCode = 204
            return res.end()
          }
          return reply(result)
        }
        if (pathname.startsWith('/api/sessions/')) {
          const id = decodeURIComponent(pathname.slice('/api/sessions/'.length))
          return reply({ messages: await workbench.history(id), sessionId: workbench.sessionOf?.(id) })
        }
        if (pathname === '/api/catalog') {
          return reply(
            await workbench.catalog(searchParams.get('agent'), searchParams.get('refresh') === '1'),
          )
        }
        if (pathname === '/api/uploads/storage') return reply(await workbench.uploads.storage())
        if (pathname === '/api/status') {
          if (!statusJob || Date.now() - checkedAt > 15000) {
            checkedAt = Date.now()
            statusJob = authStatus()
          }
          return reply({ ...(await statusJob), ...workbench.integrations?.status() })
        }
      }
      if (req.method === 'POST') {
        if (web && pathname === '/api/web/state')
          return reply(await web.state.update(await readMessage(req, 36 * 1024 * 1024)))
        if (pathname === '/api/uploads/chunk') return reply(await workbench.uploads.chunk(req, searchParams))
        // JSON is only the small-message transport. Files of arbitrary size use
        // the authenticated binary stream above, with separate control messages.
        const input = await readMessage(req, pathname === '/api/turns' ? 17 * 1024 * 1024 : 512 * 1024)
        if (web && pathname === '/api/web/lock') {
          web.access.lock(credential)
          return reply({ ok: true })
        }
        if (web && pathname === '/api/web/folder') return reply(await web.pickFolder())
        if (pathname.startsWith('/api/providers/') && workbench.integrations) {
          const result = await workbench.manageProvider(pathname.slice('/api/providers/'.length), input)
          return reply(result)
        }
        if (pathname === '/api/uploads') return reply(await workbench.uploads.begin(input))
        if (pathname === '/api/uploads/status') return reply(workbench.uploads.status(input))
        if (pathname === '/api/uploads/cancel') return reply(await workbench.uploads.cancel(input))
        if (pathname === '/api/permission') return reply(workbench.permission(input))
        if (pathname === '/api/commands') return reply(await workbench.options(input))
        if (['/api/search', '/api/terminal', '/api/compact'].includes(pathname)) {
          const controller = new AbortController()
          const cancel = () => controller.abort()
          if (res.destroyed) return
          res.once('close', cancel)
          try {
            const action =
              pathname === '/api/terminal'
                ? workbench.terminal
                : pathname === '/api/compact'
                  ? workbench.compress
                  : workbench.search
            const result = await action(input, controller.signal)
            if (!res.destroyed) reply(result)
          } finally {
            res.off('close', cancel)
          }
          return
        }
        if (pathname === '/api/media') {
          const result = await workbench.media(input)
          if (input.action !== 'preview') return reply(result)
          res.setHeader('Content-Type', result.mime)
          return res.end(result.data)
        }
        if (pathname === '/api/login') {
          if (!['codex', 'claude', 'agy', 'kimi'].includes(input.agent))
            throw new RequestError('请选择 Agent。')
          if (Date.now() - loginAt < 8000) throw new RequestError('登录窗口已启动，请稍后再试。', 429)
          loginAt = Date.now()
          try {
            await startLogin(input.agent)
          } catch {
            if (process.platform !== 'win32') {
              const command = {
                codex: 'codex login',
                claude: 'claude auth login',
                agy: 'agy login',
                kimi: 'kimi acp --login',
              }[input.agent]
              throw new RequestError('无法打开登录窗口，请在系统终端运行 ' + command + '。')
            }
            throw new RequestError('无法启动登录窗口，请检查本机 CLI 安装。')
          }
          checkedAt = 0
          return reply({ ok: true })
        }
        if (pathname === '/api/projects') return reply(await workbench.add(input))
        if (pathname === '/api/restore') return reply(await workbench.restore(input))
        if (pathname === '/api/chats') return reply(workbench.create(input))
        if (pathname === '/api/relay') return reply(await workbench.relay(input))
        if (pathname === '/api/relay/cancel') return reply(workbench.cancelRelay(input))
        if (pathname === '/api/turns') return reply(await receipts.submit(input, credential))
        if (pathname === '/api/turns/receipt') return reply(receipts.read(input.requestId, credential))
        if (pathname === '/api/stop') return reply(workbench.stop(input))
      }
      reply({ error: '找不到此操作。' }, 404)
    } catch (e) {
      if (res.destroyed) return
      if (e instanceof RequestError) return reply({ error: e.message }, e.status)
      reply({ error: '本机服务暂时无法完成操作，请重新同步。' }, 500)
    }
  })
  return server
}
