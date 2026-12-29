import assert from 'node:assert/strict'
import { test } from 'node:test'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { buildServer } from '../server/http.mjs'
import { createBrowserAccess, createBrowserHost } from '../server/browser.mjs'
import { applyWebChanges, createWebState } from '../server/web-state.mjs'
import { isolateDrafts, stateChanges } from '../src/webState.ts'

const initial = { version: 1, drafts: [], edits: {}, preferences: {}, projects: [] }
const status = (code) => (error) => error.status === code
const id = 'codex:draft:' + randomUUID()
const same = id.replace('codex', 'claude')
const directory = 'E:\\测试项目\\路径含 空格'
async function profile(t) {
  const path = await mkdtemp(join(tmpdir(), 'tandem-web-state-'))
  t.after(() => rm(path, { recursive: true, force: true, maxRetries: 4 }))
  return path
}

test('invitations expire, are single use and can never authorize API requests directly', () => {
  let now = 0
  const auth = createBrowserAccess(() => now)
  const expired = auth.ticket()
  now = 90000
  assert.throws(() => auth.connect({ ticket: expired }), status(403))
  assert.throws(() => auth.connect({}), status(403))
  const ticket = auth.ticket()
  const first = auth.connect({ ticket })
  const second = auth.connect({ ticket: auth.ticket() })
  assert.notEqual(first.grant, second.grant)
  assert.notEqual(first.token, second.token)
  assert.throws(() => auth.connect({ ticket }), status(403))
  assert.deepEqual(first, auth.connect({ grant: first.grant }))
  for (const secret of [ticket, first.grant, auth.epoch, undefined, '']) assert.ok(!auth.accepts(secret))
  assert.ok(auth.accepts(first.token))
  const again = auth.ticket()
  assert.deepEqual(first, auth.connect({ ticket: again, grant: first.grant }))
  assert.throws(() => auth.connect({ ticket: again }), status(403))
  auth.lock(first.token)
  assert.ok(!auth.accepts(first.token))
  assert.throws(() => auth.connect({ grant: first.grant }), status(403))
  assert.ok(auth.accepts(second.token))
  auth.close()
  assert.ok(!auth.accepts(second.token))
  assert.throws(() => auth.connect({ grant: second.grant }), status(403))
})

test('web shell discloses no token and only same-origin clients with a valid grant can load data', async (t) => {
  const web = createBrowserHost({ directory: await profile(t), native: false })
  const workbench = {
    snapshot: async () => ({ version: 'sensitive-index' }),
    integrations: {},
    options: () => {},
  }
  const server = buildServer({ web, html: '<head></head>', workbench, launchKey: 'desktop' })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    web.close()
  })
  const origin = 'http://127.0.0.1:' + server.address().port
  const post = (path, input = {}, headers = {}) =>
    fetch(origin + '/api/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', origin, ...headers },
      body: JSON.stringify(input),
    })
  const get = (path, token) => fetch(origin + '/api/' + path, { headers: { 'X-Tandem': token || '' } })
  const ticket = web.access.ticket()
  const page = await fetch(origin + '/?launch=desktop')
  assert.equal(page.headers.get('cache-control'), 'no-store')
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer')
  assert.equal(page.headers.get('x-frame-options'), 'DENY')
  assert.equal(page.headers.get('access-control-allow-origin'), null)
  const markup = await page.text()
  assert.match(markup, /name="tandem-web"/)
  assert.doesNotMatch(markup, /tandem-token|sensitive-index|tandem-folder/)
  assert.ok(!markup.includes(ticket))
  for (const p of ['sessions', 'web/state', 'status', 'providers', 'terminals', 'catalog']) {
    assert.equal((await get(p, ticket)).status, 403)
  }
  assert.equal((await post('web/connect', { ticket }, { origin: 'http://localhost:8888' })).status, 403)
  assert.equal((await post('web/connect', { ticket }, { 'Sec-Fetch-Site': 'cross-site' })).status, 403)
  assert.equal((await post('web/connect', { ticket }, { 'Content-Type': 'text/plain' })).status, 415)
  assert.equal((await post('web/connect', { ticket, huge: 'x'.repeat(1500) })).status, 413)
  const { token, grant } = await (await post('web/connect', { ticket })).json()
  assert.equal((await post('web/connect', { ticket })).status, 403)
  assert.equal((await get('sessions', grant)).status, 403)
  assert.deepEqual(await (await get('sessions', token)).json(), { version: 'sensitive-index' })
  assert.equal((await post('web/folder', {}, { 'X-Tandem': token })).status, 400)
  assert.equal((await post('web/lock', {}, { 'X-Tandem': token })).status, 200)
  assert.equal((await get('sessions', token)).status, 403)
  assert.equal((await post('web/connect', { grant })).status, 403)
})

