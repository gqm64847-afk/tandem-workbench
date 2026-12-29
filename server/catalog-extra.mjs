import { execFile, spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { childEnv } from './cli.mjs'
import { dshOption, dshRoute, extraCommand } from './extra.mjs'
import { museMetadata } from './muse.mjs'

const run = promisify(execFile)
const levels = ['none', 'low', 'medium', 'high', 'xhigh', 'max']
const sources = { agy: 'Antigravity CLI', dsh: 'DeepSeek Harness · ACP', muse: 'Muse Code · MSP' }
const unavailable = (agent, note) => ({ source: sources[agent], models: [], quotas: [], note })
const title = (value) =>
  typeof value === 'string'
    ? value
        .replace(/[\x00-\x1f\x7f]/g, ' ')
        .trim()
        .slice(0, 128)
    : ''
const json = (text) => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

// "agy models" publishes a slug per effort. Only combine variants that agree
// on both their display suffix and their machine-readable suffix.
function agyModels(output, current) {
  const groups = new Map()
  for (const line of output.split(/\r?\n/)) {
    const match = line.match(/^\s*([a-z0-9][\w./:-]{0,125})(?:\t+| {2,})(\S.*)$/i)
    if (!match) continue
    const [, id, display] = match
    const label = title(display)
    const effort = levels.find(
      (level) => id.endsWith('-' + level) && label.toLowerCase().endsWith(' (' + level + ')'),
    )
    const group = effort ? id.slice(0, -effort.length - 1) : id
    const key = effort ? 'variant:' + group : 'fixed:' + group
    let entry = groups.get(key)
    if (!entry) {
      entry = { id, label: effort ? label.slice(0, -effort.length - 3) : label }
      groups.set(key, entry)
    }
    if (effort) {
      entry.efforts ??= []
      if (!entry.efforts.includes(effort)) entry.efforts.push(effort)
      if (!entry.defaultEffort || id === current) {
        entry.id = id
        entry.defaultEffort = effort
      }
    }
  }
  const models = [...groups.values()]
  for (const model of models) model.efforts?.sort((a, b) => levels.indexOf(a) - levels.indexOf(b))
  return models
}

function agyQuotas(usage) {
  const groups = usage?.command?.data?.groups
  const quotas = []
  if (usage?.status !== 'SUCCESS' || !Array.isArray(groups)) return quotas
  for (const item of groups) {
    if (!Array.isArray(item?.buckets)) continue
    const group = title(item.name)
    const names =
      typeof item.description === 'string' && item.description.match(/^Models within this group:\s*(.+)$/i)
    const models = names ? names[1].split(',').map(title).filter(Boolean) : []
    for (const bucket of item.buckets) {
      const value = bucket?.remaining_fraction
      if (!Number.isFinite(value) || value < 0 || value > 1) continue
      const hours = /^(\d+)h$/.exec(bucket.window)
      const period = hours
        ? hours[1] + ' 小时'
        : bucket.window === 'weekly'
          ? '每周'
          : title(bucket.name) || title(bucket.window)
      const resetAt = Date.parse(bucket.reset_time)
      quotas.push({
        group,
        models,
        label: [group, period].filter(Boolean).join(' · ') || 'Antigravity',
        remaining: Math.round(value * 10000) / 100,
        ...(Number.isFinite(resetAt) && resetAt > 0 ? { resetAt } : {}),
      })
    }
  }
  return quotas
}

async function antigravity(cli, config) {
  const invoke = async (args) => {
    const result = await (config.run ?? run)(cli.file, args, {
      cwd: config.home ?? homedir(),
      shell: false,
      windowsHide: true,
      env: childEnv(),
      timeout: 12000,
      maxBuffer: 1024 * 1024,
    })
    return result.stdout
  }
  // The built-in /model report is metadata only. Force slash command processing
  // for this invocation so a user's "disableSlashCommands" cannot turn it into a prompt.
  const [list, status, usage] = await Promise.all([
    invoke(['models']).catch(() => ''),
    invoke(['-p', '/model', '--settings', '{"disableSlashCommands":false}', '--output-format', 'json']).catch(
      () => '',
    ),
    invoke(['usage', '--json']).catch(() => ''),
  ])
  const report = json(status)?.command
  const current = report?.name === 'model' && report.data?.id
  const models = agyModels(list, current)
  const quotas = agyQuotas(json(usage))
  return {
    source: sources.agy,
    models,
    quotas,
    ...(models.some((m) => m.id === current) ? { defaultId: current } : {}),
    ...(!models.length
      ? { note: '未能读取模型列表，请检查 Antigravity 的登录状态。' }
      : !quotas.length
        ? { note: '当前账号未提供可用的模型额度。' }
        : {}),
  }
}

// DSH exposes providers and effective reasoning options only on an ACP session.
// The temporary patch changes storage for this process alone. There is no user
// prompt, no persisted chat in the user's profile and no config or key-file read.
async function dshCatalog(cli, config) {
  const folder = await mkdtemp(join(tmpdir(), 'tandem-dsh-catalog-'))
  let child, finished, timer
  try {
    const overlay = join(folder, 'catalog.yml')
    await writeFile(
      overlay,
      JSON.stringify([
        { id: 'session-persistence-jsonl', config: { root: join(folder, 'sessions') } },
        { id: 'session-query-sqlite', config: { path: ':memory:', openAt: 'never' } },
      ]),
      { mode: 0o600 },
    )
    child = (config.spawnHost ?? spawn)(cli.file, [...cli.prefix, 'acp', '--patch', overlay], {
      cwd: folder,
      shell: false,
      windowsHide: true,
      env: config.env ?? childEnv(),
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    const frames = lines[Symbol.asyncIterator]()
    const stop = () => {
      lines.close()
      child.kill()
    }
    finished = new Promise((resolve) => child.once('close', resolve))
    child.once('error', stop)
    child.stdin.on('error', stop)
    child.stdout.on('error', stop)
    // On a cold Windows launch loading the ACP profile can take over 24 s.
    // Bound the entire probe while leaving time for teardown before the UI timeout.
    const expires = Date.now() + 37000
    timer = setTimeout(stop, 37000).unref()
    let id = 0
    async function request(method, params) {
      child.stdin.write(JSON.stringify({ id: ++id, jsonrpc: '2.0', method, params }) + '\n')
      while (true) {
        const { value, done } = await frames.next()
        if (done) throw new Error('ACP 已退出')
        const row = json(value)
        if (row?.method && row.id != null) throw new Error('ACP 请求需要人工确认')
        if (row?.id === id) return row.error ? null : row.result
      }
    }
    const init = await request('initialize', { protocolVersion: 1, clientCapabilities: {} })
    if (init?.protocolVersion !== 1) throw new Error('ACP 版本不兼容')
    const state = await request('session/new', { cwd: folder, mcpServers: [] })
    if (!state?.sessionId) throw new Error('无法读取 ACP 模型')
    const selected = dshOption(state.configOptions, 'model')
    const models = []
    const seen = new Set()
    let deadline = Math.min(Date.now() + 5000, expires - 1500)
    for (const option of selected.choices) {
      const id = option.value
      const route = dshRoute(id)
      if (!route || seen.has(id)) continue
      seen.add(id)
      const [provider, model] = route
      const entry = { id, label: title(option.name) || model, description: provider }
      let options
      if (id === selected.current) options = state.configOptions
      else if (Date.now() < deadline) {
        try {
          const result = await request('session/set_config_option', {
            sessionId: state.sessionId,
            configId: 'model',
            value: id,
          })
          options = result?.configOptions
          if (dshOption(options, 'model').current !== id) continue
        } catch {
          // session/new already supplied the models. A late loss of ACP only
          // prevents further per-model effort discovery.
          deadline = 0
        }
      }
      const reasoning = dshOption(options, 'reasoning_effort')
      const efforts = reasoning.choices
        .map((opt) => opt.value)
        .filter((v) => /^[a-z][a-z0-9_-]{0,39}$/i.test(v))
      if (efforts.length) entry.efforts = [...new Set(efforts)]
      if (efforts.includes(reasoning.current)) entry.defaultEffort = reasoning.current
      models.push(entry)
    }
    if (deadline && init.agentCapabilities?.sessionCapabilities?.close && !child.stdin.destroyed)
      await request('session/close', { sessionId: state.sessionId }).catch(() => {})
    const labels = new Set(models.map((m) => m.label))
    if (labels.size !== models.length) for (const m of models) m.label += ' · ' + m.description
    return {
      source: sources.dsh,
      models,
      quotas: [],
      ...(models.some((m) => m.id === selected.current) ? { defaultId: selected.current } : {}),
      note: models.length ? 'DeepSeek Harness 未提供账号剩余额度。' : '当前 ACP 配置未提供模型。',
    }
  } finally {
    clearTimeout(timer)
    if (child && finished) {
      child.stdin.end()
      const kill = setTimeout(() => child.kill(), 2000).unref()
      await finished
      clearTimeout(kill)
    }
    await rm(folder, { recursive: true, force: true, maxRetries: 3 })
  }
}

async function museCatalog(config) {
  const info = await museMetadata(config)
  if (!info) return unavailable('muse', '未安装 Muse Code CLI。')
  const { models, defaultId, provider, usage } = info
  const quotas = []
  for (const key of ['window', 'weekly']) {
    const bucket = usage?.[key]
    if (
      !Number.isFinite(bucket?.usedPercent) ||
      bucket.usedPercent < 0 ||
      !Number.isFinite(bucket.resetsAtMs) ||
      bucket.resetsAtMs <= Date.now()
    )
      continue
    const mins = bucket.windowDurationMins
    const label =
      key === 'weekly'
        ? '每周'
        : !(mins > 0)
          ? '当前时段'
          : mins % 60 === 0
            ? mins / 60 + ' 小时'
            : mins + ' 分钟'
    quotas.push({ label, remaining: Math.max(0, 100 - bucket.usedPercent), resetAt: bucket.resetsAtMs })
  }
  return {
    source: [sources.muse, provider].filter(Boolean).join(' · '),
    models,
    defaultId,
    quotas,
    note: quotas.length ? '来自 Muse Code 最近一次报告的订阅用量。' : 'Muse Code 尚未报告订阅用量。',
  }
}

export async function extraCatalog(agent, config = {}) {
  if (!Object.hasOwn(sources, agent)) throw new Error('未知 Agent。')
  try {
    if (agent === 'muse') return await museCatalog(config)
    const cli = config.cli ?? extraCommand(agent)
    if (!cli) return unavailable(agent, '未安装对应的 CLI。')
    return await (agent === 'agy' ? antigravity(cli, config) : dshCatalog(cli, config))
  } catch {
    return unavailable(agent, '无法读取模型和额度，请检查 CLI 版本、登录状态及本机配置。')
  }
}
