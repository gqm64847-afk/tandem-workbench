import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath } from 'node:fs/promises'
import { join, dirname, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setImmediate as flush } from 'node:timers/promises'
import { extraRecords, agyArguments, extraProtocol, launchExtra, rememberProject } from '../server/extra.mjs'
import { createWorkbench } from '../server/workbench.mjs'
import { agyFailure, compactContinuation, continueAGY } from '../server/antigravity.mjs'
import { continuationOptions, needsContinuation } from '../src/agy-context.ts'

const uid = '08af779a-cbb5-450e-844e-df40424541dd'
const branchId = 'abb73340-343a-4d4c-b7d4-2d6e42b1bd62'
const root = resolve('.')
const parentId = 'agy:' + uid
const first = {
  agent: 'agy',
  sessionId: uid,
  agySource: 'desktop',
  revision: 'v1',
  title: '原会话',
  cwd: root,
  updated: 10,
}
const selection = { revision: 'v1', confirmed: true, context: '审阅通过的内容' }
const user = (text, id = 'u') => ({ role: 'user', id, text, time: '13:48' })
const assistant = (text, id = 'a') => ({ role: 'assistant', id, text, time: '13:49' })
const row = (text) =>
  JSON.stringify({
    type: 'USER_INPUT',
    source: 'USER_EXPLICIT',
    status: 'DONE',
    content: '<USER_REQUEST>' + text + '</USER_REQUEST>',
  })
async function temporary(t) {
  const cwd = await realpath(root)
  const home = await mkdtemp(join(cwd, '.agy-records-'))
  t.after(async () => {
    assert.equal(dirname(await realpath(home)), cwd)
    await rm(home, { recursive: true })
  })
  return home
}
function fixture(t, source = first, overrides = {}) {
  const records = [{ ...source, messages: [user('原始需求'), assistant('原始回答')] }]
  const calls = []
  const service = createWorkbench({
    root,
    records: {
      scan: async () => ({ records, skipped: 0 }),
      messages: async (row) => row.messages,
    },
    loadCatalog: async () => ({ models: [{ id: 'mock-high', label: 'Mock', efforts: ['high', 'low'] }] }),
    launch(args) {
      const deferred = Promise.withResolvers()
      const job = {
        ...args,
        ...deferred,
        stop() {
          deferred.reject(Error('stopped'))
        },
      }
      calls.push(job)
      return { done: job.promise, stop: job.stop }
    },
    ...overrides,
  })
  t.after(() => service.shutdown())
  const project = async () => (await service.snapshot()).projects[0]
  const input = async () => ({
    projectId: (await project()).id,
    chatId: parentId,
    agent: 'agy',
    text: '下一步',
  })
  return { service, project, records, calls, input }
}

test('App 与 CLI 即使同一 UUID 也保持来源、正文和原生路由隔离', async (t) => {
  const home = await temporary(t)
  for (const app of ['antigravity', 'antigravity-cli']) {
    const dir = join(home, '.gemini', app, 'brain', uid, '.system_generated', 'logs')
    await mkdir(dir, { recursive: true })
    await mkdir(join(home, '.gemini', app, 'scratch'), { recursive: true })
    await writeFile(join(dir, 'transcript.jsonl'), row('来自' + app))
  }
  const dbdir = join(home, '.gemini', 'antigravity-cli', 'conversations')
  await mkdir(dbdir, { recursive: true })
  await writeFile(join(dbdir, uid + '.db'), 'ok')
  const records = extraRecords({ home })
  const data = await records.scan()
  assert.equal(data.records.length, 2)
  const desktop = data.records.find((r) => r.agySource === 'desktop')
  const cli = data.records.find((r) => r.agySource === 'cli')
  assert.equal(cli.cliDuplicate, true)
  assert.equal((await records.messages(desktop))[0].text, '来自antigravity')
  assert.equal((await records.messages(cli))[0].text, '来自antigravity-cli')
  const { service, calls } = fixture(t, first, { records })
  const list = (await service.snapshot()).projects
  const owner = list.find((p) => p.chats.some((c) => c.id === 'agy:cli:' + uid))
  assert.ok(owner)
  const branch = 'agy:cli:' + uid
  await service.send({ chatId: branch, agent: 'agy', projectId: owner.id, text: '测试' })
  assert.equal(calls[0].sessionId, uid)
  calls[0].onSession(uid)
  calls[0].onText('好')
  calls[0].resolve()
  await flush()
  await service.snapshot()
  assert.equal((await service.history(parentId)).length, 1)
  assert.equal((await service.history(branch)).length, 3)
  await rm(join(dbdir, uid + '.db'))
  assert.equal((await records.scan()).records.find((r) => r.cliDuplicate).agySource, 'archive')
})

