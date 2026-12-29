import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyWebChanges } from '../server/web-state.mjs'
import { bookmarks, mergeBookmarks, resumeKey, readingKey, readingLimit } from '../server/reading.mjs'
import { stateChanges } from '../src/webState.ts'

const base = { version: 1, drafts: [], edits: {}, preferences: {}, projects: [] }
const state = applyWebChanges(base, { prefs: { [resumeKey]: 'yes' } })
const line = {
  messageId: 'codex:1',
  y: -231.5,
  scrollTop: 1467.5,
  index: 9,
  line: { path: [4, 1, 3], offset: 24, y: 5.5 },
}
const pos = (state) => bookmarks(state.preferences[readingKey])

test('different tabs merge reading positions and clearing one does not clear a sibling', () => {
  const a = applyWebChanges(state, { reading: { 'codex:a': line } })
  const b = applyWebChanges(state, { reading: { 'claude:a': 0 } })
  const merged = applyWebChanges(b, stateChanges(state, a))
  assert.deepEqual(pos(merged), { 'codex:a': line, 'claude:a': 0 })
  assert.deepEqual(pos(applyWebChanges(merged, stateChanges(a, state))), pos(b))
  const off = applyWebChanges(merged, { prefs: { [resumeKey]: 'no' } })
  assert.deepEqual(pos(off), {})
  assert.deepEqual(pos(applyWebChanges(off, stateChanges(state, a))), {})
  assert.equal(
    applyWebChanges(off, { reading: { 'codex:a': 0 }, edits: { 'claude:a': { draft: '保留' } } }).edits[
      'claude:a'
    ].draft,
    '保留',
  )
})

test('reading cache evicts least recent offsets, tolerates corrupted JSON and rejects message bodies', () => {
  let value = mergeBookmarks('{', { 'codex:a': line })
  for (let i = 0; i < readingLimit - 1; i++) value = mergeBookmarks(value, { ['codex:' + i]: 0 })
  value = mergeBookmarks(value, { 'codex:a': line, 'codex:new': 0 })
  assert.equal(Object.keys(bookmarks(value)).length, readingLimit)
  assert.deepEqual(bookmarks(value)['codex:a'], line)
  assert.ok(!('codex:0' in bookmarks(value)))
  for (const bad of [
    true,
    13,
    [],
    { ...line, text: '内容' },
    { ...line, line: { ...line.line, path: [-1] } },
    { ...line, scrollTop: NaN },
  ]) {
    assert.throws(() => applyWebChanges(state, { reading: { 'codex:a': bad } }))
  }
  assert.throws(() => applyWebChanges(state, { prefs: { [readingKey]: '{}' } }))
  assert.throws(() => applyWebChanges(state, { prefs: { [resumeKey]: 'other' } }))
})
