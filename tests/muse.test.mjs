import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { launchMuse, museRecords, museStatus } from '../server/muse.mjs'
import { extraCatalog } from '../server/catalog-extra.mjs'

const sid = '019c0dc3-6e55-7413-9316-48553d3d1234'
const other = '019c0dc3-6e55-7413-9316-48553d3d1235'
const v7 = /^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/

// No real CLI, user directory, token or network. All wire traffic goes through
// in-memory streams, including a simulated host that emits events before its ack.
async function fixture(t, mode = '') {
  const home = await mkdtemp(join(tmpdir(), 'tandem-muse-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const file = join(home, process.platform === 'win32' ? 'muse.exe' : 'muse')
  if (mode !== 'missing') await writeFile(file, '', { mode: 0o700 })
  const session = {
    kind: 'root',
    sessionId: sid,
    workspaceRoot: home,
    status: 'idle',
    activeTurnId: null,
    title: 'Test',
    updatedAt: '2026-12-27T00:00:00Z',
    approvalMode: { mode: 'promptUnmatched' },
    providerId: mode === 'differentProvider' ? 'other' : 'meta',
    modelId: 'muse-demo',
  }
  const answer = {
    itemId: other,
    kind: 'agentMessage',
    status: 'completed',
    text: '回复',
    messagePhase: 'finalAnswer',
  }
  const items = [
    { itemId: sid, kind: 'userMessage', status: 'completed', text: '消息' },
    { ...answer, kind: 'reasoning', text: 'hidden' },
    { ...answer, kind: 'toolCall', text: 'hidden' },
    { ...answer, messagePhase: 'commentary', text: 'hidden' },
    answer,
  ]
  const frames = []
  const events = new EventEmitter()
  const opened = []
  const outputs = []
  const activity = []
  const usage = {
    observedAtMs: Date.now(),
    window: { resetsAtMs: Date.now() + 900000, windowDurationMins: 300, usedPercent: 23 },
    weekly: { resetsAtMs: Date.now() + 1800000, usedPercent: 123 },
  }
  const config = {
    home,
    path: home,
    spawnHost(binary, args, opts) {
      assert.equal(file, binary)
      assert.deepEqual(args, ['serve'])
      assert.equal(opts.shell, false)
      assert.equal(opts.cwd, home)
      assert.equal(opts.env.HOME, home)
      const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() })
      const send = (row) => child.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...row }) + '\n')
      child.stdin.on('finish', () => {
        child.stdout.end()
        child.emit('close', 0)
      })
      child.stdin.on('data', (raw) => {
        const { id, method, params } = JSON.parse(raw)
        frames.push({ method, params })
        const reply = (result) => send({ id, result })
        if (method === 'initialize')
          reply({
            schema: { version: 1, fingerprint: 'demo' },
            sandboxAvailability: 'available',
            museHome: home,
          })
        else if (method === 'model/list')
          reply({
            providerId: 'meta',
            profileId: null,
            source: 'providerCatalog',
            models: [
              {
                providerId: 'meta',
                profileId: null,
                modelId: 'muse-demo',
                displayLabel: 'Muse Demo',
                isDefault: true,
                variants: ['low', 'medium', 'unknown'],
                defaultReasoningEffort: 'low',
              },
              { providerId: 'other', profileId: null, modelId: 'hidden', displayLabel: 'hidden' },
            ],
          })
        else if (method === 'usage/read') reply(mode === 'earlyAck' ? {} : { usage })
        else if (method === 'session/list')
          reply(
            params.cursor
              ? { sessions: [{ ...session, sessionId: other }], nextCursor: null }
              : {
                  sessions: [session, { ...session, kind: 'subagent' }, { ...session, sessionId: '../' }],
                  nextCursor: 'next',
                },
          )
        else if (method === 'session/read') {
          const history =
            params.sessionId === sid
              ? { mode: 'inline', items }
              : { mode: 'snapshot', snapshot: { state: { items } } }
          reply({ session: { ...session, sessionId: params.sessionId }, history })
        } else if (['session/start', 'session/resume'].includes(method)) {
          if (mode === 'expired')
            return send({ id, error: { code: -32001, message: 'Session not found PRIVATE-CREDENTIAL' } })
          if (mode === 'auth')
            return send({
              id,
              error: { code: -32000, message: 'Authentication required PRIVATE-CREDENTIAL' },
            })
          const opened = { ...session, sessionId: params.sessionId }
          if (mode === 'id') opened.sessionId = other
          if (mode === 'cwd') opened.workspaceRoot = join(home, 'different')
          if (mode === 'busy') opened.activeTurnId = other
          if (mode === 'unsafe') opened.approvalMode = { mode: 'allowAll' }
          reply({ session: opened, pendingRequests: [] })
        } else if (method === 'turn/start') {
          const { sessionId, commandId } = params
          const turnId = mode === 'earlyAck' ? '019c0dc3-6e55-7413-9316-48553d3d1236' : commandId
          const ack = { commandId, turnId, status: 'accepted', disposition: 'started' }
          events.emit('started')
          if (mode === 'earlyAck') {
            reply(ack)
            send({ method: 'usage/changed', params: usage })
            send({ method: 'turn/modelAttemptStarted', params: { sessionId, turnId } })
            for (const kind of ['toolCall', 'reasoning'])
              send({
                method: 'item/started',
                params: { sessionId, item: { kind, turnId, args: 'hidden', text: 'hidden' } },
              })
            send({ method: 'item/started', params: { sessionId: other, item: { kind: 'toolCall', turnId } } })
          }
          if (mode === 'hang') return
          if (mode === 'approval')
            return send({ id: 'approval', method: 'approval/request', params: { sessionId } })
          send({ method: 'item/completed', params: { sessionId, item: { ...answer, turnId } } })
          send({
            method: 'item/completed',
            params: { sessionId: other, item: { ...answer, text: 'foreign', turnId } },
          })
          send({
            method: 'item/completed',
            params: { sessionId, item: { ...answer, text: 'wrong turn', turnId: other } },
          })
          send({
            method: 'turn/completed',
            params: {
              sessionId,
              turnId,
              terminal: ['error', 'quota'].includes(mode) ? 'failed' : 'completed',
              ...(mode === 'quota'
                ? { error: { code: 'rate_limit_exceeded', message: 'PRIVATE-CREDENTIAL' } }
                : {}),
            },
          })
          if (mode !== 'earlyAck') reply(ack)
        }
      })
      return child
    },
  }
  const run = (sessionId, selection = {}) =>
    launchMuse(
      {
        agent: 'muse',
        cwd: home,
        text: '消息',
        sessionId,
        ...selection,
        onActivity: (item) => activity.push(item),
        onSession: (id) => opened.push(id),
        onText: (text) => outputs.push(text),
      },
      config,
    )
  return { config, frames, events, opened, outputs, run, activity, usage }
}

