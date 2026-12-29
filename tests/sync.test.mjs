import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { createSyncStore } from '../src/sync-state.ts'

function fixture() {
  const pending = []
  const storage = new Map()
  const store = createSyncStore(
    (path, signal) =>
      new Promise((resolve) => {
        pending.push({
          path,
          signal,
          async reply(body, status = 200) {
            resolve(status === 204 ? new Response(null, { status }) : Response.json(body, { status }))
            await flush()
          },
        })
      }),
    { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) },
  )
  function next(path = '/api/sessions') {
    const call = pending.shift()
    assert.equal(call?.path, path)
    return call
  }
  store.start()
  const state = store.getSnapshot
  const chat = (id) => state().project?.chats.find((c) => c.id === id)
  return { store, pending, next, storage, state, chat }
}

function index(version, groups = { p1: ['a1', 'b1', 'a2'], p2: [] }) {
  const counts = { codex: 0, claude: 0 }
  const projects = Object.entries(groups).map(([id, ids]) => {
    const active = { codex: '', claude: '' }
    const chats = ids.map((cid) => {
      const agent = cid.startsWith('a') ? 'codex' : 'claude'
      active[agent] ||= cid
      counts[agent]++
      return {
        id: cid,
        agent,
        title: 'private session',
        updated: 1,
        revision: '1',
        messages: [],
        files: [],
        draft: '',
        model: 'm',
      }
    })
    return { id, active, name: 'private project', chats, branch: '' }
  })
  return { version, projects, counts, skipped: 0 }
}

function body(text) {
  return { messages: [{ id: 'm', role: 'user', text, time: '01:01' }] }
}

test('只加载选中会话，同步时保留两侧选择，存储只有 ID', async () => {
  const { store, next, state, pending, storage, chat } = fixture()
  await next().reply(index('one'))
  const old = next('/api/sessions/a1')
  const right = next('/api/sessions/b1')
  assert.equal(pending.length, 0)
  store.openChat('a2')
  assert.equal(old.signal.aborted, true)
  assert.equal(right.signal.aborted, false)
  await right.reply(body('right'))
  await next('/api/sessions/a2').reply(body('left'))
  await old.reply(body('stale'))
  assert.deepEqual(state().project.active, { codex: 'a2', claude: 'b1' })
  assert.equal(chat('a1').messages.length, 0)
  assert.equal(chat('a2').messages[0].text, 'left')
  assert.equal(chat('b1').messages[0].text, 'right')
  store.poll()
  await next('/api/sessions?since=one').reply(index('two'))
  assert.equal(pending.length, 0)
  assert.deepEqual(JSON.parse(storage.get('tandem.native.selection.v1')), {
    id: 'p1',
    active: { codex: 'a2', claude: 'b1' },
  })
  store.stop()
  assert.deepEqual(state().projects, [])
  store.start()
  await next().reply(index('two'))
  next('/api/sessions/b1')
  next('/api/sessions/a2')
  store.stop()
})

test('正文失败保留上次结果，版本未变化时只重试失败项', async () => {
  const { store, next, state, pending, chat } = fixture()
  await next().reply(index('one'))
  await next('/api/sessions/a1').reply(body('v1'))
  await next('/api/sessions/b1').reply(body('other'))
  const changed = index('two')
  Object.assign(changed.projects[0].chats[0], { updated: 1, revision: '2', pending: true })
  store.poll()
  await next('/api/sessions?since=one').reply(changed)
  assert.equal(chat('a1').pending, true)
  await next('/api/sessions/a1').reply({}, 503)
  assert.deepEqual([...state().failedIds], ['a1'])
  assert.equal(chat('a1').messages[0].text, 'v1')
  store.refresh()
  await next('/api/sessions?since=two').reply(null, 204)
  await next('/api/sessions/a1').reply(body('v2'))
  assert.equal(chat('a1').messages[0].text, 'v2')
  assert.equal(state().failedIds.size, 0)
  store.poll()
  await next('/api/sessions?since=two').reply({}, 500)
  assert.ok(state().error)
  assert.equal(chat('a1').messages[0].text, 'v2')
  assert.equal(pending.length, 0)
})

test('新建会话后排队刷新并跨项目定位，迟到的响应不能覆盖手动切换', async () => {
  const { store, next, state, pending } = fixture()
  const groups = { p1: [], p2: ['a2'] }
  await next().reply(index('one', groups))
  assert.deepEqual(state().project.active, { codex: '', claude: '' })
  store.poll()
  store.refresh('b3')
  assert.equal(pending.length, 1)
  await next('/api/sessions?since=one').reply(null, 204)
  groups.p3 = ['b3']
  await next().reply(index('two', groups))
  assert.equal(state().project.id, 'p3')
  assert.deepEqual(state().project.active, { codex: '', claude: 'b3' })
  await next('/api/sessions/b3').reply(body('b'))
  store.refresh('a4')
  store.selectProject('p1')
  groups.p4 = ['a4']
  await next().reply(index('three', groups))
  assert.equal(state().project.id, 'p1')
  assert.equal(pending.length, 0)
})

