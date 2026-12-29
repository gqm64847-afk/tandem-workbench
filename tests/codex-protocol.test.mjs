import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { setImmediate as flush } from 'node:timers/promises'
import { test } from 'node:test'
import { codexProtocol, launchCodex } from '../server/codex.mjs'

const cwd = process.cwd()
const sessionId = randomUUID()
const id = randomUUID()
const secret = 'must-not-leak'
const turn = { id, items: [], status: 'inProgress' }
const active = { threadId: sessionId, turnId: id }
const opened = {
  cwd,
  sandbox: { type: 'workspaceWrite' },
  thread: {
    id: sessionId,
    cwd,
    status: { type: 'idle' },
    turns: [{ items: [{ type: 'agentMessage', text: secret }] }],
  },
}
const answer = { type: 'agentMessage', phase: 'final_answer', text: '明确回复' }
function run(overrides = {}) {
  const sent = [],
    results = [],
    activities = [],
    prompts = [],
    sessions = [],
    answers = []
  let fallback = 0
  const wire = codexProtocol(
    {
      agent: 'codex',
      cwd,
      sessionId,
      text: '问题',
      model: 'model',
      effort: 'high',
      onSession: (s) => sessions.push(s),
      onActivity: (s) => activities.push(s),
      onText: (s) => answers.push(s),
      onPermission: async (s) => {
        prompts.push(s)
        return true
      },
      ...overrides,
    },
    (packet) => sent.push(packet),
    (err) => results.push(err),
    () => fallback++,
  )
  wire.start()
  const reply = (id, result) => wire.receive({ id, result })
  const event = (method, params = {}) => wire.receive({ method, params: { ...active, ...params } })
  const finish = (changes = {}) =>
    event('turn/completed', { turn: { ...turn, status: 'completed', ...changes } })
  return {
    wire,
    sent,
    results,
    activities,
    prompts,
    sessions,
    answers,
    reply,
    event,
    finish,
    legacy: () => fallback,
  }
}

test('Codex 原生通道先核实工作区、沙箱和会话，再提交一次完整图文', () => {
  for (const existing of [null, sessionId]) {
    const path = join(cwd, 'tmp, image.png')
    const s = run({ sessionId: existing, images: [{ path }] })
    s.reply(0, { userAgent: 'test' })
    assert.equal(s.sent.at(-1).method, existing ? 'thread/resume' : 'thread/start')
    assert.equal(s.sent.at(-1).params.sandbox, 'workspace-write')
    assert.equal(s.sent.at(-1).params.threadId, existing || undefined)
    assert.doesNotMatch(JSON.stringify(s.sent), /问题|image.png/)
    s.reply(1, opened)
    s.reply(1, opened)
    assert.deepEqual(s.sessions, [sessionId])
    const starts = s.sent.filter((p) => p.method === 'turn/start')
    assert.equal(starts.length, 1)
    assert.deepEqual(starts[0].params, {
      cwd,
      threadId: sessionId,
      model: 'model',
      effort: 'high',
      input: [
        { type: 'localImage', path },
        { type: 'text', text: '问题', text_elements: [] },
      ],
    })
    s.reply(2, { turn })
    s.event('item/completed', { item: answer })
    assert.deepEqual(s.answers, [])
    s.finish()
    s.finish()
    assert.deepEqual(s.results, [undefined])
    assert.deepEqual(s.answers, ['明确回复'])
  }
})

