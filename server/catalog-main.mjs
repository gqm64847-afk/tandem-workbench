import { spawn } from 'node:child_process'
import { lstat, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { childEnv, resolveCli, stopTree } from './cli.mjs'

const modelId = /^[\w][\w.:/\[\]-]{0,127}$/
const levels = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'])
const list = (value) => (Array.isArray(value) ? value : [])
const validId = (value) => typeof value === 'string' && modelId.test(value) && !value.includes('..')
const selectable = (row) =>
  row &&
  !row.hidden &&
  row.available !== false &&
  row.isAvailable !== false &&
  (row.visibility == null || row.visibility === 'list')
const display = (text, fallback) =>
  (typeof text === 'string' && /^[\p{L}\p{N} ._+:/()[\]-]{1,96}$/u.test(text) && text.trim()) || fallback

function addModel(models, id, label, supported, defaultEffort, description) {
  if (!validId(id) || models.some((m) => m.id === id)) return
  const model = { id, label: display(label, id) }
  if (description) model.description = description
  const efforts = [...new Set(supported.filter((e) => levels.has(e)))]
  if (efforts.length) model.efforts = efforts
  if (efforts.includes(defaultEffort)) model.defaultEffort = defaultEffort
  models.push(model)
}

// Metadata-only subprocess. End stdin after the matching response, even if
// the CLI is still writing unrelated notifications. Never expose raw errors.
export function probe(cli, args, first, receive, { cwd = homedir(), timeout = 5500 } = {}) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(cli.file, [...cli.prefix, ...args], {
        cwd,
        env: childEnv(),
        shell: false,
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'ignore'],
      })
    } catch {
      return resolve()
    }
    const lines = createInterface({ input: child.stdout })
    let finished = false
    let cleanup
    const timer = setTimeout(finish, timeout)
    function finish() {
      if (finished) return
      finished = true
      clearTimeout(timer)
      lines.close()
      child.stdin.end()
      cleanup = setTimeout(() => stopTree(child), 1200)
      cleanup.unref()
      resolve()
    }
    function send(packet) {
      if (finished || !child.stdin.writable) return
      child.stdin.write(JSON.stringify(packet) + '\n')
    }
    child.once('error', finish)
    child.stdin.on('error', finish)
    child.stdout.on('error', finish)
    lines.on('error', finish)
    child.once('close', () => {
      finish()
      clearTimeout(cleanup)
    })
    lines.on('line', (line) => {
      if (finished) return
      try {
        if (receive(JSON.parse(line), send)) finish()
      } catch {
        // Ignore non-protocol output from local CLI wrappers.
      }
    })
    send(first)
  })
}

function windowName(minutes, slot) {
  if (!Number.isSafeInteger(minutes) || minutes <= 0) return slot === 'primary' ? '主要额度' : '次要额度'
  if (minutes === 10080) return '每周'
  if (minutes % 1440 === 0) return minutes / 1440 + ' 天'
  if (minutes % 60 === 0) return minutes / 60 + ' 小时'
  return minutes + ' 分钟'
}

// https://learn.chatgpt.com/docs/app-server#6-rate-limits-chatgpt
// rateLimits duplicates the main bucket in newer multi-bucket responses.
function codexQuotas(result) {
  const quotas = []
  const buckets = Object.entries(result?.rateLimitsByLimitId ?? {})
  if (!buckets.length && result?.rateLimits) buckets.push(['codex', result.rateLimits])
  for (const [id, bucket] of buckets) {
    const prefix = id === 'codex' ? '' : display(bucket?.limitName, display(id, '其他额度')) + ' · '
    for (const slot of ['primary', 'secondary']) {
      const window = bucket?.[slot]
      const used = window?.usedPercent
      if (!Number.isFinite(used) || used < 0 || used > 100) continue
      const quota = { label: prefix + windowName(window.windowDurationMins, slot), remaining: 100 - used }
      if (Number.isSafeInteger(window.resetsAt) && window.resetsAt > 0 && window.resetsAt < 1e11) {
        quota.resetAt = window.resetsAt * 1000
        if (quota.resetAt <= Date.now()) continue
      }
      quotas.push(quota)
    }
  }
  return quotas
}

async function codexCache(models) {
  const file = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'models_cache.json')
  try {
    const info = await lstat(file)
    if (!info.isFile() || info.size > 16 * 1024 * 1024) return
    const data = JSON.parse(await readFile(file, 'utf8'))
    for (const row of list(data?.models)) {
      if (row?.visibility !== 'list' || !selectable(row)) continue
      addModel(
        models,
        row.slug,
        row.display_name,
        list(row.supported_reasoning_levels).map((e) => e?.effort),
        row.default_reasoning_level,
      )
    }
  } catch {
    // The optional CLI cache may not exist, or may be mid-update.
  }
}

