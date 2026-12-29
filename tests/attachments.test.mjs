import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { lstat, readFile } from 'node:fs/promises'
import { dirname, extname, isAbsolute } from 'node:path'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { decodeAttachments } from '../server/attachments.mjs'
import { buildServer } from '../server/http.mjs'
import { createWorkbench } from '../server/workbench.mjs'

const MiB = 1024 * 1024
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+A9l8AAAAASUVORK5CYII=',
  'base64',
)
const file = (name, data, type = '') => ({ name, type, data: Buffer.from(data).toString('base64') })
const picture = file('预览 (1).PNG', png, 'image/png')
const note = file('交付 说明.md', '我在附件里。\n# 标题')
const document = file('报告.pdf', '%PDF-1.7\n%%EOF\n', 'application/pdf')

async function fixture(t, mode = '') {
  const rows = []
  const calls = []
  const workbench = createWorkbench({
    records: {
      async scan() {
        return { records: rows, skipped: 0 }
      },
      async messages(row) {
        return row.body
      },
    },
    launch(request) {
      const job = Promise.withResolvers()
      const sessionId = request.sessionId || randomUUID()
      calls.push({
        ...request,
        finish: () => {
          request.onText('已完成')
          job.resolve()
        },
        fail: () => job.reject(new Error('无法回复')),
        save(images) {
          rows.push({
            agent: request.agent,
            sessionId,
            revision: '1',
            updated: Date.now(),
            title: '记录',
            cwd: process.cwd(),
            body: [
              { id: 'q', role: 'user', text: request.text, images },
              { id: 'a', role: 'assistant', text: '已完成' },
            ],
          })
        },
      })
      if (mode === 'throw') throw new Error('启动失败')
      request.onSession(sessionId)
      return { done: job.promise, stop: () => job.reject(new Error('已取消')) }
    },
  })
  t.after(() => workbench.shutdown())
  const projectId = (await workbench.snapshot()).projects[0].id
  function turn(agent, attachments, text = '') {
    return { chatId: null, projectId, agent, attachments, text }
  }
  return { workbench, calls, turn, projectId }
}

async function removed(path) {
  for (let i = 0; i < 100; i++) {
    try {
      await lstat(dirname(path))
      await wait(25)
    } catch (error) {
      if (error.code === 'ENOENT') return
      throw error
    }
  }
  assert.fail('临时目录未清理')
}

test('图片独立发送时，Codex 使用隔离副本，Claude 使用纯数据，消息中没有编码内容', async (t) => {
  const { workbench, turn, calls } = await fixture(t)
  const left = await workbench.send(turn('codex', [picture]))
  const right = await workbench.send(turn('claude', [picture]))
  const { path } = calls[0].images[0]
  assert.ok(isAbsolute(path))
  assert.ok(!path.includes(picture.name))
  assert.deepEqual(await readFile(path), png)
  for (const [i, { id }] of [left, right].entries()) {
    assert.deepEqual(calls[i].images, [{ ...picture, path: i === 0 ? path : '' }])
    assert.ok(calls[i].text.trim())
    assert.ok(!calls[i].text.includes(picture.data))
    const view = await workbench.history(id)
    assert.deepEqual(view[0].files, [picture.name])
    assert.ok(!JSON.stringify(view).includes(picture.data))
    calls[i].finish()
  }
  await removed(path)
  assert.ok(!JSON.stringify(await workbench.snapshot()).includes(picture.data))
})

test('原生会话落盘后保留原始 ID、图片引用和文件名，不重复消息或附加正文', async (t) => {
  const { workbench, turn, calls } = await fixture(t)
  const { id } = await workbench.send(turn('claude', [picture, note], '请帮我检查'))
  const call = calls[0]
  assert.ok(call.text.includes('我在附件里。') && call.text.includes(note.name))
  assert.ok(!call.text.includes(picture.data))
  const images = [{ ref: 'inline:1', alt: '预览' }]
  call.save(images)
  call.finish()
  await workbench.snapshot()
  const messages = await workbench.history(id)
  assert.equal(messages.length, 2)
  assert.deepEqual(messages[0], { id: 'q', role: 'user', text: '请帮我检查', files: [note.name], images })
  assert.equal((await workbench.search({ query: '我在附件里', ids: [id] })).hits.length, 0)
})

