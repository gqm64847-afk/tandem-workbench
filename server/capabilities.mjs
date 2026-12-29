import { lstat, open, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { resolveCli } from './cli.mjs'
import { probe } from './catalog-main.mjs'

const rows = (v) => (Array.isArray(v) ? v : [])
const safeName = (v) => typeof v === 'string' && /^[\p{L}\p{N}_][\p{L}\p{N}_.:@-]{0,149}$/u.test(v)
const human = (v, max = 220) =>
  typeof v === 'string'
    ? v
        .replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, max)
    : ''
const samePath = (a, b) => {
  if (typeof a !== 'string' || !a) return false
  const norm = (s) => resolve(s.replace(/^\\\\\?\\/, ''))
  return process.platform === 'win32' ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b)
}

// Render only public command metadata, never prompts, servers' URLs, environment,
// arguments, auth, or skill bodies. Keep the agent's invocation name verbatim.
export function nativeCommands(list) {
  const seen = new Set(),
    commands = []
  for (const entry of rows(list)) {
    const name = typeof entry === 'string' ? entry : entry?.name
    if (!safeName(name) || seen.has(name)) continue
    seen.add(name)
    commands.push({
      kind: 'command',
      name,
      description: human(entry.description),
      hint: human(entry.input?.hint || entry.argumentHint || entry.hint, 80),
      source: '原生命令',
    })
  }
  return commands
}

function collectTools(result, list, claude = false) {
  for (const group of rows(list)) {
    if (
      !safeName(group?.name) ||
      (claude && group.status && group.status !== 'connected') ||
      group.toolsError
    )
      continue
    const items = Array.isArray(group.tools)
      ? group.tools
      : Object.entries(group.tools || {}).map(([key, value]) => ({
          name: key,
          description: value?.description,
        }))
    for (const tool of items) {
      if (!safeName(tool?.name)) continue
      result.push({
        kind: 'tool',
        name: tool.name,
        source: group.name,
        description: human(tool.description),
        hint: '',
      })
    }
  }
}

export async function codexOptions(cli, cwd, { refresh = false, tools = false } = {}, transport = probe) {
  const found = [],
    servers = [],
    cursors = new Set()
  let gotSkills = false,
    errors = false,
    done = !tools,
    id = 2
  const init = {
    id: 0,
    method: 'initialize',
    params: { clientInfo: { name: 'tandem', title: 'Tandem', version: '0.8.3' } },
  }
  await transport(
    cli,
    ['app-server', '--listen', 'stdio://'],
    init,
    (msg, send) => {
      if (msg?.id === 0) {
        if (!msg.result) return true
        send({ method: 'initialized', params: {} })
        send({ id: 1, method: 'skills/list', params: { cwds: [cwd], forceReload: !!refresh } })
        if (tools) send({ id, method: 'mcpServerStatus/list', params: { limit: 100 } })
      } else if (msg?.id === 1) {
        const entry = rows(msg.result?.data).find((r) => samePath(r?.cwd, cwd))
        errors = !entry || !!entry.errors?.length
        gotSkills = true
        for (const s of rows(entry?.skills)) {
          if (!safeName(s?.name) || s.enabled === false) continue
          found.push({
            kind: 'skill',
            name: s.name,
            description: human(s.interface?.shortDescription || s.shortDescription || s.description),
            hint: '',
            source: s.pluginId
              ? '插件'
              : { repo: '项目', user: '个人', admin: '组织', system: '内置' }[s.scope] || 'Codex',
          })
        }
      } else if (tools && msg?.id === id && !done) {
        collectTools(servers, msg.result?.data)
        const cursor = msg.result?.nextCursor
        if (typeof cursor === 'string' && cursor && !cursors.has(cursor) && id < 100) {
          cursors.add(cursor)
          send({ id: ++id, method: 'mcpServerStatus/list', params: { limit: 100, cursor } })
        } else {
          done = true
          errors ||= !msg.result || !!cursor
        }
      }
      return gotSkills && done
    },
    { cwd, timeout: tools ? 16000 : 8000 },
  )
  return {
    entries: [...found, ...servers],
    incomplete: !gotSkills || !done || errors,
    authoritative: gotSkills && !errors,
  }
}

