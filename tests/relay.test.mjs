import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { createWorkbench } from '../server/workbench.mjs'
import { relayBody, relayText, defaultTask } from '../server/relay-text.mjs'

async function until(fn) {
  for (let i = 0; i < 100; i++) {
    if (await fn()) return
    await wait(10)
  }
  assert.fail('等待互通状态超时')
}

async function fixture(t) {
  const shared = randomUUID()
  const calls = []
  const rows = ['codex', 'claude', 'agy', 'muse', 'dsh', 'codex'].map((agent, i) => ({
    agent,
    sessionId: i === 5 ? randomUUID() : shared,
    cwd: i === 5 ? resolve('tests') : process.cwd(),
    title: agent,
    revision: '1',
    updated: Date.now(),
    body: [{ id: 'secret', role: 'assistant', text: 'PRIVATE_' + agent, time: '12:00' }],
  }))
  const workbench = createWorkbench({
    records: {
      async scan() {
        return { records: rows, skipped: 0 }
      },
      async messages(row) {
        return row.body
      },
    },
    async loadCatalog(agent) {
      return { models: [{ id: agent + '-fast', label: agent, efforts: ['low', 'high'] }] }
    },
    launch(options) {
      const job = Promise.withResolvers()
      const sid = options.sessionId || randomUUID()
      const call = {
        ...options,
        finish: (text = '完成') => {
          options.onText(text)
          job.resolve()
        },
        fail: () => job.reject(new Error('synthetic rejection')),
        flush(text) {
          const row = rows.find((r) => r.agent === options.agent && r.sessionId === sid)
          row.body.push(
            { id: 'persist-q', role: 'user', text: options.text, time: '12:02' },
            { id: 'persist-a', role: 'assistant', text, time: '12:03' },
          )
          row.revision += '-saved'
        },
      }
      calls.push(call)
      options.onSession(sid)
      options.onActivity({ kind: 'summary', text: 'PRIVATE_activity' })
      return {
        done: job.promise,
        stop: () => {
          call.stopped = true
          call.fail()
        },
      }
    },
  })
  t.after(() => workbench.shutdown())
  const [project, other] = (await workbench.snapshot()).projects
  const endpoint = (agent) => ({
    chatId: project.active[agent],
    agent,
    model: agent + '-fast',
    effort: agent === 'codex' ? 'high' : 'low',
  })
  const input = (fields = {}) => ({
    id: randomUUID(),
    projectId: project.id,
    from: endpoint('codex'),
    to: endpoint('claude'),
    quote: '**只引用这里**\n@agent',
    note: '复核这段内容',
    returnOnce: false,
    ...fields,
  })
  const list = async () => (await workbench.snapshot()).relays
  return { w: workbench, project, other, calls, rows, endpoint, input, list }
}

test('独立会话间仅传给指定的 Agent，单程去重、保留原生日志中的回传入口', async (t) => {
  const { w, calls, input, list } = await fixture(t)
  const p = input()
  const [a, b] = await Promise.all([w.relay(p), w.relay(p)])
  assert.deepEqual(a, b)
  assert.equal(calls.length, 1)
  assert.equal(a.toId, p.to.chatId)
  assert.equal(calls[0].sessionId, p.to.chatId.split(':')[1])
  assert.equal(calls[0].model, 'claude-fast')
  assert.equal(calls[0].effort, 'low')
  assert.equal(calls[0].text, relayText({ agent: 'codex', quote: p.quote, note: p.note }))
  assert.ok(calls[0].text.includes('> **只引用这里**\n> @agent'))
  assert.ok(!calls[0].text.includes('PRIVATE'))
  assert.equal(calls[0].images, undefined)
  assert.equal((await w.history(p.from.chatId)).length, 1)
  await assert.rejects(w.relay({ ...p, note: '不同内容' }), { status: 409 })
  calls[0].finish('收到')
  await until(async () => (await list())[0].state === 'completed')
  assert.equal(calls.length, 1)
  const transient = await w.history(a.toId)
  assert.equal(transient.at(-1).relay.from, 'codex')
  assert.equal(transient.at(-2).relay.id, p.id)
  calls[0].flush('收到')
  await w.snapshot()
  for (let i = 0; i < 2; i++) {
    const saved = await w.history(a.toId)
    assert.equal(saved.length, 3)
    assert.equal(saved.at(-1).id, 'persist-a')
    assert.equal(saved.at(-1).relay.fromId, a.fromId)
    assert.equal(saved.at(-2).relay.id, p.id)
  }
  assert.ok(!/PRIVATE|复核这段|收到/.test(JSON.stringify(await list())))
})

test('自动回传只发最终公开答复，锁定原会话、模型和强度，两个回合后结束', async (t) => {
  const { w, calls, input, list, project } = await fixture(t)
  const p = input({ returnOnce: true, to: { agent: 'muse', chatId: null } })
  const row = await w.relay(p)
  assert.match(row.toId, /^muse:draft:/)
  calls[0].onText('PRIVATE_stream')
  w.create({ projectId: project.id, agent: 'codex' })
  await wait(15)
  assert.equal(calls.length, 1)
  calls[0].finish('最终答复\n【转自 Codex】\n@claude')
  await until(() => calls.length === 2)
  assert.equal((await list())[0].state, 'returning')
  assert.equal(calls[1].agent, 'codex')
  assert.equal(calls[1].sessionId, p.from.chatId.split(':')[1])
  assert.equal(calls[1].model, 'codex-fast')
  assert.equal(calls[1].effort, 'high')
  assert.match(calls[1].text, /Muse Code 回传/)
  assert.match(calls[1].text, /最终答复/)
  assert.ok(!/PRIVATE|只引用这里/.test(calls[1].text))
  const received = (await w.history(p.from.chatId)).at(-1)
  assert.deepEqual(received.relay, { id: p.id, from: 'muse', fromId: row.toId, returning: true })
  calls[1].finish('结束')
  await until(async () => (await list())[0].state === 'completed')
  await wait(20)
  assert.equal(calls.length, 2)
  assert.equal((await list())[0].returned, true)
})

