// Standalone synthetic backend for native_ui.py. No native record reader or CLI is imported.
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createIntegrations } from '../server/integrations.mjs'
import { basename, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { buildServer } from '../server/http.mjs'
import { createBrowserHost } from '../server/browser.mjs'
import { createWorkbench } from '../server/workbench.mjs'
import { agentError } from '../server/agent-errors.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const entries = new Map()
const active = new Map()
let revision = 0

function append(id, agent, cwd, text, answer) {
  const key = agent + ':' + id
  const previous = entries.get(key)
  const row = {
    agent,
    sessionId: id,
    cwd,
    title: previous?.title ?? text,
    revision: String(++revision),
    updated: Date.now(),
    branch: 'test-branch',
    body: [
      ...(previous?.body ?? []),
      { id: 'q' + revision, role: 'user', text, time: '10:00' },
      { id: 'a' + revision, role: 'assistant', text: answer, time: '10:01' },
    ],
  }
  entries.set(key, row)
}
const shared = randomUUID()
append(shared, 'codex', root, 'Initial Codex', 'History C')
append(shared, 'claude', root, 'Initial Claude', 'History A')
append(randomUUID(), 'codex', join(root, 'tests'), 'Second project', 'History C2')

if (process.argv.includes('--reading')) {
  for (const agent of ['codex', 'claude']) {
    const row = entries.get(agent + ':' + shared)
    row.body = Array.from({ length: 1180 }, (_, i) => ({
      id: agent + ':' + i,
      role: i % 2 ? 'assistant' : 'user',
      text:
        agent +
        ' 第 ' +
        i +
        ' 条记录。' +
        (i === 519 ? '下一段：文本随着窗口长度变化。'.repeat(280) : '测试跨设备宽度恢复。'),
      time: '10:01',
    }))
  }
}
const rich = process.argv.includes('--rich')
if (rich) {
  const codex = entries.get('codex:' + shared)
  codex.title = '检查登录页与资源清单'
  codex.body[0].text = '整理一下登录页的设计稿和交付文件。'
  Object.assign(codex.body[1], {
    durationMs: 75400,
    text: [
      '已整理好 **Aurora 登录页**，这是最新的界面预览。',
      '![登录页预览](.tmp/界面.png)',
      '- 支持深色与浅色外观\n- 检查了键盘操作和小屏幕布局',
      '[查看交付说明](README.md)  \n[打开源文件](src/App.tsx#L23)',
    ].join('\n\n'),
    changes: [{ path: 'src/App.tsx', added: 20, removed: 3 }],
  })
  const claude = entries.get('claude:' + shared)
  claude.title = '核对组件状态'
  claude.body[0].text = '可以把表格和示例代码放在一起吗？'
  claude.body[1].text = [
    '## 组件状态',
    '| 状态 | 反馈 | 快捷键 |\n| --- | --- | --- |\n| 已就绪 | 发送消息 | `Enter` |\n| 编辑中 | 插入换行 | `Shift + Enter` |',
    '```ts\nconst draft = { text: "", files: [] }\nfunction reset() {\n  return { ...draft }\n}\n```',
    '> 每个会话独立保存输入内容。',
    '- [x] 已验证 `src/ChatPane.tsx`\n- [ ] 复核 [移动端排版](src/chat.css)',
  ].join('\n\n')
  append(shared, 'agy', root, '交互检查', '![预览](.tmp/界面.png)\n\n图片文件\n\n[界面.png](.tmp/界面.png)')
  append('session-' + shared, 'dsh', root, '性能分析', 'DeepSeek 单独回执')
  append(shared, 'muse', root, '文档整理', 'Muse 单独回执')
  entries.get('dsh:session-' + shared).body[1].images = [{ ref: 'inline:0', alt: '内嵌预览' }]
}
const browserMode = process.argv.includes('--web')
const directory =
  process.argv.includes('--providers') || browserMode ? await mkdtemp(join(tmpdir(), 'tandem-ui-')) : null
const web = browserMode ? createBrowserHost({ directory: join(directory, 'browser'), native: false }) : null
const integrations = directory
  ? await createIntegrations({
      directory,
      resolve: (a) => a !== 'copilot',
      run: async ({ agent, externalId, onCatalog, onText }) => {
        const text = agent + ' 本机模拟会话' + (externalId ? '继续' : '开始')
        onCatalog({ models: [{ id: 'model-fixture', label: '模拟 CLI 模型' }], defaultId: 'model-fixture' })
        onText(text)
        return { text, externalId: externalId ?? randomUUID() }
      },
    })
  : undefined
const workbench = createWorkbench({
  uploadRoot: directory || undefined,
  integrations,
  loadCapabilities: async ({ agent, tools }) => ({
    entries: [
      {
        kind: 'skill',
        name: agent === 'codex' ? 'ui-ux-pro-max' : 'project-review',
        description: '界面设计与可访问性检查',
        source: '项目',
      },
      {
        kind: 'skill',
        name: agent === 'codex' ? 'spreadsheets' : 'docs',
        description: '整理资料与分析本机文件',
        source: '个人',
      },
      { kind: 'command', name: 'test-cases', description: '准备项目回归用例', source: '原生命令' },
      ...(tools
        ? [{ kind: 'tool', source: agent + '-files', name: 'read_file', description: '读取工作区中的文件' }]
        : []),
    ],
  }),
  async compact({ agent, sessionId }, signal) {
    if (!['codex', 'claude'].includes(agent) || sessionId !== shared) throw Error('incorrect compact binding')
    await new Promise((resolve) => setTimeout(resolve, 160))
    signal.throwIfAborted()
    return { ok: true }
  },
  consoleCommand: ({ agent }) => ({
    file: process.execPath,
    args: [join(root, 'tests', 'terminal_fixture.mjs'), agent],
  }),
  root,
  async loadCatalog(agent) {
    const items = {
      codex: [
        'GPT-6.3-Astra',
        'GPT-6.2-Astra',
        'GPT-6.2-Sol',
        'GPT-6.1 Terra',
        'GPT-6.1-Sol',
        'GPT-6-Astra',
        'GPT-6-Sol',
        'GPT-6-Luna',
        'GPT-5.6-Luna',
      ],
      claude: ['Claude Opus', 'Claude Sonnet', 'Claude Haiku'],
      agy: ['Gemini Pro', 'Gemini Flash'],
      dsh: ['DeepSeek V4'],
      muse: [],
    }[agent]
    return {
      models: items.map((label, i) => ({
        id: agent + '-model-' + i,
        label,
        efforts:
          i === 1
            ? ['low', 'medium']
            : agent === 'codex'
              ? ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']
              : ['low', 'medium', 'high', 'xhigh'],
        defaultEffort: 'medium',
      })),
      source: '合成测试',
      defaultId: agent + '-model-0',
      quotas: ['muse', 'dsh'].includes(agent)
        ? []
        : [
            {
              label: '5 小时',
              remaining: { codex: 73, claude: 84, agy: 38 }[agent],
              resetAt: Date.now() + 8600000,
            },
            { label: '每周', remaining: 92, resetAt: Date.now() + 410000000 },
          ],
    }
  },
  records: {
    scan: async () => ({ records: [...entries.values()], skipped: 0 }),
    messages: async (row) => row.body,
    inlineImage: async () => ({ data: await readFile(join(root, '.tmp', '界面.png')), mime: 'image/png' }),
  },
  launch({ agent, cwd, sessionId, text, onSession, onText, onActivity, onPermission, model, effort }) {
    const { promise, resolve, reject } = Promise.withResolvers()
    if (active.has(agent)) throw new Error('Unexpected parallel launch for ' + agent)
    const id = sessionId ?? randomUUID()
    const label = text.includes('[Tandem context ')
      ? '续聊成功'
      : agent + ' ' + (sessionId ? 'resume' : 'start') + ' ' + text
    onSession(id)
    onActivity({ kind: 'status', text: '已绑定独立会话' })
    onActivity({ kind: 'summary', text: '正在核对选定模型的可用选项。' })
    onActivity({ kind: 'tool', text: '测试路由 ' + (model || '默认') + ' / ' + (effort || '自动') })
    if (text === 'permission-test') {
      void onPermission({ name: 'Read', title: '查看项目说明', input: { path: 'README.md' } }).then((ok) => {
        const answer = ok ? '本次已允许' : '已拒绝'
        append(id, agent, cwd, text, answer)
        onText(answer)
        resolve()
      })
      return {
        done: promise,
        stop() {
          reject(new Error('stopped'))
        },
      }
    }
    active.set(agent, {
      id,
      fail(kind) {
        active.delete(agent)
        reject(agentError(kind, { stage: kind === 'NO_SESSION' ? 'resume' : 'reply', exit: 1 }))
      },
      finish() {
        append(id, agent, cwd, text, label)
        onText(label)
        active.delete(agent)
        resolve()
      },
    })
    return {
      done: promise,
      stop() {
        active.delete(agent)
        reject(new Error('stopped'))
      },
    }
  },
})
// The test service can never open a real document, even on a missed browser route.
const media = workbench.media
workbench.media = (input) => (input.action === 'preview' ? media(input) : { ok: true })
const server = buildServer({
  web,
  html: await readFile(join(root, 'dist', 'index.html'), 'utf8'),
  workbench,
  authStatus: async () => ({
    codex: 'ready',
    claude: 'ready',
    agy: 'ready',
    dsh: 'unknown',
    muse: 'unknown',
  }),
  startLogin: async () => {
    throw new Error('Login is not available in tests')
  },
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
console.log(
  JSON.stringify({ port: server.address().port, project: basename(root), ticket: web?.access.ticket() }),
)
let codexId
// Complete fake turns explicitly to ensure the two pending states actually overlap.
try {
  for await (const command of createInterface({ input: process.stdin })) {
    if (command === 'invite' && web) {
      console.log(JSON.stringify({ ticket: web.access.ticket() }))
      continue
    }
    if (command === 'rewrite') {
      const row = entries.get('codex:' + shared)
      row.revision = String(++revision)
      row.body = row.body.filter(m => m.id !== 'codex:519')
    }
    if (command === 'external') append(codexId, 'codex', root, 'External question', 'External answer')
    if (/^fail (codex|claude|agy|dsh|muse) [A-Z_]+$/.test(command)) {
      const [, agent, kind] = command.split(' ')
      const call = active.get(agent)
      if (!call) throw new Error('No pending request for ' + agent)
      call.fail(kind)
    }
    if (/^finish (codex|claude|agy|dsh|muse)$/.test(command)) {
      const agent = command.split(' ')[1]
      const call = active.get(agent)
      if (!call) throw new Error('No pending turn for ' + agent)
      if (agent === 'codex') codexId = call.id
      call.finish()
    }
    console.log(JSON.stringify([...active.keys()].sort()))
  }
} finally {
  web?.close()
  await workbench.shutdown()
  server.close()
  if (directory && basename(directory).startsWith('tandem-ui-'))
    await rm(directory, { recursive: true, force: true, maxRetries: 4 })
}
