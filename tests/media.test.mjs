import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFile, link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import os from 'node:os'
import { pathToFileURL } from 'node:url'
import { createRecords } from '../server/records.mjs'
import { mediaFor } from '../server/media.mjs'

const id = 'fabbaa04-0000-4b29-ad12-aabbccddeeff'
const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const bytes = Buffer.from(pixel, 'base64')
const lines = (...rows) => rows.map((row) => JSON.stringify(row)).join('\n') + '\n'
async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'tandem-media-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const cwd = path.join(root, 'test')
  const codexHome = path.join(root, 'codex')
  const claudeHome = path.join(root, 'claude')
  const codex = path.join(codexHome, 'sessions', 'rollout-media.jsonl')
  const claude = path.join(claudeHome, 'projects', 'project', id + '.jsonl')
  for (const directory of [cwd, path.dirname(codex), path.dirname(claude)])
    await mkdir(directory, { recursive: true })
  const records = createRecords({ codexHome, claudeHome })
  const opened = []
  const run = (data) =>
    mediaFor(data, async (file, mode) => {
      opened.push({ file, mode })
    })
  function action(text, ref, verb = 'preview') {
    return run({
      row: { cwd },
      messages: [{ id: 'm', role: 'assistant', text }],
      messageId: 'm',
      ref,
      action: verb,
    })
  }
  return { root, cwd, codex, claude, records, opened, run, action }
}
const input = { type: 'input_image', image_url: 'data:image/png;base64,' + pixel }
const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: pixel } }

test('两种原生会话按消息读取内嵌图，列表与正文没有 base64，侧链和工具图片不可见', async (t) => {
  const { cwd, codex, claude, records, run, opened } = await fixture(t)
  const codexUser = (content) => ({
    type: 'response_item',
    payload: { type: 'message', role: 'user', content },
  })
  await writeFile(
    codex,
    lines(
      { type: 'session_meta', payload: { id, cwd, source: 'vscode' } },
      codexUser([{ type: 'input_text', text: '图片问题' }, input]),
      codexUser([{ type: 'input_image', image_url: { url: input.image_url } }]),
      { type: 'response_item', payload: { type: 'function_call_output', output: [input] } },
      {
        type: 'response_item',
        payload: { type: 'message', role: 'assistant', phase: 'commentary', content: [input] },
      },
      codexUser([{ type: 'input_image', image_url: 'https://example.invalid/test.png' }]),
    ),
  )
  const claudeUser = (content, props = {}) => ({
    type: 'user',
    cwd,
    sessionId: id,
    message: { role: 'user', content },
    ...props,
  })
  await writeFile(
    claude,
    lines(
      claudeUser([{ type: 'text', text: '图片问题' }, image]),
      claudeUser([image]),
      claudeUser([image], { isSidechain: true }),
      claudeUser([image], { isMeta: true }),
      claudeUser([{ type: 'tool_result', content: [image] }]),
      claudeUser([{ ...image, source: { ...image.source, media_type: 'image/svg+xml' } }]),
    ),
  )
  const { records: rows } = await records.scan()
  assert.equal(rows.length, 2)
  for (const row of rows) {
    const messages = await records.messages(row)
    assert.deepEqual(
      messages.map((m) => m.text),
      ['图片问题', ''],
    )
    assert.equal(JSON.stringify([row, messages]).includes(pixel), false)
    assert.deepEqual(messages[0].images, [{ ref: 'inline:1', alt: '图片 1' }])
    assert.deepEqual(messages[1].images, [{ ref: 'inline:0', alt: '图片 1' }])
    const call = { row, records, messages, messageId: messages[0].id, ref: 'inline:1', action: 'preview' }
    assert.deepEqual(await run(call), { mime: 'image/png', data: bytes })
    assert.deepEqual(await run({ ...call, messageId: messages[1].id, ref: 'inline:0' }), {
      mime: 'image/png',
      data: bytes,
    })
    await assert.rejects(run({ ...call, messageId: messages[1].id }))
    await assert.rejects(run({ ...call, ref: 'inline:0' }))
    await assert.rejects(run({ ...call, row: rows.find((r) => r !== row) }))
    await assert.rejects(run({ ...call, action: 'open' }))
  }
  assert.equal(opened.length, 0)
})

test('日志增量后旧图仍可读取，伪造的图片格式与被替换的日志不返回内容', async (t) => {
  const { cwd, codex, records, run } = await fixture(t)
  const message = (part) => ({
    type: 'response_item',
    payload: { type: 'message', role: 'user', content: [part] },
  })
  await writeFile(codex, lines({ type: 'session_meta', payload: { id, cwd, source: 'cli' } }, message(input)))
  const before = (await records.scan()).records[0]
  const original = await records.messages(before)
  await appendFile(codex, lines(message({ ...input, image_url: 'data:image/png;base64,SGVsbG8=' })))
  const row = (await records.scan()).records[0]
  const messages = await records.messages(row)
  const call = { row, records, messages, messageId: original[0].id, ref: 'inline:0', action: 'preview' }
  assert.deepEqual((await run(call)).data, bytes)
  await assert.rejects(run({ ...call, messageId: messages[1].id }))
  await writeFile(codex, '')
  await assert.rejects(run(call))
})

