import { tmpdir } from 'node:os'
import { mkdtemp, readdir, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { validateOffset } from '../src/transfer.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { randomBytes } from 'node:crypto'
import { dirname, extname } from 'node:path'
import { readFile, lstat } from 'node:fs/promises'
import { createUploads } from '../server/uploads.mjs'
import { prepareAttachments, compactAttachments } from '../server/attachments.mjs'

const scope = { agent: 'codex', projectId: 'project', chatId: 'chat-1' }
const mib = 1024 * 1024
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+A9l8AAAAASUVORK5CYII=',
  'base64',
)
const exists = async (p) => !!(await lstat(p).catch(() => null))
function request(data, length = data.length) {
  const stream = Readable.from([data.subarray(0, 41), data.subarray(41)])
  stream.headers = { 'content-type': 'application/octet-stream', 'content-length': String(length) }
  return stream
}
function chunk(api, id, index, name, data, size = data.length, offset = 0, claimedLength) {
  return api.chunk(request(data, claimedLength), new URLSearchParams({ id, index, name, size, offset }))
}
async function setup(t, count, total, who = scope) {
  const api = createUploads((input) => assert.deepEqual(input, who))
  t.after(() => api.shutdown())
  const { id } = await api.begin({ ...who, count, total })
  return { api, id }
}
test('取消工作台文件上限后，跨块二进制和大图完整写入，空文件与任意扩展名保持独立', async (t) => {
  const large = randomBytes(18 * mib + 367)
  const image = Buffer.concat([png, randomBytes(6 * mib)])
  const data = [
    large,
    image,
    Buffer.alloc(0),
    ...Array.from({ length: 35 }, (_, i) => Buffer.from('第 ' + i + ' 个附件')),
  ]
  const total = data.reduce((n, d) => n + d.length, 0)
  const { api, id } = await setup(t, data.length, total)
  let written = 0
  for (const [index, f] of data.entries()) {
    const name = ['存档.unknown', '图片.png', '无扩展名'][index] ?? '文件 ' + index + '.log'
    const step = 3 * mib + 13
    let at = 0
    do {
      const part = f.subarray(at, at + step)
      const result = await chunk(api, id, index, name, part, f.length, at)
      at += part.length
      written += part.length
      assert.equal(result.written, written)
    } while (at < f.length)
  }
  for (const delta of [{ chatId: 'other' }, { agent: 'claude' }, { projectId: 'other' }]) {
    await assert.rejects(api.claim(id, { ...scope, ...delta }), /其他会话/)
  }
  const job = await api.claim(id, scope)
  t.after(() => job.temporary.cleanup())
  await assert.rejects(api.claim(id, scope), /失效/)
  assert.equal(job.files.length, 38)
  assert.equal(job.files[1].native, true)
  assert.equal(job.files[0].bytes, undefined)
  assert.equal(extname(job.files[0].path), '.bin')
  for (const [i, f] of job.files.entries())
    assert.ok((await readFile(f.path)).equals(data[i]), 'changed bytes at file ' + i)
  const dir = dirname(job.files[0].path)
  const prepared = await prepareAttachments(job.files, 'exact bytes', 'codex', job)
  assert.equal(prepared.images[0].path, job.files[1].path)
  assert.ok(prepared.text.includes(job.files[0].path))
  await prepared.cleanup()
  assert.equal(await exists(dir), false)
})
test('超过命令行长度的大批次自动切换清单，逐项保留名称、准确字节数和可读路径', async (t) => {
  const n = 512
  const { api, id } = await setup(t, n, n)
  for (let i = 0; i < n; i++) await chunk(api, id, i, 'x'.repeat(177) + i + '.dat', Buffer.from([i % 256]))
  const job = await api.claim(id, scope)
  t.after(() => job.temporary.cleanup())
  const prepared = await prepareAttachments(job.files, 'list', 'codex', job)
  assert.ok(prepared.text.length < 1000)
  const file = prepared.text.split('\n').at(-1)
  const lines = (await readFile(file, 'utf8')).split('\n').map((line) => JSON.parse(line))
  assert.deepEqual(
    lines,
    job.files.map(({ name, size, path }) => ({ name, size, path })),
  )
  assert.equal(compactAttachments({ role: 'user', text: prepared.text }).text, 'list')
  const dir = dirname(file)
  await prepared.cleanup()
  assert.equal(await exists(dir), false)
})
test('已取消、缺块、错序、错误总大小和越界的附件不被其他会话复用', async (t) => {
  const { api, id } = await setup(t, 1, 10)
  const data = Buffer.from('12345')
  await chunk(api, id, 0, 'file', data, 10)
  await assert.rejects(api.claim(id, scope), /不完整/)
  await api.cancel({ id })
  await assert.rejects(chunk(api, id, 0, 'file', data, 10, 5), /失效/)
  for (const bad of ['offset', 'index', 'length', 'total', 'name']) {
    const { id } = await api.begin({ ...scope, count: 1, total: 10 })
    await chunk(api, id, 0, 'file', data, 10)
    await assert.rejects(
      chunk(
        api,
        id,
        bad === 'index' ? 1 : 0,
        bad === 'name' ? 'other' : 'file',
        data,
        bad === 'total' ? 9 : 10,
        bad === 'offset' ? 4 : 5,
        bad === 'length' ? 4 : undefined,
      ),
    )
    await assert.rejects(api.claim(id, scope), /失效/)
  }
})
test('Claude 大图超出内联传输预算时保留原始图像路径，不拒绝整批', async (t) => {
  const who = { ...scope, agent: 'claude' }
  const large = Buffer.concat([png, Buffer.alloc(7 * mib)])
  const { api, id } = await setup(t, 2, png.length + large.length, who)
  await chunk(api, id, 0, 'one.png', png)
  await chunk(api, id, 1, 'two.png', large)
  const job = await api.claim(id, who)
  t.after(() => job.temporary.cleanup())
  const prepared = await prepareAttachments(job.files, 'images', 'claude', job)
  assert.equal(prepared.images.length, 1)
  assert.equal(prepared.images[0].data, png.toString('base64'))
  assert.ok(prepared.text.includes(job.files[1].path))
  assert.ok((await readFile(job.files[1].path)).equals(large))
  await prepared.cleanup()
})

