import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { createWorkbench } from '../server/workbench.mjs'
import { relayText } from '../server/relay-text.mjs'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { authStatus, startLogin } from '../server/auth.mjs'
import { available, launch, resolveCli } from '../server/cli.mjs'

const ids = {
  codex: '77777777-3333-5555-9999-222222222222',
  claude: '11111111-1111-4444-aaaa-333333333333',
}

// Only these synthetic processes can receive the test prompts. They validate
// stdin, explicit routing and environment isolation before writing any output.
function standIn(agent) {
  return (
    '#!' +
    process.execPath +
    '\n' +
    `
    const agent = '${agent}'
    const codex = agent === 'codex'
    const args = process.argv.slice(2)
    const id = '${ids[agent]}'
    const log = event => process.stdout.write(JSON.stringify(event) + '\\r\\n')
    if (args.includes('status')) {
      if (codex) {
        if(process.env.TANDEM_TEST_PROVIDER) {
          console.error('Not logged in')
          process.exitCode=1
        } else console.error('Logged in with synthetic credentials')
      } else {
        log({loggedIn:false, user:'test account'})
        process.exitCode = 1
      }
    } else if (codex && args[0] === 'app-server' && process.env.TANDEM_TEST_PROVIDER) {
      let data=''
      process.stdin.setEncoding('utf8')
      process.stdin.on('data',chunk=>{
        const lines=(data+chunk).split('\\n')
        data=lines.pop()
        for(const line of lines) {
          const row=JSON.parse(line)
          if(row.method==='initialize') log({id:0,result:{}})
          else if(row.method==='account/read' && row.params.refreshToken===false) {
            const option=process.env.TANDEM_TEST_PROVIDER
            if(option==='error') log({id:1,error:{message:'private'}})
            else if(option==='invalid') log({id:1,result:{requiresOpenaiAuth:'false'}})
            else log({id:1,result:{requiresOpenaiAuth:option!=='custom',userId:'private'}})
          }
        }
      })
    } else if (!codex && args.includes('fixture-api-retry')) {
      let data = ''
      let mode = ''
      process.stdin.setEncoding('utf8')
      process.stdin.on('data', chunk=>{
        const lines=(data+chunk).split('\\n')
        data=lines.pop()
        for(const line of lines) {
          const packet=JSON.parse(line)
          if(packet.type==='user'){
            if(mode) process.exit(5)
            mode = packet.message.content
            log({type:'system',subtype:'init',session_id:id})
            const row={type:'system',subtype:'api_retry',session_id:id,error_status:401,error:'authentication_failed',attempt:1}
            if(mode==='recover') {
              log({...row,session_id:'wrong-id'})
              log({...row,error_status:503,error:'PRIVATE-STATUS'})
              log({type:'result',subtype:'success',session_id:id,result:'recovered'})
            } else log(row)
          } else if(packet.type==='control_request' && packet.request?.subtype==='interrupt'){
            if(mode!=='unauthorized') process.exit(7)
            log({type:'result',is_error:true,subtype:'error_during_execution',errors:['PRIVATE-DETAIL']})
          } else process.exit(6)
        }
      })
    } else if (args.includes('compat') || args.includes('after-binding')) {
      const flag = codex ? '--effort' : '--permission-prompt-tool'
      if (args.includes(flag)) {
        if (args.includes('after-binding')) log(codex ? {type:'thread.started',thread_id:id} : {type:'system',subtype:'init',session_id:id})
        console.error("error: unknown option '" + flag + "'")
        process.exitCode = 2
      } else {
        const fallback = codex ? '--config' : '--permission-prompts'
        if (args[args.indexOf(fallback)+1] !== (codex ? 'model_reasoning_effort="high"' : 'host')) process.exit(4)
        process.stdin.setEncoding('utf8')
        let input = ''
        process.stdin.on('data',chunk=>{
          input += chunk
          if (codex || !input.includes('\\n')) return
          const request = JSON.parse(input.substring(0,input.indexOf('\\n')))
          if(request.message.content !== 'once')process.exit(5)
          log({type:'system',subtype:'init',session_id:id})
          log({type:'result', subtype:'success', session_id:id, result:'ok'})
        })
        process.stdin.on('end',()=>{
          if(!codex)return
          if(input!=='once') process.exit(5)
          log({type:'thread.started',thread_id:id})
          log({type:'item.completed',item:{type:'agent_message',text:'ok'}})
          log({type:'turn.completed'})
        })
      }
    } else {
      let prompt = ''
      process.stdin.setEncoding('utf8')
      process.stdin.on('data', chunk => { prompt += chunk })
      process.stdin.on('end', () => {
        const expected = codex
          ? ['exec', '--sandbox', 'workspace-write', '--skip-git-repo-check', '--json']
          : ['--print', '--output-format', 'stream-json', '--verbose']
        if (prompt.startsWith('continue')) {
          expected.push('--model', 'model-1', codex ? 'resume' : '--resume', id)
        }
        if (prompt === 'with effort') expected.push('--model','model-1','--effort','high',codex?'resume':'--resume',id)
        if (prompt.startsWith('【')) expected.push('--model','model-1','--effort','high',codex?'resume':'--resume',id)
        if (prompt === 'mismatch') expected.push(codex ? 'resume' : '--resume', id)
        if (codex) expected.push('-')
        const withImages = args.includes('--image') || args.includes('--input-format')
        if (withImages) prompt = JSON.stringify({args, prompt})
        else if (JSON.stringify(args) !== JSON.stringify(expected)) process.exit(2)
        if (process.env.CODEX_THREAD_ID || process.env.CLAUDE_CODE_SESSION_ID || process.env.CLAUDECODE) process.exit(3)
        const actual = prompt === 'mismatch' ? '55555555-1111-4444-bbbb-666666666666' : id
        if (prompt === 'lost') {
          if (codex) console.error('Error: thread/resume: thread/resume failed: no rollout found for thread id: PRIVATE')
          else log({type:'result',subtype:'error_during_execution',is_error:true,errors:['No conversation found with session ID: PRIVATE']})
          process.exitCode = 1
          return
        }
        if (prompt === 'failure') {
          process.stderr.write('Unauthorized. Secret: PRIVATE-CREDENTIAL')
          log({type:'error', message:'PRIVATE-PROMPT'})
          process.exitCode = 1
          return
        }
        process.stdout.write('not JSON\\n')
        log(codex ? {type:'thread.started',thread_id:actual}
                  : {type:'system',subtype:'init',session_id:actual})
        if (prompt === 'pause') {
          setTimeout(() => process.exit(2), 15000)
          return
        }
        if (codex) {
          log({type:'item.completed',item:{type:'reasoning',text:'private'}})
          log({type:'item.completed',item:{type:'command_execution',text:'private'}})
          log({type:'item.completed',item:{type:'agent_message',phase:'commentary',text:'interim'}})
          log({type:'item.completed',item:{type:'agent_message',phase:'commentary',visibility:'private',text:'private'}})
          log({type:'item.completed',item:{type:'agent_message',phase:'commentary',text:'password: private'}})
          if (prompt !== 'empty') log({type:'item.completed',item:{type:'agent_message',text:'answer-'+prompt}})
          log({type:'turn.completed'})
        } else {
          log({type:'assistant', message:{content:[{type:'thinking',thinking:'private'},{type:'tool_use',name:'Read',input:{file_path:'private'}}]}})
          log({type:'result', subtype:'success', session_id:actual, result:'answer-'+prompt})
        }
      })
    }
  `
  )
}