test('MSP catalog honors provider, supported tiers and explicit usage observations only', async (t) => {
  const { config, run, frames, activity, usage } = await fixture(t, 'earlyAck')
  const info = await extraCatalog('muse', config)
  assert.deepEqual(info.models, [
    { id: 'muse-demo', label: 'Muse Demo', efforts: ['low', 'medium'], defaultEffort: 'low' },
  ])
  assert.equal(info.defaultId, 'muse-demo')
  assert.deepEqual(info.quotas, [])
  for (const sessionId of [sid, null]) {
    await run(sessionId, { model: 'muse-demo', effort: 'medium' }).done
    assert.equal(frames.at(-2).params.modelId, 'muse-demo')
    assert.equal(frames.at(-1).params.reasoningEffort, 'medium')
  }
  assert.deepEqual(
    activity.map((v) => v.text),
    ['已连接 Muse Code', '正在请求模型', '调用工具', '已连接 Muse Code', '正在请求模型', '调用工具'],
  )
  const { quotas } = await extraCatalog('muse', config)
  assert.deepEqual(quotas, [
    { label: '5 小时', remaining: 77, resetAt: usage.window.resetsAtMs },
    { label: '每周', remaining: 0, resetAt: usage.weekly.resetsAtMs },
  ])
})

test('MSP rejects changed providers and unsupported tiers without submitting a turn', async (t) => {
  const { run, frames } = await fixture(t, 'differentProvider')
  await assert.rejects(run(sid, { model: 'muse-demo', effort: 'high' }).done, /不支持/)
  await assert.rejects(run(sid, { model: 'muse-demo', effort: 'low' }).done, /提供方/)
  assert.ok(!frames.some((f) => ['session/resume', 'turn/start'].includes(f.method)))
})

