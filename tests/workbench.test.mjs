import assert from 'node:assert/strict'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { createWorkbench } from '../server/workbench.mjs'
import { buildServer } from '../server/http.mjs'

const root = resolve('.')
const second = resolve('tests')
const uuid = '61fb758e-0e61-45f0-b183-dbd4b91734d8'
const otherUuid = 'b29d2a90-a301-4b55-a2f9-c4d99916672e'

// The two local directories above are used only for isDirectory checks. All records,
// authentication results and CLI processes are supplied in memory by this fixture.
function fixture(t) {
  const rows = new Map()
  const history = new WeakMap()
  const calls = []
  let stamp = Date.now() - 1000
  const workbench = createWorkbench({
    root,
    loadCatalog: async (agent) => ({
      models: agent === 'codex' ? [{ id: 'gpt-5.4', label: 'GPT-5.4', efforts: ['medium', 'high'] }] : [],
      quotas: [],
    }),
    records: {
      async scan() {
        return { records: [...rows.values()], skipped: 0 }
      },
      async messages(row) {
        assert.ok(history.has(row))
        return history.get(row)
      },
    },
    launch(options) {
      const { promise, resolve, reject } = Promise.withResolvers()
      const child = {
        ...options,
        done: promise,
        stops: 0,
        stop() {
          child.stops++
          reject(new Error('synthetic stop'))
        },
        async finish(text) {
          options.onText(text)
          resolve()
          await flush()
        },
      }
      calls.push(child)
      return child
    },
  })
  t.after(() => workbench.shutdown())
  function write(agent, texts, sessionId = uuid, cwd = root) {
    const row = { agent, sessionId, cwd, updated: ++stamp, title: agent + ' title', revision: String(stamp) }
    rows.set(agent + ':' + sessionId, row)
    history.set(
      row,
      texts.map((text, i) => ({
        id: agent + '-' + i,
        role: i % 2 ? 'assistant' : 'user',
        text,
        time: '10:00',
      })),
    )
  }
  async function texts(id) {
    return (await workbench.history(id)).map((m) => m.text)
  }
  async function project() {
    return (await workbench.snapshot()).projects[0]
  }
  return { workbench, calls, write, texts, project }
}

test('相同 UUID 的两个 Agent 分开读取、并行发送并独立停止，同一会话拒绝重复请求', async (t) => {
  const { workbench, calls, write, texts, project } = fixture(t)
  write('codex', ['左侧旧问题', '左侧旧回复'])
  write('claude', ['右侧旧问题', '右侧旧回复'])
  const view = await workbench.snapshot()
  const p = view.projects[0]
  const { codex, claude } = p.active
  assert.notEqual(codex, claude)
  assert.deepEqual(view.counts, { codex: 1, claude: 1 })
  assert.ok(p.chats.every((c) => c.messages.length === 0))
  assert.deepEqual(await texts(codex), ['左侧旧问题', '左侧旧回复'])
  assert.deepEqual(await texts(claude), ['右侧旧问题', '右侧旧回复'])
  const left = { chatId: codex, projectId: p.id, agent: 'codex', text: '左侧新问题', model: 'gpt-5.4' }
  const right = { chatId: claude, projectId: p.id, agent: 'claude', text: '右侧新问题' }
  await assert.rejects(workbench.send({ ...right, chatId: codex }), { status: 409 })
  const sending = workbench.send(left)
  await assert.rejects(workbench.send(left), { status: 409 })
  await sending
  await workbench.send(right)
  assert.deepEqual(
    calls.map((c) => [c.agent, c.sessionId, c.cwd, c.text]),
    [
      ['codex', uuid, root, left.text],
      ['claude', uuid, root, right.text],
    ],
  )
  assert.equal(calls[0].model, 'gpt-5.4')
  assert.ok((await project()).chats.every((c) => c.pending))
  assert.throws(() => workbench.stop({ ...right, chatId: codex }), { status: 409 })
  workbench.stop(left)
  workbench.stop(left)
  calls[0].onText('迟到的回复')
  await flush()
  assert.deepEqual(
    calls.map((c) => c.stops),
    [1, 0],
  )
  const active = await project()
  assert.ok(active.chats.find((c) => c.id === codex).failure)
  assert.ok(active.chats.find((c) => c.id === claude).pending)
  await calls[1].finish('右侧新回复')
  assert.deepEqual(await texts(codex), ['左侧旧问题', '左侧旧回复', left.text])
  assert.deepEqual(await texts(claude), ['右侧旧问题', '右侧旧回复', right.text, '右侧新回复'])
})

