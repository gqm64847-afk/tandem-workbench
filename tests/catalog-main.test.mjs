import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { mainCatalog } from '../server/catalog-main.mjs'
import { resolveCli } from '../server/cli.mjs'

// Stand-ins only answer metadata queries. Any user message, resume flag,
// inherited chat ID, or unexpected RPC prevents a successful response.
const fixture = `
  const args = process.argv.slice(2)
  const mode = process.env.TEST_CATALOG
  const codex = args[0] === 'app-server'
  const required = codex ? ['app-server','--listen','stdio://']
    : ['--safe-mode','--no-session-persistence','--print','--verbose','--input-format','stream-json','--output-format','stream-json']
  if (JSON.stringify(args) !== JSON.stringify(required) || process.env.CODEX_THREAD_ID
    || process.env.CLAUDE_CODE_SESSION_ID || process.env.CLAUDECODE) process.exit(2)
  const out = data => console.log(JSON.stringify(data))
  const marker = 'PRIVATE-CONTENT'
  console.error(marker)
  console.log('non-protocol line')
  if (mode === 'fail') process.exit(1)
  let initialized = false
  const lines = require('node:readline').createInterface({input:process.stdin})
  lines.on('line', line => {
    const req = JSON.parse(line)
    const id = req.id
    if (!codex) {
      if (req.type !== 'control_request' || req.request?.subtype !== 'initialize' || req.prompt) process.exit(3)
      out({type:'control_response',response:{request_id:'wrong-id',subtype:'success',response:{models:[]}}})
      const models = mode === 'empty' ? [] : [
        {value:'default',resolvedModel:'claude-opus-4-7'},
        {value:'opus',resolvedModel:'claude-opus-4-7',supportsEffort:true,
          supportedEffortLevels:['low','high','high','max',marker],description:marker},
        {value:'haiku',resolvedModel:'claude-haiku-4-5',supportsEffort:false,supportedEffortLevels:['high']},
        {value:'private',hidden:true},{value:'invalid flag --help'}]
      out({type:'control_response', response:{subtype:'success',request_id:req.request_id,
        response:{models,account:{email:marker},commands:[marker],session_state:{content:marker}}}})
      return
    }
    if (req.method === 'initialize') return out({id, result:{}})
    if (req.method === 'initialized') {initialized = true; return}
    if (!initialized) process.exit(4)
    if (req.method === 'model/list' && req.params.includeHidden === false) {
      if (mode === 'error') return out({id,error:{message:marker}})
      if (mode === 'empty') return out({id,result:{data:[]}})
      if (req.params.cursor === 'next') {
        return out({id,result:{data:[{model:'gpt-1'},{id:'gpt-2', displayName:'GPT 2'}]}})
      }
      out({id, result:{nextCursor:'next', data:[
        {model:'internal',hidden:true,isDefault:true},{model:'locked',isAvailable:false},
        {model:'--version'},{model:'gpt-1',displayName:'GPT 1',isDefault:true,details:marker,
          supportedReasoningEfforts:['low','high','ultra','persistent','low',marker].map(reasoningEffort=>({reasoningEffort})),
          defaultReasoningEffort:'high'}
      ]}})
      return
    }
    if (req.method !== 'account/rateLimits/read') process.exit(5)
    const primary = {usedPercent:25,windowDurationMins:300,resetsAt:4102444800}
    const bucket = {primary,secondary:{usedPercent:100,windowDurationMins:10080},credits:{balance:marker}}
    if (mode === 'empty') return out({id,result:{rateLimits:{
      primary:{usedPercent:'0'},secondary:{usedPercent:20,resetsAt:5}}}})
    if (mode === 'error') return out({id,result:{rateLimits:{primary}}})
    out({id,result:{accountId:marker,rateLimits:bucket,rateLimitsByLimitId:{
      codex:bucket,other:{limitName:'Review',primary:{usedPercent:0,windowDurationMins:15},secondary:{usedPercent:-1}}
    }}})
  })
`