test('missing Muse CLI is optional and never launches a process', async (t) => {
  const { config, run } = await fixture(t, 'missing')
  assert.equal(museStatus(config), 'missing')
  assert.deepEqual(await museRecords(config).scan(), { records: [], skipped: 0 })
  await assert.rejects(run(null).done, /未安装/)
})

test('new and resumed Muse turns bind to the selected session and turn before emitting results', async (t) => {
  const { config, frames, opened, outputs, run } = await fixture(t)
  assert.equal(museStatus(config), 'unknown')
  await run(null).done
  await run(sid).done
  assert.equal(museStatus(config), 'ready')
  assert.deepEqual(outputs, ['回复', '回复'])
  assert.deepEqual(
    frames.map((f) => f.method),
    [
      'initialize',
      'initialized',
      'session/start',
      'turn/start',
      'initialize',
      'initialized',
      'session/resume',
      'turn/start',
    ],
  )
  assert.match(opened[0], v7)
  assert.equal(opened[1], sid)
  assert.equal(frames[2].params.workspaceRoot, config.home)
  assert.equal(frames[6].params.sessionId, sid)
  for (const f of [frames[2], frames[3], frames[6], frames[7]]) assert.match(f.params.commandId, v7)
  assert.deepEqual(frames[7].params.input, [{ type: 'text', text: '消息' }])
})

test('wrong identity, workspace, busy turn or unsafe permission never receives a prompt', async (t) => {
  for (const mode of ['id', 'cwd', 'busy', 'unsafe']) {
    const { run, frames } = await fixture(t, mode)
    await assert.rejects(run(sid).done)
    await assert.rejects(run('../').done)
    assert.equal(frames.length, 3)
    assert.equal(frames[2].method, 'session/resume')
  }
})

test('MSP reconnect reports only the category and never mistakes a late failure for success', async (t) => {
  for (const [mode, kind] of [
    ['expired', 'NO_SESSION'],
    ['auth', 'AUTH'],
    ['quota', 'QUOTA'],
    ['id', 'MISMATCH'],
    ['unsafe', 'TERMINAL'],
    ['busy', 'BUSY'],
  ]) {
    const { run, frames, outputs } = await fixture(t, mode)
    await assert.rejects(
      run(sid).done,
      (error) => error.code === 'AGENT_' + kind && !/PRIVATE/.test(error.message),
    )
    assert.equal(frames.filter((row) => row.method === 'turn/start').length, mode === 'quota' ? 1 : 0)
    assert.deepEqual(outputs, [])
  }
})
test('the acknowledged turn id is authoritative even if different from the command id', async (t) => {
  const { run, outputs } = await fixture(t, 'earlyAck')
  await run(sid).done
  assert.deepEqual(outputs, ['回复'])
})

test('no approval forwarding and no false reply after a failed or stopped turn', async (t) => {
  for (const mode of ['approval', 'error', 'hang']) {
    const { run, frames, outputs, events } = await fixture(t, mode)
    const task = run(sid)
    if (mode === 'hang') {
      await once(events, 'started')
      task.stop()
    }
    await assert.rejects(task.done, mode === 'hang' ? { name: 'AbortError' } : /Muse Code/)
    assert.deepEqual(outputs, [])
    assert.equal(frames.at(-1).method, 'turn/start')
  }
})

test('read-only paging, isolated history, snapshot and inline message filtering', async (t) => {
  const { config, frames } = await fixture(t)
  const records = museRecords(config)
  t.after(() => records.close())
  const [a, b] = await Promise.all([records.scan(), records.scan()])
  assert.equal(a, b)
  assert.equal(a.skipped, 1)
  assert.deepEqual(
    a.records.map((r) => r.sessionId),
    [sid, other],
  )
  const messages = await Promise.all(a.records.map(records.messages))
  for (const history of messages)
    assert.deepEqual(
      history.map((m) => m.text),
      ['消息', '回复'],
    )
  assert.notEqual(messages[0][0].id, messages[1][0].id)
  await assert.rejects(records.messages({ ...a.records[0] }))
  assert.deepEqual(
    frames.map((f) => f.method),
    ['initialize', 'initialized', 'session/list', 'session/list', 'session/read', 'session/read'],
  )
})