test('其他 Agent 仅收到本轮独立的本机文件引用，完成任一请求不影响其他请求', async (t) => {
  const { workbench, turn, calls } = await fixture(t)
  const folders = new Set()
  for (const agent of ['agy', 'dsh', 'muse']) {
    const { id } = await workbench.send(turn(agent, [picture, document], '请阅读'))
    const call = calls.at(-1)
    assert.equal(call.images, undefined)
    assert.ok(!call.text.includes(picture.data) && !call.text.includes(document.data))
    assert.ok(call.text.includes(picture.name) && call.text.includes(document.name))
    const paths = call.text.split('\n').filter((line) => isAbsolute(line))
    assert.equal(paths.length, 2)
    assert.deepEqual(await readFile(paths[0]), png)
    assert.equal((await readFile(paths[1])).toString('base64'), document.data)
    assert.equal(dirname(paths[0]), dirname(paths[1]))
    folders.add(dirname(paths[0]))
    const [message] = await workbench.history(id)
    assert.equal(message.text, '请阅读')
    assert.deepEqual(message.files, [picture.name, document.name])
    call.path = paths[0]
  }
  assert.equal(folders.size, 3)
  for (const call of calls) {
    assert.deepEqual(await readFile(call.path), png)
    call.finish()
    await removed(call.path)
  }
})

test('文本附件总预算以 UTF-8 字节计，较大源文件作为无执行扩展名的临时副本', async (t) => {
  const { workbench, turn, calls } = await fixture(t)
  const first = file('报告.txt', '测'.repeat(32768))
  const next = file('code.js', 'export const missing = false')
  await workbench.send(turn('codex', [first, next]))
  const [call] = calls
  assert.ok(call.text.includes('测'.repeat(32768)))
  assert.ok(call.text.includes('code.js') && !call.text.includes('export const'))
  const path = call.text.split('\n').find((line) => isAbsolute(line))
  assert.equal(extname(path), '.txt')
  assert.equal((await readFile(path)).toString('base64'), next.data)
  call.finish()
  await removed(path)
})

test('同步启动错误、异步失败、手动停止和退出均清理本轮附件', async (t) => {
  for (const mode of ['throw', 'failure', 'cancel', 'close']) {
    const { workbench, turn, calls, projectId } = await fixture(t, mode)
    const { id } = await workbench.send(turn('codex', [picture]))
    if (mode === 'failure') calls[0].fail()
    if (mode === 'cancel') workbench.stop({ chatId: id, agent: 'codex', projectId })
    if (mode === 'close') workbench.shutdown()
    await removed(calls[0].images[0].path)
  }
})

test('拒绝伪造路径、保留文件名、坏编码和伪造的原生图片，不创建会话', async (t) => {
  const { workbench, calls, turn } = await fixture(t)
  const invalid = [
    ...[
      '../x.txt',
      'a\\x.txt',
      'C:\\x.txt',
      'x.txt:read.txt',
      'NUL.txt',
      'CON .txt',
      'a\u202ex.txt',
      'x\n.txt',
      '.',
      '..',
      'x.',
    ].map((name) => file(name, 'abc')),
    { ...note, path: 'x.txt' },
    { ...picture, type: 'image/jpeg' },
    { ...note, data: '!!!!' },
    { ...note, data: 'data:text/plain;base64,QQ==' },
    ...['png', 'jpeg', 'gif', 'webp'].map((ext) => file('fake.' + ext, 'not an image')),
    null,
  ]
  for (const bad of invalid) await assert.rejects(workbench.send(turn('codex', [bad])), { status: 400 })
  for (const bad of [null, {}]) await assert.rejects(workbench.send(turn('codex', bad)), { status: 400 })
  assert.equal(calls.length, 0)
  assert.equal((await workbench.snapshot()).projects[0].chats.length, 0)
})

test('接收大于 5 MiB 的图片、超过 12 MiB 的批次和超过 8 个附件及空文件', () => {
  const oversized = file('x.png', Buffer.concat([png, Buffer.alloc(5 * MiB)]))
  assert.deepEqual(decodeAttachments([oversized], 'codex')[0].bytes, Buffer.from(oversized.data, 'base64'))
  const large = file('x.txt', Buffer.alloc(4 * MiB, 97))
  assert.equal(decodeAttachments([large, large, large], 'claude').length, 3)
  assert.equal(decodeAttachments([large, large, large, note], 'claude').length, 4)
  assert.equal(decodeAttachments([...Array(32).fill(note), file('empty', '')], 'codex').length, 33)
})

test('附件引用导致总长度超限时回滚新会话，已有草稿仍是空草稿', async (t) => {
  const { workbench, turn, projectId, calls } = await fixture(t)
  const input = turn('codex', [document], '字'.repeat(120000))
  await assert.rejects(workbench.send(input), { status: 400 })
  assert.equal((await workbench.snapshot()).projects[0].chats.length, 0)
  const { id } = workbench.create({ projectId, agent: 'codex' })
  await assert.rejects(workbench.send({ ...input, chatId: id }), { status: 400 })
  assert.equal((await workbench.snapshot()).projects[0].chats[0].title, '新会话')
  assert.deepEqual(await workbench.history(id), [])
  assert.equal(calls.length, 0)
})

