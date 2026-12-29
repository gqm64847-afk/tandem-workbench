import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRecords } from '../server/records.mjs'

const id = 'fabbaa04-0000-4b29-ad12-aabbccddeeff'
const otherId = 'fabbaa04-0000-4b29-ad12-aaaaaaaaaaaa'
const timestamp = '2026-03-11T14:59:00.000Z'
const cwd = 'C:\\Example\\project'
const start = { type: 'session_meta', payload: { id, cwd, git: { branch: 'feature' }, source: 'vscode' } }
const lines = (...rows) => rows.map((row) => JSON.stringify(row)).join('\n') + '\n'
const item = (role, text, phase) => ({
  type: 'response_item',
  timestamp,
  payload: {
    type: 'message',
    role,
    phase,
    content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }],
  },
})
const claude = (role, content, attrs = {}) => ({
  type: role,
  sessionId: id,
  cwd,
  timestamp,
  gitBranch: 'main',
  isSidechain: false,
  message: { role, content, model: role === 'assistant' ? 'sample-model' : undefined },
  ...attrs,
})

async function fixtures(t) {
  const root = await mkdtemp(join(tmpdir(), 'tandem-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const codexHome = join(root, 'codex')
  const claudeHome = join(root, 'claude')
  const dateDir = join(codexHome, 'sessions', '2026', '03', '11')
  const project = join(claudeHome, 'projects', 'project')
  await Promise.all([mkdir(dateDir, { recursive: true }), mkdir(project, { recursive: true })])
  return {
    root,
    codex: join(dateDir, 'rollout-example.jsonl'),
    index: join(codexHome, 'session_index.jsonl'),
    dateDir,
    claudePath: join(project, id + '.jsonl'),
    project,
    source: createRecords({ codexHome, claudeHome }),
  }
}

test('Codex 只返回用户输入和公开回复，并按索引最新时间选标题', async (t) => {
  const { source, codex, index, dateDir } = await fixtures(t)
  await writeFile(
    codex,
    lines(
      start,
      { type: 'turn_context', payload: { model: 'example-codex', developer_instructions: 'private' } },
      item('developer', 'private'),
      item('system', 'private'),
      item('user', '# AGENTS.md instructions for workspace\n<INSTRUCTIONS>private</INSTRUCTIONS>'),
      item('user', '<skill>private</skill>'),
      item('user', '<environment_context>private</environment_context>'),
      item('user', '<subagent_notification>private</subagent_notification>'),
      item('user', 'Message Type: MESSAGE\nTask name: agent\nprivate'),
      item('user', '<environment_context>private</environment_context>\n问题'),
      item('user', '# Context from my IDE setup:\nprivate\n## My request for Codex:\n补充问题'),
      { type: 'event_msg', payload: { type: 'user_message', message: '问题' } },
      item('assistant', '正在检查项目', 'commentary'),
      item('assistant', 'private', 'analysis'),
      { type: 'response_item', payload: { type: 'reasoning', summary: 'private' } },
      { type: 'response_item', payload: { type: 'function_call_output', output: 'private' } },
      item('assistant', '答案', 'final_answer'),
      item('assistant', '兼容回复'),
    ),
  )
  await writeFile(
    index,
    lines(
      { id, thread_name: '最新标题', updated_at: timestamp },
      { id, thread_name: '过期标题', updated_at: '2026-01-01T00:00:00Z' },
    ),
  )
  await writeFile(
    join(dateDir, 'rollout-sub.jsonl'),
    lines(
      { type: 'session_meta', payload: { id: otherId, cwd, source: { subagent: { thread_spawn: {} } } } },
      item('user', 'private'),
    ),
  )
  await writeFile(
    join(dateDir, 'not-a-rollout.jsonl'),
    lines({ type: 'session_meta', payload: { id: otherId, cwd } }),
  )
  const { records, skipped } = await source.scan()
  assert.equal(skipped, 0)
  assert.equal(records.length, 1)
  const [record] = records
  assert.equal(record.title, '最新标题')
  assert.equal(record.sessionId, id)
  assert.equal(record.model, 'example-codex')
  assert.equal(record.branch, 'feature')
  assert.equal(record.cwd, cwd)
  assert.ok(record.updated > 0)
  const messages = await source.messages(record)
  assert.deepEqual(
    messages.map((m) => [m.role, m.text]),
    [
      ['user', '问题'],
      ['user', '补充问题'],
      ['assistant', '答案'],
      ['assistant', '兼容回复'],
    ],
  )
  assert.match(messages[0].time, /^\d\d:\d\d$/)
  assert.equal(JSON.stringify({ record, messages }).includes('private'), false)
  await appendFile(index, lines({ id, thread_name: '重命名标题', updated_at: '2026-09-01T00:00:00Z' }))
  assert.equal((await source.scan()).records[0].title, '重命名标题')
})

test('Claude Code 只识别项目根会话，可同一 UUID 独立保留不同 Agent', async (t) => {
  const { source, codex, claudePath, project } = await fixtures(t)
  await writeFile(
    codex,
    lines(
      { type: 'session_meta', payload: { cwd, session_id: id, source: 'cli' } },
      item('user', 'Codex 标题'),
    ),
  )
  await writeFile(
    claudePath,
    lines(
      { type: 'file-history-snapshot', snapshot: 'private' },
      claude('user', '普通文本'),
      claude('user', 'private', { isMeta: true }),
      claude('assistant', 'private', { isSidechain: true }),
      claude('user', 'private', { sessionId: otherId }),
      claude('user', '<system-reminder>private</system-reminder>'),
      claude('user', 'private', { isCompactSummary: true }),
      claude('user', '<local-command-stdout>private</local-command-stdout>'),
      claude('user', [
        { type: 'tool_result', content: 'private' },
        { type: 'text', text: 'private' },
      ]),
      claude('user', [
        { type: 'text', text: '图像问题' },
        { type: 'image', source: { data: 'private' } },
      ]),
      claude('assistant', [
        { type: 'thinking', thinking: 'private' },
        { type: 'text', text: '回答' },
        { type: 'tool_use', input: 'private' },
      ]),
      claude('assistant', 'data:image/png;base64,YWJjZA=='),
      { type: 'custom-title', sessionId: id, customTitle: '示例任务' },
    ),
  )
  await mkdir(join(project, 'subagents'))
  await writeFile(
    join(project, 'subagents', otherId + '.jsonl'),
    lines(claude('user', 'private', { sessionId: otherId })),
  )
  await writeFile(
    join(project, otherId + '.jsonl'),
    lines(claude('user', 'private', { sessionId: otherId, isSidechain: true })),
  )
  const { records } = await source.scan()
  assert.equal(records.length, 2)
  const a = records.find((r) => r.agent === 'codex')
  const b = records.find((r) => r.agent === 'claude')
  assert.equal(a.title, 'Codex 标题')
  assert.equal(b.title, '示例任务')
  assert.equal(b.model, 'sample-model')
  assert.equal(b.branch, 'main')
  assert.deepEqual(
    (await source.messages(b)).map((m) => m.text),
    ['普通文本', '图像问题', '回答'],
  )
  assert.deepEqual(
    (await source.messages(a)).map((m) => m.text),
    ['Codex 标题'],
  )
})

test('按字节增量解析，不重复消息，兼容断行、UTF-8、替换与清空', async (t) => {
  const { source, codex } = await fixtures(t)
  const split = Buffer.from(lines(item('assistant', '你好，世界！')))
  const cut = split.indexOf(Buffer.from('世界')) + 1
  await writeFile(codex, lines(start, item('user', '独立会话')) + 'not JSON\r\n')
  await appendFile(codex, split.subarray(0, cut))
  const [record] = (await source.scan()).records
  const previous = await source.messages(record)
  assert.equal(previous.length, 1)
  assert.equal(await source.messages(record), previous)
  await appendFile(codex, split.subarray(cut))
  await appendFile(codex, JSON.stringify(item('user', '第二条')))
  const [now] = (await source.scan()).records
  assert.notEqual(now.revision, record.revision)
  const updated = await source.messages(now)
  assert.equal(updated[0].id, previous[0].id)
  assert.equal(previous.length, 1)
  assert.deepEqual(
    updated.map((m) => m.text),
    ['独立会话', '你好，世界！', '第二条'],
  )
  await appendFile(codex, '\n' + lines(item('assistant', '好了')))
  assert.equal((await source.messages((await source.scan()).records[0])).length, 4)
  await writeFile(codex, lines(start, item('user', '新会话')))
  assert.deepEqual(
    (await source.messages((await source.scan()).records[0])).map((m) => m.text),
    ['新会话'],
  )
  await writeFile(codex, '')
  assert.deepEqual(await source.scan(), { records: [], skipped: 1 })
  await rm(codex)
  assert.deepEqual(await source.scan(), { records: [], skipped: 0 })
})

test('扫描仅解析有限文件头，随后按需读取更晚的正文', async (t) => {
  const { source, codex } = await fixtures(t)
  await writeFile(
    codex,
    lines(
      start,
      { type: 'response_item', payload: { type: 'function_call_output', output: 'x'.repeat(1024 * 1024) } },
      item('user', '后续正文'),
    ),
  )
  const [record] = (await source.scan()).records
  assert.equal(record.title, 'Codex · ' + id.slice(0, 8))
  assert.deepEqual(
    (await source.messages(record)).map((m) => m.text),
    ['后续正文'],
  )
  await assert.rejects(source.messages({ ...record, path: codex }), /Unknown session/)
})

test('跳过链接目录，拒绝索引后被替换为链接的路径', async (t) => {
  const { source, codex, dateDir, root } = await fixtures(t)
  await writeFile(codex, lines(start, item('user', '示例')))
  const [record] = (await source.scan()).records
  const target = join(root, 'outside')
  await rename(dateDir, target)
  await symlink(target, dateDir, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(source.messages(record), /Invalid session directory/)
  assert.deepEqual(await source.scan(), { records: [], skipped: 0 })
})

test('读取 Claude 正文时发现末尾改名，随后增量读取仍保留名称', async (t) => {
  const { source, claudePath } = await fixtures(t)
  await writeFile(
    claudePath,
    lines(
      claude('user', '原始问题'),
      { type: 'system', text: 'x'.repeat(600 * 1024) },
      { type: 'custom-title', customTitle: '后来更名', sessionId: id },
    ),
  )
  const [head] = (await source.scan()).records
  assert.equal(head.title, '原始问题')
  await source.messages(head)
  assert.equal((await source.scan()).records[0].title, '后来更名')
  await appendFile(claudePath, lines(claude('assistant', '继续回答')))
  await source.messages((await source.scan()).records[0])
  assert.equal((await source.scan()).records[0].title, '后来更名')
})