export async function claudeOptions(cli, cwd, { refresh = false, tools = false } = {}, transport = probe) {
  // Basic discovery does not start any project plug-ins or configured MCP servers.
  const live = refresh || tools
  const args = [
    ...(!live ? ['--safe-mode'] : []),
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
    request_id: 'catalog',
    request: { subtype: 'initialize', hooks: {}, sdkMcpServers: [] },
  }
  let commands = [],
    ready = false,
    loaded = !tools,
    attempts = 0,
    retry
  const requestTools = (send) =>
    send({ type: 'control_request', request_id: 'tool-list', request: { subtype: 'mcp_status' } })
  const inventory = []
  await transport(
    cli,
    args,
    init,
    (msg, send) => {
      if (msg?.type !== 'control_response') return false
      const { request_id: key, subtype, response } = msg.response || {}
      if (key === 'catalog') {
        if (subtype !== 'success' || !Array.isArray(response?.commands)) return true
        ready = true
        commands = nativeCommands(response.commands)
        if (tools) requestTools(send)
      } else if (key === 'tool-list' && tools && ready) {
        if (subtype === 'success' && Array.isArray(response?.mcpServers)) {
          inventory.length = 0
          collectTools(inventory, response.mcpServers, true)
          const pending = response.mcpServers.some(
            (s) => s?.status === 'pending' || s?.status === 'connecting',
          )
          if (pending && attempts < 8) {
            // The SDK returns "pending" while local stdio transports are starting.
            // Poll the same CLI instance so the tools it just loaded are retained.
            retry = setTimeout(() => requestTools(send), Math.min(1200, 180 * 2 ** attempts++))
            return false
          }
          loaded = !pending
        }
        return true
      }
      return ready && loaded
    },
    { cwd, timeout: live ? 16000 : 8000 },
  )
  clearTimeout(retry)
  return { entries: [...commands, ...inventory], incomplete: !ready || !loaded, authoritative: live && ready }
}

