// Run with the packaged node.exe. No agent receives a user prompt, command to
// execute in the workspace, existing session ID, API key or permission grant.
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import assert from 'node:assert/strict'
const release = new URL(
  process.argv.includes('--web') ? '../release/Tandem-Web-0.8.3/' : '../release/Tandem-0.8.3/',
  import.meta.url,
)
const root = fileURLToPath(release)
const require = createRequire(new URL('server/pty-host.mjs', release))
assert.ok(require.resolve('node-pty').startsWith(root))
const { consoleCommand, createConsoles } = await import(new URL('server/console.mjs', release))
const { capabilities } = await import(new URL('server/capabilities.mjs', release))
const results = []
async function verify(agent) {
  const site = { agent, cwd: process.cwd(), sessionId: null }
  const command = consoleCommand(site)
  if (agent === 'dsh') command.args.pop()
  command.args.push('--version')
  const host = createConsoles({ context: () => site, command: () => command })
  const { id } = await host.run({ action: 'open', cols: 90, rows: 25, projectId: 'p', agent, chatId: null })
  try {
    let text = '',
      cursor = 0,
      exit = null
    const deadline = AbortSignal.timeout(24000)
    while (exit === null && !deadline.aborted) {
      const packet = await host.run({ action: 'read', id, cursor }, deadline)
      cursor = packet.cursor
      text += packet.data
      exit = packet.exit
    }
    assert.equal(exit, 0, agent + ' failed to exit')
    const version = text.match(/\d+\.\d+(?:\.\d+)?/)?.[0]
    assert.ok(version, agent + ' version absent')
    const row = { agent, version }
    if (agent === 'codex' || agent === 'claude') {
      const data = await capabilities(site)
      assert.ok(data.entries?.length)
      row.skillsAndCommands = data.entries.length
      if (agent === 'codex') row.hasUISkill = data.entries.some((s) => s.name === 'ui-ux-pro-max')
    }
    results.push(row)
    await host.run({ action: 'close', id })
  } finally {
    host.shutdown()
  }
}
for (const agent of ['codex', 'claude', 'agy', 'dsh', 'opencode', 'gemini', 'kimi']) await verify(agent)
console.log('Verified local terminal startup and exit using the packaged ConPTY worker', results)
