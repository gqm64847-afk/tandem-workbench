import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { buildServer } from '../server/http.mjs'
import { createHistorySearch } from '../server/search.mjs'
import { createWorkbench } from '../server/workbench.mjs'

const root = resolve('.')
const second = resolve('tests')
const shared = randomUUID()
const codex = 'codex:' + shared
const claude = 'claude:' + shared
const message = (id, text, role = 'user') => ({ id, text, role })

function fixture(t) {
  const rows = new Map()
  const calls = []
  const reads = []
  let revision = 0
  const workbench = createWorkbench({
    root,
    records: {
      async scan() {
        return { records: [...rows.values()], skipped: 0 }
      },
      async messages(row) {
        reads.push(row.agent)
        return row.body()
      },
    },
    launch(request) {
      const job = Promise.withResolvers()
      calls.push({ ...request, finish: job.resolve })
      return { done: job.promise, stop: job.resolve }
    },
  })
  t.after(() => workbench.shutdown())
  function add(agent, body, cwd = root) {
    const id = agent + ':' + shared
    rows.set(id, {
      sessionId: shared,
      agent,
      title: 'title only',
      revision: String(++revision),
      updated: revision,
      cwd,
      body: typeof body === 'function' ? body : () => body,
    })
    return id
  }
  return { workbench, add, rows, calls, reads }
}

test('只检索指定会话公开正文，按输入顺序和原消息 ID 返回最佳匹配，跳过失效记录', async (t) => {
  const { add, workbench, reads } = fixture(t)
  add('codex', [
    { ...message('q0', 'hello'), activity: [{ kind: 'summary', text: 'internal' }], files: ['internal'] },
    message('q1', 'internal', 'system'),
    message('q2', 'internal', 'tool'),
    message('q3', 'Alpha.*'),
    message('q4', 'ALPHA.*'),
    message('a4', 'Alpha.*', 'assistant'),
    message('q5', 'also alpha.* here'),
  ])
  const excluded = add('agy', [message('g', 'Alpha.*')])
  add('claude', [message('a1', '✨ Alpha.* 中文片段', 'assistant')], second)
  const broken = add('muse', () => {
    throw Error('provider unavailable')
  })
  const ids = [claude, 'missing', broken, codex]
  assert.deepEqual(await workbench.search({ query: 'Alpha', ids }), { hits: [], skipped: 4 })
  await workbench.snapshot()
  const result = await workbench.search({ query: ' alpha.* ', ids })
  assert.deepEqual(result, {
    hits: [
      { id: claude, messageId: 'a1', excerpt: '✨ Alpha.* 中文片段' },
      { id: codex, messageId: 'q4', excerpt: 'ALPHA.*' },
    ],
    skipped: 2,
  })
  for (const hit of result.hits) {
    assert.ok((await workbench.history(hit.id)).some((m) => m.id === hit.messageId))
  }
  assert.ok(!reads.includes('agy'))
  for (const query of ['internal', 'title only', 'Alpha.+']) {
    assert.deepEqual(await workbench.search({ query, ids: [claude, codex] }), { hits: [], skipped: 0 })
  }
  assert.equal((await workbench.search({ query: 'alpha', ids: [excluded] })).hits[0].messageId, 'g')
})

test('长消息只返回命中附近文字，截取边界保留完整 emoji', async (t) => {
  const { add, workbench } = fixture(t)
  const text =
    'x'.repeat(10000) + '✨😀' + 'a'.repeat(45) + '中👋文' + 'b'.repeat(89) + '😀' + 'y'.repeat(1000)
  add('codex', [message('answer', text, 'assistant')])
  await workbench.snapshot()
  const { hits } = await workbench.search({ query: '中👋文', ids: [codex] })
  const { excerpt } = hits[0]
  assert.ok(excerpt.length <= 144)
  assert.ok(excerpt.isWellFormed())
  assert.ok(excerpt.startsWith('…😀') && excerpt.includes('中👋文') && excerpt.endsWith('😀…'))
})