test('总字节数、声明文件大小与偏移使用安全整数，不发生 32 位回绕或预分配', async (t) => {
  const size = 7 * 1024 ** 4 + 3
  const { api, id } = await setup(t, 1_000_000, size)
  const written = await chunk(api, id, 0, 'multi-terabyte.raw', Buffer.from('first packet'), size)
  assert.equal(written.written, 12)
  await api.cancel({ id })
  await assert.rejects(api.claim(id, scope), /失效/)
})

test('a transport reset resumes only the confirmed prefix of the correct upload', async (t) => {
  const payload = Buffer.from('original document in bytes')
  const { api, id } = await setup(t, 1, payload.length)
  const broken = {
    aborted: true,
    headers: { 'content-type': 'application/octet-stream', 'content-length': String(payload.length) },
    async *[Symbol.asyncIterator]() {
      yield payload.subarray(0, 10)
      throw Object.assign(new Error('connection reset'), { code: 'ECONNRESET' })
    },
  }
  const query = new URLSearchParams({ id, index: 0, name: 'test.txt', size: payload.length, offset: 0 })
  await assert.rejects(api.chunk(broken, query), { status: 408 })
  for (const bad of [
    { agent: 'claude' },
    { projectId: 'different' },
    { chatId: 'other' },
    { id: 'unknown' },
  ]) {
    assert.throws(() => api.status({ ...scope, id, ...bad }), { status: 409 })
  }
  const status = api.status({ ...scope, id })
  assert.deepEqual(status, { busy: false, written: 10, offset: 10, count: 0 })
  assert.equal(validateOffset(status, 0, 0, payload.length, payload.length, 0), false)
  await chunk(api, id, 0, 'test.txt', payload.subarray(10), payload.length, 10)
  const complete = api.status({ ...scope, id })
  assert.equal(validateOffset(complete, 0, 10, payload.length - 10, payload.length, 10), true)
  const job = await api.claim(id, scope)
  try {
    assert.deepEqual(await readFile(job.files[0].path), payload)
    assert.throws(() => api.status({ ...scope, id }), { status: 409 })
  } finally {
    await job.temporary.cleanup()
  }
})
test('zero byte and truncated acknowledgements never skip files or accept forged offsets', () => {
  const zero = { busy: false, written: 6, count: 1, offset: 0 }
  assert.equal(validateOffset(zero, 1, 0, 0, 0, 6), false)
  assert.equal(validateOffset({ ...zero, count: 2 }, 1, 0, 0, 0, 6), true)
  for (const bad of [
    { count: 3 },
    { offset: 1 },
    { written: 7 },
    { written: 5 },
    { count: 0 },
    { offset: -1 },
  ]) {
    assert.throws(() => validateOffset({ ...zero, ...bad }, 1, 0, 0, 0, 6))
  }
  assert.throws(() => validateOffset({ ...zero, written: 11, count: 2 }, 1, 0, 5, 10, 6))
  assert.throws(() => validateOffset({ ...zero, written: 11, offset: 5 }, 1, 0, 3, 10, 6))
})

test('only host-provided storage choices are honored; space and directory identity checked before writing',async()=>{
  const root=await mkdtemp(join(tmpdir(),'tandem-vol-'))
  const api=createUploads(()=>{},root)
  try {
    const status=await api.storage()
    assert.ok(status.app?.free>0)
    assert.equal(JSON.stringify(status).includes(root),false)
    const props={...scope,count:1,total:4,storage:'app'}
    await assert.rejects(api.begin({...props,storage:tmpdir()}),{status:400})
    await assert.rejects(api.begin({...props,total:Number.MAX_SAFE_INTEGER}),{status:507})
    assert.deepEqual(await readdir(root),[])
    const {id}=await api.begin(props)
    await chunk(api,id,0,'image.opaque',Buffer.from('abcd'))
    const job=await api.claim(id,scope)
    try{
      assert.equal(dirname(dirname(job.files[0].path)),root)
      assert.equal(await readFile(job.files[0].path,'utf8'),'abcd')
    }finally{
      await job.temporary.cleanup()
    }
    assert.deepEqual(await readdir(root),[])
    await rmdir(root)
    assert.equal((await api.storage()).app,null)
    await assert.rejects(api.begin(props),{status:409})
  }finally{
    await api.shutdown()
    await rmdir(root).catch(()=>{})
  }
})
