import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { agyArguments, extraProtocol, extraRecords, launchExtra, startExtraLogin } from '../server/extra.mjs'

const id = '11111111-2222-3333-4444-555555555555'
const other = '11111111-2222-3333-4444-666666666666'
const cwd = process.cwd()
async function fixture(t) {
  const base = await realpath(cwd)
  const root = await mkdtemp(join(base, '.extra-test-'))
  t.after(async () => {
    assert.equal(dirname(await realpath(root)), base)
    await rm(root, { recursive: true })
  })
  return root
}

test('Antigravity uses typed JSON stdin and only exposes the final answer for the selected UUID', () => {
  const input = [],
    out = []
  const run = extraProtocol(
    {
      agent: 'agy',
      sessionId: id,
      cwd,
      text: 'hello\n--continue',
      onSession: (v) => out.push(v),
      onText: (v) => out.push(v),
    },
    (v) => input.push(v),
    () => {},
  )
  run.start()
  assert.deepEqual(input, [{ event: 'user', message: { content: 'hello\n--continue' } }])
  run.receive({ event: 'init', conversation_id: id })
  run.receive({ event: 'step_update', step_update: { text_delta: 'private' } })
  run.receive({ event: 'result', result: { conversation_id: id, status: 'SUCCESS', response: 'ok' } })
  assert.equal(run.result(), id)
  assert.deepEqual(out, [id, 'ok'])
  assert.throws(() => run.receive({ event: 'init', conversation_id: other }), /不符/)
})

test('Antigravity pairs the actual tier slug and --effort, activity never contains model or tool payloads', () => {
  const options = { agent: 'agy', sessionId: id, model: 'gemini-4-neon-high', effort: 'xhigh' }
  assert.deepEqual(agyArguments(options), [
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--conversation',
    id,
    '--model',
    'gemini-4-neon-xhigh',
    '--effort',
    'xhigh',
  ])
  const activity = []
  const api = extraProtocol(
    { ...options, onActivity: (item) => activity.push(item) },
    () => {},
    () => {},
  )
  api.receive({ event: 'init', conversation_id: id })
  for (const [conversation_id, step_index, step_type, tool_name] of [
    [id, 1, 'thinking', 'hidden'],
    [other, 2, 'tool', 'view_file'],
    [id, 2, 'tool', 'run_command'],
    [id, 2, 'tool', 'run_command'],
    [id, 3, 'agent_response'],
    [id, 3, 'agent_response'],
    [id, 4, 'tool', 'hidden'],
  ])
    api.receive({
      event: 'step_update',
      step_update: {
        step_type,
        tool_name,
        step_index,
        conversation_id,
        state: 'ACTIVE',
        text_delta: 'hidden',
        tool_info: { parameters: 'hidden' },
      },
    })
  assert.deepEqual(
    activity.map((e) => e.text),
    ['已连接 Antigravity', '执行命令', '正在生成回复', '调用工具'],
  )
})

test('DSH sets the exact provider/model first, then verifies the dependent effort before submitting', () => {
  const model = '["secondary","flash"]'
  const original = '["first","flash"]'
  const selectors = (currentValue, effort) => [
    {
      type: 'select',
      id: 'model',
      currentValue,
      options: [{ options: [{ value: original }, { value: model }] }],
    },
    {
      type: 'select',
      id: 'reasoning_effort',
      currentValue: effort,
      options: (currentValue === model ? ['low', 'high'] : ['low']).map((value) => ({ value })),
    },
  ]
  const messages = [],
    activity = []
  const api = extraProtocol(
    {
      agent: 'dsh',
      sessionId: id,
      cwd,
      text: 'hi',
      model,
      effort: 'high',
      onActivity: (item) => activity.push(item),
    },
    (row) => messages.push(row),
    () => {},
  )
  api.start()
  api.receive({ id: 1, result: { protocolVersion: 1 } })
  api.receive({ id: 2, result: { configOptions: selectors(original, 'low') } })
  assert.deepEqual(messages.at(-1).params, { configId: 'model', value: model, sessionId: id })
  api.receive({ id: messages.at(-1).id, result: { configOptions: selectors(model, 'low') } })
  assert.deepEqual(messages.at(-1).params, { configId: 'reasoning_effort', value: 'high', sessionId: id })
  assert.throws(
    () => api.receive({ id: messages.at(-1).id, result: { configOptions: selectors(original, 'high') } }),
    /未确认/,
  )
  assert.equal(
    messages.some((v) => v.method === 'session/prompt'),
    false,
  )
  api.receive({ id: messages.at(-1).id, result: { configOptions: selectors(model, 'high') } })
  assert.equal(messages.at(-1).method, 'session/prompt')
  for (const [sessionId, sessionUpdate, title] of [
    [id, 'agent_thought_chunk', 'hidden'],
    [other, 'tool_call', 'hidden'],
    [id, 'tool_call', 'bash'],
  ])
    api.receive({
      method: 'session/update',
      params: {
        sessionId,
        update: { sessionUpdate, title, rawInput: 'hidden', content: { type: 'text', text: 'hidden' } },
      },
    })
  assert.deepEqual(
    activity.map((e) => e.text),
    ['正在请求 DeepSeek', '执行命令'],
  )
})