test('browser state diffs never overwrite untouched tabs or unrelated Agent edits', () => {
  const first = {
    ...initial,
    projects: [directory],
    edits: { [id]: { draft: 'Codex', model: 'original' } },
    drafts: [{ id, agent: 'codex', directory }],
    preferences: {
      'tandem.theme': 'light',
      'tandem.native.pins.v1': JSON.stringify([id]),
      'tandem.native.labels.v1': JSON.stringify({ [id]: '分组1' }),
    },
  }
  const second = {
    ...initial,
    edits: { [same]: { draft: 'Claude', effort: 'medium' } },
    drafts: [{ id: same, agent: 'claude', directory }],
    preferences: {
      'tandem.native.pins.v1': JSON.stringify([same]),
      'tandem.native.labels.v1': JSON.stringify({ [same]: null }),
    },
  }
  const saved = applyWebChanges(initial, stateChanges(initial, first))
  assert.deepEqual(saved, first)
  assert.deepEqual(stateChanges(first, saved), {})
  const merged = applyWebChanges(saved, stateChanges(initial, second))
  assert.equal(merged.drafts.length, 2)
  assert.deepEqual(merged.edits, { ...first.edits, ...second.edits })
  assert.equal(merged.preferences['tandem.theme'], 'light')
  assert.deepEqual(JSON.parse(merged.preferences['tandem.native.pins.v1']), [id, same])
  assert.deepEqual(JSON.parse(merged.preferences['tandem.native.labels.v1']), { [id]: '分组1', [same]: null })
  assert.deepEqual(merged.projects, [directory])
  const updated = structuredClone(first)
  updated.edits[id].draft = 'Codex 2'
  delete updated.edits[id].model
  updated.preferences['tandem.native.pins.v1'] = '[]'
  updated.preferences['tandem.native.labels.v1'] = '{}'
  const change = stateChanges(first, updated)
  assert.ok(!JSON.stringify(change).includes('Claude'))
  const result = applyWebChanges(merged, change)
  assert.deepEqual(result.edits[id], { draft: 'Codex 2' })
  assert.equal(result.edits[same].draft, 'Claude')
  assert.deepEqual(JSON.parse(result.preferences['tandem.native.pins.v1']), [same])
  assert.deepEqual(JSON.parse(result.preferences['tandem.native.labels.v1']), { [same]: null })
  assert.throws(
    () => applyWebChanges(result, { edits: { [id]: { previous: 'Codex', draft: 'stale' } } }),
    status(409),
  )
  assert.deepEqual(applyWebChanges(result, change), result)
  const off = applyWebChanges(result, { prefs: { 'tandem.saveDrafts': 'no' } })
  assert.deepEqual(off.edits, { [same]: { effort: 'medium' } })
  assert.deepEqual(applyWebChanges(off, change).edits, off.edits)
})

test('the browser archive rejects attachment bodies, credential properties and malformed changes', () => {
  for (const delta of [
    { chats: [] },
    { preferences: { 'tandem.chat': 'secret' } },
    { prefs: { 'tandem.apiKey': 'secret' } },
    { prefs: { 'tandem.native.selection.v1': 'broken' } },
    { edits: { [id]: { files: ['private'] } } },
    { edits: { [id]: { uploads: [] } } },
    { edits: { [id]: { messages: 'private' } } },
    { edits: { constructor: { draft: 'invalid' } } },
    { drafts: { [id]: { agent: 'claude', directory } } },
    { projects: [{}] },
    { labels: { [id]: 1 } },
    { pins: { [id]: null } },
  ])
    assert.throws(() => applyWebChanges(initial, delta), status(400))
  assert.deepEqual(initial, { version: 1, drafts: [], edits: {}, preferences: {}, projects: [] })
})

test('encrypted web storage persists across backend restarts, isolated from browser grants', async (t) => {
  const dir = await profile(t)
  const first = createWebState(dir)
  const secret = 'web-draft-' + randomUUID()
  try {
    assert.deepEqual(await first.load(), initial)
    await first.update({
      edits: { [id]: { draft: secret } },
      drafts: { [id]: { agent: 'codex', directory } },
    })
  } finally {
    first.close()
  }
  const file = await readFile(join(dir, 'workspace.sqlite'))
  assert.equal(file.includes(Buffer.from(secret)), false)
  assert.equal(file.includes(Buffer.from(directory)), false)
  const next = createWebState(dir)
  try {
    assert.equal((await next.load()).edits[id].draft, secret)
    await next.update({ prefs: { 'tandem.saveDrafts': 'no' } })
    assert.deepEqual((await next.load()).edits, {})
  } finally {
    next.close()
  }
})

test('a draft collision leaves other agents, pins and concurrent model changes writable', async (t) => {
  let state
  t.after(() => state?.close())
  state = createWebState(await profile(t))
  await state.update({ edits: { [id]: { draft: 'first' } } })
  const delta = {
    edits: {
      [id]: { draft: 'other', model: 'model' },
      [same]: { draft: 'unrelated' },
    },
    pins: { [same]: true },
  }
  await assert.rejects(state.update(delta), status(409))
  assert.equal((await state.load()).edits[same], undefined)
  const reply = await state.update({ ...delta, separateDrafts: true })
  assert.deepEqual(reply.conflicts, [{ id, remote: 'first' }])
  const current = await state.load()
  assert.deepEqual(current.edits[id], { draft: 'first', model: 'model' })
  assert.equal(current.edits[same].draft, 'unrelated')
  assert.deepEqual(JSON.parse(current.preferences['tandem.native.pins.v1']), [same])
  const next = structuredClone(current)
  next.edits[id] = { draft: 'other 2', model: 'next' }
  next.edits[same].draft = 'unrelated 2'
  const diff = stateChanges(current, next)
  isolateDrafts(diff, reply.conflicts)
  assert.deepEqual(diff.edits[id], { model: 'next' })
  assert.equal(diff.edits[same].draft, 'unrelated 2')
  const proposed = { edits: { [id]: { draft: 'merged', previous: 'first' } }, separateDrafts: true }
  await state.update({ edits: { [id]: { draft: null, previous: 'first' } } })
  assert.deepEqual((await state.update(proposed)).conflicts, [{ id, remote: null }])
  assert.equal((await state.load()).edits[id].draft, undefined)
  await assert.rejects(state.update({ separateDrafts: 'yes' }), status(400))
})