test('CLI routing with temporary stand-ins', async (t) => {
  const project = realpathSync(process.cwd())
  const root = mkdtempSync(join(project, '.cli-test-'))
  const oldEnv = { ...process.env }
  t.after(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in oldEnv)) delete process.env[key]
    }
    Object.assign(process.env, oldEnv)
    assert.equal(dirname(realpathSync(root)), project)
    rmSync(root, { recursive: true })
  })
  process.env.PATH = root
  process.env.CODEX_THREAD_ID = 'parent-thread'
  process.env.CLAUDE_CODE_SESSION_ID = 'parent-thread'
  process.env.CLAUDECODE = '1'
  for (const agent of ['codex', 'claude']) {
    const script =
      process.platform === 'win32'
        ? join(
            root,
            'node_modules',
            agent === 'codex' ? '@openai/codex/bin/codex.js' : '@anthropic-ai/claude-code/cli.js',
          )
        : join(root, agent)
    mkdirSync(dirname(script), { recursive: true })
    writeFileSync(script, standIn(agent), { mode: 0o755 })
    const cli = resolveCli(agent)
    assert.equal(cli?.prefix[0] ?? cli?.file, script)
  }
  const send = (agent, text, sessionId = null, extras = {}) =>
    launch({ agent, text, sessionId, cwd: root, ...extras })

  await t.test('status checks expose no account information', async () => {
    assert.deepEqual(available(), { codex: true, claude: true })
    assert.deepEqual(await authStatus(), { codex: 'ready', claude: 'login' })
    await assert.rejects(startLogin('other'), /CLI/)
  })
  await t.test('Codex 自定义服务商按 CLI 明确声明决定是否需要登录，默认保留登录提示', async () => {
    try {
      for (const mode of ['custom', 'default', 'error', 'invalid']) {
        process.env.TANDEM_TEST_PROVIDER = mode
        assert.deepEqual(await authStatus(), {
          codex: mode === 'custom' ? 'configured' : 'login',
          claude: 'login',
        })
      }
    } finally {
      delete process.env.TANDEM_TEST_PROVIDER
    }
  })

  await t.test(
    'two-way relay uses actual CLI routing with isolated stand-ins and non-ASCII multiline payloads',
    async () => {
      const records = Object.entries(ids).map(([agent, sessionId]) => ({
        agent,
        sessionId,
        cwd: root,
        revision: '1',
        updated: 1,
      }))
      for (const from of ['codex', 'claude']) {
        const to = from === 'codex' ? 'claude' : 'codex'
        const bench = createWorkbench({
          root,
          launch,
          records: { scan: async () => ({ records, skipped: 0 }), messages: async () => [] },
          loadCatalog: async () => ({ models: [{ id: 'model-1', label: 'Model', efforts: ['high'] }] }),
        })
        try {
          const [project] = (await bench.snapshot()).projects
          const target = (agent) => ({
            agent,
            chatId: project.active[agent],
            model: 'model-1',
            effort: 'high',
          })
          const note = '请核对这个函数。'
          const quote = '多行：“引号” & @test\nfunction testFn() {\n  return true\n}'
          await bench.relay({
            id: randomUUID(),
            from: target(from),
            to: target(to),
            projectId: project.id,
            note,
            quote,
            returnOnce: true,
          })
          let row
          for (let i = 0; i < 250; i++) {
            row = (await bench.snapshot()).relays[0]
            if (!['sending', 'returning'].includes(row.state)) break
            await wait(20)
          }
          assert.equal(row.state, 'completed')
          assert.equal(row.returned, true)
          const firstText = relayText({ agent: from, note, quote })
          const secondText = relayText({ agent: to, quote: 'answer-' + firstText, returning: true })
          for (const [agent, text] of [
            [from, secondText],
            [to, firstText],
          ]) {
            const body = await bench.history(project.active[agent])
            assert.deepEqual(
              body.map((m) => m.text),
              [text, 'answer-' + text],
            )
            assert.ok(body.every((m) => m.relay.id === row.id))
            assert.ok(!body.some((m) => /private|interim/i.test(m.text)))
          }
        } finally {
          bench.shutdown()
        }
      }
    },
  )

  await t.test('two concurrent new sessions and two explicit resumes keep separate IDs', async () => {
    await Promise.all(
      Object.entries(ids).map(async ([agent, id]) => {
        for (const resume of [false, true]) {
          const responses = []
          const sessions = []
          const text = (resume ? 'continue' : 'fresh') + ' 中文 & "hello" \nsecond line!'
          await send(agent, text, resume ? id : null, {
            model: resume ? 'model-1' : undefined,
            onText: (value) => responses.push(value),
            onSession: (value) => sessions.push(value),
          }).done
          assert.deepEqual(sessions, [id])
          assert.deepEqual(responses, ['answer-' + text])
        }
      }),
    )
  })

  await t.test(
    'model and effort are forwarded on resume; live events omit tool payloads and hidden reasoning',
    async () => {
      for (const [agent, id] of Object.entries(ids)) {
        const progress = []
        await send(agent, 'with effort', id, {
          model: 'model-1',
          effort: 'high',
          onActivity: (item) => progress.push(item),
        }).done
        assert.ok(progress.some((e) => e.kind === 'tool'))
        assert.doesNotMatch(JSON.stringify(progress), /private|thinking|reasoning/)
        await assert.rejects(send(agent, 'bad', id, { effort: '--bad' }).done, /推理强度/)
      }
    },
  )

  await t.test('multiple images on new and resumed turns use the native transport of each CLI', async () => {
    const text = '图一和图二 & "标题"\n{"type":"user"}\n--resume'
    const images = [
      {
        name: 'private,name.png',
        type: 'image/png',
        data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        path: join(root, '图片 & 1.png'),
      },
      {
        name: 'second.gif',
        type: 'image/gif',
        data: 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==',
        path: join(root, '图片 & 2.gif'),
      },
    ]
    for (const [agent, id] of Object.entries(ids)) {
      for (const sessionId of [null, id]) {
        let wire
        await send(agent, text, sessionId, {
          model: 'model-1',
          effort: 'high',
          images,
          onText: (result) => {
            wire = JSON.parse(result.slice('answer-'.length))
          },
        }).done
        const options = ['--model', 'model-1', '--effort', 'high']
        if (agent === 'codex') {
          assert.deepEqual(wire.args, [
            'exec',
            '--sandbox',
            'workspace-write',
            '--skip-git-repo-check',
            '--json',
            ...options,
            ...(sessionId ? ['resume'] : []),
            '--image',
            images[0].path,
            '--image',
            images[1].path,
            '--',
            ...(sessionId ? [sessionId] : []),
            '-',
          ])
          assert.equal(wire.prompt, text)
        } else {
          assert.deepEqual(wire.args, [
            '--print',
            '--output-format',
            'stream-json',
            '--verbose',
            ...options,
            ...(sessionId ? ['--resume', sessionId] : []),
            '--input-format',
            'stream-json',
          ])
          assert.match(wire.prompt, /^[^\n]+\n$/)
          assert.deepEqual(JSON.parse(wire.prompt), {
            type: 'user',
            message: {
              role: 'user',
              content: [
                { type: 'text', text },
                ...images.map(({ type, data }) => ({
                  type: 'image',
                  source: { type: 'base64', media_type: type, data },
                })),
              ],
            },
            parent_tool_use_id: null,
          })
        }
      }
    }
  })

  await t.test('malformed attachments never degrade into an unintended text-only send', async () => {
    for (const path of ['--resume', join(root, 'split,other.jpg'), '', null]) {
      await assert.rejects(send('codex', 'never', null, { images: [{ path }] }).done, /图片/)
    }
    for (const images of [
      null,
      {},
      [null],
      [{ type: 'image/png' }],
      [{ type: 'image/svg+xml', data: 'abcd' }],
    ]) {
      await assert.rejects(send('claude', 'never', ids.claude, { images }).done, /图片/)
    }
  })

  await t.test('no silent fallback or unverified output on invalid or mismatched IDs', async () => {
    await assert.rejects(send('claude', 'x', '--continue').done, /会话标识/)
    await assert.rejects(send('codex', 'x', null, { model: '--invalid' }).done, /模型/)
    const seen = []
    await assert.rejects(
      send('codex', 'mismatch', ids.codex, {
        onText: (value) => seen.push(value),
        onSession: (value) => seen.push(value),
      }).done,
      /不同的会话/,
    )
    await assert.rejects(send('codex', 'empty').done, /完整/)
    assert.deepEqual(seen, [])
  })

  await t.test('兼容旧版本只处理明确参数拒绝，已绑定的请求绝不重发', async () => {
    for (const agent of ['codex', 'claude']) {
      const output = [],
        sessions = []
      const extra = {
        model: 'compat',
        effort: 'high',
        interactive: true,
        onPermission: async () => false,
        onText: (value) => output.push(value),
        onSession: (value) => sessions.push(value),
      }
      await send(agent, 'once', null, extra).done
      assert.deepEqual(output, ['ok'])
      assert.deepEqual(sessions, [ids[agent]])
      await assert.rejects(send(agent, 'once', null, { ...extra, model: 'after-binding' }).done, {
        code: 'AGENT_VERSION',
      })
      assert.deepEqual(output, ['ok'])
      assert.deepEqual(sessions, [ids[agent], ids[agent]])
    }
  })
  await t.test('错误信息来自退出日志或结构化错误数组时提示恢复会话', async () => {
    for (const agent of ['codex', 'claude']) {
      await assert.rejects(
        send(agent, 'lost').done,
        (error) => error.code === 'AGENT_NO_SESSION' && !error.message.includes('PRIVATE'),
      )
    }
  })
  await t.test('Claude 对凭据拒绝发出原生中断，对暂时性服务故障只显示本轮重试状态', async () => {
    const progress = [],
      answers = []
    const options = {
      model: 'fixture-api-retry',
      interactive: true,
      onPermission: async () => false,
      onActivity: (row) => progress.push(row.text),
      onText: (s) => answers.push(s),
    }
    await assert.rejects(
      send('claude', 'unauthorized', null, options).done,
      (e) => e.code === 'AGENT_AUTH' && e.stage === 'request' && !e.message.includes('PRIVATE'),
    )
    assert.deepEqual(answers, [])
    await send('claude', 'recover', null, options).done
    assert.deepEqual(answers, ['recovered'])
    assert.equal(progress.length, 1)
    assert.match(progress[0], /服务繁忙.*第 1 次重试/)
    assert.doesNotMatch(progress[0], /PRIVATE/)
  })
  await t.test('a failed CLI never exposes private diagnostics', async () => {
    await assert.rejects(
      send('claude', 'failure').done,
      (error) => /登录/.test(error.message) && !/PRIVATE/.test(error.message),
    )
  })

  await t.test('stopping one process leaves the other untouched', async () => {
    const pending = send('codex', 'pause', null, {
      onSession() {
        pending.stop()
        pending.stop()
      },
    })
    await Promise.all([assert.rejects(pending.done, { name: 'AbortError' }), send('claude', 'fresh').done])
  })
})
