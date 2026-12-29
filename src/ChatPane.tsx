import { PermissionCard } from './PermissionCard'
import { TurnFailure } from './TurnFailure'
import { useComposerHistory } from './composerHistory'
import { useCommands } from './CommandMenu'
import { AntigravityBar, AntigravityDialog } from './Antigravity'
import { needsContinuation } from './agy-context'
import { PromptMenu } from './Prompts'
import { shortcutText, useOptions } from './customize'
import { providerSupport, profileFor } from './providers'
import { relaySelection, Arrival, WaitingRelay, useMention } from './Relay'
import { DraftFiles, stageFiles, useFileDrop } from './UploadTray'
import { Welcome } from './Welcome'
import { FindBar } from './FindBar'
import { accessMedia } from './native'
import { webEdition } from './browser'
import { copyWebLink } from './webNavigation'
import { MessageBody } from './MessageBody'
import { stableId } from './persistence'
import { useChatScroll } from './useChatScroll'
import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { SearchJump } from './transcript'
import './transcript.css'
import {
  PaperPlaneTilt,
  ArrowBendUpLeft,
  ArrowDown,
  ArrowUp,
  ArrowsInSimple,
  ArrowsOutSimple,
  CaretDown,
  Check,
  FilePlus,
  Quotes,
  TextAlignLeft,
  ArrowSquareOut,
  FolderOpen,
  Copy,
  LinkSimple,
  DotsThree,
  File,
  Paperclip,
  Plus,
  Square,
  MagnifyingGlass,
  TerminalWindow,
  ClockCounterClockwise,
} from '@phosphor-icons/react'
import { ModelPicker } from './Controls'
import { ActivityLog } from './ActivityLog'
import { names, snippet } from './data'
import { Button, AgentIcon, Menu } from './ui'
import { Example } from './Examples'
import type { useWorkspace, Chat, Message, Agent } from './workspace'
import type { Actions } from './App'

type Props = {
  ws: ReturnType<typeof useWorkspace>
  chat: Chat
  actions: Actions
  ctrl: boolean
  hidden: boolean
  split: boolean
  phone: boolean
  jump?: SearchJump
  onJumpDone?: (key: number) => void
}
async function copyText(value: string, toast: Actions['toast']) {
  try {
    await navigator.clipboard.writeText(value)
    toast('已复制到剪贴板')
  } catch {
    toast('无法访问剪贴板，请选中文字手动复制')
  }
}

function duration(ms: number) {
  const s = Math.max(1, Math.round(ms / 1000))
  return (
    '用时 ' +
    (s >= 3600 ? Math.floor(s / 3600) + ' 小时 ' : '') +
    (s >= 60 ? Math.floor((s % 3600) / 60) + ' 分 ' : '') +
    (s % 60) +
    ' 秒'
  )
}

function EditedFiles({ chatId, message }: { chatId: string; message: Message }) {
  const [expanded, setExpanded] = useState(false)
  const [error, setError] = useState('')
  const list = message.changes
  if (!list?.length) return null
  const added = list.reduce((n, c) => n + c.added, 0)
  const removed = list.reduce((n, c) => n + c.removed, 0)
  async function view(path: string, action: 'open' | 'reveal') {
    setError('')
    try {
      await accessMedia(chatId, message.id, path, action)
    } catch (e) {
      setError((e as Error).message)
    }
  }
  return (
    <div className="edit-card">
      <div className="edit-row">
        <span className="edit-icon">
          <FilePlus size={20} />
        </span>
        <div>
          <strong className="truncate" title={list.length === 1 ? list[0].path : undefined}>
            已编辑 {list.length === 1 ? list[0].path.split(/[\\/]/).pop() : list.length + ' 个文件'}
          </strong>
          <span className="stats">
            <span>+{added}</span>
            <span>−{removed}</span>
          </span>
        </div>
        <button aria-expanded={expanded} className="view-changes" onClick={() => setExpanded(!expanded)}>
          {expanded ? '收起' : '查看变更'}
        </button>
      </div>
      {expanded &&
        list.map((file, i) => (
          <div className="edit-item" key={i}>
            <button title={'打开 ' + file.path} onClick={() => void view(file.path, 'open')}>
              <ArrowSquareOut size={16} />
              <span className="truncate">{file.path}</span>
            </button>
            <span className="stats">
              <span>+{file.added}</span>
              <span>−{file.removed}</span>
            </span>
            <Button label={'显示位置 ' + file.path} onClick={() => void view(file.path, 'reveal')}>
              <FolderOpen size={16} />
            </Button>
          </div>
        ))}
      {error && expanded && <small role="alert">{error}</small>}
    </div>
  )
}

