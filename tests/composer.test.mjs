import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createEdits } from '../src/composerHistory.ts'

const frame = (value, start = value.length, end = start) => ({ value, start, end })
test('typing and IME are grouped, redo is local and a caret move splits the edit', () => {
  const a = createEdits(''),
    b = createEdits('hello')
  a.record(frame(''), frame('a'), 'insertText', 20)
  a.record(frame('a'), frame('ab'), 'insertText', 120)
  a.record(frame('ab', 0), frame('xab', 1), 'insertText', 170)
  b.record(frame('hello', 1, 3), frame('hplo', 2), 'composition', 180)
  b.record(frame('hplo', 1, 2), frame('h拼lo', 2), 'composition', 1200)
  assert.deepEqual(a.move(frame('xab', 1), false), frame('ab', 0))
  assert.deepEqual(b.move(frame('h拼lo', 2), false), frame('hello', 1, 3))
  assert.deepEqual(b.move(frame('hello', 1, 3), true), frame('h拼lo', 2))
  assert.deepEqual(a.move(frame('ab', 0), false), frame(''))
  assert.deepEqual(a.move(frame(''), true), frame('ab', 0))
  a.record(frame('ab'), frame('abc'), 'insertText', 1400)
  assert.equal(a.move(frame('abc'), true), undefined)
})

test('undo is bounded and a programmatic replacement invalidates prior content', () => {
  const a = createEdits('')
  let current = frame('')
  for (let n = 0; n < 200; n++) {
    const next = frame(String(n))
    a.record(current, next, 'insertFromPaste', n)
    current = next
  }
  let n = 0
  for (let old; (old = a.move(current, false)); ) {
    n++
    current = old
  }
  assert.equal(n, 80)
  a.sync('other')
  assert.equal(a.move(frame('other'), true), undefined)
  const long = frame('文'.repeat(120000))
  a.sync(long.value)
  current = long
  for (let i = 0; i < 14; i++) {
    const after = frame(long.value + i)
    a.record(current, after, 'insertFromPaste', i)
    current = after
  }
  n = 0
  for (let old; (old = a.move(current, false)); ) {
    n++
    current = old
  }
  assert.ok(n > 0 && n < 10)
})
