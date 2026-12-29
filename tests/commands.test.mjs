import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, mkdir, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import {
  actionsFor,
  commandTrigger,
  commandAction,
  entryFor,
  extractContext,
  filterEntries,
} from '../src/commands.ts'
import {
  nativeCommands,
  localEntries,
  claudeOptions,
  codexOptions,
  capabilities,
} from '../server/capabilities.mjs'
import { permissionInbox, acpPermissions } from '../server/permission.mjs'
import { createWorkbench } from '../server/workbench.mjs'
import { codexCompactProtocol, claudeCompactProtocol } from '../server/compact.mjs'
import { consoleCommand, createConsoles } from '../server/console.mjs'
import { fileURLToPath } from 'node:url'

const cwd = process.cwd(),
  id = randomUUID()
test('命令触发区分根路径、正文、全角输入和光标中间的技能名', () => {
  assert.equal(commandTrigger('／压缩', 3).query, '压缩')
  assert.equal(commandTrigger('使用 $demo:go', 11).query, 'demo:go')
  assert.equal(commandTrigger('abc $ui 后文', 7).from, 4)
  assert.equal(commandTrigger('/mnt/data/a.png', 15), undefined)
  assert.equal(commandTrigger('a/b', 3), undefined)
  assert.equal(commandTrigger('abc$ui', 6), undefined)
  assert.equal(commandTrigger('/demo more', 10), undefined)
  const list = actionsFor('codex', true, true, false)
  assert.equal(commandAction('/压缩', list).name, 'compact')
  assert.equal(commandAction('/clear', list).name, 'new')
  assert.equal(commandAction('/compact this', list), undefined)
  assert.equal(filterEntries(list, 'all', '/model')[0].name, 'model')
  assert.ok(
    !actionsFor('api-test', true, true, false).some((r) => ['terminal', 'tools', 'skills'].includes(r.name)),
  )
  assert.ok(!actionsFor('codex', false, true, false).some((r) => r.name === 'terminal'))
  const item = { kind: 'skill', name: 'demo', source: 'project' }
  assert.equal(entryFor(item, 'codex').insert, '$demo ')
  assert.equal(entryFor(item, 'claude').insert, '/demo ')
  assert.match(entryFor({ ...item, kind: 'tool' }, 'codex').insert, /project.*demo/)
})
test('本地摘录不拼接附件字节、隐藏步骤或其他会话', () => {
  const rows = Array.from({ length: 40 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user',
    text: 'msg-' + i + ' ' + String(i).repeat(2600),
    activity: [{ text: 'secret' }],
    images: [{ alt: 'private' }],
  }))
  const text = extractContext(rows)
  assert.match(text, /msg-0 /)
  assert.match(text, /msg-39 /)
  assert.doesNotMatch(text, /secret|private|msg-4 /)
  assert.ok(text.length < 4300)
  assert.equal(extractContext([]), '')
})
test('命令列表只读取当前项目的公开技能元数据，拒绝隐藏技能及链接', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'tandem-skill-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const project = join(home, 'workspace'),
    dir = join(project, '.claude', 'skills')
  const folder = join(project, '.claude', 'commands')
  await mkdir(folder, { recursive: true })
  for (const name of ['sample', 'hidden']) {
    await mkdir(join(dir, name), { recursive: true })
    await writeFile(
      join(dir, name, 'SKILL.md'),
      '---\nname: ' +
        name +
        '\ndescription: 中文说明\nuser-invocable: ' +
        (name === 'sample') +
        '\n---\nUNPUBLISHED',
    )
  }
  await writeFile(join(folder, 'check.md'), '---\ndescription: run review\n---\nPRIVATE')
  await symlink(join(dir, 'sample'), join(dir, 'alias'), process.platform === 'win32' ? 'junction' : 'dir')
  const list = await localEntries('claude', project, home)
  assert.deepEqual(
    list.map((x) => x.name),
    ['sample', 'check'],
  )
  assert.deepEqual(await localEntries('codex', project, home), [])
  assert.equal(list[0].source, '项目')
  assert.doesNotMatch(JSON.stringify(list), /PRIVATE|UNPUBLISHED/)
  assert.deepEqual((await capabilities({ agent: 'api-foo', cwd: project, home, remote: true })).entries, [])
  assert.deepEqual(
    nativeCommands([
      { name: 'x', description: 'ok', input: { hint: 'path' }, rawInput: 'secret' },
      { name: 'x' },
      { name: 'evil\nname' },
      { name: '../bad' },
    ]),
    [{ name: 'x', kind: 'command', description: 'ok', hint: 'path', source: '原生命令' }],
  )
})
test('Codex 技能按 cwd 隔离，MCP 翻页只输出公开名称和说明', async () => {
  const sent = []
  const result = await codexOptions(
    {},
    cwd,
    { tools: true, refresh: true },
    async (cli, args, first, handle, o) => {
      assert.equal(o.cwd, cwd)
      assert.equal(first.method, 'initialize')
      const reply = (id, result) => handle({ id, result }, (v) => sent.push(v))
      reply(0, {})
      reply(1, {
        data: [
          { cwd: join(cwd, 'other'), skills: [{ name: 'other' }] },
          {
            cwd,
            skills: [
              { name: 'skill-1', scope: 'repo', enabled: true, description: 'read', path: '/private' },
              { name: 'hidden', enabled: false },
            ],
          },
        ],
      })
      reply(2, {
        data: [{ name: 'files', httpUrl: 'SECRET', tools: { read_file: { description: 'read' } } }],
        nextCursor: 'next',
      })
      assert.equal(sent.at(-1).params.cursor, 'next')
      reply(3, { data: [{ name: 'content', tools: { preview: { description: 'view' } } }] })
    },
  )
  assert.deepEqual(sent.find((m) => m.method === 'skills/list').params, { cwds: [cwd], forceReload: true })
  assert.deepEqual(
    result.entries.map((e) => e.name),
    ['skill-1', 'read_file', 'preview'],
  )
  assert.doesNotMatch(JSON.stringify(result), /SECRET|other|hidden|private/)
  assert.equal(result.incomplete, false)
})
test('Claude 仅发控制帧，不创建用户消息，工具目录不包括断线服务或凭据', async () => {
  for (const tools of [false, true]) {
    const result = await claudeOptions({}, cwd, { tools }, async (cli, args, first, handle) => {
      assert.equal(first.request.subtype, 'initialize')
      assert.equal(args.includes('--safe-mode'), !tools)
      assert.ok(args.includes('--no-session-persistence'))
      const send = (packet) => assert.equal(packet.request.subtype, 'mcp_status')
      const response = (request_id, response) =>
        handle({ type: 'control_response', response: { request_id, subtype: 'success', response } }, send)
      response('catalog', {
        commands: [{ name: 'read-me', description: 'notes' }],
        account: { token: 'NEVER' },
      })
      if (tools)
        response('tool-list', {
          mcpServers: [
            { name: 'a', status: 'connected', tools: [{ name: 'find', annotations: { key: 'NEVER' } }] },
            { name: 'offline', status: 'failed', tools: [{ name: 'bad' }] },
          ],
        })
    })
    assert.deepEqual(
      result.entries.map((r) => r.name),
      tools ? ['read-me', 'find'] : ['read-me'],
    )
    assert.doesNotMatch(JSON.stringify(result), /NEVER|bad/)
  }
})
test('原生压缩仅在正确会话和压缩事件都完成后判定成功', () => {
  let sent = [],
    result = []
  const p = codexCompactProtocol(
    { sessionId: id, cwd },
    (msg) => sent.push(msg),
    (err) => result.push(err || 'ok'),
  )
  p.start()
  p.receive({ id: 0, result: {} })
  assert.equal(sent.at(-1).method, 'thread/resume')
  p.receive({ id: 1, result: { thread: { id } } })
  assert.deepEqual(sent.at(-1), { id: 2, method: 'thread/compact/start', params: { threadId: id } })
  p.receive({ id: 2, result: {} })
  p.receive({
    method: 'turn/completed',
    params: { threadId: 'other', turn: { id: 'x', status: 'completed' } },
  })
  p.receive({ method: 'turn/started', params: { threadId: id, turn: { id: 'x' } } })
  p.receive({
    method: 'item/completed',
    params: { threadId: id, turnId: 'x', item: { type: 'contextCompaction' } },
  })
  assert.deepEqual(result, [])
  p.receive({ method: 'turn/completed', params: { threadId: id, turn: { id: 'x', status: 'completed' } } })
  assert.deepEqual(result, ['ok'])
  const q = codexCompactProtocol(
    { sessionId: id, cwd },
    (msg) => sent.push(msg),
    (err) => result.push(err),
  )
  q.start()
  q.receive({ id: 0, result: {} })
  q.receive({ id: 1, result: { thread: { id: 'other' } } })
  assert.match(result.at(-1), /标识不匹配/)
  assert.equal(sent.filter((m) => m.method === 'thread/compact/start').length, 1)
  for (const compact of [false, true]) {
    const p = claudeCompactProtocol(
      { sessionId: id },
      (cmd) => assert.equal(cmd, '/compact'),
      (err) => result.push(err || 'ok'),
    )
    p.start()
    p.receive({ type: 'system', subtype: 'init', session_id: id })
    if (compact) p.receive({ type: 'system', subtype: 'compact_boundary', session_id: id })
    p.receive({
      type: 'result',
      subtype: 'success',
      session_id: id,
      result: compact ? 'Done' : 'Error: No messages to compact',
    })
    assert.match(result.at(-1), compact ? /^ok$/ : /过短/)
  }
})
test('原生终端精确匹配九种 Agent，禁止外部程序与参数注入', () => {
  const resolve = () => ({ file: process.execPath, prefix: [], args: ['--acp'] })
  const options = {
    resolveCli: resolve,
    extraCommand: resolve,
    resolveAcp: resolve,
    museBinary: () => process.execPath,
    dshProfile: () => 'dsh-tui',
  }
  const pairs = {
    codex: 'resume',
    claude: '--resume',
    agy: '--conversation',
    dsh: '--resume',
    muse: 'resume',
    gemini: '--resume',
    opencode: '--session',
    kimi: '--session',
    copilot: '--session-id',
  }
  for (const [agent, flag] of Object.entries(pairs)) {
    const args = consoleCommand({ agent, sessionId: id, externalId: id }, options).args
    assert.deepEqual(args.slice(-2), [flag, id])
    assert.throws(() => consoleCommand({ agent, sessionId: '--evil', externalId: '--evil' }, options))
  }
  assert.throws(() => consoleCommand({ agent: 'api-test' }, options))
  assert.throws(() => consoleCommand({ agent: 'opencode', sessionId: id, externalId: 'latest' }, options))
  assert.throws(() => consoleCommand({ agent: 'gemini', sessionId: id }, options))
})
test('ConPTY 交互、光标续读、尺寸调整和进程终结', { timeout: 17000 }, async (t) => {
  const service = createConsoles({
    context: () => ({ agent: 'codex', cwd, sessionId: id }),
    command: () => ({
      file: process.execPath,
      args: [fileURLToPath(new URL('./terminal_fixture.mjs', import.meta.url)), 'codex'],
    }),
  })
  t.after(() => service.shutdown())
  const boot = { action: 'open', agent: 'codex', chatId: id, projectId: 'p', cols: 90, rows: 24 }
  await assert.rejects(service.run({ ...boot, file: 'cmd.exe' }))
  const term = await service.run(boot)
  assert.equal((await service.run(boot)).id, term.id)
  assert.equal(service.owns(id), true)
  const send = (action, params) => service.run({ id: term.id, action, ...params }, AbortSignal.timeout(4000))
  await assert.rejects(send('resize', { cols: 1, rows: 0 }))
  await assert.rejects(send('write', { data: 'x', args: [] }))
  let cursor = 0,
    all = ''
  async function until(test) {
    for (let i = 0; i < 80; i++) {
      const packet = await send('read', { cursor })
      all += packet.data
      assert.ok(packet.cursor >= cursor)
      cursor = packet.cursor
      if (test(packet)) return
      if (packet.exit !== null) break
    }
    assert.fail('no terminal response')
  }
  await until(() => all.includes('已连接'))
  await send('resize', { cols: 100, rows: 30 })
  await send('write', { data: '中文测试\r' })
  await until(() => all.includes('echo-codex-中文测试'))
  await send('write', { data: 'exit\r' })
  await until((r) => r.exit === 0)
  assert.equal(service.owns(id), false)
  await send('close')
  await assert.rejects(send('write', { data: 'bad' }))
})
test('工具授权只对这一轮有效，不记住选择，超时、停止和敏感参数拒绝', async () => {
  const inbox = permissionInbox({ timeout: 70 })
  const turn = { running: true }
  const details = { name: 'Read', title: '查看文件', input: { path: 'test.txt' } }
  const result = inbox.request(turn, details)
  const meta = inbox.current(turn)
  assert.ok(!JSON.stringify(meta).includes('test.txt'))
  assert.throws(() => inbox.resolve({}, { ...meta, action: 'inspect' }))
  assert.throws(() => inbox.resolve(turn, { ...meta, action: 'once' }))
  assert.match(inbox.resolve(turn, { ...meta, action: 'inspect' }).text, /test.txt/)
  assert.throws(() => inbox.resolve(turn, { ...meta, action: 'always' }))
  inbox.resolve(turn, { ...meta, action: 'once' })
  assert.equal(await result, true)
  assert.throws(() => inbox.resolve(turn, { ...meta, action: 'once' }))
  assert.equal(await inbox.request(turn, { ...details, input: { api_key: 'never' } }), false)
  const stale = inbox.request(turn, details)
  await wait(100)
  assert.equal(await stale, false)
  const stopped = inbox.request(turn, details)
  inbox.release(turn)
  assert.equal(await stopped, false)
})
test('ACP 工具授权不接受跨会话、永久或混用同一选项 ID 的授权', async () => {
  const packets = [],
    asked = []
  const bridge = acpPermissions({
    ask: async (d) => {
      asked.push(d.name)
      return true
    },
    write: (m) => packets.push(m),
  })
  const toolCall = { toolCallId: 'call' }
  const opt = { optionId: 'once-1', kind: 'allow_once' }
  bridge.observe({ sessionUpdate: 'tool_call', ...toolCall, name: 'demo', title: '查阅文档' })
  function ask(sessionId, options) {
    bridge.respond({ id: 7, params: { sessionId, toolCall, options } }, id)
  }
  ask('other', [opt])
  ask(id, [{ kind: 'allow_always', optionId: '1' }])
  ask(id, [opt, { ...opt, kind: 'allow_always' }])
  ask(id, [opt])
  await wait(10)
  assert.deepEqual(
    packets.map((m) => m.result.outcome.outcome),
    ['cancelled', 'cancelled', 'cancelled', 'selected'],
  )
  assert.deepEqual(asked, ['demo'])
  assert.equal(packets[3].result.outcome.optionId, 'once-1')
})
test('命令缓存、压缩确认与互斥锁按项目和会话独立，失败不产生假消息', async (t) => {
  const row = { agent: 'codex', sessionId: id, cwd, title: 'synthetic', updated: 11, revision: '1' }
  const lock = Promise.withResolvers()
  let calls = 0
  const wb = createWorkbench({
    records: { scan: async () => ({ records: [row], skipped: 0 }), messages: async () => [] },
    compact: async () => lock.promise,
    loadCapabilities: async ({ agent, cwd }) => ({ agent, cwd, num: ++calls }),
    launch: () => assert.fail('not supposed to run'),
  })
  t.after(() => wb.shutdown())
  const project = (await wb.snapshot()).projects[0]
  const target = { projectId: project.id, agent: 'codex', chatId: project.chats[0].id }
  assert.equal((await wb.options(target)).num, 1)
  assert.equal((await wb.options(target)).num, 1)
  assert.equal((await wb.options({ ...target, refresh: true })).num, 2)
  await assert.rejects(wb.options({ ...target, agent: 'claude' }))
  await assert.rejects(wb.options({ ...target, projectId: 'other' }))
  await assert.rejects(wb.compress(target))
  const done = wb.compress({ ...target, confirm: true })
  await assert.rejects(wb.send({ ...target, text: 'interleaving' }), /压缩/)
  await assert.rejects(wb.terminal({ ...target, action: 'open', rows: 22, cols: 66 }), /任务/)
  const q = (await wb.snapshot()).projects[0].chats[0]
  assert.equal(q.compacting, true)
  lock.resolve({ ok: true })
  assert.deepEqual(await done, { ok: true })
  assert.deepEqual(await wb.history(q.id), [])
  assert.equal(wb.busy(), false)
})

test('Claude 启动中的 MCP 服务会再次读取，只返回最终可用工具', async () => {
  let checked = 0
  const result = await claudeOptions({}, cwd, { tools: true }, async (_cli, _args, _init, handle) => {
    await new Promise((resolve) => {
      const message = (key, response) => ({
        type: 'control_response',
        response: { subtype: 'success', request_id: key, response },
      })
      function send() {
        const current =
          ++checked === 1
            ? { name: 'local', status: 'pending' }
            : { name: 'local', status: 'connected', tools: [{ name: 'ready' }] }
        queueMicrotask(() => {
          if (handle(message('tool-list', { mcpServers: [current] }), send)) resolve()
        })
      }
      handle(message('catalog', { commands: [] }), send)
    })
  })
  assert.equal(checked, 2)
  assert.equal(result.entries[0].name, 'ready')
  assert.equal(result.incomplete, false)
})