test('仅解析该消息中的 Markdown 目标、相对引用、绝对路径、file URL 和行号', async (t) => {
  const { cwd, action, opened } = await fixture(t)
  const name = '图片 (1).png'
  const full = path.join(cwd, name)
  await writeFile(full, bytes)
  const targets = [
    name,
    './' + encodeURIComponent(name),
    './' + name,
    full,
    pathToFileURL(full).href,
    './' + encodeURIComponent(name) + '#L2',
  ]
  if (process.platform === 'win32') targets.push('/' + full.replaceAll('\\', '/'))
  for (const ref of targets) {
    const result = await action('描述 ![图片](' + ref + ')', ref)
    assert.deepEqual(result, { data: bytes, mime: 'image/png' })
  }
  assert.deepEqual((await action('参见 `' + full + '` 文件', full)).data, bytes)
  await assert.rejects(action('[' + name + '](missing.png)', name))
  await assert.rejects(action('![](other.png)', name))
  await assert.rejects(action('![](other/' + name + ')', name))
  await assert.rejects(action('![](other.png) ../' + name, name))
  await assert.rejects(action('![](https://example.invalid/' + name + ')', name))
  assert.equal(opened.length, 0)
})

test('普通视频、文件夹与源码分派到专用查看器，测试替身不会启动程序', async (t) => {
  const { cwd, action, opened } = await fixture(t)
  const expected = []
  for (const [name, mode] of [
    ['文件.mp4', 'open'],
    ['report.pdf', 'open'],
    ['readme.md', 'edit'],
    ['代码.tsx', 'edit'],
    ['test.js', 'edit'],
    ['src', 'open'],
  ]) {
    const full = path.join(cwd, name)
    if (name === 'src') await mkdir(full)
    else await writeFile(full, 'sample')
    const ref = name === '代码.tsx' ? name + ':22:5' : name
    assert.deepEqual(await action('[打开](' + ref + ')', ref, 'open'), { ok: true })
    expected.push({ file: await realpath(full), mode })
  }
  await action('`文件.mp4`', '文件.mp4', 'reveal')
  expected.push({ file: await realpath(path.join(cwd, '文件.mp4')), mode: 'reveal' })
  assert.deepEqual(opened, expected)
})

test('拒绝网络、系统路径、凭据、链接、越界相对路径、不存在的文件与脚本执行', async (t) => {
  const { cwd, root, action, opened } = await fixture(t)
  const outside = path.join(root, 'other')
  await mkdir(outside)
  await writeFile(path.join(outside, 'target.png'), bytes)
  await symlink(outside, path.join(cwd, 'alias'), process.platform === 'win32' ? 'junction' : 'dir')
  await link(path.join(outside, 'target.png'), path.join(cwd, 'hard.png'))
  for (const name of [
    'run.exe',
    'run.ps1',
    'run.bat',
    'run.cmd',
    'run.lnk',
    'run.vbs',
    'run.sh',
    'run.url',
    'token.txt',
    'credentials.json',
    'auth.json',
    '.env',
    'id_rsa.txt',
  ]) {
    await writeFile(path.join(cwd, name), 'sample')
    await assert.rejects(action(name, name, 'open'))
    await assert.rejects(action(name, name, 'reveal'))
  }
  for (const ref of [
    'https://example.invalid/p.png',
    'file://example.invalid/file.png',
    '\\\\server\\file.png',
    '//server/file.png',
    'file:////server/file.png',
    '%2f%2fserver/file.png',
    '../other/target.png',
    '%2e%2e/other/target.png',
    'alias/target.png',
    'hard.png',
    'missing.png',
    'file.png:ads.png',
    'file.png%00.exe',
  ]) {
    await assert.rejects(action(ref, ref, 'preview'))
  }
  await writeFile(path.join(cwd, 'bad.png'), '<script>script</script>')
  await assert.rejects(action('bad.png', 'bad.png'))
  assert.equal(opened.length, 0)
})

