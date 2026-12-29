import type { Agent, Project, Chat, Message } from './workspace'

export const agents = ['codex', 'claude'] as const
export const names: Record<Agent, string> = {
  gemini: 'Gemini CLI',
  opencode: 'OpenCode',
  kimi: 'Kimi Code',
  copilot: 'GitHub Copilot',
  codex: 'Codex',
  claude: 'Claude Code',
  agy: 'Antigravity',
  dsh: 'DeepSeek Harness',
  muse: 'Muse Code',
}
export const shortNames: Record<Agent, string> = {
  ...names,
  claude: 'Claude',
  dsh: 'DeepSeek',
  muse: 'Muse',
  gemini: 'Gemini',
  kimi: 'Kimi',
  copilot: 'Copilot',
}
export const models: Record<Agent, string[]> = {
  gemini: [],
  opencode: [],
  kimi: [],
  copilot: [],
  agy: [],
  dsh: [],
  muse: [],
  codex: ['GPT-5.4', 'GPT-5.3-Codex', 'GPT-5.2-Codex'],
  claude: ['Claude Sonnet 4.6', 'Claude Opus 4.6', 'Claude Haiku 4.5'],
}
const started = Date.now()

function thread(
  id: string,
  agent: Agent,
  title: string,
  minutes: number,
  question: string,
  answer: string,
  example?: Message['example'],
): Chat {
  const updated = started - minutes * 60000
  const stamp = (ms: number) => new Date(ms).toTimeString().slice(0, 5)
  return {
    id,
    agent,
    title,
    model: models[agent][0],
    draft: '',
    files: [],
    updated,
    messages: [
      { id: id + '-q', role: 'user', text: question, time: stamp(updated - 60000) },
      { id: id + '-a', role: 'assistant', text: answer, time: stamp(updated), example },
    ],
  }
}
function group(name: string, chats: Chat[]): Project {
  return {
    id: name,
    name,
    branch: 'main',
    chats,
    active: {
      codex: chats.find((c) => c.agent === 'codex')!.id,
      claude: chats.find((c) => c.agent === 'claude')!.id,
    },
  }
}
export const seed = [
  group('aurora-web', [
    thread(
      'auth',
      'codex',
      '重构用户认证逻辑',
      2,
      '帮我把登录逻辑提取成一个可复用的 useAuth Hook，统一处理加载状态和错误提示。',
      '已提取 `useAuth`，登录页可以直接使用 `login`、`loading` 和 `error`，无需再维护重复的状态。',
      'code',
    ),
    thread(
      'login',
      'claude',
      '登录页视觉优化',
      5,
      '帮我重新设计登录页，左侧放一张带渐变天空的山景插画，右侧保留简洁的登录表单。',
      '已改成左右分栏布局，左侧是暮色下的山景，右侧保留了邮箱和密码输入框。登录按钮沿用了插画里的紫色。',
      'review',
    ),
    thread(
      'api',
      'codex',
      '封装 API 请求模块',
      38,
      '请求模块应该怎么组织？',
      '可以把基础地址、错误转换和请求超时放在 `src/api/client.ts` 里，让各个业务模块只负责参数和返回类型。',
    ),
    thread(
      'theme',
      'claude',
      '深色模式适配',
      124,
      '切换深色模式时，如何避免首屏闪烁？',
      '把用户偏好保存在本地，在页面渲染前设置 `data-theme`。如果没有保存过偏好，就跟随系统配色。',
    ),
    thread(
      'router',
      'codex',
      '配置路由与权限',
      1520,
      '路由权限怎么划分比较好？',
      '把页面分成公开页和需要登录的页面。访问受限页面前检查登录状态，并在登录成功后恢复原来的目标地址。',
    ),
    thread(
      'card',
      'claude',
      '优化卡片组件间距',
      2914,
      '首页卡片在小屏上很挤，怎么调整？',
      '建议改成单列，卡片内边距使用 16px，标题和描述的间距保持 8px。',
    ),
  ]),
  group('design-system', [
    thread(
      'tokens',
      'claude',
      '整理颜色变量',
      45,
      '帮我整理一下设计变量。',
      '建议按背景、文字、边框、强调色和状态色分组，每组独立声明明暗主题的值。',
    ),
    thread(
      'btn',
      'codex',
      '按钮组件测试',
      65,
      '列出按钮的测试用例。',
      '覆盖键盘触发、禁用、加载中防止重复点击，以及图标按钮的可访问名称。',
    ),
  ]),
  group('api-server', [
    thread(
      'page',
      'codex',
      '统一列表分页',
      302,
      '怎么给列表接口加分页？',
      '先稳定排序，再在响应中返回 `items` 和 `nextCursor`，这样前端能根据游标继续请求。',
    ),
    thread(
      'guide',
      'claude',
      '编写接口文档',
      816,
      '接口文档里要有哪些信息？',
      '建议写清方法和路径、请求参数、成功响应、失败示例，以及每个参数的默认值。',
    ),
  ]),
]

export function relativeTime(updated: number) {
  const n = Math.floor((Date.now() - updated) / 60000)
  if (n < 1) return '刚刚'
  if (n < 60) return n + ' 分钟前'
  if (n < 1440) return Math.floor(n / 60) + ' 小时前'
  if (n < 2880) return '昨天'
  if (n < 10080) return Math.floor(n / 1440) + ' 天前'
  const d = new Date(updated)
  return d.getMonth() + 1 + '/' + d.getDate()
}

export const snippet = `export function useAuth() {
  const auth = useMutation({
    mutationFn: signIn,
  })

  return {
    login: auth.mutateAsync,
    loading: auth.isPending,
    error: auth.error?.message,
  }
}`

export const changes = {
  code: [
    {
      file: 'src/hooks/useAuth.ts',
      plus: 18,
      minus: 0,
      lines: snippet.split('\n').map((line) => '+' + line),
    },
    {
      file: 'src/components/LoginForm.tsx',
      plus: 12,
      minus: 24,
      lines: [
        '-const [loading, setLoading] = useState(false)',
        "-const [error, setError] = useState('')",
        '+const { login, loading, error } = useAuth()',
      ],
    },
  ],
  review: [
    {
      file: 'src/pages/Login.tsx',
      plus: 32,
      minus: 14,
      lines: [
        '-<main className="login">',
        '+<main className="login-layout">',
        '+  <MountainView />',
        '   <LoginForm />',
        ' </main>',
      ],
    },
    {
      file: 'src/styles/login.css',
      plus: 46,
      minus: 6,
      lines: [
        '-.login { display: flex; }',
        '+.login-layout {',
        '+  display: grid;',
        '+  grid-template-columns: 1fr 1fr;',
        '+}',
      ],
    },
  ],
}
export type Change = (typeof changes.code)[number]
export function totals(rows: Change[]) {
  return [rows.reduce((n, r) => n + r.plus, 0), rows.reduce((n, r) => n + r.minus, 0)]
}