test('桌面端历史绝不使用 CLI --conversation 或通过互通绕过确认', async (t) => {
  const { service, input, calls, project } = fixture(t)
  const req = await input()
  const c = (await project()).chats[0]
  assert.ok(needsContinuation(c))
  await assert.rejects(service.send(req), /续聊/)
  await assert.rejects(service.send({ ...req, continuation: { ...selection, confirmed: false } }), /确认/)
  await assert.rejects(service.send({ ...req, continuation: { ...selection, revision: 'v0' } }), /已更新/)
  await assert.rejects(
    service.send({ ...req, continuation: { ...selection, context: 'x'.repeat(96001) } }),
    /缩短/,
  )
  await assert.rejects(service.send({ ...req, continuation: selection, agent: 'codex' }), /不匹配/)
  await assert.rejects(service.send({ ...req, continuation: selection, projectId: 'elsewhere' }), /不匹配/)
  await assert.rejects(service.send({ ...req, continuation: { ...selection, sessionId: uid } }), /确认/)
  const route = {
    id: randomUUID(),
    projectId: req.projectId,
    from: { agent: 'codex', chatId: null },
    to: { agent: 'agy', chatId: parentId },
    quote: '',
    note: '转发',
    returnOnce: false,
  }
  await assert.rejects(service.relay(route), /续聊/)
  await assert.rejects(
    service.relay({ ...route, id: randomUUID(), from: route.to, to: route.from, returnOnce: true }),
    /回传/,
  )
  assert.equal(calls.length, 0)
  assert.equal((await project()).chats.length, 1)
  await assert.rejects(launchExtra({ ...first, text: 'skip' }).done, /续聊/)
})

test('只向新编号发送用户确认的内容，图片附件和所选模型保持隔离，后续原生恢复', async (t) => {
  const { service, input, calls, records, project } = fixture(t)
  const request = await input()
  const next = await service.send({
    ...request,
    continuation: selection,
    model: 'mock-high',
    effort: 'low',
    attachments: [
      { name: '参考.txt', type: 'text/plain', data: Buffer.from('附件字段').toString('base64') },
      {
        name: '缩略图.png',
        type: 'image/png',
        data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a48AAAAASUVORK5CYII=',
      },
    ],
  })
  assert.notEqual(next.id, parentId)
  const child = calls[0]
  assert.equal(child.sessionId, null)
  assert.equal(child.agyLink.parent, parentId)
  assert.equal(child.model, 'mock-high')
  assert.equal(child.effort, 'low')
  assert.equal(agyArguments(child).includes('--conversation'), false)
  assert.match(child.text, /审阅通过的内容/)
  assert.match(child.text, /附件字段/)
  assert.match(child.text, /本轮本机附件 缩略图.png/)
  assert.ok(!child.text.includes(uid) && !child.text.includes('原始需求'))
  assert.deepEqual(
    (await service.history(parentId)).map((m) => m.text),
    ['原始需求', '原始回答'],
  )
  child.onSession(branchId)
  child.onText('继续成功')
  child.resolve()
  await flush()
  records.push({
    ...first,
    sessionId: branchId,
    agySource: 'cli',
    agyLink: child.agyLink,
    revision: 'v2',
    messages: [user(child.text.replaceAll('\n', '\r\n')), assistant('继续成功')],
  })
  const view = await project()
  assert.equal(view.chats.find((c) => c.id === next.id).agyParent, parentId)
  const history = await service.history(next.id)
  assert.deepEqual(
    history.map((m) => m.text),
    ['下一步', '继续成功'],
  )
  assert.deepEqual(history[0].files, ['参考.txt', '缩略图.png'])
  await service.send({ ...request, chatId: next.id, text: '继续' })
  assert.equal(calls[1].sessionId, branchId)
  assert.equal(calls[1].text, '继续')
  assert.deepEqual(agyArguments(calls[1]).slice(-2), ['--conversation', branchId])
  assert.equal(calls[1].agyLink, undefined)
})