test('未变化的记录命中缓存，替换、移除和搜索期间变更的记录不会返回过期内容', async (t) => {
  const { add, rows, reads, workbench } = fixture(t)
  add('codex', [message('q', '文字旧')])
  await workbench.snapshot()
  const input = { query: '文字', ids: [codex] }
  assert.equal((await workbench.search(input)).hits[0].messageId, 'q')
  await workbench.snapshot()
  assert.equal((await workbench.search({ ...input, query: '旧' })).hits.length, 1)
  assert.equal(reads.length, 1)
  add('codex', [message('other', '文字新')])
  await workbench.snapshot()
  assert.equal((await workbench.search(input)).hits[0].messageId, 'other')
  assert.equal(reads.length, 2)
  const delayed = Promise.withResolvers()
  add('claude', () => delayed.promise)
  await workbench.snapshot()
  const pending = workbench.search({ ...input, ids: [claude, codex] })
  await tick()
  rows.clear()
  await workbench.snapshot()
  delayed.resolve([message('old', '文字旧')])
  assert.deepEqual(await pending, { hits: [], skipped: 2 })
  assert.deepEqual(await workbench.search(input), { hits: [], skipped: 1 })
})

test('两次同步之间的临时回复可以检索并定位，活动更新不会混入正文', async (t) => {
  const { workbench, calls } = fixture(t)
  const projectId = (await workbench.snapshot()).projects[0].id
  const { id } = workbench.create({ projectId, agent: 'codex' })
  const input = { query: '临时', ids: [id] }
  assert.deepEqual(await workbench.search(input), { hits: [], skipped: 0 })
  await workbench.send({ chatId: id, projectId, agent: 'codex', text: '请继续' })
  // Simulate the native session before its file appears in a new snapshot.
  calls[0].onSession(shared)
  calls[0].onActivity({ kind: 'tool', text: '临时活动' })
  calls[0].onText('临时回复')
  const { hits } = await workbench.search(input)
  assert.equal(hits[0].excerpt, '临时回复')
  assert.equal(hits[0].messageId, (await workbench.history(id)).at(-1).id)
  assert.equal((await workbench.search({ ...input, query: '活动' })).hits.length, 0)
  calls[0].onText('已完成')
  calls[0].finish()
  await tick()
  assert.deepEqual(await workbench.search(input), { hits: [], skipped: 0 })
})

test('并发查询共享读取，取消后不再启动其余条目，其他请求仍可完成', async (t) => {
  const { workbench, add, reads } = fixture(t)
  let running = 0
  let peak = 0
  const gate = Promise.withResolvers()
  async function delayed() {
    peak = Math.max(peak, ++running)
    await gate.promise
    running--
    return [message('q', 'one two')]
  }
  const ids = ['codex', 'claude', 'muse', 'agy'].map((agent) => add(agent, delayed))
  await workbench.snapshot()
  const controller = new AbortController()
  const first = workbench.search({ query: 'one', ids }, controller.signal)
  const other = workbench.search({ query: 'two', ids: [codex, claude] })
  const cancelled = assert.rejects(first, { name: 'AbortError' })
  await tick()
  controller.abort()
  gate.resolve()
  await cancelled
  assert.equal((await other).hits.length, 2)
  assert.equal(peak, 2)
  assert.deepEqual(reads.sort(), ['claude', 'codex'])
  await assert.rejects(workbench.search({ query: 'one', ids }, controller.signal), { name: 'AbortError' })
  assert.equal(reads.length, 2)
})

test('缓存按容量和最近访问顺序淘汰，超大正文仍可查找', async () => {
  const reads = []
  const index = createHistorySearch({
    version: () => 'same',
    maxChars: 256,
    maxChats: 2,
    async history(id) {
      reads.push(id)
      return [message(id, id.repeat(id === 'z' ? 1000 : 1))]
    },
  })
  for (const id of ['a', 'b', 'a', 'c', 'a', 'b', 'z', 'z']) {
    assert.equal((await index.run(id, [id])).hits[0].messageId, id)
  }
  assert.deepEqual(reads, ['a', 'b', 'c', 'b', 'z', 'z'])
  index.close()
  await assert.rejects(index.run('a', ['a']), { name: 'AbortError' })
})