test('Codex 授权或身份不匹配时不写入用户消息，也不切到其他会话', () => {
  for (const [response, code] of [
    [{ ...opened, thread: { ...opened.thread, id: randomUUID() } }, 'MISMATCH'],
    [{ ...opened, cwd: join(cwd, 'tests') }, 'MISMATCH'],
    [{ ...opened, thread: { ...opened.thread, status: { type: 'active' } } }, 'BUSY'],
    [{ ...opened, sandbox: { type: 'dangerFullAccess' } }, 'SANDBOX'],
    [{ ...opened, sandbox: null }, 'SANDBOX'],
  ]) {
    const s = run()
    s.reply(0, {})
    s.reply(1, response)
    assert.equal(s.results[0].code, 'AGENT_' + code)
    assert.deepEqual(s.sessions, [])
    assert.equal(s.legacy(), 0)
    assert.equal(
      s.sent.some((x) => x.method === 'turn/start'),
      false,
    )
  }
})
test('Codex 拒绝无效目录、标识和图片参数，无需启动进程', async () => {
  const options = { agent: 'codex', cwd, sessionId, text: '问题' }
  for (const invalid of [
    { cwd: 'relative' },
    { sessionId: '--last' },
    { images: [{ path: '--help' }] },
    { model: ' bad' },
    { effort: '--unverified' },
  ]) {
    await assert.rejects(launchCodex({ ...options, ...invalid }).done)
  }
})
test('仅初始化明确不支持时允许兼容模式，恢复或发送后绝不重放', () => {
  for (const id of [0, 1, 2]) {
    const s = run()
    if (id >= 1) s.reply(0, {})
    if (id === 2) s.reply(1, opened)
    const failure = { id, error: { code: -32601, message: secret } }
    s.wire.receive(failure)
    s.wire.receive(failure)
    assert.equal(s.legacy(), Number(id === 0))
    if (id !== 0) {
      assert.equal(s.results[0].code, 'AGENT_VERSION')
      assert.ok(!s.results[0].message.includes(secret))
    }
    assert.equal(s.sent.filter((v) => v.method === 'turn/start').length, Number(id === 2))
  }
  const s = run()
  s.reply(0, {})
  s.wire.receive({ id: 1, error: { code: -32600, message: 'no rollout found for thread id ' + secret } })
  assert.equal(s.results[0].code, 'AGENT_NO_SESSION')
  assert.equal(s.legacy(), 0)
  assert.equal(
    s.sent.some((x) => x.method === 'turn/start'),
    false,
  )
  assert.ok(!s.results[0].message.includes(secret))
})
test('仅提交已确认轮次的最终答复，拒绝隐藏事件、旧会话、丢失完结和中断', () => {
  for (const mode of ['early', 'failed', 'wrong', 'hidden', 'fallback', 'malformed', 'partial']) {
    const s = run()
    s.reply(0, {})
    s.reply(1, opened)
    const fake = { ...answer, text: secret }
    s.event('item/completed', { turnId: randomUUID(), item: fake })
    s.event('item/completed', { threadId: randomUUID(), item: fake })
    s.event('item/completed', { item: { ...fake, phase: 'analysis' } })
    s.event('item/completed', { item: { ...fake, phase: 'partial_answer' } })
    s.event('item/completed', { item: { ...fake, delivery: 'async' } })
    s.event('item/completed', { item: { ...fake, private: true } })
    s.event('item/completed', { item: { type: 'reasoning', text: secret } })
    s.event('item/started', { item: { type: 'commandExecution', command: secret } })
    s.event('item/completed', { item: { ...answer, phase: 'commentary', text: '正在处理' } })
    s.event('item/agentMessage/delta', { delta: secret })
    s.event('error', { willRetry: true, error: { message: 'network error' } })
    if (mode === 'early') {
      s.event('item/completed', { item: answer })
      s.finish()
    }
    assert.deepEqual(s.answers, [])
    s.reply(2, mode === 'malformed' ? {} : { turn })
    s.finish({ id: randomUUID() })
    if (mode === 'wrong') s.event('item/completed', { turnId: randomUUID(), item: fake })
    if (['partial', 'failed'].includes(mode)) s.event('item/completed', { item: answer })
    if (mode === 'partial') s.wire.cancel()
    s.finish(
      mode === 'failed'
        ? { status: 'failed', error: { message: 'quota ' + secret } }
        : mode === 'fallback'
          ? { items: [answer] }
          : {},
    )
    if (['early', 'fallback'].includes(mode)) assert.deepEqual(s.answers, ['明确回复'])
    else assert.deepEqual(s.answers, [])
    if (mode === 'partial') assert.equal(s.sent.at(-1).method, 'turn/interrupt')
    else if (mode === 'failed') assert.equal(s.results[0].code, 'AGENT_QUOTA')
    else if (mode === 'malformed') assert.equal(s.results[0].code, 'AGENT_PROTOCOL')
    else if (['hidden', 'wrong'].includes(mode)) assert.equal(s.results[0].code, 'AGENT_EMPTY')
    assert.ok(!JSON.stringify([s.activities, s.answers, s.results]).includes(secret))
  }
})
test('Codex 工具授权仅对应本轮单次操作，不对跨会话或未展示的操作放行', async () => {
  const s = run()
  s.reply(0, {})
  s.reply(1, opened)
  s.reply(2, { turn })
  const method = 'item/commandExecution/requestApproval'
  const params = { ...active, command: 'git status', cwd, itemId: 'tool1' }
  s.wire.receive({ method, id: 80, params: { ...params, turnId: 'foreign' } })
  s.wire.receive({
    method,
    id: 81,
    params: { ...params, networkApprovalContext: { host: 'example.invalid' } },
  })
  s.wire.receive({ method, id: 82, params })
  await flush()
  assert.equal(s.prompts.length, 1)
  assert.deepEqual(
    s.sent.slice(-3).map((row) => row.result.decision),
    ['decline', 'decline', 'accept'],
  )
  s.wire.receive({
    method: 'item/fileChange/requestApproval',
    id: 83,
    params: { ...active, itemId: 'changes' },
  })
  assert.equal(s.sent.at(-1).result.decision, 'decline')
  s.event('item/started', {
    item: { id: 'changes', type: 'fileChange', changes: [{ path: 'README', diff: 'test' }] },
  })
  s.wire.receive({
    method: 'item/fileChange/requestApproval',
    id: 84,
    params: { ...active, itemId: 'changes' },
  })
  await flush()
  assert.equal(s.sent.at(-1).result.decision, 'accept')
  s.wire.receive({ method: 'item/permissions/requestApproval', id: 85, params })
  assert.equal(s.sent.at(-1).error.code, -32601)
  s.wire.cancel()
  assert.equal(s.sent.at(-1).method, 'turn/interrupt')
  assert.deepEqual(s.sent.at(-1).params, active)
  assert.deepEqual(s.answers, [])
})