test('model discovery uses isolated metadata protocols', async (t) => {
  const project = realpathSync(process.cwd())
  const home = mkdtempSync(join(project, '.catalog-main-'))
  const env = { ...process.env }
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key]
    Object.assign(process.env, env)
    assert.equal(dirname(realpathSync(home)), project)
    rmSync(home, { recursive: true })
  })
  process.env.PATH = home
  process.env.CODEX_HOME = home
  process.env.CODEX_THREAD_ID = process.env.CLAUDE_CODE_SESSION_ID = 'parent'
  process.env.CLAUDECODE = '1'
  for (const agent of ['codex', 'claude']) {
    const script =
      process.platform === 'win32'
        ? join(
            home,
            'node_modules',
            agent === 'codex' ? '@openai/codex/bin/codex.js' : '@anthropic-ai/claude-code/cli.js',
          )
        : join(home, agent)
    mkdirSync(dirname(script), { recursive: true })
    writeFileSync(script, '#!' + process.execPath + '\n' + fixture, { mode: 0o755 })
    const cli = resolveCli(agent)
    assert.equal(cli?.prefix[0] ?? cli?.file, script)
  }
  const cache = join(home, 'models_cache.json')
  writeFileSync(
    cache,
    JSON.stringify({
      identity: 'PRIVATE-CONTENT',
      models: [
        {
          slug: 'cached',
          visibility: 'list',
          display_name: 'Cached',
          supported_reasoning_levels: [{ effort: 'medium' }],
          default_reasoning_level: 'high',
          model_messages: 'PRIVATE-CONTENT',
        },
        { slug: 'hidden', visibility: 'hide' },
        { slug: 'locked', visibility: 'list', available: false },
      ],
    }),
  )

  await t.test(
    'Codex pages and Claude aliases are independent and contain only public metadata',
    async () => {
      process.env.TEST_CATALOG = 'full'
      const [codex, claude] = await Promise.all(['codex', 'claude'].map(mainCatalog))
      assert.equal(codex.defaultId, 'gpt-1')
      assert.deepEqual(codex.models, [
        {
          id: 'gpt-1',
          label: 'GPT 1',
          efforts: ['low', 'high', 'ultra', 'persistent'],
          defaultEffort: 'high',
        },
        { id: 'gpt-2', label: 'GPT 2' },
      ])
      assert.deepEqual(codex.quotas, [
        { label: '5 小时', remaining: 75, resetAt: 4102444800000 },
        { label: '每周', remaining: 0 },
        { label: 'Review · 15 分钟', remaining: 100 },
      ])
      assert.equal(claude.defaultId, 'opus')
      assert.deepEqual(
        claude.models.map((m) => m.id),
        ['opus', 'haiku'],
      )
      assert.equal(claude.models[0].label, 'Claude Opus 4.7')
      assert.deepEqual(claude.models[0].efforts, ['low', 'high', 'max'])
      assert.equal(claude.models[1].efforts, undefined)
      assert.deepEqual(claude.quotas, [])
      assert.doesNotMatch(JSON.stringify([codex, claude]), /PRIVATE-CONTENT/)
    },
  )

  await t.test('an authoritative empty list wins over a stale cache or aliases', async () => {
    process.env.TEST_CATALOG = 'empty'
    for (const agent of ['codex', 'claude']) {
      const result = await mainCatalog(agent)
      assert.deepEqual(result.models, [])
      assert.deepEqual(result.quotas, [])
    }
  })

  await t.test('Codex fallback keeps live rate limits separate from cached models', async () => {
    process.env.TEST_CATALOG = 'error'
    const data = await mainCatalog('codex')
    assert.match(data.source, /缓存/)
    assert.deepEqual(data.models, [{ id: 'cached', label: 'Cached', efforts: ['medium'] }])
    assert.deepEqual(data.quotas, [{ label: '5 小时', remaining: 75, resetAt: 4102444800000 }])
    assert.doesNotMatch(JSON.stringify(data), /PRIVATE-CONTENT/)
  })

  await t.test('broken CLIs and a corrupt cache never fabricate account usage', async () => {
    process.env.TEST_CATALOG = 'fail'
    writeFileSync(cache, '{')
    const [codex, claude] = await Promise.all(['codex', 'claude'].map(mainCatalog))
    assert.deepEqual(codex.models, [])
    assert.deepEqual(codex.quotas, [])
    assert.deepEqual(claude.quotas, [])
    assert.match(claude.source, /备用别名/)
    assert.equal(
      claude.models.some((row) => row.efforts),
      false,
    )
    assert.doesNotMatch(JSON.stringify([codex, claude]), /PRIVATE-CONTENT/)
    await assert.rejects(mainCatalog('invalid'), /Agent/)
  })
})