test('新建会话绑定原生 ID，部分落盘和完整落盘均不重复，后续相同问题复用该会话', async (t) => {
  const { workbench, calls, write, texts, project } = fixture(t)
  const p = await project()
  assert.deepEqual(p.active, { codex: '', claude: '' })
  const input = { projectId: p.id, chatId: null, agent: 'codex', text: '重复问题' }
  const { id } = await workbench.send(input)
  assert.equal(calls[0].sessionId, null)
  calls[0].onSession(uuid)
  await calls[0].finish('首次回复')
  const first = [input.text, '首次回复']
  assert.deepEqual(await texts(id), first)
  for (const saved of [[input.text], first]) {
    write('codex', saved)
    const current = await project()
    assert.equal(current.chats.length, 1)
    assert.equal(current.active.codex, id)
    assert.equal(current.chats[0].sessionId, uuid)
    assert.deepEqual(await texts(id), first)
  }
  await workbench.send({ ...input, chatId: id })
  assert.equal(calls[1].sessionId, uuid)
  calls[1].onSession(uuid)
  await calls[1].finish('第二次回复')
  const both = [...first, input.text, '第二次回复']
  assert.deepEqual(await texts(id), both)
  write('codex', both)
  await project()
  assert.deepEqual(await texts(id), both)
})

test('原生文件先于新会话的 CLI 标识回调出现时，归并成一个会话', async (t) => {
  const { workbench, calls, write, texts, project } = fixture(t)
  const p = await project()
  const { id } = await workbench.send({ projectId: p.id, chatId: null, agent: 'claude', text: '新会话' })
  write('claude', ['新会话'])
  await project()
  calls[0].onSession(uuid)
  await calls[0].finish('已完成')
  write('claude', ['新会话', '已完成'])
  const current = await project()
  assert.deepEqual(
    current.chats.map((c) => c.id),
    [id],
  )
  assert.ok(!current.chats[0].failure)
  assert.deepEqual(await texts(id), ['新会话', '已完成'])
})

test('在日志下一次扫描前连续发送两轮，不丢失上轮内容，最终按原生记录去重', async (t) => {
  const { workbench, calls, write, texts, project } = fixture(t)
  const p = await project()
  const input = { projectId: p.id, agent: 'claude', chatId: null, text: '一' }
  const { id } = await workbench.send(input)
  calls[0].onSession(uuid)
  await calls[0].finish('第一轮')
  await workbench.send({ ...input, chatId: id, text: '二' })
  assert.equal(calls[1].sessionId, uuid)
  assert.deepEqual(await texts(id), ['一', '第一轮', '二'])
  calls[1].onSession(uuid)
  await calls[1].finish('第二轮')
  const all = ['一', '第一轮', '二', '第二轮']
  assert.deepEqual(await texts(id), all)
  write('claude', all)
  await project()
  assert.deepEqual(await texts(id), all)
})

test('续聊返回其他 UUID 时终止该子进程，禁止错误追加', async (t) => {
  const { workbench, calls, write, texts, project } = fixture(t)
  write('codex', ['原始问题', '原始回复'])
  const p = await project()
  const chatId = p.active.codex
  await workbench.send({ projectId: p.id, chatId, agent: 'codex', text: '继续' })
  calls[0].onSession(otherUuid)
  calls[0].onText('不属于本会话的内容')
  await flush()
  assert.equal(calls[0].stops, 1)
  const current = await project()
  assert.equal(current.chats[0].sessionId, uuid)
  assert.ok(current.chats[0].failure)
  assert.ok(!(await texts(chatId)).includes('不属于本会话的内容'))
})

test('切换项目时只在选中的目录中启动，错配的会话 ID 不触发其他进程', async (t) => {
  const { workbench, calls, project } = fixture(t)
  const p = await project()
  const { id } = await workbench.add({ directory: second, agent: 'claude' })
  const q = (await workbench.snapshot()).projects.find((x) => x.directory === second)
  assert.ok(q && q.id !== p.id)
  assert.equal(q.active.claude, id)
  const input = { projectId: p.id, chatId: id, agent: 'claude', text: '项目二' }
  await assert.rejects(workbench.send(input), { status: 409 })
  await workbench.send({ ...input, projectId: q.id })
  const rootChat = workbench.create({ projectId: p.id, agent: 'claude' })
  await workbench.send({ ...input, chatId: rootChat.id, text: '项目一' })
  assert.deepEqual(
    calls.map((c) => [c.cwd, c.text]),
    [
      [second, '项目二'],
      [root, '项目一'],
    ],
  )
  workbench.stop({ ...input, projectId: q.id })
  assert.deepEqual(
    calls.map((c) => c.stops),
    [1, 0],
  )
})

