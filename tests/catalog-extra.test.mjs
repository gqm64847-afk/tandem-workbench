import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { extraCatalog } from '../server/catalog-extra.mjs'

const cli = { file: 'fixture', prefix: [] }

test('Antigravity groups only real model variants and retains distinct quota groups and windows', async () => {
  const models = [
    'Fetching available models...',
    'gemini-4-neon-high\tGemini Neon (High)',
    'gemini-4-neon-xhigh\tGemini Neon (XHigh)',
    'gemini-4-neon-low\tGemini Neon (Low)',
    'gemini-pro-orchestrator-neon\tOrchestrator (Neon)',
    'custom-low\tUnrelated',
    '--not-a-model\tExclude',
  ].join('\r\n')
  const reset = '2030-05-01T09:00:00.000Z'
  const groups = ['Gemini Models', 'Claude and GPT models'].map((name, i) => ({
    name,
    description:
      'Models within this group: ' + (i ? 'Claude Opus, Claude Sonnet' : 'Gemini Neon, Orchestrator (Neon)'),
    buckets: [
      { window: '5h', remaining_fraction: i ? 0 : 0.65, reset_time: reset },
      { window: 'weekly', remaining_fraction: i ? 1 : 0.7 },
      { window: '5h', remaining_fraction: 'unknown' },
    ],
  }))
  const calls = []
  const result = await extraCatalog('agy', {
    cli,
    run: async (file, args, options) => {
      assert.equal(file, cli.file)
      assert.equal(options.shell, false)
      calls.push(args[0])
      if (args[0] === 'models') return { stdout: models }
      if (args[0] === 'usage')
        return {
          stdout: JSON.stringify({
            status: 'SUCCESS',
            command: { name: 'usage', data: { groups } },
            usage: { input_tokens: 321 },
            token: 'hidden',
          }),
        }
      assert.equal(args[1], '/model')
      assert.equal(JSON.parse(args[3]).disableSlashCommands, false)
      return { stdout: JSON.stringify({ command: { name: 'model', data: { id: 'gemini-4-neon-xhigh' } } }) }
    },
  })
  assert.deepEqual(calls.sort(), ['-p', 'models', 'usage'])
  assert.deepEqual(result.models, [
    {
      id: 'gemini-4-neon-xhigh',
      label: 'Gemini Neon',
      efforts: ['low', 'high', 'xhigh'],
      defaultEffort: 'xhigh',
    },
    { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)' },
    { id: 'custom-low', label: 'Unrelated' },
  ])
  assert.equal(result.defaultId, 'gemini-4-neon-xhigh')
  assert.deepEqual(
    result.quotas.map((q) => q.remaining),
    [65, 70, 0, 100],
  )
  assert.equal(result.quotas[0].resetAt, Date.parse(reset))
  assert.equal(result.quotas[1].resetAt, undefined)
  assert.deepEqual(result.quotas[0].models, ['Gemini Neon', 'Orchestrator (Neon)'])
  assert.deepEqual(result.quotas[3].models, ['Claude Opus', 'Claude Sonnet'])
  assert.equal(result.quotas[3].label, 'Claude and GPT models · 每周')
  assert.doesNotMatch(JSON.stringify(result), /hidden|input_tokens|Exclude/)
})

test('unavailable CLI quota is not a zero balance and does not remove the model list', async () => {
  const result = await extraCatalog('agy', {
    cli,
    run: async (_, args) => {
      if (args[0] === 'models') return { stdout: 'example\tExample' }
      throw new Error('hidden')
    },
  })
  assert.deepEqual(result.quotas, [])
  assert.equal(result.models.length, 1)
  assert.doesNotMatch(JSON.stringify(result), /hidden/)
})

test('DSH discovers provider-specific efforts inside an isolated temporary session without a prompt', async () => {
  let root
  const a = '["deepseek-official","model"]'
  const b = '["other-provider","model"]'
  const options = (currentValue) => [
    {
      type: 'select',
      id: 'model',
      currentValue,
      options: [a, b, 'invalid'].map((value) => ({
        options: [{ value, name: 'DeepSeek', description: 'hidden' }],
      })),
    },
    {
      type: 'select',
      id: 'reasoning_effort',
      currentValue: currentValue === a ? 'high' : '',
      options: (currentValue === a ? ['off', 'high', 'max'] : ['', 'low']).map((value) => ({ value })),
    },
  ]
  const methods = []
  const spawnHost = (file, args, { cwd, shell }) => {
    root = cwd
    assert.equal(file, cli.file)
    assert.equal(shell, false)
    assert.deepEqual(args.slice(0, 2), ['acp', '--patch'])
    const overlay = JSON.parse(readFileSync(args[2], 'utf8'))
    assert.equal(
      overlay.find((entry) => entry.id === 'session-persistence-jsonl').config.root,
      join(root, 'sessions'),
    )
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() })
    child.stdin.on('finish', () => {
      child.stdout.end()
      child.emit('close', 0)
    })
    child.stdin.on('data', (raw) => {
      const { method, params, id } = JSON.parse(raw)
      const reply = (result) => child.stdout.write(JSON.stringify({ id, result, jsonrpc: '2.0' }) + '\n')
      methods.push(method)
      if (method === 'initialize')
        reply({ protocolVersion: 1, agentCapabilities: { sessionCapabilities: { close: {} } } })
      else if (method === 'session/new') {
        assert.equal(params.cwd, root)
        reply({ sessionId: 'session-test', configOptions: options(a) })
      } else if (method === 'session/set_config_option') {
        assert.equal(params.configId, 'model')
        assert.equal(params.value, b)
        reply({ configOptions: options(b) })
      } else reply({})
    })
    return child
  }
  const result = await extraCatalog('dsh', { cli, spawnHost })
  assert.deepEqual(methods, ['initialize', 'session/new', 'session/set_config_option', 'session/close'])
  assert.equal(existsSync(root), false)
  assert.equal(result.defaultId, a)
  assert.deepEqual(
    result.models.map((m) => m.id),
    [a, b],
  )
  assert.deepEqual(
    result.models.map((m) => m.efforts),
    [['off', 'high', 'max'], ['low']],
  )
  assert.equal(result.models[1].defaultEffort, undefined)
  assert.notEqual(result.models[0].label, result.models[1].label)
  assert.deepEqual(result.quotas, [])
  assert.doesNotMatch(JSON.stringify(result), /hidden|invalid/)
})