const Reply = memo(function Reply({
  message,
  agent,
  commands,
  exampleActions,
  chatId,
  latest,
}: {
  latest: boolean
  commands: Pick<Actions, 'toast' | 'find'> & {
    quote: (text: string) => void
    link: (message: string) => void
    relay: (message: Message, selection: string) => void
  }
  exampleActions?: Actions
  chatId: string
  message: Message
  agent: Agent
}) {
  const answer = useRef<HTMLDivElement>(null)
  const [copied, setCopied] = useState(false)
  const copy = (text: string) => copyText(text, commands.toast)
  return (
    <article className="reply" data-message-id={message.id}>
      <div className="byline">
        <AgentIcon agent={agent} size={20} />
        {names[agent]}
        <time>{message.time}</time>
        {!!message.durationMs && <span className="duration">{duration(message.durationMs)}</span>}
      </div>
      {!!message.activity?.length && (
        <ActivityLog entries={message.activity} agent={agent} expanded={latest} />
      )}
      <div className="answer" ref={answer}>
        <MessageBody chatId={chatId} message={message} />
      </div>
      {message.example && exampleActions && (
        <Example type={message.example} actions={exampleActions} copy={copy} />
      )}
      <EditedFiles key={chatId} chatId={chatId} message={message} />
      <div className="message-actions" hidden={!message.text}>
        <Button
          label="复制回复"
          onClick={async () => {
            await copy(message.text + (message.example === 'code' ? '\n' + snippet : ''))
            setCopied(true)
            setTimeout(() => setCopied(false), 1600)
          }}
        >
          {copied ? <Check size={16} /> : <Copy size={16} />}
        </Button>
        {!message.example && !!message.text && (
          <>
            <Button
              label="引用到当前输入框"
              onClick={() => {
                const selection = window.getSelection()
                const selected =
                  selection?.rangeCount &&
                  answer.current?.contains(selection.getRangeAt(0).commonAncestorContainer)
                    ? selection.toString().trim()
                    : ''
                commands.quote(selected || message.text)
              }}
            >
              <Quotes size={17} />
            </Button>
            <Menu
              label="更多回复操作"
              align="left"
              items={[
                {
                  text: '复制纯文本',
                  icon: <TextAlignLeft />,
                  onSelect: () => {
                    const el = answer.current?.cloneNode(true) as HTMLElement | undefined
                    el?.querySelectorAll('.source-block > div,.locate,small[role=alert]').forEach((n) =>
                      n.remove(),
                    )
                    el?.querySelectorAll('p,pre,li,tr,blockquote,h1,h2,h3,h4,h5,h6,br').forEach((n) =>
                      n.after('\n'),
                    )
                    el?.querySelectorAll('td,th').forEach((n) => n.after('\t'))
                    void copy(el?.textContent?.trim() || message.text)
                  },
                },
                { text: '复制 Markdown', icon: <Copy />, onSelect: () => void copy(message.text) },
                ...(webEdition
                  ? [
                      {
                        text: '复制本机消息链接',
                        icon: <LinkSimple />,
                        onSelect: () => commands.link(message.id),
                      },
                    ]
                  : []),
                { text: '查找会话内容', icon: <MagnifyingGlass />, onSelect: () => commands.find(chatId) },
              ]}
            >
              <DotsThree size={18} />
            </Menu>
          </>
        )}
        <button
          type="button"
          className="relay-quick"
          title={'转发整条回复或选中的文字 · ' + shortcutText('relay')}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            const selection = relaySelection(answer.current)
            if (selection === null) return commands.toast('请在一条回复内选择要转发的文字')
            commands.relay(message, selection)
          }}
        >
          {message.relay ? (
            <>
              <ArrowBendUpLeft size={15} />
              回给 {names[message.relay.from]}
            </>
          ) : (
            <>
              <PaperPlaneTilt size={15} />
              转给 Agent
            </>
          )}
        </button>
      </div>
    </article>
  )
})