test('正在读取同一会话时共享一次解析，排队中的查询可立即取消', { timeout: 5000 }, async (t) => {
  const { workbench, add, reads } = fixture(t)
  const gate = Promise.withResolvers()
  add('codex', () => gate.promise)
  add('claude', [message('a', 'query')])
  await workbench.snapshot()
  const a = workbench.search({ query: 'one', ids: [codex] })
  const b = workbench.search({ query: 'two', ids: [codex] })
  const abort = new AbortController()
  const queued = workbench.search({ query: 'query', ids: [claude] }, abort.signal)
  await tick()
  abort.abort()
  await assert.rejects(queued, { name: 'AbortError' })
  gate.resolve([message('q', 'one two')])
  for (const search of [a, b]) assert.equal((await search).hits[0].messageId, 'q')
  assert.deepEqual(reads, ['codex'])
})

test('恢复可先于扫描，目录和 Agent 分别校验，拒绝绑定原生 ID、正文或覆盖现有草稿', async (t) => {
  const { add, workbench, calls } = fixture(t)
  add('codex', [message('existing', '原生记录')])
  const item = { id: 'codex:draft:' + shared, agent: 'codex', directory: root }
  const other = { id: 'claude:draft:' + shared, agent: 'claude', directory: second }
  const valid = { projects: [second, root, resolve('server')], drafts: [item, other] }
  for (let n = 0; n < 2; n++) assert.deepEqual(await workbench.restore(valid), { skipped: 0 })
  const invalid = [
    { ...item, id: codex },
    { ...item, id: 'codex:draft:xyz' },
    { ...item, agent: 'claude' },
    { ...item, agent: 'web' },
    { ...item, directory: second },
    { ...item, directory: 'relative' },
    { ...item, text: '不接收正文' },
    { ...item, sessionId: shared },
    { ...item, directory: resolve('missing-' + shared) },
    null,
  ]
  const blocked = await workbench.restore({ projects: ['.', resolve('README.md')], drafts: invalid })
  assert.equal(blocked.skipped, invalid.length + 2)
  const { projects } = await workbench.snapshot()
  assert.equal(projects.length, 3)
  const group = (dir) => projects.find((p) => p.directory === dir).chats.map((c) => c.id)
  assert.deepEqual(group(root).sort(), [item.id, codex].sort())
  assert.deepEqual(group(second), [other.id])
  assert.deepEqual(group(resolve('server')), [])
  assert.deepEqual(await workbench.history(item.id), [])
  assert.deepEqual(await workbench.history(other.id), [])
  assert.equal((await workbench.history(codex))[0].text, '原生记录')
  assert.deepEqual(calls, [])
})

test('重复恢复不能覆盖已开始原生会话的本地草稿 ID', async (t) => {
  const { workbench, calls } = fixture(t)
  const agent = 'codex'
  const projectId = (await workbench.snapshot()).projects[0].id
  const { id } = workbench.create({ projectId, agent })
  await workbench.send({ chatId: id, projectId, agent, text: '已发送的消息' })
  calls[0].onSession(shared)
  calls[0].onText('原生回复')
  calls[0].finish()
  await tick()
  const input = { drafts: [{ id, agent, directory: root }] }
  assert.equal((await workbench.restore(input)).skipped, 1)
  const chat = (await workbench.snapshot()).projects[0].chats[0]
  assert.equal(chat.id, id)
  assert.equal(chat.sessionId, shared)
  assert.deepEqual(
    (await workbench.history(id)).map((m) => m.text),
    ['已发送的消息', '原生回复'],
  )
})

