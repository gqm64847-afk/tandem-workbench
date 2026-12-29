import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { createReceipts } from '../server/receipts.mjs'

test('one launch for duplicate in-flight and delivered turns, scoped receipts and no text in receipt', async () => {
  let starts = 0
  const gate = Promise.withResolvers()
  const ledger = createReceipts(async (data) => {
    assert.equal(data.requestId, undefined)
    starts++
    return gate.promise
  })
  const requestId = randomUUID()
  const packet = { requestId, agent: 'codex', chatId: 'a', text: 'private', upload: 'single-use' }
  const a = ledger.submit(packet, 'viewer')
  const b = ledger.submit(packet, 'viewer')
  assert.deepEqual(ledger.read(requestId, 'viewer'), { status: 'pending' })
  assert.deepEqual(ledger.read(requestId, 'other'), { status: 'unknown' })
  for (const patch of [{ text: 'changed' }, { agent: 'claude' }, { chatId: 'b' }, { upload: 'second' }]) {
    await assert.rejects(ledger.submit({ ...packet, ...patch }, 'viewer'), { status: 409 })
  }
  gate.resolve({ id: 'a', turnId: '123', extra: 'private' })
  const expected = { id: 'a', turnId: '123' }
  assert.deepEqual(await a, expected)
  assert.deepEqual(await b, expected)
  assert.deepEqual(await ledger.submit(packet, 'viewer'), expected)
  assert.deepEqual(ledger.read(requestId, 'viewer'), { status: 'accepted', ...expected })
  assert.equal(starts, 1)
  assert.throws(() => ledger.read('bad', 'viewer'), { status: 400 })
})

test('rejection, expiration and capacity never re-submit a pending request or expose an exception', async () => {
  let clock = 0
  let calls = 0
  const gate = Promise.withResolvers()
  const ledger = createReceipts(
    async (data) => {
      calls++
      if (data.text === 'bad') throw Error('private provider message')
      if (data.text === 'pending') return gate.promise
      return { id: 'ok' }
    },
    { ttl: 10, now: () => clock, capacity: 1 },
  )
  const requestId = randomUUID()
  const old = { text: 'pending', requestId }
  const job = ledger.submit(old, 'viewer')
  clock = 15
  await assert.rejects(ledger.submit({ requestId: randomUUID() }, 'viewer'), { status: 429 })
  assert.equal(ledger.read(requestId, 'viewer').status, 'pending')
  gate.resolve({ id: 'ok' })
  await job
  const fail = { requestId: randomUUID(), text: 'bad' }
  await assert.rejects(ledger.submit(fail, 'viewer'))
  assert.deepEqual(ledger.read(fail.requestId, 'viewer'), { status: 'rejected' })
  await assert.rejects(ledger.submit(fail, 'viewer'), { status: 409 })
  assert.equal(calls, 2)
  assert.equal(ledger.read(requestId, 'viewer').status, 'unknown')
  clock = 26
  assert.equal(ledger.read(fail.requestId, 'viewer').status, 'unknown')
  assert.deepEqual(await ledger.submit({ text: 'legacy' }, 'viewer'), { id: 'ok' })
})
