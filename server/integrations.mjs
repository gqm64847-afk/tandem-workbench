import { nativeCommands } from './capabilities.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createVault } from './vault.mjs'
import { acpAgents, resolveAcp, runAcp } from './acp.mjs'
import { apiAgent, publicProfile, profileFrom, discoverModels } from './provider-profile.mjs'
import { talk, validateFiles } from './provider-api.mjs'
import { check } from './request.mjs'
import { agentError } from './agent-errors.mjs'

const acp = (id) => Object.hasOwn(acpAgents, id)
const stamp = (t) => new Date(t).toTimeString().slice(0, 5)
const reserved = [
  'codex',
  'claude',
  'claudecode',
  'agy',
  'antigravity',
  'dsh',
  'deepseek',
  'deepseekharness',
  'muse',
  'musecode',
  ...Object.keys(acpAgents),
]
const normalize = (v) => v.replaceAll(' ', '').toLowerCase()
const linkKey = (id) => 'continuation:' + createHash('sha256').update(id).digest('hex')

export async function createIntegrations({ directory, resolve = resolveAcp, run = runAcp } = {}) {
  const vault = createVault(
    directory ??
      join(process.env.LOCALAPPDATA || join(homedir(), '.local', 'share'), 'Tandem', 'providers-v1'),
  )
  let profiles = new Map(),
    sessions = new Map(),
    models = new Map()
  const working = new Map()
  let links = new Map()
  let closed = false
  let revision = randomUUID()
  let seen
  let readError = false
  function reload() {
    const version = vault.dataVersion()
    if (version === undefined || version === seen) return
    const nextProfiles = new Map(vault.list('profile:').map((p) => [p.id, p]))
    const nextSessions = new Map(vault.list('session:').map((s) => [s.sessionId, s]))
    const nextModels = new Map(vault.list('catalog:').map((m) => [m.id, m.data]))
    const nextLinks = new Map(vault.list('continuation:').map((link) => [link.child, link]))
    if (
      JSON.stringify([...profiles]) !== JSON.stringify([...nextProfiles]) ||
      JSON.stringify([...models]) !== JSON.stringify([...nextModels])
    )
      revision = randomUUID()
    profiles = nextProfiles
    sessions = nextSessions
    models = nextModels
    links = nextLinks
    seen = version
  }
  async function refresh() {
    if (readError) return
    try {
      if (vault.dataVersion() === undefined) {
        if (!(await vault.exists())) return
        await vault.ready()
      }
      reload()
    } catch {
      readError = true
      revision = randomUUID()
    }
  }
  await refresh()
  // Store only native IDs and the random excerpt marker. No user messages,
  // local paths or attachments are duplicated in this index.
  async function rememberContinuation(child, { parent, marker, agent, projectId }) {
    if (closed || readError || links.has(child)) return
    await vault.ready()
    if (closed) {
      vault.close()
      return
    }
    const id = linkKey(child)
    const link = { child, parent, marker, agent, projectId }
    vault.save(() => (vault.get(id) ? {} : { [id]: link }))
    links.set(child, vault.get(id))
  }
  const imported = (id) => profiles.has(id) || acp(id)
  const label = (id) => profiles.get(id)?.name ?? acpAgents[id]
  const installed = (id) => !!resolve(id)
  function list() {
    return {
      revision,
      profiles: [...profiles.values()].map(publicProfile),
      native: Object.keys(acpAgents).map((id) => ({ id, installed: installed(id) })),
      warning: readError ? '无法解密自定义服务商存档，已保护原文件。请使用创建它的 Windows 账户。' : '',
    }
  }
  function status() {
    return Object.fromEntries([
      ...Object.keys(acpAgents).map((id) => [id, installed(id) ? 'unknown' : 'missing']),
      ...[...profiles.values()].map((p) => [p.id, p.enabled ? 'ready' : 'missing']),
    ])
  }
  function current(input) {
    const old = input.id ? profiles.get(input.id) : undefined
    check(!input.id || old, '找不到服务商配置，请重新打开设置。', 404)
    return old
  }
  async function manage(action, input, hasDraft = false) {
    check(!readError, '无法解密原存档，未写入任何更改。', 503)
    if (action === 'probe') {
      const p = profileFrom(input, current(input), true)
      return discoverModels(p)
    }
    check(action === 'save' || action === 'retire', '未知的服务商操作。')
    await vault.ready()
    reload()
    const old = current(input)
    check(!old || !working.has(old.id), '服务商正在回复，请稍后再修改。', 409)
    if (action === 'retire') {
      check(old, '服务商不存在。', 404)
      const keep = hasDraft || [...sessions.values()].some((m) => m.agent === old.id)
      vault.save({ ['profile:' + old.id]: keep ? { ...old, key: '', enabled: false } : null })
      if (keep) profiles.set(old.id, { ...old, key: '', enabled: false })
      else profiles.delete(old.id)
      revision = randomUUID()
      return { ...list(), retained: keep }
    }
    const p = profileFrom(input, old)
    const others = [...profiles.values()].filter((v) => v.id !== p.id)
    check(
      !others.some((v) => normalize(v.name) === normalize(p.name) || v.alias === normalize(p.name)),
      '这个服务商名称已使用。',
    )
    check(
      !p.alias ||
        (!reserved.includes(p.alias) &&
          !others.some((v) => v.alias === p.alias || normalize(v.name) === p.alias)),
      '该 @ 快捷名已被其他 Agent 使用。',
    )
    check(
      ![...reserved, ...Object.values(acpAgents).map(normalize)].includes(normalize(p.name)),
      '请使用能与内置 Agent 区分的名称。',
    )
    vault.save({ ['profile:' + p.id]: p })
    profiles.set(p.id, p)
    revision = randomUUID()
    return { ...list(), saved: p.id }
  }
  function catalog(agent) {
    const p = profiles.get(agent)
    if (p)
      return {
        models: p.models.map((id) => ({
          id,
          label: id,
          ...(p.reasoning ? { efforts: ['low', 'medium', 'high'] } : {}),
        })),
        defaultId: p.model,
        source: p.name,
        quotas: [],
        note: p.enabled ? '可在设置中读取模型列表或手动添加模型。' : '该服务商已停用。',
      }
    if (acp(agent))
      return {
        source: label(agent),
        quotas: [],
        note: installed(agent)
          ? '使用工具自身的默认模型。成功连接会话后显示工具提供的模型。'
          : '未检测到独立 CLI。',
        models: [],
        ...models.get(agent),
      }
  }
  function storeModels(id, data) {
    const trimmed = { models: data.models.map(({ id, label }) => ({ id, label })), defaultId: data.defaultId }
    models.set(id, trimmed)
    vault.save({ ['catalog:' + id]: { id, data: trimmed } })
    revision = randomUUID()
  }

  function launch(options) {
    const {
      agent,
      sessionId,
      cwd,
      model,
      onSession,
      onText,
      onActivity,
      effort,
      files = [],
      userText,
    } = options
    const p = profiles.get(agent)
    const original = sessionId ? sessions.get(sessionId) : undefined
    const controller = new AbortController()
    const { signal } = controller
    const id = sessionId || randomUUID()
    const started = Date.now()
    working.set(agent, (working.get(agent) || 0) + 1)
    const done = (async () => {
      if (readError) throw agentError('CONFIG', { message: '本机存档未解锁，已停止请求。' })
      if (!imported(agent) || (p && !p.enabled))
        throw agentError('CONFIG', { message: '服务商已停用，请在设置中启用。' })
      if (sessionId && (!original || original.agent !== agent || original.cwd !== cwd))
        throw agentError('MISMATCH', { message: '会话不匹配，已停止发送。' })
      await vault.ready()
      signal.throwIfAborted()
      if (p && JSON.stringify(vault.get('profile:' + agent)) !== JSON.stringify(p))
        throw agentError('BUSY', { message: '服务商配置已变化，请先重新同步。' })
      if (original && vault.get('session:' + id)?.revision !== original.revision)
        throw agentError('BUSY', { message: '另一窗口已更新此会话，请重新同步后再发送。' })
      const previous = original ? vault.get('body:' + id) : { messages: [] }
      if (!Array.isArray(previous?.messages)) throw agentError('CONFIG', { message: '无法读取原会话。' })
      let text, externalId
      let commands = original?.commands
      if (p) {
        onActivity({ kind: 'status', text: '正在请求 ' + p.name })
        text = await talk(p, {
          text: userText,
          files,
          model,
          effort,
          history: previous.messages,
          onText,
          signal,
        })
      } else {
        const result = await run({
          ...options,
          externalId: previous.externalId,
          onCommands(list) {
            commands = nativeCommands(list)
            options.onCommands?.(list)
          },
          signal,
          onCatalog: (data) => storeModels(agent, data),
        })
        externalId = result.externalId
        text = result.text
        if (
          [...sessions.values()].some(
            (m) => m.agent === agent && m.sessionId !== id && m.externalId === externalId,
          )
        )
          throw agentError('MISMATCH', { message: 'Agent 返回了另一条会话，未合并记录。' })
      }
      signal.throwIfAborted()
      if (!text?.trim()) throw agentError('EMPTY')
      const updated = Date.now()
      const messages = [
        ...previous.messages,
        {
          id: randomUUID(),
          role: 'user',
          text: userText,
          time: stamp(started),
          ...(files.length ? { files: files.map((f) => f.name) } : {}),
        },
        { id: randomUUID(), role: 'assistant', text, time: stamp(updated), durationMs: updated - started },
      ]
      const meta = {
        agent,
        sessionId: id,
        externalId,
        ...(commands ? { commands } : {}),
        cwd,
        title: original?.title || Array.from(userText.trim().replace(/\s+/g, ' ')).slice(0, 60).join(''),
        updated,
        revision: randomUUID(),
      }
      vault.save(() => {
        check(
          vault.get('session:' + id)?.revision === original?.revision,
          '另一窗口已更新此会话，已保护新记录，请重新同步。',
          409,
        )
        return { ['session:' + id]: meta, ['body:' + id]: { messages, externalId } }
      })
      sessions.set(id, meta)
      onSession(id)
      onText(text)
    })().finally(() => {
      const count = working.get(agent) - 1
      if (count) working.set(agent, count)
      else working.delete(agent)
    })
    return { done, stop: () => controller.abort() }
  }
  return {
    list,
    refresh,
    get revision() {
      return revision
    },
    status,
    imported,
    label,
    manage,
    catalog,
    launch,
    records: () => [...sessions.values()],
    continuation: (child) => links.get(child),
    rememberContinuation,
    messages(row) {
      const meta = sessions.get(row.sessionId)
      check(meta && meta.agent === row.agent && meta.cwd === row.cwd, '会话不匹配。', 409)
      return vault.get('body:' + row.sessionId)?.messages ?? []
    },
    remote: apiAgent,
    validateFiles: (agent, files) => validateFiles(profiles.get(agent), files),
    close() {
      closed = true
      vault.close()
    },
  }
}