// Read at most the front matter of regular, non-linked local skill files. Never
// follow shortcuts or recurse arbitrary folders inside a user project.
async function normal(file, folder = false) {
  const s = await lstat(file).catch(() => null)
  return s && !s.isSymbolicLink() && (folder ? s.isDirectory() : s.isFile() && s.nlink === 1)
}
async function front(file) {
  if (!(await normal(file))) return
  const handle = await open(file, 'r')
  try {
    const buffer = Buffer.alloc(16384)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    const text = buffer.toString('utf8', 0, bytesRead).replace(/^\ufeff/, '')
    const data = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1] || ''
    const value = (key) =>
      human(new RegExp('^' + key + ':[ \\t]*(.*)$', 'im').exec(data)?.[1]).replace(/^(['"])(.+)\1$/, '$2')
    if (/^false$/i.test(value('user-invocable'))) return
    return {
      name: value('name'),
      description: value('description').replace(/^[>|][+-]?$/, ''),
      hint: value('argument-hint'),
    }
  } finally {
    await handle.close()
  }
}

export async function localEntries(agent, cwd, home = homedir()) {
  const real = home === homedir()
  const claude = (real && process.env.CLAUDE_CONFIG_DIR) || join(home, '.claude')
  const codex = (real && process.env.CODEX_HOME) || join(home, '.codex')
  const profiles = {
    codex: [
      [cwd, '.agents/skills'],
      [home, '.agents/skills'],
      [codex, 'skills'],
    ],
    claude: [
      [cwd, '.claude/skills'],
      [cwd, '.claude/commands', 'command'],
      [claude, 'skills'],
      [claude, 'commands', 'command'],
    ],
    agy: [
      [cwd, '.agents/skills'],
      [cwd, '.agent/skills'],
      [cwd, '.agents/workflows', 'command'],
      [cwd, '.agent/workflows', 'command'],
      [home, '.gemini/antigravity/skills'],
      [home, '.gemini/antigravity/global_workflows', 'command'],
      [home, '.gemini/antigravity-cli/skills'],
    ],
    gemini: [
      [cwd, '.gemini/skills'],
      [cwd, '.agents/skills'],
      [home, '.gemini/skills'],
      [home, '.agents/skills'],
    ],
    opencode: [
      [cwd, '.opencode/skills'],
      [cwd, '.opencode/commands', 'command'],
      [home, '.config/opencode/skills'],
      [home, '.config/opencode/commands', 'command'],
    ],
    kimi: [
      [cwd, '.agents/skills'],
      [home, '.kimi/skills'],
    ],
    copilot: [
      [cwd, '.github/skills'],
      [home, '.copilot/skills'],
    ],
    dsh: [
      [cwd, '.agents/skills'],
      [home, '.dsh/skills'],
    ],
    muse: [
      [cwd, '.agents/skills'],
      [home, '.muse/skills'],
    ],
  }
  const entries = []
  for (const [base, sub, kind = 'skill'] of profiles[agent] || []) {
    let parent = base
    for (const dir of sub.split('/')) {
      parent = join(parent, dir)
      if (!(await normal(parent, true))) {
        parent = null
        break
      }
    }
    if (!parent) continue
    for (const item of await readdir(parent, { withFileTypes: true }).catch(() => [])) {
      if (item.isSymbolicLink() || !safeName(item.name)) continue
      const skill = kind === 'skill'
      if (skill ? !item.isDirectory() : !item.isFile() || !item.name.endsWith('.md')) continue
      const data = await front(skill ? join(parent, item.name, 'SKILL.md') : join(parent, item.name)).catch(
        () => null,
      )
      if (!data) continue
      const name = skill ? (safeName(data.name) ? data.name : item.name) : item.name.slice(0, -3)
      if (!safeName(name)) continue
      entries.push({ ...data, name, kind, source: base === cwd ? '项目' : '个人' })
    }
  }
  return entries
}

export async function capabilities({
  agent,
  cwd,
  home = homedir(),
  refresh = false,
  tools = false,
  commands = [],
  observed = [],
  remote = false,
}) {
  if (remote) return { entries: [], note: '自定义 API 使用服务商模型，不读取本机技能或工具。' }
  const cli = resolveCli(agent)
  const [local, reported] = await Promise.all([
    localEntries(agent, cwd, home),
    cli
      ? (agent === 'codex' ? codexOptions : claudeOptions)(cli, cwd, { refresh, tools }).catch(() => ({
          entries: [],
          incomplete: true,
        }))
      : undefined,
  ])
  const available = new Map()
  const put = (entry) => {
    const key = entry.kind === 'tool' ? entry.source + '::' + entry.name : entry.name
    if (!available.has(key)) available.set(key, entry)
  }
  for (const entry of nativeCommands(commands)) {
    if (entry.name && !reported?.entries?.some((e) => e.name === entry.name)) put(entry)
  }
  for (const entry of reported?.entries || []) {
    const item = local.find((s) => s.name === entry.name)
    if (entry.kind === 'command' && item)
      put({ ...item, description: entry.description || item.description, hint: entry.hint || item.hint })
    else put(entry)
  }
  if (!reported?.authoritative) for (const item of local) put(item)
  for (const tool of observed) {
    if (!safeName(tool)) continue
    const m = /^mcp__([^\s]+?)__(.+)$/.exec(tool)
    if (m && (!safeName(m[1]) || !safeName(m[2]))) continue
    put({
      kind: 'tool',
      name: m?.[2] || tool,
      source: m?.[1] || 'Claude Code',
      description: m ? '本会话已公开的 MCP 工具' : '本会话已公开的内置工具',
      hint: '',
    })
  }
  const note = reported?.incomplete
    ? '部分目录未能读取，可刷新或打开原生终端。'
    : !['codex', 'claude'].includes(agent)
      ? '这里列出本地技能和会话已公开的命令，工具与授权可在原生终端使用。'
      : ''
  return { entries: [...available.values()], note }
}