function Composer({
  ws,
  chat,
  ctrl,
  actions,
  hidden,
  phone,
  continueChat,
  openModels,
}: Props & {
  continueChat: () => void
  openModels: React.RefObject<(() => void) | null>
}) {
  const input = useRef<HTMLTextAreaElement>(null)
  const uploader = useRef<HTMLInputElement>(null)
  const name = names[chat.agent]
  const status = ws.local.auth[chat.agent]
  const needsLogin = ws.connected && status === 'login'
  const missing = ws.connected && status === 'missing'
  const busy = ws.connected && ws.local.sync.failedIds.has(chat.id)
  const sending = ws.pending.has(chat.id)
  const mention = useMention(ws, chat, actions)
  const shortcuts = useCommands({ ws, chat, actions, hidden, phone, input, uploader })
  const prefs = useOptions()
  const editKey = JSON.stringify([chat.id, chat.composerEpoch])
  const history = useComposerHistory(input, editKey, chat.draft, (value, at) => {
    shortcuts.edited(value, at)
    mention.edited(value)
    ws.updateChat(chat.id, { draft: value })
  })
  const empty = !chat.draft.trim() && !chat.files.length
  useLayoutEffect(() => {
    const area = input.current
    if (!area || hidden || CSS.supports('field-sizing', 'content')) return
    let previousWidth = 0
    const resize = () => {
      if (area.clientWidth === previousWidth) return
      previousWidth = area.clientWidth
      area.style.height = 'auto'
      area.style.height = area.scrollHeight + 'px'
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(area)
    return () => observer.disconnect()
  }, [chat.id, chat.draft, hidden])
  function send() {
    if (shortcuts.intercept()) return
    if (chat.compacting) return actions.toast('正在压缩上下文，请稍候')
    if (chat.inTerminal) return actions.terminal(chat)
    if (mention.forward) return mention.forward()
    if (empty || sending || missing || busy) return
    if (needsLogin) {
      void ws.local.login(chat.agent)
      return
    }
    if (needsContinuation(chat)) return continueChat()
    ws.send(chat.id)
    input.current?.focus()
  }
  return (
    <div className="composer-wrap">
      <AntigravityBar ws={ws} chat={chat} actions={actions} review={continueChat} />
      {(chat.inTerminal || chat.compacting) && (
        <div className="command-running">
          {chat.compacting ? (
            <>
              <span className="spin" />
              正在压缩上下文
            </>
          ) : (
            <>
              <TerminalWindow size={17} />
              原生终端正在使用此会话<button onClick={() => actions.terminal(chat)}>返回终端</button>
            </>
          )}
        </div>
      )}
      {chat.permission && !hidden && <PermissionCard ws={ws} chat={chat} key={chat.permission.id} />}
      <WaitingRelay ws={ws} chat={chat} actions={actions} />
      <div className="composer">
        {shortcuts.menu}
        {shortcuts.dialog}
        {!shortcuts.menu && mention.menu}
        {mention.hint}
        <DraftFiles key={'files-' + chat.id} chat={chat} ws={ws} />
        <textarea
          key={editKey}
          id={'input-' + chat.agent}
          data-chat={chat.id}
          aria-label={'向 ' + name + ' 发送消息'}
          ref={history.attach}
          rows={1}
          placeholder={
            '向 ' + name + ' 发送消息' + (prefs.slash ? '，/ 命令' : '') + (prefs.mention ? '，@ 转发' : '')
          }
          value={chat.draft}
          onPaste={(e) => {
            const files = Array.from(e.clipboardData.files)
            if (!files.length) return
            e.preventDefault()
            stageFiles(ws, chat, actions, files, true)
          }}
          onChange={(e) => history.change(e.currentTarget)}
          aria-controls={shortcuts.controls ?? (mention.menu ? 'mention-' + chat.agent : undefined)}
          aria-activedescendant={shortcuts.target ?? mention.active}
          aria-autocomplete="list"
          aria-describedby={chat.failure ? 'turn-failure-' + chat.agent : undefined}
          onBlur={mention.close}
          onKeyDown={(e) => {
            if (history.handle(e) || shortcuts.handle(e) || mention.key(e)) return
            if (
              e.key === 'Enter' &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing &&
              e.keyCode !== 229 &&
              (!ctrl || e.ctrlKey || e.metaKey)
            ) {
              e.preventDefault()
              send()
            }
          }}
        />
        <div className="composer-row">
          <input
            type="file"
            multiple
            hidden
            ref={uploader}
            onChange={(e) => {
              const files = Array.from(e.target.files ?? [])
              e.target.value = ''
              stageFiles(ws, chat, actions, files)
            }}
          />
          <Button
            label={'为 ' + name + ' 添加附件'}
            title="添加任意格式文件，可拖入当前栏或粘贴截图"
            onClick={() => uploader.current?.click()}
          >
            <Paperclip size={19} />
          </Button>
          {shortcuts.button}
          <PromptMenu ws={ws} chat={chat} actions={actions} />
          <ModelPicker key={'model-' + chat.id} chat={chat} ws={ws} openModels={openModels} />
          {needsLogin && !sending ? (
            <button className="login-action" onClick={() => void ws.local.login(chat.agent)}>
              登录 {name}
            </button>
          ) : missing ? (
            chat.agent === 'muse' ? (
              <a
                className="missing"
                target="_blank"
                rel="noopener noreferrer"
                href="https://dev.meta.ai/docs/muse-code"
              >
                安装 Muse Code <ArrowSquareOut size={14} />
              </a>
            ) : profileFor(chat.agent) ? (
              <button
                type="button"
                className="missing"
                onClick={() => actions.open({ kind: 'settings', page: 'services' })}
              >
                服务商已停用
              </button>
            ) : (
              <small className="missing">CLI 未安装</small>
            )
          ) : (
            <Button
              label={
                ws.local.transfers[chat.id]
                  ? '取消 ' + name + ' 附件传输'
                  : ws.local.checking[chat.id] && !chat.pending
                    ? '正在核对发送状态'
                    : sending
                      ? '停止 ' + name + ' 回复'
                      : mention.receiver
                        ? '转给 ' + names[mention.receiver]
                        : '发送给 ' + name
              }
              className="send"
              onMouseDown={(e) => {
                if (mention.menu || shortcuts.menu) e.preventDefault()
              }}
              disabled={(!sending && (empty || busy)) || (!!ws.local.checking[chat.id] && !chat.pending)}
              onClick={() => (sending ? ws.stop(chat.id) : send())}
            >
              {sending ? <Square size={14} weight="fill" /> : <ArrowUp size={19} weight="bold" />}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}

function SentFiles({ files }: { files: string[] }) {
  const [open, toggle] = useState(false)
  const [page, choose] = useState(0)
  const pages = Math.ceil(files.length / 40)
  const at = Math.min(pages - 1, page)
  const items = files.length <= 5 ? files : open ? files.slice(at * 40, at * 40 + 40) : []
  return (
    <>
      {files.length > 5 && (
        <button
          className="sent-batch"
          type="button"
          aria-expanded={open}
          onClick={() => {
            choose(0)
            toggle(!open)
          }}
        >
          <Paperclip size={15} />
          {files.length} 个附件
          <CaretDown size={13} />
        </button>
      )}
      {items.length > 0 && (
        <div className="sent-files">
          {items.map((file, i) => (
            <div className="attached" key={i}>
              <File size={16} />
              <span>{file}</span>
            </div>
          ))}
        </div>
      )}
      {open && pages > 1 && (
        <div className="batch-pages">
          <button disabled={!at} onClick={() => choose(at - 1)}>
            上一页
          </button>
          <span>
            {at + 1} / {pages}
          </span>
          <button disabled={at === pages - 1} onClick={() => choose(at + 1)}>
            下一页
          </button>
        </div>
      )}
    </>
  )
}

export function ChatPane(props: Props) {
  const { ws, actions, hidden, chat, split, phone } = props
  const { id, agent, messages } = chat
  const name = names[agent]
  const manyChats = ws.project.chats.filter((c) => c.agent === agent).length > 32
  const checking = ws.local.checking[id]
  const pending = ws.pending.has(id) && ((!checking && !ws.local.transfers[id]) || !!chat.pending)
  const { handlers, overlay } = useFileDrop(ws, chat, actions)
  const lastAgent = useRef(agent)
  const pane = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (
      lastAgent.current !== agent &&
      !hidden &&
      document.documentElement.dataset.motion !== 'reduced' &&
      !matchMedia('(prefers-reduced-motion: reduce)').matches
    )
      pane.current?.animate([{ opacity: 0.5 }, { opacity: 1 }], { duration: 175, easing: 'ease-out' })
    lastAgent.current = agent
  }, [agent, hidden])
  const auth = ws.local.auth[agent] ?? 'unknown'
  const profile = profileFor(agent)
  const rejectedAuth = !chat.pending && ['AGENT_AUTH', 'AGY_AUTH'].includes(chat.failureCode || '')
  const authTitle = rejectedAuth
    ? '本轮登录或凭据验证失败'
    : profile
      ? profile.enabled
        ? '已配置'
        : '已停用'
      : {
          ready: '已登录',
          configured: '使用 CLI 配置的服务商',
          login: '尚未登录',
          missing: '未安装',
          unknown: '状态待确认',
        }[auth]
  const loading = ws.connected && ws.local.sync.loadingIds.has(id)
  const failed = ws.connected && ws.local.sync.failedIds.has(id)
  const openModels = useRef<(() => void) | null>(null)
  const [reviewId, review] = useState('')
  function continueChat() {
    if (loading || failed) return actions.toast('请等待会话同步后再试')
    review(id)
  }
  const reset = () => {
    review('')
    document.getElementById('input-' + agent)?.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    review('')
  }, [id, hidden])
  const blank = ws.connected && id.startsWith('blank:')
  const { feed, storeScroll, jump, end, from, to, movePage, navigate } = useChatScroll(
    id,
    messages,
    hidden,
    pending,
    ws.connected,
    ws.connected && !blank ? stableId(chat) : '',
  )
  const lastJump = useRef<number | undefined>(undefined)
  const latest = useRef(props)
  useLayoutEffect(() => {
    latest.current = props
    const request = props.jump
    if (!request || request.chatId !== id || hidden || request.key === lastJump.current) return
    const done = () => latest.current.onJumpDone?.(request.key)
    const delivery = request.relayId ? messages.findLast((m) => m.relay?.id === request.relayId) : undefined
    const found = navigate(
      { messageId: delivery?.id ?? request.messageId, query: request.query, occurrence: 0 },
      done,
    )
    if (found) {
      lastJump.current = request.key
      return
    }
    if (loading) return
    // A newly visible Agent starts loading in the parent's layout effect.
    // Acknowledge stale search results only after that commit has settled.
    const frame = requestAnimationFrame(() => {
      lastJump.current = request.key
      actions.toast(request.query ? '会话记录已更新，请重新搜索' : '已打开对应会话，原消息的位置已变化')
      done()
    })
    return () => cancelAnimationFrame(frame)
  })
  // The workbench changes on every draft edit and sync poll. Keep reply
  // handlers stable while reading the current draft only when actually quoting.
  const commands = useMemo(
    () => ({
      toast: (message: string) => latest.current.actions.toast(message),
      find: (chat: string) => latest.current.actions.find(chat),
      link: (message: string) => {
        const { chat, actions } = latest.current
        if (chat.id === id) void copyWebLink(chat, actions.toast, message)
      },
      relay: (message: Message, selection: string) => {
        const { chat, actions } = latest.current
        if (chat.id === id) actions.relay(chat, { message, selection })
      },
      quote: (text: string) => {
        const { chat, ws } = latest.current
        if (chat.id !== id) return
        const quoted =
          text
            .split('\n')
            .map((line) => '> ' + line)
            .join('\n') + '\n\n'
        ws.updateChat(id, { draft: (chat.draft ? chat.draft + '\n\n' : '') + quoted })
        requestAnimationFrame(() => {
          const area = document.getElementById('input-' + agent) as HTMLTextAreaElement | null
          if (area?.dataset.chat === id) {
            area.focus({ preventScroll: true })
            area.setSelectionRange(area.value.length, area.value.length)
            area.scrollTop = area.scrollHeight
          }
        })
      },
    }),
    [agent, id],
  )
  return (
    <section
      ref={pane}
      {...handlers}
      aria-label={name + ' 对话'}
      className={'pane ' + agent}
      style={{ viewTransitionName: 'tandem-' + agent }}
      hidden={hidden}
      onFocusCapture={() => actions.focus(agent)}
      onPointerDown={() => actions.focus(agent)}
    >
      {overlay}
      <header className="pane-head">
        <Menu
          className="identity"
          label={'切换 Agent · ' + name}
          align="left"
          items={[
            ...actions.agents.map((a) => ({
              text: names[a],
              icon: <AgentIcon agent={a} size={18} />,
              selected: a === agent,
              onSelect: () => actions.switchAgent(a, agent),
            })),
            ...(providerSupport
              ? [
                  {
                    text: '管理服务商',
                    icon: <Plus size={17} />,
                    onSelect: () => actions.open({ kind: 'settings', page: 'services' }),
                  },
                ]
              : []),
          ]}
        >
          <AgentIcon agent={agent} size={25} />
          <span className="agent-name truncate">{name}</span>
          <CaretDown size={12} />
          {pending ? (
            <span className="spin" role="status" aria-label="正在回复" />
          ) : ws.connected ? (
            <span
              className={'ready ' + (rejectedAuth ? 'login' : auth)}
              role="img"
              aria-label={authTitle}
              title={authTitle}
            />
          ) : (
            <span className="ready" title="演示就绪" role="img" aria-label="演示就绪" />
          )}
        </Menu>
        {blank ? (
          <button className="session-picker" onClick={() => actions.open({ kind: 'search', agent })}>
            浏览会话
            <CaretDown size={12} />
          </button>
        ) : manyChats ? (
          <button
            className="session-picker"
            title={chat.title}
            aria-haspopup="dialog"
            aria-label={'切换 ' + name + ' 会话'}
            onClick={() => actions.open({ kind: 'search', agent, projectOnly: true })}
          >
            <span className="truncate">{chat.title}</span>
            <CaretDown size={12} />
          </button>
        ) : (
          <Menu
            label={'切换 ' + name + ' 会话'}
            className="session-picker"
            title={chat.title}
            align="left"
            items={() =>
              ws.project.chats
                .filter((c) => c.agent === agent)
                .sort((a, b) => b.updated - a.updated)
                .map((c) => ({
                  text: c.title,
                  selected: c.id === id,
                  onSelect: () => actions.select(c),
                }))
            }
          >
            <span className="truncate">{chat.title}</span>
            <CaretDown size={12} />
          </Menu>
        )}
        <div className="pane-tools">
          {ws.connected && !blank && (
            <Button
              label={'浏览全部 ' + name + ' 会话'}
              onClick={() => actions.open({ kind: 'search', agent })}
            >
              <ClockCounterClockwise size={18} />
            </Button>
          )}
          <Button label={'新建 ' + name + ' 会话'} onClick={() => actions.create(agent)}>
            <Plus size={19} />
          </Button>
          {!phone && (
            <Button label={split ? '放大 ' + name : '恢复分屏'} onClick={() => actions.expand(agent)}>
              {split ? <ArrowsOutSimple size={18} /> : <ArrowsInSimple size={18} />}
            </Button>
          )}
          {!blank && (
            <Menu
              label={name + ' 会话选项'}
              items={[
                ...(ws.connected && !profile
                  ? [{ text: '原生终端', icon: <TerminalWindow />, onSelect: () => actions.terminal(chat) }]
                  : []),
                { text: '查找会话内容', icon: <MagnifyingGlass />, onSelect: () => actions.find(id) },
                ...actions.chatMenu(chat),
              ]}
            >
              <DotsThree size={20} weight="bold" />
            </Menu>
          )}
        </div>
      </header>
      {actions.finding === id && !hidden && (
        <FindBar
          key={id}
          agent={agent}
          messages={messages}
          from={from}
          to={to}
          navigate={navigate}
          feed={feed}
          close={() => {
            actions.find('')
            feed.current?.focus({ preventScroll: true })
          }}
        />
      )}
      <div className="feed-wrap">
        <div
          className="feed"
          data-agent={agent}
          role="log"
          aria-label={name + ' 消息记录'}
          tabIndex={0}
          ref={feed}
          onScroll={storeScroll}
        >
          <div className="flow">
            {failed ? (
              <div className="thinking">
                读取失败<button onClick={() => ws.local.sync.refresh()}>重试</button>
              </div>
            ) : loading && !messages.length ? (
              <div className="empty">
                <span className="spin" />
                正在读取会话…
              </div>
            ) : (
              !messages.length && !pending && <Welcome ws={ws} chat={chat} actions={actions} />
            )}
            {from > 0 && (
              <button className="more-page earlier-page" onClick={() => movePage(-1)}>
                <ArrowUp size={14} /> 查看更早消息 <span>{from}</span>
              </button>
            )}
            {messages.slice(from, to).map((m, i) =>
              pending &&
              i + from === messages.length - 1 &&
              m.role === 'assistant' &&
              !m.text &&
              m.activity?.length ? null : m.role === 'user' ? (
                <article
                  key={id + m.id}
                  data-message-id={m.id}
                  className="user-msg"
                  aria-label={'你 ' + m.time}
                >
                  {m.relay && <Arrival link={m.relay} ws={ws} actions={actions} />}
                  {!!m.files?.length && <SentFiles files={m.files} />}
                  <MessageBody chatId={id} message={m} />
                </article>
              ) : (
                <Reply
                  chatId={id}
                  latest={i + from === messages.length - 1}
                  key={id + m.id}
                  message={m}
                  agent={agent}
                  commands={commands}
                  exampleActions={m.example ? actions : undefined}
                />
              ),
            )}
            {to < messages.length && (
              <button className="more-page" onClick={() => movePage(1)}>
                <ArrowDown size={14} /> 查看后续消息 <span>{messages.length - to}</span>
              </button>
            )}
            {pending && to === messages.length && (
              <ActivityLog
                key={id}
                agent={agent}
                active
                started={chat.startedAt}
                entries={
                  messages.at(-1)?.activity?.length && !messages.at(-1)?.text
                    ? messages.at(-1)!.activity!
                    : (chat.activity ?? [])
                }
              />
            )}
            {chat.failure && to === messages.length && (
              <TurnFailure
                ws={ws}
                chat={chat}
                actions={actions}
                review={continueChat}
                openModels={() => openModels.current?.()}
              />
            )}
          </div>
        </div>
        {jump && messages.length > 0 && (
          <Button className="jump" label="滚动到最新消息" onClick={end}>
            <ArrowDown />
          </Button>
        )}
      </div>
      {checking && (
        <div className="delivery-notice" role="status">
          <span>{checking.message}</span>
          {checking.retry && <button onClick={checking.retry}>立即核对</button>}
          <button onClick={checking.keep}>结束核对并保留输入</button>
        </div>
      )}
      <Composer {...props} openModels={openModels} continueChat={continueChat} />
      {!hidden && reviewId === id && (
        <AntigravityDialog key={id} ws={ws} chat={chat} actions={actions} close={reset} />
      )}
    </section>
  )
}