test('临时 HTTP 服务只接受携带本页令牌的同源请求，支持索引、正文、状态、发送与停止', async (t) => {
  const { workbench, write, calls } = fixture(t)
  write('codex', ['示例提问', '示例回复'])
  let statusChecks = 0
  const logins = []
  const server = buildServer({
    html: '<html><head></head><body></body></html>',
    workbench,
    authStatus: async () => {
      statusChecks++
      return { synthetic: true }
    },
    startLogin: async (agent) => {
      logins.push(agent)
    },
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const base = 'http://127.0.0.1:' + server.address().port
  const doc = await fetch(base)
  const token = (await doc.text()).match(/<meta name="tandem-token" content="([^"]+)"/)?.[1]
  assert.ok(token)
  const headers = { 'X-Tandem': token, origin: base, 'Sec-Fetch-Site': 'same-origin' }
  const get = (path, extra = {}) => fetch(base + path, { headers: { ...headers, ...extra } })
  const post = (path, input, extra = {}) =>
    fetch(base + path, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json', ...extra },
      body: JSON.stringify(input),
    })
  assert.equal((await fetch(base + '/api/sessions')).status, 403)
  assert.equal((await get('/api/sessions', { origin: 'https://example.invalid' })).status, 403)
  assert.equal((await get('/api/sessions', { 'Sec-Fetch-Site': 'cross-site' })).status, 403)
  const response = await get('/api/sessions')
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const { version, projects } = await response.json()
  assert.equal((await get('/api/sessions?since=' + encodeURIComponent(version))).status, 204)
  const p = projects[0]
  const input = { chatId: p.active.codex, projectId: p.id, agent: 'codex', text: '从工作台发送' }
  const path = '/api/sessions/' + encodeURIComponent(input.chatId)
  const detail = await (await get(path)).json()
  assert.deepEqual(
    detail.messages.map((m) => m.text),
    ['示例提问', '示例回复'],
  )
  assert.equal((await get('/api/sessions/absent')).status, 404)
  assert.equal((await post('/api/turns', input, { origin: 'https://example.invalid' })).status, 403)
  assert.equal((await post('/api/turns', input, { 'X-Tandem': '' })).status, 403)
  assert.equal(calls.length, 0)
  assert.equal((await post('/api/turns', input)).status, 200)
  assert.equal((await post('/api/turns', input)).status, 409)
  assert.equal((await get('/api/sessions?since=' + encodeURIComponent(version))).status, 200)
  assert.equal((await post('/api/stop', input)).status, 200)
  assert.equal(calls[0].stops, 1)
  for (let i = 0; i < 2; i++) assert.deepEqual(await (await get('/api/status')).json(), { synthetic: true })
  assert.equal(statusChecks, 1)
  assert.equal((await post('/api/login', { agent: 'claude' })).status, 200)
  assert.deepEqual(logins, ['claude'])
})

test('桌面窗口需要本次启动的专用地址，普通本机访问不能读到 API 令牌', async (t) => {
  const { workbench } = fixture(t)
  const server = buildServer({ html: async () => '<head></head>', workbench, launchKey: 'test-window' })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const base = 'http://127.0.0.1:' + server.address().port
  for (const path of ['/', '/index.html', '/?launch=other']) {
    const res = await fetch(base + path)
    assert.equal(res.status, 403)
    assert.ok(!(await res.text()).includes('tandem-token'))
  }
  assert.ok((await (await fetch(base + '/?launch=test-window')).text()).includes('tandem-token'))
})
test('真实目录校验模型与推理组合，进度留在绑定会话内', async (t) => {
  const { workbench, write, project, calls } = fixture(t)
  write('codex', ['第一问', '第一答'])
  write('claude', ['第二问', '第二答'])
  const p = await project()
  const input = {
    chatId: p.active.codex,
    projectId: p.id,
    agent: 'codex',
    text: '合成输入',
    model: 'gpt-5.4',
    effort: 'high',
  }
  await assert.rejects(workbench.send({ ...input, model: 'invalid' }), /模型/)
  await assert.rejects(workbench.send({ ...input, effort: 'xhigh' }), /推理强度/)
  assert.equal(calls.length, 0)
  await workbench.send(input)
  assert.equal(calls[0].model, 'gpt-5.4')
  assert.equal(calls[0].effort, 'high')
  calls[0].onActivity({ kind: 'tool', text: '文件已读取' })
  calls[0].onActivity({ kind: 'reasoning', text: 'hidden' })
  const next = await project()
  assert.deepEqual(next.chats.find((c) => c.agent === 'codex').activity, [
    { kind: 'tool', text: '文件已读取' },
  ])
  assert.equal(next.chats.find((c) => c.agent === 'claude').activity, undefined)
  await calls[0].finish('合成结果')
  assert.equal((await workbench.history(input.chatId)).at(-1).activity.length, 1)
})
