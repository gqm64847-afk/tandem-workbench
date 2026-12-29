// Synthetic local JSONL only. Run with node --expose-gc tests/archive_scale.mjs [sessions] [--previous].
import { randomUUID } from 'node:crypto'
import { strict as assert } from 'node:assert'
import { mkdir, mkdtemp, appendFile, writeFile, rm } from 'node:fs/promises'
import { basename, join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as pause } from 'node:timers/promises'
import { performance } from 'node:perf_hooks'

const prefix = process.argv.includes('--previous') ? '../release/Tandem-0.8.1/' : '../'
const { createRecords } = await import(prefix + 'server/records.mjs')
const { createWorkbench } = await import(prefix + 'server/workbench.mjs')
const count = Number(process.argv[2] || 1400)
assert(Number.isInteger(count) && count >= 2 && count <= 5000)
const base = resolve(fileURLToPath(new URL('../.tmp/', import.meta.url)))
await mkdir(base, { recursive: true })
const root = await mkdtemp(join(base, 'history-scale-'))
const codexHome = join(root, 'codex'),
  claudeHome = join(root, 'claude')
const dirs = [join(codexHome, 'sessions', '2026', '12', '28'), join(claudeHome, 'projects', 'example')]
const sent = '2026-12-28T11:00:00.000Z'
const turn = (id, cwd, role, text, agent) =>
  agent === 0
    ? {
        type: 'response_item',
        timestamp: sent,
        payload: {
          type: 'message',
          role,
          content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }],
        },
      }
    : {
        type: role,
        sessionId: id,
        cwd,
        timestamp: sent,
        isSidechain: false,
        message: { role, content: text },
      }
const marker = '样本独有线索'
const paths = []
let w,
  reads = 0
const timed = async (f) => {
  const begin = performance.now()
  await f()
  return Math.round(performance.now() - begin)
}
try {
  await Promise.all(dirs.map((d) => mkdir(d, { recursive: true })))
  for (let start = 0; start < count; start += 8) {
    await Promise.all(
      Array.from({ length: Math.min(8, count - start) }, async (_, k) => {
        const i = start + k,
          agent = i % 2,
          id = randomUUID()
        const cwd = join(root, 'project-' + (i % 12))
        const file = join(dirs[agent], (agent ? '' : 'rollout-') + id + '.jsonl')
        paths[i] = { file, id, cwd }
        const rows = agent ? [] : [{ type: 'session_meta', payload: { id, cwd, source: 'vscode' } }]
        for (let n = 0; n < 20; n++)
          rows.push(
            turn(
              id,
              cwd,
              n % 2 ? 'assistant' : 'user',
              '公开测试消息 ' +
                i +
                ' 行 ' +
                n +
                ' 本地全文检索'.repeat(18) +
                (n === 13 && i % 101 === 0 ? marker : ''),
              agent,
            ),
          )
        await writeFile(file, rows.map((x) => JSON.stringify(x)).join('\n') + '\n')
      }),
    )
  }
  const source = createRecords({ codexHome, claudeHome })
  w = createWorkbench({
    root,
    records: {
      scan: () => source.scan(),
      messages: (row) => {
        reads++
        return source.messages(row)
      },
    },
    launch() {
      throw Error('Unexpected CLI invocation')
    },
  })
  let ids
  const snapshot = async () => {
    const index = await w.snapshot()
    ids = index.projects
      .flatMap((p) => p.chats)
      .filter((c) => c.sessionId)
      .map((c) => c.id)
    assert.equal(ids.length, count)
  }
  const cold = await timed(snapshot)
  const warm = []
  for (let i = 0; i < 7; i++) warm.push(await timed(snapshot))
  const query = async (needle, expect) => {
    let hits = 0
    const before = reads
    const ms = await timed(async () => {
      for (let i = 0; i < ids.length; i += 24) {
        const result = await w.search({ ids: ids.slice(i, i + 24), query: needle })
        assert.equal(result.skipped, 0)
        hits += result.hits.length
      }
    })
    assert.equal(hits, expect)
    return { ms, reads: reads - before, hits }
  }
  console.log(
    JSON.stringify({ prefix, count, cold, unchanged: warm, median: warm.slice().sort((a, b) => a - b)[3] }),
  )
  const first = await query(marker, Math.ceil(count / 101))
  const second = await query('独有线索', first.hits)
  const third = await query('无结果随机关键词', 0)
  const { file, id, cwd } = paths[0]
  await appendFile(file, JSON.stringify(turn(id, cwd, 'user', '只有一次新的追加', 0)) + '\n')
  await snapshot()
  const append = await query('只有一次新的追加', 1)
  global.gc?.()
  console.log(
    JSON.stringify({
      first,
      second,
      third,
      append,
      heapMB: Math.round(process.memoryUsage().heapUsed / 1048576),
    }),
  )
  const duration = Number(process.argv.find((arg) => arg.startsWith('--minutes='))?.split('=')[1] || 0)
  if (duration > 0) {
    const start = performance.now()
    const stop = start + duration * 60000
    const series = []
    let changes = 0
    for (let n = 1; performance.now() < stop; n++) {
      const tick = performance.now()
      if (n % 6 === 0) {
        const j = ((n / 6) * 1777) % count
        const { file, id, cwd } = paths[j]
        await appendFile(file, JSON.stringify(turn(id, cwd, 'user', '追加行 #' + n + '#', j % 2)) + '\n')
      }
      const scanMs = await timed(snapshot)
      const search = await query(n % 6 === 0 ? '追加行 #' + n + '#' : marker, n % 6 === 0 ? 1 : first.hits)
      assert.equal(search.reads, n % 6 === 0 ? 1 : 0)
      changes += search.reads
      series.push([scanMs, search.ms])
      if (n % 30 === 0) {
        global.gc?.()
        console.log(
          JSON.stringify({
            round: n,
            seconds: Math.round((performance.now() - start) / 1000),
            changes,
            heapMB: Math.round(process.memoryUsage().heapUsed / 1048576),
            scanMs,
            searchMs: search.ms,
          }),
        )
      }
      const wait = Math.min(tick + 10000, stop) - performance.now()
      if (wait > 0) await pause(wait)
    }
    const p95 = series[0].map(
      (_, i) => series.map((r) => r[i]).sort((a, b) => a - b)[Math.floor(series.length * 0.95)],
    )
    console.log(
      'PASS',
      JSON.stringify({
        rounds: series.length,
        changes,
        p95,
        seconds: Math.round((performance.now() - start) / 1000),
      }),
    )
  }
} finally {
  await w?.shutdown()
  assert(dirname(root) === base && basename(root).startsWith('history-scale-'))
  await rm(root, { recursive: true, force: true, maxRetries: 4 })
}