test('搜索与恢复均要求同源令牌，校验输入数量和类型，仅允许 POST', async (t) => {
  const { workbench, add } = fixture(t)
  add('codex', [message('q', 'hello')])
  await workbench.snapshot()
  const server = buildServer({ html: '<head></head>', workbench })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((done) => server.close(done)))
  const origin = 'http://127.0.0.1:' + server.address().port
  const token = (await (await fetch(origin)).text()).match(/tandem-token" content="([^"]+)/)[1]
  const headers = { 'X-Tandem': token, origin, 'Content-Type': 'application/json' }
  function post(method, body, more) {
    return fetch(origin + '/api/' + method, {
      method: 'POST',
      headers: { ...headers, ...more },
      body: JSON.stringify(body),
    })
  }
  const input = { query: 'hello', ids: [codex] }
  for (const [name, body] of [
    ['search', input],
    ['restore', { projects: [root] }],
  ]) {
    assert.equal((await post(name, body, { origin: 'https://example.invalid' })).status, 403)
    assert.equal((await post(name, body, { 'X-Tandem': '' })).status, 403)
    assert.equal((await fetch(origin + '/api/' + name, { headers })).status, 404)
    const response = await post(name, body)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const data = await response.json()
    assert.equal(data.skipped, 0)
    if (name === 'search') assert.equal(data.hits[0].messageId, 'q')
  }
  const many = Array.from({ length: 129 }, () => randomUUID())
  for (const invalid of [
    { ids: many },
    { query: ' ' },
    { query: 'a'.repeat(513) },
    { ids: [codex, codex] },
    { ids: [null] },
  ]) {
    assert.equal((await post('search', { ...input, ...invalid })).status, 400)
  }
  for (const invalid of [{ projects: many }, { drafts: many }, { drafts: {} }, { text: 'invalid' }]) {
    assert.equal((await post('restore', invalid)).status, 400)
  }
})

test('关闭 HTTP 搜索请求会中止后续读取', { timeout: 5000 }, async (t) => {
  const started = Promise.withResolvers()
  const cancelled = Promise.withResolvers()
  const workbench = {
    async search(_, signal) {
      signal.addEventListener('abort', cancelled.resolve, { once: true })
      started.resolve()
      await cancelled.promise
      signal.throwIfAborted()
    },
  }
  const server = buildServer({ html: '<head></head>', workbench })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const origin = 'http://127.0.0.1:' + server.address().port
  const token = (await (await fetch(origin)).text()).match(/tandem-token" content="([^"]+)/)[1]
  const controller = new AbortController()
  const request = fetch(origin + '/api/search', {
    method: 'POST',
    body: JSON.stringify({ query: 'hello', ids: [codex] }),
    headers: { 'X-Tandem': token, origin, 'Content-Type': 'application/json' },
    signal: controller.signal,
  })
  await started.promise
  controller.abort()
  await assert.rejects(request, { name: 'AbortError' })
  await cancelled.promise
})

test('repeated batch scans larger than the cache retain hot entries and re-read only cold or changed logs', async () => {
  const reads = []
  const revisions = new Map()
  const index = createHistorySearch({
    version: (id) => revisions.get(id) ?? 1,
    maxChars: 1024,
    maxChats: 3,
    async history(id) {
      reads.push(id)
      return [message(id, id + ' stamp ' + (revisions.get(id) ?? 1))]
    },
  })
  const ids = ['a', 'b', 'c', 'd', 'e']
  assert.equal((await index.run('stamp', ids)).hits.length, 5)
  assert.equal(reads.length, 5)
  reads.length = 0
  assert.equal((await index.run('stamp 1', ids)).hits.length, 5)
  assert.equal(reads.length, 2)
  revisions.set('a', 2)
  index.prune()
  reads.length = 0
  assert.deepEqual(
    (await index.run('stamp 2', ids)).hits.map((hit) => hit.id),
    ['a'],
  )
  assert.equal(reads.length, 3)
  index.close()
})