test('原生终端对桌面记录只提供导入引导，绝不传入无效会话号', async (t) => {
  const seen = []
  const { service, input } = fixture(t, first, {
    consoleCommand: (ctx) => {
      seen.push(ctx)
      throw Error('fixture')
    },
  })
  const { projectId, agent, chatId } = await input()
  await assert.rejects(
    service.terminal({ action: 'open', agent, projectId, chatId, rows: 25, cols: 90 }),
    /fixture/,
  )
  assert.equal(seen[0].sessionId, null)
  assert.equal(seen[0].importId, uid)
})

test('新分支元数据只记录本机路径和关联，不写入正文，不覆盖现有绑定', async (t) => {
  const home = await temporary(t)
  const { link } = continueAGY({ ...first, id: parentId }, selection, '问题')
  await rememberProject(branchId, root, { ...link, text: '敏感内容' }, home)
  const file = join(home, '.tandem', 'agy', branchId + '.json')
  const doc = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual(doc, { cwd: root, agyLink: link })
  await assert.rejects(rememberProject(branchId, home, link, home), /EEXIST/)
  const base = join(home, '.gemini', 'antigravity-cli')
  const dir = join(base, 'brain', branchId, '.system_generated', 'logs')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'transcript.jsonl'), row('新会话'))
  await mkdir(join(base, 'conversations'))
  await writeFile(join(base, 'conversations', branchId + '.pb'), 'ok')
  const data = await extraRecords({ home }).scan()
  assert.equal(data.records[0].cwd, root)
  assert.equal(data.records[0].agySource, 'cli')
  assert.deepEqual(data.records[0].agyLink, link)
})

test('续聊预览过滤失败请求、工具活动和附件，控制长对话长度及 Unicode 边界', () => {
  const blank = {
    ...first,
    failedPromptId: 'failed',
    messages: [
      { ...user('首条'), files: ['机密.txt'] },
      { ...assistant('最后一条'), activity: [{ kind: 'summary', text: '运行数据' }] },
      user('失败信息', 'failed'),
      { ...assistant('示例'), example: 'code' },
      { role: 'system', id: 's', text: '隐藏信息' },
    ],
  }
  const preview = continuationOptions(blank)
  assert.equal(preview.count, 2)
  assert.equal(preview.initial, 'all')
  assert.equal(preview.all, '我\n首条\n\nAntigravity\n最后一条')
  const long = continuationOptions({
    ...first,
    messages: Array.from({ length: 36 }, (_, i) => user('🪐'.repeat(6100) + i, '' + i)),
  })
  assert.equal(long.all, '')
  assert.equal(long.initial, 'recent')
  assert.ok(long.recent.length <= 16000 && long.recentCount <= 10)
  assert.ok(long.recent.endsWith('35') && long.recent.isWellFormed())
})

test('不带历史时仅提交新消息，伪造或其他会话的上下文标记不会隐藏正文', () => {
  const base = { ...first, id: parentId }
  const q = continueAGY(base, { ...selection, context: '' }, '当前消息')
  assert.equal(q.prompt, '当前消息')
  const turn = continueAGY(base, selection, '下一条')
  assert.equal(compactContinuation(user(turn.prompt), turn.link).text, '下一条')
  assert.equal(compactContinuation(user(turn.prompt), q.link).text, turn.prompt)
  assert.equal(compactContinuation(assistant(turn.prompt), turn.link).text, turn.prompt)
  const extra = turn.prompt + '\n更多正文'
  assert.equal(compactContinuation(user(extra), turn.link).text, extra)
})