test('Office 包按文档类型核对目录，更名的 ZIP 与宏文件仅作不透明二进制处理', () => {
  function archive(...names) {
    const files = []
    const entries = []
    let offset = 0
    for (const name of names) {
      const local = Buffer.alloc(30)
      local.writeUInt32LE(0x04034b50)
      local.writeUInt16LE(name.length, 26)
      files.push(local, Buffer.from(name))
      const entry = Buffer.alloc(46)
      entry.writeUInt32LE(0x02014b50)
      entry.writeUInt16LE(name.length, 28)
      entry.writeUInt32LE(offset, 42)
      entries.push(entry, Buffer.from(name))
      offset += local.length + name.length
    }
    const end = Buffer.alloc(22)
    end.writeUInt32LE(0x06054b50)
    end.writeUInt16LE(names.length, 8)
    end.writeUInt16LE(names.length, 10)
    end.writeUInt32LE(Buffer.concat(entries).length, 12)
    end.writeUInt32LE(offset, 16)
    return Buffer.concat([...files, ...entries, end])
  }
  const manifest = '[Content_Types].xml'
  for (const [ext, main] of [
    ['docx', 'word/document.xml'],
    ['xlsx', 'xl/workbook.xml'],
    ['pptx', 'ppt/presentation.xml'],
  ]) {
    const name = '材料.' + ext
    const decoded = decodeAttachments([file(name, archive(manifest, main))], 'codex')
    assert.equal(decoded[0].ext, ext)
    for (const blob of [archive(manifest, 'text.txt'), archive(manifest, main, 'word/vbaProject.bin')]) {
      const [opaque] = decodeAttachments([file(name, blob)])
      assert.equal(opaque.ext, 'bin')
      assert.equal(opaque.text, undefined)
      assert.deepEqual(opaque.bytes, blob)
    }
  }
})

test('只有通过同源认证的 turns 接口允许超过 512 KiB 的上传', async (t) => {
  const { workbench, calls, turn } = await fixture(t)
  const server = buildServer({ html: '<head></head>', workbench })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((done) => server.close(done)))
  const origin = 'http://127.0.0.1:' + server.address().port
  const key = (await (await fetch(origin)).text()).match(/tandem-token" content="([^"]+)/)[1]
  const body = JSON.stringify(turn('codex', [file('long.txt', Buffer.alloc(600000, 97))]))
  function post(route, token = key) {
    return fetch(origin + '/api/' + route, {
      method: 'POST',
      headers: { origin, 'X-Tandem': token, 'Content-Type': 'application/json' },
      body,
    })
  }
  assert.equal((await post('search')).status, 413)
  assert.equal((await post('turns', '')).status, 403)
  assert.equal((await post('turns')).status, 200)
  assert.equal(calls.length, 1)
  const path = calls[0].text.split('\n').find((line) => isAbsolute(line))
  assert.equal((await lstat(path)).size, 600000)
  calls[0].finish()
  await removed(path)
})

test('任意格式、点文件和无扩展名文件均可传递，二进制和脚本仅用独立 .bin 副本', async (t) => {
  const { workbench, turn, calls } = await fixture(t)
  const names = [
    'project.zip',
    'x.7z',
    'design.PSD',
    'a.exe',
    'a.bat',
    'a.ps1',
    '秘密.docm',
    'x.dat',
    'binary.log',
    'binary.txt',
    'fake.pdf',
    'fake.docx',
    'Dockerfile',
    '.gitignore',
    '.settings.json.bin',
    '图表..项目.我的扩展',
  ]
  for (let i = 0; i < names.length; i += 8) {
    const batch = names.slice(i, i + 8).map((name, j) => file(name, Buffer.from([0, 255, 1, 2, i, j])))
    await workbench.send(turn('codex', batch, '测试文件'))
    const call = calls.at(-1)
    assert.equal(call.images, undefined)
    const paths = call.text.split('\n').filter((s) => isAbsolute(s))
    assert.equal(paths.length, batch.length)
    for (const [j, path] of paths.entries()) {
      assert.equal(extname(path), '.bin')
      assert.ok(call.text.includes(batch[j].name))
      assert.equal((await readFile(path)).toString('base64'), batch[j].data)
      assert.ok(!call.text.includes(batch[j].data))
    }
    call.finish()
    await removed(paths[0])
  }
})