test('仅允许本用户两个精确缓存目录中的真实栅格图片，打开和定位同样验证文件类型', async (t) => {
  const { root, action, opened } = await fixture(t)
  const home = path.join(root, 'home')
  t.mock.method(os, 'homedir', () => home)
  for (const cache of ['.codex/generated_images', '.claude/image-cache']) {
    const dir = path.join(home, cache, 'group')
    await mkdir(dir, { recursive: true })
    const picture = path.join(dir, 'sample.png')
    await writeFile(picture, bytes)
    assert.deepEqual((await action('![图片](' + picture + ')', picture)).data, bytes)
    assert.deepEqual(await action(picture, picture, 'open'), { ok: true })
    assert.deepEqual(await action(picture, picture, 'reveal'), { ok: true })
    await assert.rejects(action('unrelated', picture, 'open'))
    await writeFile(picture, 'broken')
    await assert.rejects(action(picture, picture, 'open'))
    await assert.rejects(action(picture, picture, 'reveal'))
    await assert.rejects(action(dir, dir, 'open'))
    const text = path.join(dir, 'file.txt')
    await writeFile(text, 'ordinary')
    await assert.rejects(action(text, text, 'open'))
  }
  for (const name of [
    'other/.codex/generated_images',
    'home/.codex/generated_images-extra',
    'home/.codex/sessions',
    'home/.claude/image-cache/.cache',
    'home/.claude/image-cache/.tmp',
    'home/.claude/generated_images',
  ]) {
    const dir = path.join(root, name)
    await mkdir(dir, { recursive: true })
    const file = path.join(dir, 'picture.png')
    await writeFile(file, bytes)
    await assert.rejects(action(file, file))
    await assert.rejects(action(file, file, 'open'))
  }
  const alias = path.join(home, '.codex', 'generated_images', 'alias')
  await symlink(path.join(root, 'other'), alias, process.platform === 'win32' ? 'junction' : 'dir')
  await writeFile(path.join(root, 'other', 'sample.png'), bytes)
  const target = path.join(alias, 'sample.png')
  await assert.rejects(action(target, target))
  assert.equal(opened.length, 4)
})

test('变更路径仅接受本消息精确匹配并只允许打开或定位，工作区外源码以纯文本查看', async (t) => {
  const { root, cwd, run, opened, action } = await fixture(t)
  const change = (ref, verb = 'open', name = ref) =>
    run({
      row: { cwd },
      messages: [{ id: 'one', role: 'assistant', text: '', changes: [{ path: name, added: 3, removed: 1 }] }],
      messageId: 'one',
      ref,
      action: verb,
    })
  for (const name of ['math.ts', 'math.py']) {
    const file = path.join(root, name)
    await writeFile(file, 'example')
    await change(file)
    await action('[查看](' + file + ')', file, 'open')
    await change(file, 'reveal')
    await assert.rejects(change(file, 'open', file + '.other'))
    assert.deepEqual(
      opened.splice(0).map((x) => x.mode),
      ['edit', 'edit', 'reveal'],
    )
  }
  await writeFile(path.join(cwd, 'photo.png'), bytes)
  await assert.rejects(change('photo.png', 'preview'))
  for (const name of ['sample.cmd', '.env', 'credentials.json', 'token.py']) {
    await writeFile(path.join(cwd, name), 'example')
    await assert.rejects(change(name))
    await assert.rejects(change(name, 'reveal'))
  }
  assert.equal(opened.length, 0)
})

test('Antigravity 的原生会话只可预览、打开和定位自己的图片产物', async (t) => {
  const { root, cwd, run, opened } = await fixture(t)
  const home = path.join(root, 'home')
  t.mock.method(os, 'homedir', () => home)
  const row = { cwd, agent: 'agy', sessionId: id }
  const call = (ref, action = 'preview', owner = row, text = '![预览](' + ref + ')\n\n[文件](' + ref + ')') =>
    run({ row: owner, messages: [{ id: 'm', role: 'assistant', text }], messageId: 'm', ref, action })
  for (const app of ['antigravity', 'antigravity-cli']) {
    const dir = path.join(home, '.gemini', app, 'brain', id)
    await mkdir(dir, { recursive: true })
    const file = path.join(dir, '导图_A4横版.png')
    await writeFile(file, bytes)
    const ref = decodeURI(pathToFileURL(file).href)
    assert.deepEqual((await call(ref)).data, bytes)
    assert.deepEqual((await call(pathToFileURL(file).href)).data, bytes)
    for (const action of ['preview', 'open', 'reveal']) {
      await call(ref, action)
      await assert.rejects(call(ref, action, { ...row, agent: 'codex' }))
      await assert.rejects(call(ref, action, { ...row, sessionId: id.replace('fab', 'abc') }))
      await assert.rejects(call(ref, action, row, 'unrelated'))
    }
    for (const name of [
      '.system_generated/logs/image.png',
      '.tmp/image.png',
      'tokens.png',
      'transcript.jsonl',
      'notes.txt',
      'code.js',
      'page.svg',
      'document.pdf',
    ]) {
      const dest = path.join(dir, name)
      await mkdir(path.dirname(dest), { recursive: true })
      await writeFile(dest, bytes)
      await assert.rejects(call(dest))
      await assert.rejects(call(dest, 'open'))
    }
    await writeFile(file, 'not a png')
    await assert.rejects(call(ref, 'reveal'))
  }
  assert.equal(opened.length, 4)
})