async function codexCatalog(cli) {
  const models = []
  let defaultId,
    quotas = [],
    source = 'Codex CLI'
  let initialized = false,
    gotLimits = false,
    gotModels = false,
    modelsDone = false,
    pageId = 2
  if (cli) {
    const init = {
      id: 0,
      method: 'initialize',
      params: {
        clientInfo: { name: 'tandem', title: 'Tandem', version: '0.8.3' },
      },
    }
    const page = (cursor) => ({
      id: pageId,
      method: 'model/list',
      params: { limit: 100, includeHidden: false, cursor },
    })
    await probe(cli, ['app-server', '--listen', 'stdio://'], init, (msg, send) => {
      if (msg?.id === 0 && !initialized) {
        if (!msg.result || msg.error) return true
        initialized = true
        send({ method: 'initialized', params: {} })
        send(page())
        send({ id: 1, method: 'account/rateLimits/read', params: {} })
      } else if (initialized && msg?.id === 1 && !gotLimits) {
        gotLimits = true
        quotas = codexQuotas(msg.result)
      } else if (initialized && msg?.id === pageId && !modelsDone) {
        for (const row of list(msg.result?.data)) {
          if (!selectable(row)) continue
          const id = row.model ?? row.id
          addModel(
            models,
            id,
            row.displayName,
            list(row.supportedReasoningEfforts).map((e) => e?.reasoningEffort),
            row.defaultReasoningEffort,
          )
          if (row.isDefault && validId(id)) defaultId = id
        }
        const cursor = msg.result?.nextCursor
        if (typeof cursor === 'string' && cursor && pageId < 10) {
          pageId++
          send(page(cursor))
        } else {
          modelsDone = true
          gotModels = Array.isArray(msg.result?.data) && !cursor
        }
      }
      return gotLimits && modelsDone
    })
  }
  // An authoritative empty list must not be replaced with stale cached access.
  if (!gotModels && !models.length) {
    await codexCache(models)
    if (models.length) source = 'Codex 本地模型缓存'
  }
  const notes = []
  if (!cli) notes.push('未找到 Codex CLI。')
  if (!models.length) notes.push('暂无可用模型列表。')
  if (models.length && !gotModels) notes.push('当前模型列表可能不完整。')
  if (!quotas.length) notes.push('未读取到 Codex 账户额度。')
  return {
    models,
    ...(defaultId && { defaultId }),
    source,
    quotas,
    ...(notes.length && { note: notes.join('') }),
  }
}

function claudeLabel(row) {
  const match =
    typeof row.resolvedModel === 'string' &&
    /^claude-(opus|sonnet|haiku|fable)-(\d+)-(\d+)$/.exec(row.resolvedModel)
  if (!match) return row.displayName
  const [, name, major, minor] = match
  return 'Claude ' + name[0].toUpperCase() + name.slice(1) + ' ' + major + '.' + minor
}

// Agent SDK initializationResult().models is available before a user turn.
// https://code.claude.com/docs/en/agent-sdk/typescript
async function claudeCatalog(cli) {
  if (!cli) return { models: [], source: 'Claude Code', quotas: [], note: '未找到 Claude Code CLI。' }
  const models = []
  let defaultId,
    received = false
  const args = [
    '--safe-mode',
    '--no-session-persistence',
    '--print',
    '--verbose',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
  ]
  const init = {
    type: 'control_request',
    request_id: 'models',
    request: { subtype: 'initialize', hooks: {}, sdkMcpServers: [] },
  }
  await probe(cli, args, init, (msg) => {
    if (msg?.type !== 'control_response' || msg.response?.request_id !== 'models') return false
    const rows = msg.response.response?.models
    if (msg.response.subtype !== 'success' || !Array.isArray(rows)) return true
    received = true
    const visible = rows.filter(selectable)
    const selected = visible.find((row) => row.value === 'default')
    for (const row of visible) {
      const id = row.value
      if (id === 'default' || !validId(id)) continue
      const alias = validId(row.resolvedModel) && row.resolvedModel !== id
      addModel(
        models,
        id,
        claudeLabel(row),
        row.supportsEffort === false ? [] : list(row.supportedEffortLevels),
        row.defaultEffort,
        alias ? '别名 ' + id + ' · ' + row.resolvedModel : undefined,
      )
      if (selected?.resolvedModel && selected.resolvedModel === row.resolvedModel) defaultId ??= id
    }
    if (!defaultId && validId(selected?.resolvedModel)) {
      defaultId = selected.resolvedModel
      addModel(
        models,
        defaultId,
        claudeLabel(selected),
        selected.supportsEffort === false ? [] : list(selected.supportedEffortLevels),
        selected.defaultEffort,
      )
    }
    return true
  })
  if (!received) {
    for (const name of ['Opus', 'Sonnet', 'Haiku']) addModel(models, name.toLowerCase(), 'Claude ' + name, [])
  }
  // /usage is interactive. Never turn it into a user prompt or infer limits
  // from token counts, the context window, or a subscription type.
  return {
    models,
    ...(defaultId && { defaultId }),
    quotas: [],
    source: received ? 'Claude Code CLI' : 'Claude Code 备用别名',
    note:
      (received ? '' : '未能读取模型列表，备用别名的可用性取决于账户。') +
      '在 Claude Code 中输入 /usage 查看额度。',
  }
}

export async function mainCatalog(agent) {
  if (agent === 'codex') return codexCatalog(resolveCli(agent))
  if (agent === 'claude') return claudeCatalog(resolveCli(agent))
  throw new Error('不支持该 Agent。')
}
