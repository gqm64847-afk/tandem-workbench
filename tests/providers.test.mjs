import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, rmdir, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { createIntegrations } from '../server/integrations.mjs'
import { createWorkbench } from '../server/workbench.mjs'
import { agentError } from '../server/agent-errors.mjs'
import { profileFrom, endpoint } from '../server/provider-profile.mjs'

async function idle(w) {
  for (let i = 0; i < 300; i++) {
    if (!w.busy()) return
    await wait(25)
  }
  assert.fail('Agent did not settle')
}

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'tandem-test-vault-'))
  const calls = []
  const server = createServer(async (req, res) => {
    const parts = []
    for await (const chunk of req) parts.push(chunk)
    const body = parts.length ? JSON.parse(Buffer.concat(parts).toString()) : null
    calls.push({ headers: req.headers, url: req.url, body })
    const send = (data) =>
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(data))
    if (req.url === '/redirect/models') return res.writeHead(302, { Location: '/v1/models' }).end()
    if (req.url === '/unauth/models') return res.writeHead(401).end('secret:test-token-do-not-expose')
    if (req.url.endsWith('/models'))
      return send({ data: [{ id: 'first' }, { id: 'second' }, { id: 'first' }] })
    if (req.url.startsWith('/v1/')) {
      if (!body.stream) return send({ choices: [{ message: { content: '非流式答复' } }] })
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
      const emit = (x) => res.write('data: ' + JSON.stringify(x) + '\r\n\r\n')
      if (req.url === '/v1/messages') {
        emit({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'hidden' } })
        emit({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Claude 文字' } })
        emit({ type: 'message_stop' })
      } else if (req.url === '/v1/responses') {
        emit({ type: 'response.reasoning_text.delta', delta: 'hidden' })
        emit({ type: 'response.output_text.delta', delta: 'Responses 文字' })
        emit({ type: 'response.completed' })
      } else {
        emit({ choices: [{ delta: { reasoning_content: 'hidden' } }] })
        for (const text of ['中文', '\n消息']) emit({ choices: [{ delta: { content: text } }] })
        emit({ choices: [{ finish_reason: 'stop' }] })
        res.write('data: [DONE]\n\n')
      }
      return res.end()
    }
    res.writeHead(502).end('failure')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port
  const bridges = []
  const native = []
  async function instance() {
    const integrations = await createIntegrations({
      directory,
      resolve: () => true,
      run: async ({ agent, text, externalId, onCatalog }) => {
        native.push({ agent, text, externalId })
        onCatalog({ models: [{ id: 'synthetic', label: 'Synthetic' }] })
        return { externalId: externalId ?? 'ses_' + randomUUID(), text: '模拟答复 ' + text }
      },
    })
    const w = createWorkbench({
      root: directory,
      integrations,
      records: {
        async scan() {
          return { records: [], skipped: 0 }
        },
        async messages() {
          return []
        },
      },
    })
    bridges.push(w)
    const projectId = (await w.snapshot()).projects[0].id
    const turn = (agent, text, chatId = null, extra = {}) =>
      w.send({ projectId, agent, chatId, text, ...extra })
    return { integrations, w, turn, projectId }
  }
  t.after(async () => {
    for (const w of bridges) w.shutdown()
    server.closeAllConnections()
    server.close()
    for (const file of await readdir(directory)) await unlink(join(directory, file))
    await rmdir(directory)
  })
  const profile = (protocol) => ({
    name: '模拟 ' + protocol,
    alias: protocol,
    base: base + '/v1',
    protocol,
    models: ['first', 'second'],
    model: 'first',
    auth: protocol === 'messages' ? 'x-api-key' : 'bearer',
    key: 'test-token-do-not-expose',
    system: '仅本地系统提示',
    stream: true,
    reasoning: true,
  })
  return { instance, directory, calls, native, base, profile, ...(await instance()) }
}

test('服务商协议和凭据隔离，模型读取只响应明确请求，重定向和错误信息不携带凭据', async (t) => {
  const { integrations: h, profile, base, calls } = await fixture(t)
  const p = profile('chat')
  const saved = await h.manage('save', p)
  assert.ok(!JSON.stringify(saved).includes(p.key))
  assert.equal(calls.length, 0)
  const clean = saved.profiles[0]
  assert.equal(clean.hasKey, true)
  const found = await h.manage('probe', clean)
  assert.deepEqual(found.models, ['first', 'second'])
  assert.equal(calls[0].headers.authorization, 'Bearer ' + p.key)
  await assert.rejects(h.manage('probe', { ...clean, base: base + '/other' }), /新建服务商/)
  assert.equal(calls.length, 1)
  for (const path of ['/redirect', '/unauth']) {
    await assert.rejects(
      h.manage('probe', { ...p, base: base + path }),
      (e) => e.status === 502 && !e.message.includes('test-token'),
    )
  }
  assert.equal(calls.length, 3)
  const update = await h.manage('save', { ...clean, name: '新别名' })
  assert.equal(update.profiles[0].hasKey, true)
  assert.equal((await h.manage('save', { ...clean, key: '' })).profiles[0].hasKey, false)
  await h.manage('retire', { id: clean.id })
  assert.equal(h.list().profiles.length, 0)
})

test('三种 API 的模型、上下文、流式公开答复、附件和用户历史各自隔离，重启后可检索', async (t) => {
  const { integrations: h, w, turn, profile, calls, instance, directory } = await fixture(t)
  const ids = []
  for (const [protocol, expected] of [
    ['chat', '中文\n消息'],
    ['messages', 'Claude 文字'],
    ['responses', 'Responses 文字'],
  ]) {
    const { saved } = await h.manage('save', profile(protocol))
    const attachments = [
      { name: '素材.pdf', type: 'application/pdf', data: Buffer.from('%PDF-1.7\n%%EOF').toString('base64') },
    ]
    const { id } = await turn(saved, '本机私有提问' + protocol, null, {
      model: 'second',
      effort: protocol === 'messages' ? undefined : 'high',
      attachments,
    })
    await idle(w)
    const s = await w.snapshot()
    const chat = s.projects[0].chats.find((c) => c.id === id)
    assert.equal(chat.failure, undefined)
    ids.push(chat.sessionId)
    const messages = await w.history(id)
    assert.equal(messages.length, 2)
    assert.equal(messages[1].text, expected)
    assert.deepEqual(messages[0].files, ['素材.pdf'])
    const call = calls.at(-1)
    assert.equal(call.body.model, 'second')
    assert.ok(!JSON.stringify(call.body).includes('hidden'))
    assert.ok(JSON.stringify(call.body).includes(attachments[0].data))
    if (protocol === 'messages') {
      assert.equal(call.headers['x-api-key'], profile(protocol).key)
      assert.equal(call.headers.authorization, undefined)
    } else assert.equal(call.body.reasoning_effort ?? call.body.reasoning.effort, 'high')
    await turn(saved, '追问', id)
    await idle(w)
    const follow = calls.at(-1).body
    const serialized = JSON.stringify(follow)
    assert.ok(serialized.includes('本机私有提问' + protocol))
    assert.ok(!serialized.includes(attachments[0].data))
    assert.ok(!serialized.includes('hidden'))
    await w.snapshot()
    assert.equal((await w.history(id)).length, 4)
  }
  assert.equal(new Set(ids).size, 3)
  w.shutdown()
  const db = await readFile(join(directory, 'workspace.sqlite'))
  for (const sensitive of ['本机私有提问', 'test-token-do-not-expose', '仅本地系统提示', 'Claude 文字'])
    assert.ok(!db.includes(Buffer.from(sensitive)))
  const restarted = await instance()
  const snap = await restarted.w.snapshot()
  assert.equal(snap.projects[0].chats.length, 3)
  const chatIds = snap.projects[0].chats.map((c) => c.id)
  assert.equal((await restarted.w.search({ ids: chatIds, query: '本机私有提问' })).hits.length, 3)
  const chat = snap.projects[0].chats[0]
  const removed = await restarted.integrations.manage('retire', { id: chat.agent })
  assert.equal(removed.retained, true)
  assert.equal(removed.profiles.find((p) => p.id === chat.agent).hasKey, false)
  assert.equal((await restarted.w.history(chat.id)).length, 4)
})

test('新增 ACP 会话与 API 互通，重启后继续相同原生会话，不混入其他历史', async (t) => {
  const { w, integrations: h, profile, native, instance, turn, projectId } = await fixture(t)
  const { saved: api } = await h.manage('save', { ...profile('chat'), stream: false })
  const { id } = await turn('opencode', '独立的会话')
  await idle(w)
  await w.snapshot()
  const result = await w.relay({
    id: randomUUID(),
    from: { agent: 'opencode', chatId: id },
    to: { agent: api, chatId: null },
    projectId,
    quote: '指定公开片段',
    note: '请复核',
    returnOnce: true,
  })
  for (let i = 0; i < 100; i++) {
    if ((await w.snapshot()).relays[0].state === 'completed') break
    await wait(20)
  }
  const row = (await w.snapshot()).relays[0]
  assert.equal(row.state, 'completed')
  assert.ok(row.returned)
  assert.match(native.at(-1).text, /非流式答复/)
  assert.ok(!(await w.history(result.toId)).some((m) => m.text.includes('独立的会话')))
  const original = native.at(-1).externalId
  assert.ok(original)
  w.shutdown()
  const again = await instance()
  const chatId = (await again.w.snapshot()).projects[0].active.opencode
  await again.turn('opencode', '重启续聊', chatId)
  await idle(again.w)
  assert.equal(native.at(-1).externalId, original)
  assert.equal((await again.w.catalog('opencode')).models[0].id, 'synthetic')
})

test('网页实例读取其他进程新增的服务商及会话，拒绝旧快照覆盖较新的回复', async (t) => {
  const { w, integrations: source, profile, instance, turn, calls } = await fixture(t)
  const web = await instance()
  const initial = web.integrations.revision
  const { saved: api } = await source.manage('save', { ...profile('chat'), stream: false })
  await web.integrations.refresh()
  assert.notEqual(web.integrations.revision, initial)
  const afterAdd = web.integrations.revision
  assert.equal(web.integrations.list().profiles[0].id, api)
  assert.ok(!JSON.stringify(web.integrations.list()).includes('test-token-do-not-expose'))
  const { id } = await turn(api, '从第一个窗口发出')
  await idle(w)
  await w.snapshot()
  await web.integrations.refresh()
  assert.equal(web.integrations.revision, afterAdd)
  const entry = (await web.w.snapshot()).projects[0].chats[0]
  assert.equal((await web.w.history(entry.id))[0].text, '从第一个窗口发出')
  await turn(api, '来自另一个窗口的更新', id)
  await idle(w)
  const messages = calls.length
  const stale = web.integrations.launch({
    agent: api,
    cwd: web.integrations.records()[0].cwd,
    sessionId: entry.sessionId,
    onActivity() {},
    onText() {},
    onSession() {},
    userText: '不应发送',
  })
  await assert.rejects(stale.done, /另一窗口/)
  assert.equal(calls.length, messages)
  await web.integrations.refresh()
  await web.w.snapshot()
  assert.equal((await web.w.history(entry.id))[2].text, '来自另一个窗口的更新')
  await source.manage('retire', { id: api })
  await web.integrations.refresh()
  assert.equal(web.integrations.list().profiles[0].enabled, false)
  assert.notEqual(web.integrations.revision, afterAdd)
})

test('本机续聊存档只保留原生关联和标记，其他窗口和重启后都能找回原记录', async (t) => {
  const { directory, integrations, instance } = await fixture(t)
  const other = await instance()
  const source = randomUUID(),
    child = randomUUID()
  const rows = []
  const records = {
    scan: async () => ({ records: rows, skipped: 0 }),
    messages: async (row) => row.messages,
  }
  const make = (storage) => {
    const workbench = createWorkbench({
      root: directory,
      integrations: storage,
      records,
      launch(options) {
        if (options.sessionId) return { done: Promise.reject(agentError('NO_SESSION')), stop() {} }
        const sessionId = rows.length ? child : source
        rows.push({
          agent: 'codex',
          sessionId,
          cwd: directory,
          revision: randomUUID(),
          updated: rows.length + 1,
          title: 'fixture',
          messages: [
            { id: randomUUID(), role: 'user', text: options.text },
            { id: randomUUID(), role: 'assistant', text: '已完成' },
          ],
        })
        options.onSession(sessionId)
        options.onText('已完成')
        return { done: Promise.resolve(), stop() {} }
      },
    })
    return workbench
  }
  const w = make(integrations)
  const [project] = (await w.snapshot()).projects
  const input = { agent: 'codex', projectId: project.id, text: '本轮请求' }
  const { id } = await w.send({ ...input, chatId: null })
  await idle(w)
  await w.snapshot()
  await w.history(id)
  await w.send({ ...input, chatId: id })
  await idle(w)
  const [old] = (await w.snapshot()).projects[0].chats
  assert.equal(old.failureCode, 'AGENT_NO_SESSION')
  const branch = await w.send({
    ...input,
    chatId: id,
    continuation: { context: '只发送本次的摘录', confirmed: true, revision: old.revision },
  })
  await idle(w)
  assert.equal((await w.snapshot()).projects[0].chats.find((c) => c.id === branch.id).continuedFrom, id)
  assert.match(rows[1].messages[0].text, /Tandem context/)
  await other.integrations.refresh()
  for (const storage of [other.integrations, (await instance()).integrations]) {
    const reloaded = make(storage)
    const link = storage.continuation('codex:' + child)
    assert.equal(link.parent, 'codex:' + source)
    assert.doesNotMatch(JSON.stringify(link), /本轮请求|摘录|draft:/)
    const chats = (await reloaded.snapshot()).projects[0].chats
    assert.equal(chats.find((c) => c.id === 'codex:' + child).continuedFrom, 'codex:' + source)
    assert.deepEqual(
      (await reloaded.history('codex:' + child)).map((m) => m.text),
      ['本轮请求', '已完成'],
    )
    reloaded.shutdown()
  }
  w.shutdown()
})

test('服务地址校验和完整端点归一化', () => {
  for (const base of [
    'file:///C:/local',
    'http://not-local.invalid/v1',
    'https://name:secret@example.test/api',
    'https://example.test/?key=value',
  ])
    assert.throws(() => endpoint(base))
  assert.equal(endpoint('http://localhost:1234/v1/chat/completions/'), 'http://localhost:1234/v1')
  assert.throws(() =>
    profileFrom({
      name: 'x',
      base: 'https://example.test',
      protocol: 'chat',
      alias: 'space name',
      model: 'a',
    }),
  )
})

test('已有草稿的连接移除后仍保留会话和身份，Messages 格式不支持的文件留在输入框', async (t) => {
  const { integrations: h, profile, w, projectId, turn, calls } = await fixture(t)
  const p = (await h.manage('save', profile('messages'))).profiles[0]
  const draftId = p.id + ':draft:' + randomUUID()
  assert.equal(w.create({ agent: p.id, projectId, draftId }).id, draftId)
  assert.throws(() => w.create({ agent: 'claude', projectId, draftId }), /标识/)
  assert.throws(() => w.create({ agent: p.id, projectId, draftId: '../outside' }), /标识/)
  await assert.rejects(
    turn(p.id, 'test', draftId, {
      attachments: [{ name: 'archive.7z', type: 'application/octet-stream', data: 'AQID' }],
    }),
    /此 Messages 接口/,
  )
  assert.deepEqual(calls, [])
  const result = await w.manageProvider('retire', { id: p.id })
  assert.equal(result.retained, true)
  assert.equal(result.profiles[0].enabled, false)
  assert.equal(result.profiles[0].hasKey, false)
  await assert.rejects(turn(p.id, 'test', draftId), /停用/)
  assert.equal((await w.snapshot()).projects[0].chats[0].id, draftId)
})
