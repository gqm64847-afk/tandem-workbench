import { test } from 'node:test'
import assert from 'node:assert/strict'

const launch = 'http://127.0.0.1:4189/?launch=' + 'a'.repeat(43)
let instance = 0

async function createWindow(t, url = launch) {
  const previous = globalThis.window
  t.after(() => {
    if (previous === undefined) delete globalThis.window
    else globalThis.window = previous
  })
  let receive
  const posted = []
  const webview = {
    addEventListener(name, callback) {
      assert.equal(name, 'message')
      receive = callback
    },
    postMessage(data) {
      posted.push(data)
    },
  }
  globalThis.window = { location: new URL(url), chrome: { webview } }
  const bridge = await import('../src/desktop.ts?test=' + ++instance)
  return { bridge, posted, send: (data) => receive({ data }) }
}

test('desktop bridge stays inactive outside the workbench launch URL', async (t) => {
  for (const url of ['https://example.org/', 'http://127.0.0.1:4189/', launch.replace('/?', '/other?')]) {
    const { bridge, posted } = await createWindow(t, url)
    assert.equal(bridge.isDesktop, false)
    assert.equal(await bridge.chooseFolder(), null)
    assert.equal(await bridge.loadDesktopState(), null)
    await bridge.saveDesktopState({ draft: 'do not send' })
    assert.deepEqual(posted, [])
  }
})

test('folder selection and encrypted state requests do not cross even with out-of-order replies', async (t) => {
  const { bridge, posted, send } = await createWindow(t)
  const folder = bridge.chooseFolder()
  const state = bridge.loadDesktopState()
  const [first, second] = posted.map((message) => message.split(' ')[0])
  assert.notEqual(first, second)
  const saved = { draft: '中文草稿\n Markdown | text' }
  send('unknown ok ignored')
  send(first)
  send(second + ' ok ' + JSON.stringify(saved))
  const path = 'D:\\项目 文档\\week 1'
  send(first + ' ok ' + path)
  assert.deepEqual(await state, saved)
  assert.equal(await folder, path)
  const canceled = bridge.chooseFolder()
  send(posted.at(-1).split(' ')[0] + ' ok ')
  assert.equal(await canceled, null)
})

test('closing immediately flushes the latest draft and waits for acknowledgement', async (t) => {
  const { bridge, posted, send } = await createWindow(t)
  const first = bridge.saveDesktopState({ draft: 'unused text' })
  const second = bridge.saveDesktopState({ draft: 'final snapshot' })
  assert.equal(posted.length, 0)
  send('close')
  assert.equal(posted.length, 1)
  const [id] = posted[0].split(' ')
  assert.equal(posted[0], id + ' save {"draft":"final snapshot"}')
  send(id + ' ok ')
  await Promise.all([first, second])
  assert.equal(posted[1], 'close.ready')
})

test('a failed write is reported and a later write can succeed', async (t) => {
  const { bridge, posted, send } = await createWindow(t)
  const failure = assert.rejects(bridge.saveDesktopState({ draft: 'v1' }), /拒绝写入/)
  send('close')
  send(posted[0].split(' ')[0] + ' error 拒绝写入')
  await failure
  assert.equal(posted[1], 'close.failed')
  const retry = bridge.saveDesktopState({ draft: 'v2' })
  send('close')
  send(posted[2].split(' ')[0] + ' ok ')
  await retry
  assert.equal(posted[3], 'close.ready')
})

test('updates arriving during shutdown also receive durable acknowledgements', async (t) => {
  const { bridge, posted, send } = await createWindow(t)
  const first = bridge.saveDesktopState({ draft: 'partial' })
  send('close')
  const last = bridge.saveDesktopState({ draft: 'after close began' })
  await new Promise((resolve) => setTimeout(resolve, 175))
  assert.equal(posted.length, 2)
  send(posted[0].split(' ')[0] + ' ok ')
  await first
  assert.equal(posted.length, 2)
  send(posted[1].split(' ')[0] + ' ok ')
  await last
  assert.equal(posted[2], 'close.ready')
})
