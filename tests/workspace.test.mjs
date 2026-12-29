import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createWorkspace } from '../src/store.ts'

function memory() {
  const values = new Map()
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  }
}

function fixture(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const storage = memory()
  const { actions, getSnapshot } = createWorkspace([], storage)
  const chat = (id) =>
    getSnapshot()
      .projects.flatMap((p) => p.chats)
      .find((c) => c.id === id)
  return { ...getSnapshot().project.active, actions, getSnapshot, chat, storage }
}

test('并行回复始终落在原会话，跨项目切换不会覆盖新的草稿', (t) => {
  const { codex, claude, actions, getSnapshot, chat } = fixture(t)
  actions.updateChat(codex, { draft: '检查代码', files: ['a.ts'] })
  actions.updateChat(claude, { draft: '设计界面' })
  actions.send(codex)
  actions.updateChat(codex, { draft: '下一条', files: ['b.ts'] })
  actions.send(codex)
  actions.send(claude)
  assert.deepEqual([...getSnapshot().pending], [codex, claude])
  actions.newChat('codex')
  assert.equal(getSnapshot().project.active.claude, claude)
  actions.addProject('新项目')
  t.mock.timers.tick(1800)
  assert.equal(getSnapshot().project.name, '新项目')
  assert.ok(getSnapshot().project.chats.every((c) => !c.messages.length))
  assert.equal(getSnapshot().pending.size, 0)
  assert.deepEqual(
    chat(codex).messages.map((m) => m.role),
    ['user', 'assistant'],
  )
  assert.deepEqual(chat(codex).messages[0].files, ['a.ts'])
  assert.equal(chat(codex).draft, '下一条')
  assert.deepEqual(chat(codex).files, ['b.ts'])
  assert.match(chat(codex).messages[1].text, /Codex/)
  assert.equal(chat(claude).messages[0].text, '设计界面')
  assert.match(chat(claude).messages[1].text, /Claude Code/)
})

test('停止、重发和删除独立生效，删除最后一个会话会自动补全', (t) => {
  const { codex, claude, actions, getSnapshot, chat } = fixture(t)
  actions.updateChat(codex, { draft: '第一条' })
  actions.send(codex)
  actions.updateChat(claude, { files: ['demo.html'] })
  actions.send(claude)
  t.mock.timers.tick(900)
  actions.stop(codex)
  assert.deepEqual([...getSnapshot().pending], [claude])
  actions.updateChat(codex, { draft: '第二条' })
  actions.send(codex)
  actions.deleteChat(claude)
  const next = getSnapshot().project.active.claude
  assert.notEqual(next, claude)
  assert.equal(chat(next).agent, 'claude')
  t.mock.timers.tick(900)
  assert.equal(chat(codex).messages.length, 2)
  t.mock.timers.tick(900)
  assert.equal(chat(codex).messages.length, 3)
  assert.equal(chat(claude), undefined)
  assert.equal(chat(next).messages.length, 0)
})

test('恢复会话、模型、附件和各自的草稿，忽略未知会话', (t) => {
  const { codex, claude, actions, getSnapshot, storage } = fixture(t)
  actions.updateChat(codex, { draft: 'A', files: ['demo.ts'], model: '自定义' })
  actions.updateChat(claude, { draft: 'B' })
  actions.renameChat(codex, '我的会话')
  actions.newChat('claude')
  const orphan = getSnapshot().project.active.claude
  actions.addProject('另一个项目')
  actions.openChat(claude)
  actions.deleteChat(orphan)
  actions.openChat(orphan)
  const restored = createWorkspace([], storage).getSnapshot()
  assert.deepEqual(restored, getSnapshot())
  assert.deepEqual(restored.project.active, { codex, claude })
  assert.equal(restored.project.chats.find((c) => c.id === codex).draft, 'A')
  assert.equal(restored.project.chats.find((c) => c.id === claude).draft, 'B')
})

test('本地存储不可用时仍可编辑', () => {
  const fail = () => {
    throw new Error('Storage disabled')
  }
  const { getSnapshot, actions } = createWorkspace([], { getItem: fail, setItem: fail })
  assert.ok(getSnapshot().storageError)
  actions.addProject('临时项目')
  assert.equal(getSnapshot().project.name, '临时项目')
  assert.ok(getSnapshot().storageError)
})
