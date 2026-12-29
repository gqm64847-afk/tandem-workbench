import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runAcp, resolveAcp } from '../server/acp.mjs'

const stub = fileURLToPath(new URL('./acp_fixture.mjs', import.meta.url))
function start(variant, extra = {}) {
  return runAcp({
    agent: 'gemini',
    cwd: process.cwd(),
    model: 'beta',
    text: 'synthetic input',
    command: { file: process.execPath, args: [stub, variant] },
    signal: AbortSignal.timeout(6000),
    ...extra,
  })
}
test('ACP 仅探测版本和续聊协议，未配置的工具不自动安装', async () => {
  assert.equal(resolveAcp('unknown-agent'), null)
  assert.deepEqual(await start('resume', { mode: 'check' }), { version: 1, load: true, resume: true })
  await assert.rejects(start('wrong-version'), /版本/)
})
test('ACP 新建、load 和 resume 绑定到自己的会话，支持两种模型列表并拒绝额外权限', async () => {
  for (const [kind, route] of [
    ['new', 'new'],
    ['resume', 'resume'],
    ['legacy', 'load'],
  ]) {
    const live = [],
      activity = [],
      available = []
    const response = await start(kind, {
      externalId: kind === 'new' ? undefined : 'fixture-ABC',
      onText: (text) => live.push(text),
      onActivity: (v) => activity.push(v.text),
      onCatalog: (m) => available.push(m),
    })
    assert.equal(response.externalId, 'fixture-ABC')
    const change = kind === 'legacy' ? 'session/set_model' : 'session/set_config_option'
    assert.equal(response.text, 'session/' + route + ' ' + change + ' beta 保持权限')
    assert.doesNotMatch(live.join(' '), /其它会话|私有内部|历史记录/)
    assert.match(activity.join(' '), /已拒绝/)
    assert.deepEqual(
      available[0].models.map((m) => m.id),
      ['alpha', 'beta'],
    )
  }
})
test('ACP 拒绝串号、缺失模型、无续聊协议、未完成的答复', async () => {
  const old = { externalId: 'fixture-ABC' }
  await assert.rejects(start('wrong-session', old), /不匹配/)
  await assert.rejects(start('new-only', old), /续聊/)
  await assert.rejects(start('new', { model: 'other' }), /模型/)
  await assert.rejects(start('incomplete'), /完整答复/)
})
test('各 ACP 客户端严格区分登录、额度和原生会话丢失，只有明确拒绝恢复方法时尝试 load', async () => {
  for (const agent of ['gemini', 'opencode', 'kimi', 'copilot']) {
    const old = { agent, externalId: 'fixture-ABC' }
    assert.match((await start('unsupported', old)).text, /session\/load/)
    for (const [mode, reason] of [
      ['auth', 'AUTH'],
      ['quota', 'QUOTA'],
      ['expired', 'NO_SESSION'],
    ])
      await assert.rejects(
        start(mode, old),
        (error) =>
          error.code === 'AGENT_' + reason && error.stage === 'resume' && !/PRIVATE/i.test(error.message),
      )
  }
})
test('ACP 等待答复时停止可终结本轮进程', async () => {
  const abort = new AbortController()
  const finished = start('cancel', {
    signal: AbortSignal.any([abort.signal, AbortSignal.timeout(6000)]),
    onText: () => abort.abort(),
  })
  await assert.rejects(finished, /连接已中断|连接已关闭/)
  assert.ok(abort.signal.aborted)
})
test('会话恢复的通用内部错误不能当作会话丢失，明确的错误详情可以分类但不能泄露', async () => {
  const old = { externalId: 'fixture-ABC' }
  await assert.rejects(start('internal', old), { code: 'AGENT_RESUME', stage: 'resume' })
  await assert.rejects(
    start('invalid-session', old),
    (error) => error.code === 'AGENT_NO_SESSION' && !error.message.includes('PRIVATE'),
  )
})
