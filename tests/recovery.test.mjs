import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { test } from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { agentError, diagnostics, failureKind } from '../server/agent-errors.mjs'
import { createWorkbench } from '../server/workbench.mjs'
import { extraProtocol } from '../server/extra.mjs'
import { talk } from '../server/provider-api.mjs'
import { continuationOptions, needsContinuation } from '../src/agy-context.ts'

const cwd = process.cwd()
const privateText = 'PRIVATE-sample-not-for-ui'
const original = randomUUID()
const failMatch = (kind) => (error) => error.code === 'AGENT_' + kind && !error.message.includes(privateText)

test('故障分类保留已知原因和阶段，过滤日志、嵌套数据及拆开的控制符', () => {
  for (const [reason, kind] of [
    ['no rollout found for thread id ' + original, 'NO_SESSION'],
    ['No conversation found with session ID: ' + original, 'NO_SESSION'],
    ['session_not_found', 'NO_SESSION'],
    ['Invalid params: session is not resumable: session-test', 'NO_SESSION'],
    ['thread is already in use', 'BUSY'],
    ['Claude Code on Windows requires git-bash', 'GIT_BASH'],
    ['unexpected argument --effort', 'VERSION'],
    ['context_length_exceeded', 'CONTEXT'],
    ['max_tokens', 'LIMIT'],
    ['unsupported image', 'ATTACHMENT'],
    ['MISSING_CREDENTIAL', 'AUTH'],
    ['Authentication required', 'AUTH'],
    ['invalid_api_key', 'AUTH'],
    ['RESOURCE_EXHAUSTED', 'QUOTA'],
    ['reasoning_effort is not supported', 'EFFORT'],
    ['model_not_found', 'MODEL'],
    ['The working directory does not exist', 'CWD'],
    ['Failed to create Windows sandbox', 'SANDBOX'],
    ['requires approval', 'TERMINAL'],
    ['Access is denied', 'PERMISSION'],
    ['TOML parse error', 'CONFIG'],
    ['Missing optional dependency', 'MISSING'],
    ['connection timed out', 'TIMEOUT'],
    ['HTTP 503', 'UNAVAILABLE'],
    ['api request failed: ECONNRESET', 'NETWORK'],
  ]) {
    assert.equal(failureKind(reason), kind, reason)
    const d = diagnostics()
    d.append('\x1b[31m' + reason.slice(0, 5))
    d.append(reason.slice(5) + '\x1b[0m\nAuthorization: ' + privateText)
    const issue = d.error('FAILED', { stage: 'resume', exit: 2 })
    assert.ok(failMatch(kind)(issue), reason + ' ' + issue.code)
    assert.match(issue.message, /恢复会话 · 退出码 2/)
    assert.ok(!issue.message.includes(original))
  }
  const d = diagnostics()
  d.append('network ' + privateText)
  d.report({ errors: [{ error: { message: 'invalid api key ' + privateText } }] })
  assert.equal(d.kind, 'AUTH')
  assert.equal(
    failureKind({ text: 'network', request: { message: 'invalid api key' }, input: { error: 'quota' } }),
    '',
  )
  assert.equal(failureKind('an unclassified exit'), '')
  assert.equal(failureKind('WARNING: This thread is configured to ask a human for approval.'), '')
})
function harness(t, agent) {
  const logs = [
    { id: 'u', role: 'user', text: '上轮内容' },
    { id: 'a', role: 'assistant', text: '已确认结果' },
  ]
  const row = { agent, sessionId: original, cwd, updated: 1, revision: 'v1', title: '保留原记录' }
  const calls = []
  function launch(options) {
    const { promise, resolve, reject } = Promise.withResolvers()
    calls.push({ ...options, resolve, reject })
    return {
      done: promise,
      stop() {
        reject(agentError('STOPPED'))
      },
    }
  }
  const records = { scan: async () => ({ records: [row], skipped: 0 }), messages: async () => logs }
  const isAcp = ['kimi', 'gemini', 'copilot', 'opencode'].includes(agent)
  const extra = isAcp
    ? {
        imported: (a) => a === agent,
        remote: () => false,
        records: () => [row],
        messages: async () => logs,
        launch,
        label: () => agent,
        close() {},
      }
    : undefined
  const workbench = createWorkbench({
    root: cwd,
    records: isAcp ? { scan: async () => ({ records: [], skipped: 0 }) } : records,
    integrations: extra,
    launch,
  })
  t.after(() => workbench.shutdown())
  const chatId = agent + ':' + original
  const project = async () => (await workbench.snapshot()).projects[0]
  const chat = async () => (await project()).chats.find((c) => c.id === chatId)
  const request = async () => ({ agent, projectId: (await project()).id, chatId, text: '待恢复问题' })
  return { workbench, row, logs, calls, chatId, chat, request }
}
for (const agent of ['codex', 'claude', 'dsh', 'muse', 'agy', 'gemini', 'opencode', 'kimi', 'copilot']) {
  test(agent + ' 恢复失败后仅发送确认过的同项目摘录，原记录与其他 Agent 保持独立', async (t) => {
    const { workbench: w, calls, chatId, chat, request, row, logs } = harness(t, agent)
    const input = await request()
    const submitted = await w.send(input)
    assert.equal(calls[0].sessionId, original)
    calls[0].reject(agentError('NO_SESSION', { stage: 'resume' }))
    await flush()
    const failed = await chat()
    assert.equal(failed.failedTurnId, submitted.turnId)
    assert.equal(failed.failureCode, 'AGENT_NO_SESSION')
    assert.equal(needsContinuation(failed), true)
    const body = await w.history(chatId)
    assert.equal(body.at(-1).id, failed.failedPromptId)
    const preview = continuationOptions({ ...failed, messages: body })
    assert.equal(preview.count, 2)
    assert.doesNotMatch(preview.all, /待恢复/)
    assert.equal(calls.length, 1)
    await assert.rejects(w.send(input), /续聊/)
    const continuation = { revision: failed.revision, confirmed: true, context: '已审阅内容' }
    await assert.rejects(
      w.send({ ...input, agent: agent === 'codex' ? 'claude' : 'codex', continuation }),
      /不匹配/,
    )
    await assert.rejects(w.send({ ...input, continuation: { ...continuation, confirmed: false } }), /确认/)
    row.revision = 'v2'
    const refreshed = await chat()
    await assert.rejects(w.send({ ...input, continuation }), /更新/)
    assert.equal(calls.length, 1)
    const branch = await w.send({ ...input, continuation: { ...continuation, revision: refreshed.revision } })
    assert.notEqual(branch.id, chatId)
    assert.equal(calls.length, 2)
    assert.equal(calls[1].sessionId, null)
    assert.equal(calls[1].agent, agent)
    assert.equal(calls[1].cwd, cwd)
    assert.ok(!calls[1].text.includes(original))
    assert.match(calls[1].text, /已审阅内容/)
    assert.doesNotMatch(calls[1].text, /上轮内容/)
    assert.equal(calls[1].text.match(/待恢复问题/g).length, 1)
    const next = randomUUID()
    calls[1].onSession(next)
    calls[1].onText('新回复')
    calls[1].resolve()
    await flush()
    await w.snapshot()
    assert.deepEqual(
      (await w.history(branch.id)).map((m) => m.text),
      ['待恢复问题', '新回复'],
    )
    assert.deepEqual(
      logs.map((m) => m.text),
      ['上轮内容', '已确认结果'],
    )
    await w.send({ ...input, chatId: branch.id, text: '继续' })
    assert.equal(calls[2].sessionId, next)
    assert.equal(calls[2].text, '继续')
  })
}
test('原生历史落盘时同一次同步就能找回失败消息，预览不重复摘录也不改变原始数据', async (t) => {
  const { workbench: w, calls, chatId, chat, request, logs, row } = harness(t, 'claude')
  const input = await request()
  const submitted = await w.send(input)
  calls[0].onSession(original)
  calls[0].reject(agentError('AUTH'))
  await flush()
  logs.push({ role: 'user', text: input.text, id: 'native-prompt' })
  row.revision = 'v2'
  const failed = await chat()
  const messages = await w.history(chatId)
  assert.equal(failed.failedPromptId, submitted.turnId + '-q')
  assert.equal(messages.at(-1).retryFor, submitted.turnId)
  assert.equal(messages.at(-1).id, 'native-prompt')
  assert.equal(logs.at(-1).retryFor, undefined)
  assert.equal(continuationOptions({ ...failed, messages }).count, 2)
  assert.equal((await chat()).failedPromptId, 'native-prompt')
})
test('只有相同会话且紧跟原问题的完整原生回复可消除中断，用户停止仍然有效', async (t) => {
  for (const cancelled of [false, true]) {
    const { workbench: w, calls, chatId, chat, request, row, logs } = harness(t, 'codex')
    const input = await request()
    await w.send(input)
    calls[0].onSession(original)
    if (cancelled) await w.stop(input)
    else calls[0].reject(agentError('INCOMPLETE'))
    await flush()
    logs.push({ id: 'x', role: 'user', text: '外部问题' }, { id: 'y', role: 'assistant', text: '外部回复' })
    row.revision = 'v2'
    await chat()
    await w.history(chatId)
    assert.ok((await chat()).failure)
    logs.push(
      { id: 'q2', role: 'user', text: input.text },
      { id: 'r2', role: 'assistant', text: '已落盘的完整回复' },
    )
    row.revision = 'v3'
    await chat()
    assert.equal((await w.history(chatId)).length, 6)
    assert.equal(Boolean((await chat()).failure), cancelled)
    assert.equal(calls.length, 1)
  }
})
test('未知异常不显示原始诊断，明确失败和后续无关回复不会触发回传', async (t) => {
  const { workbench: w, calls, chat, request } = harness(t, 'claude')
  const input = await request()
  await w.send(input)
  calls[0].reject(Object.assign(new Error(privateText), { code: 'AGENT_AUTH' }))
  await flush()
  const c = await chat()
  assert.doesNotMatch(c.failure, /PRIVATE|登录状态和项目目录/)
  assert.equal(c.failureCode, 'AGENT_FAILED')
  assert.equal(c.canContinue, true)
  assert.equal(needsContinuation(c), false)
  await w.send(input)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].sessionId, original)
})
test('DeepSeek 恢复协议按能力选择，拒绝非所选会话和错误模型', () => {
  for (const modern of [true, false]) {
    const items = [],
      texts = []
    const protocol = extraProtocol(
      { agent: 'dsh', cwd, sessionId: original, text: 'test', onText: (t) => texts.push(t) },
      (row) => items.push(row),
      () => {},
    )
    protocol.start()
    protocol.receive({
      id: 1,
      result: { agentCapabilities: { loadSession: true, sessionCapabilities: modern ? { resume: {} } : {} } },
    })
    assert.equal(items.at(-1).method, modern ? 'session/resume' : 'session/load')
    if (modern) protocol.receive({ id: 2, error: { code: -32601, message: privateText } })
    assert.equal(items.at(-1).method, 'session/load')
    assert.equal(items.at(-1).params.sessionId, original)
    assert.throws(
      () => protocol.receive({ id: 2, error: { message: 'Session not found ' + privateText } }),
      failMatch('NO_SESSION'),
    )
    assert.equal(items.filter((x) => x.method === 'session/prompt').length, 0)
    assert.equal(texts.length, 0)
  }
})
test('三种自定义接口统一处理 HTTP、流式故障、输出上限和非公开内容', async (t) => {
  let scenario
  let calls = 0
  const server = createServer(async (req, res) => {
    calls++
    for await (const ignored of req) void ignored
    if (scenario === 'auth') return res.writeHead(401).end(privateText)
    if (scenario === 'model')
      return res
        .writeHead(404)
        .end(JSON.stringify({ error: { code: 'model_not_found', message: privateText } }))
    if (scenario === 'limit')
      return res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: privateText } }] }))
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (row) => res.write('data: ' + JSON.stringify(row) + '\n\n')
    if (scenario === 'quota')
      send({ type: 'error', error: { type: 'rate_limit_error', message: privateText } })
    if (scenario === 'early') send({ type: 'response.output_text.delta', delta: '半段' })
    if (scenario === 'stalled') {
      res.flushHeaders()
      return
    }
    if (scenario === 'persistent') {
      send({ choices: [{ delta: { content: '最终结果' }, finish_reason: 'stop' }] })
      return
    }
    if (scenario === 'private') {
      send({ type: 'response.output_text.delta', delta: privateText, visibility: 'private' })
      send({ type: 'response.output_text.done', text: '最终结果' })
      send({ type: 'response.completed' })
    }
    res.end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const base = 'http://127.0.0.1:' + server.address().port
  for (const [mode, protocol, code] of [
    ['auth', 'messages', 'AUTH'],
    ['model', 'chat', 'MODEL'],
    ['limit', 'chat', 'LIMIT'],
    ['quota', 'messages', 'QUOTA'],
    ['early', 'responses', 'INCOMPLETE'],
    ['private', 'responses', ''],
    ['persistent', 'chat', ''],
    ['stalled', 'responses', 'TIMEOUT'],
  ]) {
    scenario = mode
    const updates = []
    const done = talk(
      { protocol, base, model: 'fixture', stream: true, auth: 'none', temperature: null },
      {
        text: 'demo',
        history: [],
        onText: (value) => updates.push(value),
        signal: AbortSignal.timeout(5000),
      },
      mode === 'stalled' ? 500 : 5000,
    )
    if (code) await assert.rejects(done, failMatch(code))
    else assert.equal(await done, '最终结果')
    assert.ok(!updates.join('').includes(privateText))
  }
  assert.equal(calls, 8)
})
