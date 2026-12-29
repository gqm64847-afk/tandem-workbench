import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createRecords } from '../server/records.mjs'

const id = '11111111-2222-3333-4444-555555555555'
const other = '22222222-3333-4444-5555-666666666666'
const cwd = 'C:\\Projects\\Example'
const meta = { type: 'session_meta', payload: { id, cwd } }
const item = (type, fields) => ({ type: 'response_item', payload: { type, ...fields } })
const event = (type, fields) => ({ type: 'event_msg', payload: { type, ...fields } })
const question = (text) => item('message', { role: 'user', content: [{ type: 'input_text', text }] })
const reply = (text, phase = 'final_answer') =>
  item('message', { role: 'assistant', phase, content: [{ type: 'output_text', text }] })
const summary = (text, fields) => item('reasoning', { summary: [{ type: 'summary_text', text }], ...fields })
const claude = (role, content, fields) => ({
  type: role,
  sessionId: id,
  cwd,
  message: { role, content },
  ...fields,
})

async function logs(t) {
  const root = await mkdtemp(join(tmpdir(), 'tandem-progress-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const sessions = join(root, 'sessions')
  const projects = join(root, 'projects', 'example')
  await Promise.all([mkdir(sessions), mkdir(projects, { recursive: true })])
  const files = { codex: join(sessions, 'rollout-example.jsonl'), claude: join(projects, id + '.jsonl') }
  const source = createRecords({ codexHome: root, claudeHome: root })
  return {
    append: (agent, ...rows) =>
      appendFile(files[agent], rows.map((row) => JSON.stringify(row)).join('\n') + '\n'),
    async read(agent) {
      const { records } = await source.scan()
      return source.messages(records.find((record) => record.agent === agent))
    },
  }
}

test('Codex 只保留明确公开的摘要和进度，去重并丢弃敏感字段、原始推理和工具内容', async (t) => {
  const log = await logs(t)
  await log.append(
    'codex',
    meta,
    event('task_started', { turn_id: 'one' }),
    question('检查项目'),
    summary('检查构建配置', {
      content: [{ type: 'summary_text', text: 'HIDDEN' }],
      encrypted_content: 'HIDDEN',
    }),
    summary('检查构建配置'),
    item('reasoning', {
      summary: [
        { type: 'raw_text', text: 'HIDDEN' },
        { type: 'summary_text', text: 'HIDDEN', visibility: 'private' },
        { type: 'summary_text', text: 'Authorization: Bearer HIDDEN' },
      ],
    }),
    summary('HIDDEN', { is_private: true }),
    summary('HIDDEN', { thread_id: other }),
    summary('HIDDEN', { turn_id: 'two' }),
    event('agent_reasoning', { text: 'HIDDEN' }),
    event('agent_reasoning_raw_content', { text: 'HIDDEN' }),
    item('thinking', { summary: [{ type: 'summary_text', text: 'HIDDEN' }] }),
    reply('HIDDEN', 'analysis'),
    reply('API_KEY=HIDDEN', 'commentary'),
    reply('正在检查依赖', 'commentary'),
    event('agent_message', { phase: 'commentary', message: '正在检查依赖' }),
    item('function_call', { call_id: 'call01', name: 'exec_command', arguments: 'HIDDEN' }),
    event('exec_command_begin', { call_id: 'call01', command: ['HIDDEN'] }),
    event('exec_command_end', { call_id: 'call01', exit_code: 1, stderr: 'HIDDEN' }),
    item('function_call_output', { call_id: 'call01', output: 'HIDDEN' }),
    reply('处理完毕', 'commentary'),
    reply('处理完毕'),
    event('task_complete', { duration_ms: 3150 }),
  )
  const messages = await log.read('codex')
  assert.deepEqual(
    messages.map((m) => m.text),
    ['检查项目', '处理完毕'],
  )
  assert.deepEqual(messages[1].activity, [
    { kind: 'summary', text: '检查构建配置' },
    { kind: 'status', text: '正在检查依赖' },
    { kind: 'tool', text: '运行命令 · 失败' },
  ])
  assert.equal(messages[1].durationMs, 3150)
  assert.doesNotMatch(JSON.stringify(messages), /HIDDEN|call01/)
})

test('Codex 增量日志只显示一条临时进度，最终合并到答复，前次快照保持不变', async (t) => {
  const log = await logs(t)
  const call = { name: 'apply_patch', call_id: 'edit', input: 'HIDDEN' }
  await log.append('codex', meta, question('调整界面'), item('custom_tool_call', call))
  const before = await log.read('codex')
  assert.equal(before.length, 2)
  assert.equal(before[1].role, 'assistant')
  assert.equal(before[1].text, '')
  assert.deepEqual(before[1].activity, [{ kind: 'tool', text: '修改文件 · 进行中' }])
  await log.append('codex', event('patch_apply_end', { call_id: 'edit', success: true }))
  const updated = await log.read('codex')
  assert.equal(before[1].id, updated[1].id)
  assert.deepEqual(updated[1].activity, [{ kind: 'tool', text: '修改文件 · 已完成' }])
  await log.append('codex', reply('已更新'), question('再问一次'), reply('再答一次'))
  const after = await log.read('codex')
  assert.deepEqual(
    after.map((m) => m.text),
    ['调整界面', '已更新', '再问一次', '再答一次'],
  )
  assert.deepEqual(after[1].activity, updated[1].activity)
  assert.equal(after[3].activity, undefined)
  assert.equal(before[1].activity[0].text, '修改文件 · 进行中')
})

test('Claude Code 并发工具按 ID 更新状态，不展示思考、工具 I/O、侧链和其他会话数据', async (t) => {
  const log = await logs(t)
  const tool = (id, name) => ({ type: 'tool_use', id, name, input: { command: 'HIDDEN' } })
  const result = (id, is_error = false) => ({
    type: 'tool_result',
    tool_use_id: id,
    is_error,
    content: 'HIDDEN',
  })
  await log.append(
    'claude',
    claude('user', '请检查'),
    claude('assistant', [
      { type: 'thinking', thinking: 'HIDDEN', summary: 'HIDDEN' },
      { type: 'redacted_thinking', data: 'HIDDEN' },
      { type: 'text', text: '开始检查' },
      tool('one', 'Read'),
      tool('two', 'Bash'),
      tool('three', 'HIDDEN'),
    ]),
    claude('assistant', [tool('four', 'Bash')], { isMeta: true }),
    claude('user', [result('one', true)], { isSidechain: true }),
    claude('user', [result('one', true)], { sessionId: other }),
    claude('user', [result('two', true), result('three')]),
  )
  const first = await log.read('claude')
  assert.deepEqual(first.at(-1).activity, [
    { kind: 'tool', text: '读取文件 · 进行中' },
    { kind: 'tool', text: '运行命令 · 失败' },
    { kind: 'tool', text: '调用工具 · 已完成' },
  ])
  await log.append('claude', claude('user', [result('one')]), claude('assistant', '答复'))
  const complete = await log.read('claude')
  assert.deepEqual(
    complete.map((m) => m.text),
    ['请检查', '开始检查', '答复'],
  )
  assert.equal(complete.at(-1).activity[0].text, '读取文件 · 已完成')
  assert.equal(first.at(-1).activity[0].text, '读取文件 · 进行中')
  assert.doesNotMatch(JSON.stringify(complete), /HIDDEN|tool_use/)
})

test('相同 UUID 的两个 Agent 独立缓存，取消、追问均不会沿用未完成进度', async (t) => {
  const log = await logs(t)
  await log.append('codex', meta, question('甲'), summary('检查甲'))
  await log.append('claude', claude('user', '乙'), claude('assistant', '回复乙'))
  assert.equal((await log.read('codex'))[1].activity[0].text, '检查甲')
  assert.equal((await log.read('claude'))[1].activity, undefined)
  await log.append(
    'codex',
    event('turn_aborted'),
    question('丙'),
    summary('检查丙'),
    question('丁'),
    reply('回复丁'),
  )
  const messages = await log.read('codex')
  assert.deepEqual(
    messages.map((m) => m.text),
    ['甲', '丙', '丁', '回复丁'],
  )
  assert.ok(messages.every((m) => !m.activity))
})
