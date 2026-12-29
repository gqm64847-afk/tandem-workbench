import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, stat, chmod, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import platform from '../portable/platform.cjs'
import { loginCommand } from '../server/unix-login.mjs'
import { createVault, configureKeyring } from '../server/vault.mjs'

test('only the private, one-time server URL may receive desktop messages', () => {
  const url = 'http://127.0.0.1:4174/?launch=' + 'a'.repeat(43)
  assert.ok(platform.validURL(url))
  for (const other of [
    url + 'a',
    url + '#',
    url + '&flag',
    url.slice(0, -1),
    url.replace('4174', '65536'),
    url.replace('127.0.0.1', 'localhost'),
    url.replace('http:', 'file:'),
    null,
  ])
    assert.equal(platform.validURL(other), false)
})

test('window restore keeps visible positions and recovers after a monitor disconnects', () => {
  const screen = { workArea: { width: 1900, height: 1100, x: 0, y: 0 } }
  const good = { x: 210, y: 0, width: 1240, height: 800 }
  assert.deepEqual(platform.windowOptions(good, [screen]), good)
  for (const change of [{ x: -2200 }, { y: 1500 }, { width: 0 }, { height: 1e8 }, { x: NaN }])
    assert.deepEqual(platform.windowOptions({ ...good, ...change }, [screen]), { width: 1400, height: 890 })
})

test('desktop CLI discovery preserves absolute PATH order and rejects relative directories', () => {
  const result = platform
    .desktopPath('/Users/Agent Example', '/first:./local::/first:/bin', 'darwin')
    .split(':')
  assert.deepEqual(result.slice(0, 2), ['/first', '/bin'])
  assert.ok(result.includes('/opt/homebrew/bin'))
  assert.ok(result.includes('/Users/Agent Example/.local/bin'))
  assert.ok(result.every((entry) => entry.startsWith('/')))
  assert.equal(new Set(result).size, result.length)
})

test('native login accepts only supported agents, keeps CLI paths separate from terminal commands', () => {
  const file = "/tmp/Agent X/'test;$name"
  const mac = loginCommand('kimi', file, 'darwin')
  assert.ok(!mac[2].includes(file))
  assert.deepEqual(mac.slice(3), [file, 'acp', '--login'])
  assert.deepEqual(
    loginCommand('claude', file, 'linux', (n) => n === '/usr/bin/konsole'),
    ['/usr/bin/konsole', '-e', file, 'auth', 'login'],
  )
  assert.throws(() => loginCommand('unknown', file, 'darwin'))
  assert.throws(() => loginCommand('agy', 'relative', 'linux', () => true))
  assert.throws(() => loginCommand('codex', file, 'linux', () => false))
})

test(
  'Unix vault restores state and fails closed on insecure permissions or missing system store',
  { skip: process.platform === 'win32' },
  async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'tandem-unix-test-'))
    try {
      for (const system of [false, true]) {
        const dir = join(tmp, String(system))
        if (system) configureKeyring(async (_action, bytes) => Buffer.from(bytes).reverse())
        const first = createVault(dir)
        await first.ready()
        first.save({ test: 'saved' })
        first.close()
        const second = createVault(dir)
        await second.ready()
        assert.equal(second.get('test'), 'saved')
        second.close()
        if (system) configureKeyring(undefined)
        else {
          const file = join(dir, 'vault.key')
          assert.equal((await stat(file)).mode & 0o777, 0o600)
          await chmod(file, 0o644)
        }
        await assert.rejects(createVault(dir).ready())
      }
    } finally {
      configureKeyring(undefined)
      await rm(tmp, { recursive: true, force: true })
    }
  },
)
