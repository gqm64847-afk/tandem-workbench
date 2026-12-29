// Launched only by installed_agents.py with throwaway profiles and loopback endpoints.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const env = process.env
const folder = resolve(env.TANDEM_AGENT_HOME || '.')
const cwd = env.TANDEM_ROOT
assert.equal(folder, homedir())
assert.equal(env.CODEX_HOME, join(folder, '.codex'))
assert.equal(env.CLAUDE_CONFIG_DIR, join(folder, '.claude'))
assert.equal(env.DSH_HOME, join(folder, '.dsh'))
assert.equal(cwd, join(folder, 'project 测试'))
assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(env.ANTHROPIC_BASE_URL))
assert.equal(env.ANTHROPIC_BASE_URL, env.DEEPSEEK_BASE_URL)
assert.equal(env.ANTHROPIC_BASE_URL, env.GOOGLE_GEMINI_BASE_URL)
const load = (name) => import(pathToFileURL(resolve('server', name + '.mjs')).href)
const { launchCodex } = await load('codex')
const { launch } = await load('cli')
const { launchExtra, extraRecords } = await load('extra')
const { createRecords } = await load('records')
const { runAcp } = await load('acp')

const agent = process.argv[2]
if (agent === 'codex') {
  const { authStatus } = await load('auth')
  assert.equal((await authStatus()).codex, 'configured')
}
const expected = '测试已完成 TW-42'
const first = agent + '-首轮 本机回环测试'
const second = agent + '-续聊 下一轮'
const images = []
if (['codex', 'claude'].includes(agent)) {
  const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  const path = join(folder, 'tmp', '图片, 1.png')
  writeFileSync(path, Buffer.from(data, 'base64'))
  images.push({ type: 'image/png', data, path })
}
const onPermission = () => Promise.resolve(false)
const signal = () => AbortSignal.timeout(95_000)
if (['gemini', 'opencode', 'kimi'].includes(agent)) {
  const options = { agent, cwd, onPermission }
  const caps = await runAcp({ ...options, mode: 'check', signal: signal() })
  assert.ok(caps.load || caps.resume)
  if (agent === 'kimi') {
    await assert.rejects(runAcp({ ...options, text: 'never submitted', signal: signal() }), {
      code: 'AGENT_AUTH',
    })
    console.log('PASS Kimi ACP initialization and login-required flow')
  } else {
    const result = await runAcp({ ...options, text: first, signal: signal() })
    assert.equal(result.text, expected)
    const follow = await runAcp({ ...options, text: second, externalId: result.externalId, signal: signal() })
    assert.equal(follow.text, expected)
    assert.equal(follow.externalId, result.externalId)
    const missing = agent === 'opencode' ? 'ses_00100000000000000000000000' : randomUUID()
    await assert.rejects(
      runAcp({ ...options, text: 'NEVER_SEND_THIS', externalId: missing, signal: signal() }),
      (error) =>
        error.stage === 'resume' &&
        (error.code === 'AGENT_NO_SESSION' || (agent === 'opencode' && error.code === 'AGENT_RESUME')),
    )
    console.log('PASS', agent, 'ACP', caps.resume ? 'resume' : 'load', 'and missing ID check')
  }
} else {
  const invoke = { codex: launchCodex, claude: launch, dsh: launchExtra }[agent]
  assert.ok(invoke)
  async function send(sessionId, text, pictures) {
    const bindings = [],
      answers = []
    const job = invoke({
      agent,
      cwd,
      sessionId,
      text,
      interactive: true,
      onPermission,
      model:
        agent === 'dsh'
          ? '["deepseek-official","deepseek-v4-flash"]'
          : agent === 'claude'
            ? 'sonnet'
            : 'gpt-6.3-astra',
      effort: agent === 'codex' ? 'ultra' : 'high',
      images: pictures,
      onSession: (id) => bindings.push(id),
      onText: (text) => answers.push(text),
    })
    const timeout = setTimeout(() => job.stop(), 100000)
    try {
      await job.done
    } finally {
      clearTimeout(timeout)
    }
    assert.equal(bindings.length, 1)
    assert.deepEqual(answers, [expected])
    return bindings[0]
  }
  const id = await send(null, first, [])
  assert.equal(await send(id, second, images), id)
  const stale = agent === 'dsh' ? 'session-20261228-000000-nonexistent' : randomUUID()
  await assert.rejects(send(stale, 'NEVER_SEND_THIS', []), { code: 'AGENT_NO_SESSION' })
  const store =
    agent === 'dsh'
      ? extraRecords({ home: folder })
      : createRecords({ codexHome: env.CODEX_HOME, claudeHome: env.CLAUDE_CONFIG_DIR })
  const { records } = await store.scan()
  const record = records.find((r) => r.agent === agent && r.sessionId === id)
  assert.ok(record, 'saved session is visible to the native history scanner')
  const history = (await store.messages(record)).filter((item) => item.text)
  assert.deepEqual(
    history.map((item) => item.text),
    [first, expected, second, expected],
  )
  if (picturesRequired(agent))
    assert.ok(
      history.some((item) => item.images?.length),
      'native log has an image reference',
    )
  console.log(
    'PASS',
    agent,
    'new / resume / persisted transcript',
    images.length ? 'with image and missing ID check' : 'and missing ID check',
  )
}
function picturesRequired(agent) {
  return ['codex', 'claude'].includes(agent)
}