test('关闭同步后取消请求并释放会话，迟到的响应不会重新发布', async () => {
  const { store, next, state, pending } = fixture()
  await next().reply(index('one', { p: ['a1'] }))
  const detail = next('/api/sessions/a1')
  store.poll()
  const poll = next('/api/sessions?since=one')
  store.refresh('a2')
  store.stop()
  assert.ok(detail.signal.aborted && poll.signal.aborted)
  await detail.reply(body('stale'))
  await poll.reply(index('two'))
  assert.equal(state().project, null)
  assert.equal(state().lastSync, 0)
  assert.equal(pending.length, 0)
})

test('只请求可见分栏的正文，更换 Agent 时终止之前未完成的读取', async () => {
  const { store, next, pending, chat } = fixture()
  store.setVisible(['codex'])
  await next().reply(index('one'))
  const old = next('/api/sessions/a1')
  assert.equal(pending.length, 0)
  store.setVisible(['claude'])
  assert.ok(old.signal.aborted)
  await next('/api/sessions/b1').reply(body('claude'))
  await old.reply(body('late'))
  assert.deepEqual(chat('a1').messages, [])
  assert.equal(chat('b1').messages[0].text, 'claude')
  store.setVisible(['codex', 'claude'])
  await next('/api/sessions/a1').reply(body('codex'))
  assert.equal(pending.length, 0)
})

test('inactive history bodies are bounded while the visible sibling and titles survive', async () => {
  const { store, next, chat, state } = fixture()
  const ids = Array.from({ length: 15 }, (_, i) => 'a' + i)
  await next().reply(index('one', { p: ['b0', ...ids] }))
  await next('/api/sessions/b0').reply(body('other'))
  await next('/api/sessions/a0').reply(body('first'))
  for (const id of ids.slice(1)) {
    store.openChat(id)
    await next('/api/sessions/' + id).reply(body(id))
  }
  assert.equal(state().project.chats.length, 16)
  assert.equal(state().project.chats.filter((c) => c.messages.length > 0).length, 12)
  assert.equal(chat('b0').messages[0].text, 'other')
  assert.equal(chat('a0').messages.length, 0)
  store.openChat('a0')
  await next('/api/sessions/a0').reply(body('reloaded'))
  assert.equal(chat('a0').messages[0].text, 'reloaded')
  assert.equal(chat('b0').messages[0].text, 'other')
  store.stop()
})

test('两栏创建回执乱序时，从第一份包含新会话的同步快照起选中新草稿，迟到的回执不改变选择', async () => {
  const { store, next, state, pending } = fixture()
  await next().reply(index('one'))
  await next('/api/sessions/a1').reply(body('old A'))
  await next('/api/sessions/b1').reply(body('old B'))
  store.planDraft('p1', 'codex', 'a3')
  store.planDraft('p1', 'claude', 'b2')
  store.refresh()
  await next('/api/sessions?since=one').reply(index('two', { p1: ['a1', 'b1', 'b2'] }))
  assert.equal(store.plannedDraft('p1', 'codex'), 'a3')
  assert.equal(state().project.active.claude, 'b2')
  await next('/api/sessions/b2').reply(body('new B'))
  store.openChat('b1')
  store.poll()
  await next('/api/sessions?since=two').reply(index('three', { p1: ['a1', 'b1', 'a3', 'b2'] }))
  assert.deepEqual(state().project.active, { codex: 'a3', claude: 'b1' })
  assert.equal(store.plannedDraft('p1', 'codex'), undefined)
  await next('/api/sessions/a3').reply(body('new A'))
  store.openChat('a1')
  store.refresh()
  await next('/api/sessions?since=three').reply(null, 204)
  assert.deepEqual(state().project.active, { codex: 'a1', claude: 'b1' })
  assert.equal(pending.length, 0)
  store.stop()
})

test('相同 Agent 后创建的草稿优先，手动切换和离开项目后不抢焦点', async () => {
  const { store, next, state, pending } = fixture()
  await next().reply(index('one', { p1: ['a1'], p2: ['a7'] }))
  await next('/api/sessions/a1').reply(body('first'))
  store.planDraft('p1', 'codex', 'a2')
  store.planDraft('p1', 'codex', 'a3')
  store.refresh()
  await next('/api/sessions?since=one').reply(index('two', { p1: ['a1', 'a2'], p2: ['a7'] }))
  assert.equal(state().project.active.codex, 'a1')
  store.selectProject('p2')
  await next('/api/sessions/a7').reply(body('other'))
  store.refresh()
  await next('/api/sessions?since=two').reply(index('three', { p1: ['a1', 'a2', 'a3'], p2: ['a7'] }))
  assert.equal(state().project.id, 'p2')
  store.selectProject('p1')
  assert.equal(state().project.active.codex, 'a3')
  await next('/api/sessions/a3').reply(body('newest'))
  store.planDraft('p1', 'codex', 'a4')
  store.openChat('a2')
  await next('/api/sessions/a2').reply(body('manual'))
  store.refresh()
  await next('/api/sessions?since=three').reply(index('four', { p1: ['a1', 'a2', 'a3', 'a4'], p2: ['a7'] }))
  assert.equal(state().project.active.codex, 'a2')
  assert.equal(pending.length, 0)
  store.stop()
})