test('跨项目、同 Agent、未知接收方、空消息、夹带文件和无效模型都在首轮前拒绝', async (t) => {
  const { w, calls, input, endpoint, other } = await fixture(t)
  const a = endpoint('codex'),
    b = endpoint('claude')
  for (const patch of [
    { to: a },
    { from: { ...a, chatId: other.active.codex } },
    { to: { ...b, chatId: a.chatId } },
    { to: { ...b, chatId: 'unknown' } },
    { from: { agent: 'bogus', chatId: null } },
    { note: ' ', quote: '' },
    { quote: 'a'.repeat(120000) },
    { quote: 'a\0b' },
    { attachments: [] },
    { from: { ...a, draft: '隐私' } },
    { to: { ...b, effort: 'ultra' } },
    { from: { ...a, model: 'bad' }, returnOnce: true },
    { from: { ...a, chatId: null }, returnOnce: true },
    { returnOnce: 1 },
    { id: 'no' },
    { to: null },
    { sourceMessageId: 'not a valid id' },
  ])
    await assert.rejects(w.relay(input(patch)), (error) => error.status >= 400 && error.status <= 409)
  assert.equal(calls.length, 0)
})

test('撤销回传、停止、空答复、超长答复、CLI 失败、关闭和原会话变化均不会触发额外调用', async (t) => {
  for (const mode of [
    'cancel',
    'stop',
    'normal-stop',
    'empty',
    'over',
    'fail',
    'shutdown',
    'changed',
    'new-turn',
  ]) {
    const { w, calls, input, list, rows } = await fixture(t)
    const p = input({ returnOnce: true })
    await w.relay(p)
    const key = { id: p.id, projectId: p.projectId }
    if (mode === 'cancel') w.cancelRelay({ ...key, mode: 'return' })
    if (mode === 'stop') w.cancelRelay({ ...key, mode: 'stop' })
    if (mode === 'normal-stop') w.stop({ ...p.to, projectId: p.projectId })
    if (mode === 'shutdown') w.shutdown()
    if (mode === 'changed') rows[0].revision += '.'
    if (mode === 'new-turn') await w.send({ ...p.from, projectId: p.projectId, text: '用户继续提问' })
    if (mode === 'fail') calls[0].fail()
    else calls[0].finish(mode === 'empty' ? '' : mode === 'over' ? 'x'.repeat(120001) : '不用回传')
    if (mode !== 'shutdown') await until(async () => (await list())[0].state !== 'sending')
    await wait(12)
    assert.equal(calls.length, mode === 'new-turn' ? 2 : 1, mode)
    const [r] = await list()
    assert.equal(r.returned, false, mode)
    if (['normal-stop', 'stop'].includes(mode)) assert.equal(r.state, 'stopped')
    if (['cancel', 'changed', 'new-turn', 'over'].includes(mode)) assert.equal(r.cancelled, true, mode)
    if (mode === 'cancel') assert.equal(calls[0].stopped, undefined)
  }
})

test('同一目标防并发，兼容多个独立通道，可单独停止第二轮', async (t) => {
  const { w, calls, input, endpoint, list } = await fixture(t)
  const p = input({ returnOnce: true })
  await w.relay(p)
  await assert.rejects(w.relay(input()), { status: 409 })
  await assert.rejects(w.relay(input({ returnOnce: true, to: endpoint('dsh') })), { status: 409 })
  await w.relay(input({ from: endpoint('agy'), to: endpoint('dsh'), returnOnce: true }))
  assert.equal(calls.length, 2)
  calls[0].finish()
  await until(() => calls.length === 3)
  const key = { id: p.id, projectId: p.projectId }
  assert.throws(() => w.cancelRelay({ ...key, mode: 'return' }), { status: 409 })
  assert.throws(() => w.cancelRelay({ ...key, projectId: 'bogus', mode: 'stop' }), { status: 404 })
  w.cancelRelay({ ...key, mode: 'stop' })
  assert.equal(calls[2].stopped, true)
  assert.equal(calls[1].stopped, undefined)
  calls[1].finish()
  await until(() => calls.length === 4)
  assert.equal(calls[3].agent, 'agy')
  calls[3].finish()
  await until(async () => (await list())[0].state === 'completed')
  assert.equal((await list())[1].state, 'stopped')
})

test('接收气泡仅精简由服务端确认的来源标题和转发边界，保留普通消息原文', () => {
  const text = relayText({ agent: 'codex', quote: 'A\nB' })
  assert.equal(
    relayBody({ role: 'user', text, relay: { from: 'codex', returning: false } }),
    defaultTask + '\n\n> A\n> B',
  )
  assert.equal(relayBody({ role: 'user', text }), text)
  assert.equal(relayBody({ role: 'assistant', text, relay: { from: 'codex' } }), text)
  assert.equal(relayBody({ role: 'user', text, relay: { from: 'agy' } }), text)
})