test('DSH ACP resumes by id, ignores other conversations and thoughts, and denies permission prompts', () => {
  const messages = [],
    out = [],
    sessionId = 'session-' + id
  const api = extraProtocol(
    { agent: 'dsh', sessionId, cwd, text: 'test', onSession: (v) => out.push(v), onText: (v) => out.push(v) },
    (req) => messages.push(req),
    () => {},
  )
  api.start()
  api.receive({ id: 1, result: { protocolVersion: 1 } })
  assert.equal(messages[1].method, 'session/resume')
  assert.deepEqual(messages[1].params, { sessionId, cwd, mcpServers: [] })
  api.receive({ id: 2, result: { configOptions: [] } })
  assert.equal(messages[2].method, 'session/prompt')
  assert.equal(messages[2].params.sessionId, sessionId)
  api.receive({ id: 23, method: 'session/request_permission', params: { sessionId } })
  assert.equal(messages[3].result.outcome.outcome, 'cancelled')
  for (const [target, kind, text] of [
    [other, 'agent_message_chunk', 'foreign'],
    [sessionId, 'agent_thought_chunk', 'private'],
    [sessionId, 'agent_message_chunk', 'ok'],
  ]) {
    api.receive({
      method: 'session/update',
      params: { sessionId: target, update: { sessionUpdate: kind, content: { type: 'text', text } } },
    })
  }
  api.receive({ id: 3, result: { stopReason: 'end_turn' } })
  api.result()
  assert.deepEqual(out, [sessionId, 'ok'])
})

test('Native archives retain distinct provider IDs, filtering internal payloads, metadata and subagents', async (t) => {
  const root = await fixture(t)
  const dsh = join(root, '.dsh', 'sessions', 'scope')
  const agy = join(root, '.gemini', 'antigravity', 'brain', id, '.system_generated', 'logs')
  await mkdir(agy, { recursive: true })
  const frame = (row) => zstdCompressSync(JSON.stringify(row) + '\n')
  for (const [session, depth] of [
    [id, 0],
    [other, 1],
  ]) {
    await mkdir(join(dsh, session), { recursive: true })
    await writeFile(
      join(dsh, session, 'session.v4.jsonl.zstd'),
      Buffer.concat([
        frame({ type: 'session', id: session, cwd: root, delegationDepth: depth }),
        frame({
          type: 'user/message',
          data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'hello' }] },
        }),
        frame({
          type: 'user/message',
          data: { role: 'user', source: { kind: 'plugin' }, content: [{ type: 'text', text: 'hidden' }] },
        }),
        frame({
          type: 'assistant/message',
          data: {
            message: {
              role: 'assistant',
              content: [
                { type: 'reasoning', text: 'hidden' },
                { type: 'text', text: 'world' },
              ],
            },
          },
        }),
      ]),
    )
  }
  await writeFile(
    join(agy, 'transcript.jsonl'),
    [
      {
        type: 'USER_INPUT',
        source: 'USER_EXPLICIT',
        status: 'DONE',
        content: '<USER_REQUEST>question</USER_REQUEST><ADDITIONAL_METADATA>private</ADDITIONAL_METADATA>',
      },
      { type: 'SYSTEM_MESSAGE', status: 'DONE', content: 'internal' },
      { type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', content: 'answer', thinking: 'private' },
    ]
      .map((r) => JSON.stringify(r))
      .join('\n'),
  )
  const store = extraRecords({ home: root })
  const { records } = await store.scan()
  assert.equal(records.length, 2)
  for (const row of records) {
    assert.equal(row.sessionId, id)
    assert.deepEqual(
      (await store.messages(row)).map((m) => m.text),
      row.agent === 'dsh' ? ['hello', 'world'] : ['question', 'answer'],
    )
  }
  await assert.rejects(store.messages({ ...records[0] }), /未知/)
  await assert.rejects(
    launchExtra({ agent: 'dsh', cwd: root, text: 'x', sessionId: '--continue' }).done,
    /无效/,
  )
  await assert.rejects(startExtraLogin('muse'), /不支持/)
})

test('Native process adapter binds a synthetic DSH ACP session and stops only its own process', async (t) => {
  const root = await fixture(t)
  const fake = join(root, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
  await mkdir(dirname(fake), { recursive: true })
  await writeFile(
    fake,
    `
    if(process.argv[2]!=='acp')process.exit(1)
    const readline=require('node:readline')
    const stream=readline.createInterface({input:process.stdin})
    stream.on('line',line=>{
      const {id,params,method}=JSON.parse(line)
      const sessionId='${id}'
      if(method==='session/prompt'){
        if(params.sessionId!==sessionId)process.exit(3)
        if(params.prompt[0].text==='wait')return
        console.log(JSON.stringify({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'hello'}}}}))
      }
      console.log(JSON.stringify({id,result:{sessionId,stopReason:'end_turn'}}))
    })
  `,
  )
  const old = process.env.PATH
  process.env.PATH = root
  t.after(() => {
    process.env.PATH = old
  })
  const result = []
  const opts = {
    agent: 'dsh',
    cwd: root,
    text: 'test',
    sessionId: null,
    onSession: (v) => result.push(v),
    onText: (v) => result.push(v),
  }
  const first = launchExtra(opts)
  const second = launchExtra({ ...opts, text: 'wait', onSession: () => second.stop() })
  await Promise.all([first.done, assert.rejects(second.done, { name: 'AbortError' })])
  assert.deepEqual(result, [id, 'hello'])
})