test('当前窗口新建的 CLI 会话若被归档，续聊关联可跨重启，临时草稿 ID 不落入记录', async (t) => {
  const { service, input, calls, records, project } = fixture(t)
  const req = await input()
  const draft = await service.send({ ...req, chatId: null })
  const child = calls[0]
  child.onSession(branchId)
  child.onText('原生会话回复')
  child.resolve()
  await flush()
  records.push({
    ...first,
    sessionId: branchId,
    agySource: 'archive',
    revision: 'app-v2',
    messages: [user(req.text), assistant('原生会话回复')],
  })
  await project()
  await service.history(draft.id)
  const archived = (await project()).chats.find((c) => c.id === draft.id)
  assert.ok(needsContinuation(archived))
  const branch = await service.send({
    ...req,
    chatId: draft.id,
    continuation: { ...selection, revision: archived.revision },
  })
  assert.equal(calls[1].agyLink.parent, 'agy:' + branchId)
  assert.equal(calls[1].sessionId, null)
  assert.equal((await project()).chats.find((c) => c.id === branch.id).agyParent, draft.id)
})

test('解析实际轨迹缺失错误，并按中断、额度、模型、权限、登录、网络等分类，不泄露 stderr', () => {
  const reason = 'Print mode: SendUserMessage failed: not_found: trajectory not found: ' + uid + ': not found'
  const p = extraProtocol(
    { agent: 'agy', cwd: root, sessionId: uid, text: 'x' },
    () => {},
    () => {},
  )
  p.receive({ event: 'init', conversation_id: uid })
  assert.throws(
    () => p.receive({ event: 'result', result: { status: 'ERROR', error: reason } }),
    (e) => e.code === 'AGY_NO_SESSION' && !e.message.includes(uid),
  )
  for (const [status, detail, code] of [
    ['ERROR', 'trajectory ' + uid + ' not found in any store: file does not exist', 'AGY_NO_SESSION'],
    ['ERROR', 'invalid model selection --model "example"', 'AGY_MODEL'],
    ['ERROR', 'UNAUTHENTICATED', 'AGY_AUTH'],
    ['ERROR', '429 resource_exhausted', 'AGY_QUOTA'],
    ['ERROR', '403 permission denied', 'AGY_PERMISSION'],
    ['WAITING', '', 'AGY_TERMINAL'],
    ['ERROR', 'connection reset by peer', 'AGY_NETWORK'],
    ['ERROR', 'context window exceeded', 'AGY_LENGTH'],
    ['CANCELED', '', 'AGY_STOPPED'],
    ['INTERRUPTED', '', 'AGY_STOPPED'],
    ['ERROR', 'nothing known', 'AGY_UNKNOWN'],
  ]) {
    const e = agyFailure({ status, error: detail }, ' user@example.org\nAuthorization: Bearer private-key')
    assert.equal(e.code, code)
    assert.doesNotMatch(e.message, /example|private-key|Bearer|Authorization/i)
  }
})

test('CLI 索引过期时先提示，再由用户确认切换到新会话，不静默重发', async (t) => {
  const { service, input, calls, project } = fixture(t, { ...first, agySource: 'cli' })
  const req = await input()
  await service.send(req)
  calls[0].reject(agyFailure({ error: 'not_found: trajectory not found' }))
  await flush()
  const c = (await project()).chats[0]
  assert.equal(c.agySource, 'archive')
  assert.equal(c.failureCode, 'AGY_NO_SESSION')
  const messages = await service.history(parentId)
  assert.equal(messages.at(-1).id, c.failedPromptId)
  assert.equal(continuationOptions({ ...c, messages }).count, 2)
  await assert.rejects(service.send(req), /续聊/)
  assert.equal(calls.length, 1)
  await service.send({ ...req, continuation: { ...selection, revision: c.revision } })
  assert.equal(calls[1].sessionId, null)
})

test('原生客户端补回同一问题的回复后清除过期错误，外部其他问题保留独立结果', async (t) => {
  const { service, input, calls, records, project } = fixture(t, { ...first, agySource: 'cli' })
  const req = await input()
  await service.send(req)
  calls[0].reject(agyFailure({ error: 'network timed out' }))
  await flush()
  const r = records[0]
  r.messages.push(user('另一个问题', 'u2'), assistant('别的回复', 'a2'))
  r.revision = 'v2'
  await project()
  await service.history(parentId)
  assert.equal((await project()).chats[0].failureCode, 'AGY_NETWORK')
  r.messages.push(user('下一步', 'u3'), assistant('原生回复', 'a3'))
  r.revision = 'v3'
  await project()
  assert.equal((await service.history(parentId)).length, 6)
  assert.equal((await project()).chats[0].failure, undefined)
  assert.equal(calls.length, 1)
})
