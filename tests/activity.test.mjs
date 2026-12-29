import test from 'node:test'
import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { createRecords } from '../server/records.mjs'

const id = '00000000-1111-2222-3333-444444444444'
const cwd = 'C:\\Projects\\Web'
const meta = { type: 'session_meta', payload: { id, cwd } }
const item = (role, text) => ({
  type: 'response_item',
  payload: {
    type: 'message',
    role,
    content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }],
  },
})
const event = (type, extra = {}) => ({ type: 'event_msg', payload: { type, turn_id: 'turn1', ...extra } })
const addition = { type: 'add', content: 'hidden\nsecond line\n' }
const patch = (changes, overrides = {}) =>
  event('item_completed', {
    thread_id: id,
    item: {
      type: 'FileChange',
      id: 'call1',
      status: 'completed',
      changes,
      stdout: 'hidden',
      stderr: 'hidden',
    },
    ...overrides,
  })
const lines = (...rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n'

async function setup(t, agent = 'codex') {
  const base = await realpath(process.cwd())
  const home = await mkdtemp(join(base, '.activity-test-'))
  t.after(async () => {
    assert.equal(dirname(await realpath(home)), base)
    await rm(home, { recursive: true })
  })
  const dir = agent === 'codex' ? join(home, 'sessions') : join(home, 'projects', 'test')
  await mkdir(dir, { recursive: true })
  const file = join(dir, agent === 'codex' ? 'rollout-example.jsonl' : id + '.jsonl')
  const records = createRecords({ [agent + 'Home']: home })
  return {
    write: (...rows) => writeFile(file, lines(...rows)),
    append: (...rows) => appendFile(file, lines(...rows)),
    messages: async () => records.messages((await records.scan()).records[0]),
  }
}

test('Codex verified edits and late duration survive separate snapshots without mutating prior replies', async (t) => {
  const log = await setup(t)
  await log.write(
    meta,
    event('task_started'),
    item('user', '问题'),
    patch({
      'C:\\Projects\\Web\\src\\App.tsx': addition,
      'README.md': { type: 'delete', content: 'hidden\nhidden' },
    }),
  )
  const before = await log.messages()
  assert.equal(before.length, 1)
  await log.append(
    event('patch_apply_end', { success: true, call_id: 'call1', changes: { 'src/App.tsx': addition } }),
    event('patch_apply_end', {
      success: true,
      call_id: 'call2',
      changes: {
        'src/App.tsx': {
          type: 'update',
          unified_diff:
            '--- a/src/App.tsx\n+++ b/src/App.tsx\n@@ -1,2 +1,3 @@\n hidden\n-hidden\n+new\n+new2\n@@ -9 +10 @@\n-old\n+new\n\\ No newline at end of file\n',
        },
      },
    }),
    item('assistant', '回复'),
  )
  const after = await log.messages()
  assert.deepEqual(after[1].changes, [
    { path: 'src/App.tsx', added: 5, removed: 2 },
    { path: 'README.md', added: 0, removed: 2 },
  ])
  assert.equal(after[1].durationMs, undefined)
  await log.append(event('task_complete', { duration_ms: 14923, last_agent_message: 'hidden' }))
  const complete = await log.messages()
  assert.equal(complete[1].durationMs, 14923)
  assert.equal(complete[1].id, after[1].id)
  assert.equal(after[1].durationMs, undefined)
  assert.equal(before.length, 1)
  assert.doesNotMatch(JSON.stringify(complete), /hidden|call1|call2|Projects|stdout|diff/)
})

test('Unverified, mismatched, unsafe or interrupted changes and durations are omitted', async (t) => {
  const log = await setup(t)
  await log.write(
    meta,
    event('task_started'),
    item('user', '问题'),
    event('patch_apply_end', { success: false, changes: { 'bad.js': addition } }),
    event('patch_apply_end', {
      success: true,
      changes: {
        'C:\\Users\\name\\private.md': addition,
        '../escape.js': addition,
        '/etc/passwd': addition,
        'file:///root/file.ts': addition,
        '.env.local': addition,
        'invalid\nname.txt': addition,
        'source/credentials.json': addition,
        'image.png': { type: 'add', content: 'binary\0body' },
        'bogus.ts': { type: 'update', unified_diff: '@@ -1,8 +1,7 @@\n-hidden\n+new' },
        'moved.ts': { type: 'update', move_path: 'other.ts', unified_diff: '@@ -1 +1 @@\n-old\n+new' },
      },
    }),
    patch({ 'bad.js': addition }, { thread_id: 'other' }),
    patch({ 'bad.js': addition }, { turn_id: 'other' }),
    item('assistant', '回复'),
    event('task_complete', { turn_id: 'other', duration_ms: 1000 }),
    event('task_complete', { duration_ms: -1 }),
    event('task_started'),
    item('user', '请求'),
    patch({ 'file.ts': addition }),
    event('turn_aborted', { duration_ms: 234 }),
    event('task_started', { turn_id: 'turn2' }),
    item('user', '新请求'),
    item('assistant', '正常'),
    event('task_complete', { turn_id: 'turn2', duration_ms: 14, error: 'failed' }),
  )
  const result = await log.messages()
  assert.equal(result.length, 5)
  assert.ok(result.every((m) => !('changes' in m) && !('durationMs' in m)))
})

test('Claude accepts successful structured patches only for matching edit tool IDs', async (t) => {
  const log = await setup(t, 'claude')
  const msg = (role, content, extra = {}) => ({
    sessionId: id,
    cwd,
    type: role,
    message: { role, content },
    ...extra,
  })
  const call = (key, name = 'Edit') => ({
    type: 'tool_use',
    name,
    id: key,
    input: { file_path: 'not-confirmed.txt' },
  })
  const result = (key, error = false, extra = {}) =>
    msg('user', [{ type: 'tool_result', tool_use_id: key, is_error: error, content: 'hidden' }], {
      toolUseResult: {
        filePath: 'src/index.ts',
        structuredPatch: [{ oldLines: 1, newLines: 2, lines: ['-hidden', '+hidden', '+hidden'] }],
      },
      ...extra,
    })
  await log.write(msg('user', '问题'), msg('assistant', [call('edit'), call('error'), call('shell', 'Bash')]))
  await log.messages()
  await log.append(
    result('unknown'),
    result('shell'),
    result('error', true),
    result('edit', false, { isSidechain: true }),
    result('edit', false, { sessionId: 'foreign' }),
    result('edit'),
    result('edit'),
    msg('assistant', '答复'),
    { type: 'system', subtype: 'turn_duration', sessionId: id, durationMs: 6789 },
  )
  const messages = await log.messages()
  assert.equal(messages.length, 2)
  assert.deepEqual(messages[1].changes, [{ path: 'src/index.ts', added: 2, removed: 1 }])
  assert.equal(messages[1].durationMs, 6789)
  assert.doesNotMatch(JSON.stringify(messages), /hidden|not-confirmed|tool_use/)
})
