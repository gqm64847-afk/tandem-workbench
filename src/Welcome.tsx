import { promptItems, insertPrompt } from './Prompts'
import { useOptions } from './customize'
import { profileFor, isAcp } from './providers'
import {
  ArrowUpRight,
  BookmarkSimple,
  ClockCounterClockwise,
  FolderSimple,
  GitDiff,
  MapTrifold,
  SignIn,
  Wrench,
} from '@phosphor-icons/react'
import { AgentIcon } from './ui'
import { names } from './data'
import type { Actions, Workspace } from './App'
import type { Chat } from './store'

const starters = [
  {
    label: '熟悉项目',
    icon: <MapTrifold />,
    prompt: '请先阅读当前项目，介绍主要目录、程序入口和本地运行方法。标出关键文件路径，暂时不要修改文件。',
  },
  {
    label: '审查变更',
    icon: <GitDiff />,
    prompt:
      '请审查当前项目尚未提交的改动，按优先级列出潜在缺陷、对应文件位置和需要补的测试。先不要修改文件。',
  },
  {
    label: '定位问题',
    icon: <Wrench />,
    prompt: '请结合项目代码帮我定位这个问题，先给出复现步骤和可能原因，等我确认后再改动。\n\n问题描述：',
  },
]

export function Welcome({ ws, actions, chat }: { ws: Workspace; actions: Actions; chat: Chat }) {
  const { agent } = chat
  const profile = profileFor(agent)
  const { starters: offer, prompts: library } = useOptions()
  const prompts = profile
    ? [
        {
          label: '梳理需求',
          icon: <MapTrifold />,
          prompt: '请梳理以下需求，列出明确的目标、约束和待确认的问题。\n\n',
        },
        {
          label: '审查内容',
          icon: <GitDiff />,
          prompt: '请审查以下内容或附件，指出问题并给出具体修改建议。\n\n',
        },
        { label: '分析问题', icon: <Wrench />, prompt: '帮我分析这个问题，列出可能的原因和验证步骤。\n\n' },
      ]
    : starters
  const installed = !ws.connected || ws.local.auth[agent] !== 'missing'
  const login = ws.connected && ws.local.auth[agent] === 'login'
  const history = ws.connected && (ws.local.sync.counts[agent] ?? 0) > 0
  const custom = promptItems(library, agent).map((p) => ({
    label: p.label,
    prompt: p.text,
    icon: <BookmarkSimple />,
  }))
  return (
    <div className="empty welcome">
      <AgentIcon agent={agent} size={44} />
      <h3>{names[agent]}</h3>
      <p title={ws.project.directory} className="welcome-path">
        <FolderSimple size={15} />
        <span className="truncate">{ws.project.name}</span>
      </p>
      {!installed ? (
        <p className="setup-hint">
          {profile
            ? '连接已停用。请在设置的「服务商」中重新启用。'
            : '未检测到 ' + names[agent] + '。请安装独立 CLI 并在本机登录。'}
        </p>
      ) : login ? (
        <button className="setup-agent" onClick={() => void ws.local.login(agent)}>
          <SignIn size={18} />
          登录 {names[agent]}
        </button>
      ) : (
        <>
          {profile && <p className="setup-hint">{new URL(profile.base).host} · 仅使用对话内容和本轮附件</p>}
          {isAcp(agent) && <p className="setup-hint">从 Tandem 发起的会话会保存在本机，可在这里续聊。</p>}
          {offer && (
            <div className="starter-list" role="group" aria-label="插入提示词">
              {[...custom, ...prompts].slice(0, 3).map(({ label, icon, prompt }, index) => (
                <button
                  key={label + index}
                  title={'插入到输入框 · ' + prompt}
                  onClick={() => insertPrompt(ws, chat, prompt)}
                >
                  {icon}
                  <span className="truncate">{label}</span>
                  <ArrowUpRight size={14} />
                </button>
              ))}
            </div>
          )}
        </>
      )}
      {history && (
        <button className="older-chats" onClick={() => actions.open({ kind: 'search', agent })}>
          <ClockCounterClockwise size={16} />
          查看 {names[agent]} 历史会话
        </button>
      )}
    </div>
  )
}
