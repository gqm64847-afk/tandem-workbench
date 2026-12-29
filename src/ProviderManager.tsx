import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  CaretDown,
  CheckCircle,
  Copy,
  DotsThreeOutline,
  Key,
  PencilSimple,
  Plus,
  ShieldCheck,
  Trash,
  ArrowsClockwise,
  Plugs,
} from '@phosphor-icons/react'
import { request } from './native'
import { installProviders, type AgentExtensions, type Profile, type Protocol } from './providers'
import { AgentIcon, Button, ServiceIcon } from './ui'
import type { Actions, Workspace } from './App'
import { revealAgent, options } from './customize'

type Preset = {
  name: string
  brand: string
  color: string
  base: string
  alias: string
  protocol?: Protocol
  local?: boolean
}
const presets: Preset[] = [
  {
    name: 'OpenAI',
    alias: 'openai',
    brand: 'openai',
    color: '#62c2a6',
    base: 'https://api.openai.com/v1',
    protocol: 'responses',
  },
  {
    name: 'Anthropic',
    alias: 'anthropic',
    brand: 'claude',
    color: '#dc8a69',
    base: 'https://api.anthropic.com/v1',
    protocol: 'messages',
  },
  { name: 'DeepSeek API', alias: 'ds', brand: 'dsh', color: '#618bff', base: 'https://api.deepseek.com' },
  {
    name: 'Gemini API',
    alias: 'google',
    brand: 'google',
    color: '#729afa',
    base: 'https://generativelanguage.googleapis.com/v1beta/openai',
  },
  {
    name: '通义千问',
    alias: 'qwen',
    brand: 'qwen',
    color: '#9180f9',
    base: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  },
  {
    name: 'OpenRouter',
    alias: 'router',
    brand: 'openrouter',
    color: '#a391ed',
    base: 'https://openrouter.ai/api/v1',
  },
  {
    name: 'Ollama',
    alias: 'ollama',
    brand: 'ollama',
    color: '#91bed0',
    base: 'http://localhost:11434/v1',
    local: true,
  },
  {
    name: 'LM Studio',
    alias: 'lmstudio',
    brand: 'lmstudio',
    color: '#b398ef',
    base: 'http://localhost:1234/v1',
    local: true,
  },
]
const protocols: Record<Protocol, string> = {
  chat: 'OpenAI 兼容 · Chat Completions',
  responses: 'OpenAI · Responses',
  messages: 'Anthropic · Messages',
}
type Form = Omit<Profile, 'id' | 'models' | 'maxTokens' | 'temperature' | 'context'> & {
  id?: Profile['id']
  key?: string
  models: string
  maxTokens: string
  temperature: string
  context: string
}
const blank: Form = {
  name: '',
  brand: 'custom',
  color: '#8c9fed',
  base: '',
  alias: '',
  protocol: 'chat',
  auth: 'bearer',
  model: '',
  models: '',
  context: '16',
  system: '',
  stream: true,
  enabled: true,
  reasoning: false,
  temperature: '',
  maxTokens: '',
  hasKey: false,
}
const toForm = (p: Profile): Form => ({
  ...p,
  models: p.models.join('\n'),
  maxTokens: String(p.maxTokens ?? ''),
  temperature: String(p.temperature ?? ''),
  context: String(p.context),
})
const toModels = (list: string) => [
  ...new Set(
    list
      .split(/[\n,，]/)
      .map((s) => s.trim())
      .filter(Boolean),
  ),
]
function asPayload(f: Form) {
  const { hasKey, key, ...rest } = f
  return {
    ...rest,
    models: toModels(f.models),
    key: f.auth === 'none' ? undefined : key?.trim(),
    context: Number(f.context || '16'),
    temperature: f.temperature === '' ? null : Number(f.temperature),
    maxTokens: f.maxTokens === '' ? null : Number(f.maxTokens),
  }
}
type Props = { ws: Workspace; actions: Actions; onDirty: (value: boolean) => void; active: boolean }
export function ProviderManager({ ws, actions, onDirty, active }: Props) {
  const { profiles, warning } = ws.local.hub
  const [form, setForm] = useState<Form | null>(null)
  const [error, fail] = useState('')
  const [message, notify] = useState('')
  const [busy, lock] = useState('')
  const [remove, confirm] = useState(false)
  const [edited, dirty] = useState(false)
  const [advanced, expand] = useState(false)
  const [showList, show] = useState(false)
  const [manual, typeModel] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])
  const models = toModels(form?.models || '')
  const selection = !!form && !manual && models.includes(form.model)
  function start(f: Form | null) {
    setForm(f)
    confirm(false)
    dirty(false)
    onDirty(false)
    fail('')
    notify('')
    show(false)
    expand(false)
    typeModel(false)
    requestAnimationFrame(() => {
      const container = root.current?.closest('.pref-body')
      if (container) container.scrollTop = 0
      if (f && active)
        root.current?.querySelector<HTMLInputElement>('[name=profile-name]')?.focus({ preventScroll: true })
    })
  }
  function change(patch: Partial<Form>) {
    if (!form) return
    dirty(true)
    onDirty(true)
    fail('')
    notify('')
    setForm({ ...form, ...patch })
  }
  function fromTemplate(p: Preset) {
    const { local, ...fields } = p
    const count = profiles.filter((a) => a.brand === p.brand).length
    start({
      ...blank,
      ...fields,
      name: count ? p.name + ' ' + (count + 1) : p.name,
      alias: count ? p.alias + (count + 1) : p.alias,
      auth: local ? 'none' : p.protocol === 'messages' ? 'x-api-key' : 'bearer',
    })
  }
  async function perform(action: 'probe' | 'save' | 'retire') {
    if (!form || busy) return
    lock(action)
    fail('')
    notify('')
    try {
      if (action === 'probe') {
        const abort = new AbortController()
        controller.current = abort
        const result = await request<{ models: string[] }>('providers/probe', asPayload(form), abort.signal)
        typeModel(false)
        change({
          models: [...new Set([...result.models, ...models])].join('\n'),
          model: form.model.trim() || result.models[0],
        })
        notify('已读取 ' + result.models.length + ' 个模型，可在下方选择。')
      } else {
        const result = await request<AgentExtensions>(
          'providers/' + action,
          action === 'save'
            ? asPayload(form)
            : {
                id: form.id,
                retain:
                  ws.projects.some((p) => p.chats.some((c) => c.agent === form.id)) ||
                  options().prompts.some((p) => p.scope === form.id),
              },
        )
        installProviders(result)
        start(null)
        notify(
          action === 'save'
            ? form.name.trim() + ' 已保存'
            : result.retained
              ? '已清除密钥并停用，原会话和草稿仍保留。'
              : '已移除服务商。',
        )
        void ws.local.checkLogin()
        ws.local.sync.refresh()
        if (result.saved) void ws.local.catalog.refresh(result.saved)
      }
    } catch (e) {
      fail((e as Error).message)
    } finally {
      lock('')
      controller.current = null
    }
  }
  const report = error ? (
    <p className="pref-error" role="alert">
      {error}
    </p>
  ) : message ? (
    <p className="pref-success" role="status">
      <CheckCircle size={16} />
      {message}
    </p>
  ) : null
  return (
    <div ref={root} className="service-manager">
      {!form ? (
        <>
          <div className="pref-title group">
            <div>
              <h3>服务商</h3>
              <p>每个连接拥有独立会话、模型和 @ 快捷名。</p>
            </div>
            <button className="pref-btn solid" onClick={() => start({ ...blank })} disabled={!!warning}>
              <Plus size={16} />
              自定义服务商
            </button>
          </div>
          {warning && (
            <p className="pref-error" role="alert">
              {warning}
            </p>
          )}
          {report}
          {profiles.length > 0 && (
            <>
              <h4>
                我的服务商 <span>{profiles.length}</span>
              </h4>
              <div className="pref-card profiles-list">
                {profiles.map((p) => (
                  <div key={p.id} className="pref-row profile-item">
                    <AgentIcon agent={p.id} size={26} />
                    <button
                      className="pref-copy"
                      onClick={() => start(toForm(p))}
                      aria-label={'编辑 ' + p.name}
                    >
                      <strong>
                        {p.name}
                        {!p.enabled && <small>已停用</small>}
                      </strong>
                      <span>
                        {p.alias ? '@' + p.alias + ' · ' : ''}
                        {p.model}
                      </span>
                    </button>
                    <Button label={'配置 ' + p.name} onClick={() => start(toForm(p))}>
                      <PencilSimple size={16} />
                    </Button>
                    {p.enabled && (
                      <button
                        className="pref-btn"
                        disabled={!ws.project.id}
                        onClick={() => {
                          revealAgent(p.id)
                          actions.create(p.id)
                        }}
                      >
                        开始对话
                        <ArrowRight size={14} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
          <h4>从预设添加</h4>
          <div className="preset-grid">
            {presets.map((p) => (
              <button key={p.brand} disabled={!!warning} title={p.base} onClick={() => fromTemplate(p)}>
                <ServiceIcon {...p} size={23} />
                <span>{p.name}</span>
                {p.local ? <small>本机</small> : <Plus size={14} />}
              </button>
            ))}
          </div>
          <div className="pref-note">
            <ShieldCheck size={18} />
            <p>
              保存只写入本机。读取模型会连接指定接口。发送消息时，该服务商会收到本轮内容、附件和设置的对话上下文。API
              会话没有本机命令执行权限。
            </p>
          </div>
        </>
      ) : (
        <form
          className="profile-editor"
          autoComplete="off"
          onSubmit={(e) => {
            e.preventDefault()
            if (!remove) void perform('save')
          }}
        >
          <div className="profile-heading">
            <Button
              type="button"
              label={edited ? '放弃编辑并返回' : '返回服务商'}
              onClick={() => start(null)}
              disabled={!!busy}
            >
              <ArrowLeft />
            </Button>
            <ServiceIcon name={form.name || 'A'} brand={form.brand} color={form.color} size={24} />
            <h3>{form.id ? '编辑服务商' : '添加服务商'}</h3>
            {form.id && (
              <button
                className="pref-btn"
                type="button"
                disabled={!!busy}
                onClick={() =>
                  start({
                    ...form,
                    id: undefined,
                    name: form.name + ' 副本',
                    alias: '',
                    hasKey: false,
                    key: undefined,
                    enabled: true,
                  })
                }
                title="不复制密钥或聊天记录"
              >
                <Copy size={14} />
                复制为新连接
              </button>
            )}
          </div>
          <fieldset disabled={!!busy}>
            <div className="field-grid">
              <label className="pref-field">
                显示名称
                <input
                  name="profile-name"
                  required
                  maxLength={42}
                  placeholder="如 我的助手"
                  value={form.name}
                  onChange={(e) => change({ name: e.target.value })}
                />
              </label>
              <label className="pref-field">
                @ 快捷名
                <input
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="英文或数字，可留空"
                  maxLength={30}
                  value={form.alias}
                  onChange={(e) => change({ alias: e.target.value.toLowerCase() })}
                />
              </label>
              <label className="pref-field full">
                接口协议
                <select
                  aria-label="接口协议"
                  disabled={!!form.id}
                  value={form.protocol}
                  onChange={(e) => {
                    const protocol = e.target.value as Protocol
                    change({
                      protocol,
                      auth: form.auth === 'none' ? 'none' : protocol === 'messages' ? 'x-api-key' : 'bearer',
                      reasoning: false,
                    })
                  }}
                >
                  {Object.entries(protocols).map(([id, title]) => (
                    <option key={id} value={id}>
                      {title}
                    </option>
                  ))}
                </select>
              </label>
              <label className="pref-field full">
                API 基础地址
                <input
                  type="url"
                  required
                  disabled={!!form.id}
                  placeholder="https://api.example.com/v1"
                  spellCheck={false}
                  value={form.base}
                  onChange={(e) => change({ base: e.target.value })}
                />
              </label>
              <span className="pref-help full">
                {form.id
                  ? '更换地址或协议请复制为新连接。密钥与原会话不会随之复制。'
                  : '请核对地址归属。远程使用 HTTPS，本机也支持 HTTP。'}
              </span>
              <label className={'pref-field ' + (form.auth === 'none' ? 'full' : '')}>
                认证方式
                <select
                  aria-label="认证方式"
                  value={form.auth}
                  onChange={(e) => change({ auth: e.target.value as Form['auth'] })}
                >
                  <option value="bearer">Bearer Token</option>
                  <option value="x-api-key">x-api-key</option>
                  <option value="api-key">api-key</option>
                  <option value="none">无需认证</option>
                </select>
              </label>
              {form.auth !== 'none' && (
                <label className="pref-field">
                  <span>
                    <Key size={13} /> API 密钥
                  </span>
                  <input
                    aria-label="API 密钥"
                    type="password"
                    autoComplete="new-password"
                    spellCheck={false}
                    value={form.key ?? ''}
                    placeholder={form.hasKey ? '已保存，留空沿用' : '在本机加密保存'}
                    onChange={(e) => change({ key: e.target.value || undefined })}
                  />
                </label>
              )}
              {form.auth === 'none' && form.hasKey && (
                <small className="pref-help full">保存后将移除已存密钥。</small>
              )}
              <div className="model-field full">
                <label className="pref-field">
                  默认模型
                  {selection ? (
                    <select
                      aria-label="默认模型"
                      value={form.model}
                      onChange={(e) => {
                        if (e.target.value) change({ model: e.target.value })
                        else {
                          typeModel(true)
                          requestAnimationFrame(() =>
                            root.current?.querySelector<HTMLInputElement>('[list=service-models]')?.select(),
                          )
                        }
                      }}
                    >
                      {models.map((id) => (
                        <option value={id} key={id}>
                          {id}
                        </option>
                      ))}
                      <option value="">手动输入其他模型 ID…</option>
                    </select>
                  ) : (
                    <input
                      list="service-models"
                      aria-label="默认模型"
                      required
                      spellCheck={false}
                      placeholder="输入模型 ID，或读取模型"
                      value={form.model}
                      onChange={(e) => {
                        typeModel(true)
                        change({ model: e.target.value })
                      }}
                    />
                  )}
                </label>
                <datalist id="service-models">
                  {models.map((id) => (
                    <option value={id} key={id} />
                  ))}
                </datalist>
                <button
                  type="button"
                  className="pref-btn"
                  title="向上面的服务商请求模型列表"
                  onClick={() => void perform('probe')}
                  disabled={!form.base.trim()}
                >
                  <ArrowsClockwise size={15} className={busy === 'probe' ? 'spin' : ''} />
                  {busy === 'probe' ? '正在读取' : '读取模型'}
                </button>
              </div>
              <button
                className="pref-link full"
                onClick={() => show(!showList)}
                type="button"
                aria-expanded={showList}
              >
                <CaretDown size={13} />
                编辑模型列表{models.length ? ' (' + models.length + ')' : ''}
              </button>
              {showList && (
                <label className="pref-field full">
                  其他可用模型
                  <textarea
                    aria-label="其他可用模型"
                    rows={4}
                    placeholder="每行一个模型 ID，或用逗号分隔"
                    value={form.models}
                    onChange={(e) => change({ models: e.target.value })}
                  />
                </label>
              )}
            </div>
            <button
              className="pref-disclosure"
              type="button"
              aria-expanded={advanced}
              onClick={() => expand(!advanced)}
            >
              <DotsThreeOutline size={17} />
              更多参数
              <CaretDown size={14} />
            </button>
            {advanced && (
              <div className="field-grid advanced-grid">
                <label className="pref-field">
                  上下文轮数
                  <input
                    type="number"
                    min={0}
                    placeholder="16"
                    value={form.context}
                    onChange={(e) => change({ context: e.target.value })}
                  />
                </label>
                <label className="pref-field">
                  输出上限 (tokens)
                  <input
                    type="number"
                    min={1}
                    placeholder={form.protocol === 'messages' ? '4096' : '服务商默认'}
                    value={form.maxTokens}
                    onChange={(e) => change({ maxTokens: e.target.value })}
                  />
                </label>
                <small className="pref-help full">
                  上下文设为 0 时携带全部历史文本。之前的附件不会重复发送。
                </small>
                <label className="pref-field">
                  温度
                  <input
                    type="number"
                    min={0}
                    step="any"
                    max={form.protocol === 'messages' ? 1 : 2}
                    placeholder="服务商默认"
                    value={form.temperature}
                    onChange={(e) => change({ temperature: e.target.value })}
                  />
                </label>
                <label className="pref-field">
                  Agent 强调色
                  <input
                    type="color"
                    value={form.color}
                    onChange={(e) => change({ color: e.target.value })}
                  />
                </label>
                <div className="pref-field full">
                  Agent 图标
                  <div className="profile-icons" role="group" aria-label="选择 Agent 图标">
                    {[{ name: '名称首字', brand: 'custom' }, ...presets].map((p) => (
                      <button
                        key={p.brand}
                        type="button"
                        aria-label={p.name + '图标'}
                        title={p.name}
                        aria-pressed={form.brand === p.brand}
                        onClick={() => change({ brand: p.brand })}
                      >
                        <ServiceIcon color={form.color} name={form.name || 'A'} brand={p.brand} size={20} />
                      </button>
                    ))}
                  </div>
                </div>
                <label className="pref-field full">
                  系统提示词
                  <textarea
                    maxLength={32000}
                    placeholder="对该服务商的所有对话生效"
                    rows={4}
                    value={form.system}
                    onChange={(e) => change({ system: e.target.value })}
                  />
                </label>
                <label className="pref-check">
                  <input
                    type="checkbox"
                    checked={form.stream}
                    onChange={(e) => change({ stream: e.target.checked })}
                  />
                  流式输出
                </label>
                {form.protocol !== 'messages' && (
                  <label className="pref-check">
                    <input
                      type="checkbox"
                      checked={form.reasoning}
                      onChange={(e) => change({ reasoning: e.target.checked })}
                    />
                    提供推理强度选择
                  </label>
                )}
              </div>
            )}
            {form.id && (
              <div className="profile-maintain">
                <label className="pref-check">
                  <input
                    type="checkbox"
                    checked={form.enabled}
                    onChange={(e) => change({ enabled: e.target.checked })}
                  />
                  启用服务商
                </label>
                <button type="button" className="pref-btn danger" onClick={() => confirm(!remove)}>
                  <Trash size={15} />
                  移除
                </button>
              </div>
            )}
          </fieldset>
          <div className="profile-footer">
            {report}
            {remove ? (
              <>
                <p>移除密钥和未使用的连接？已有会话、草稿或提示词的连接会停用，记录仍可查看。</p>
                <div>
                  <button type="button" disabled={!!busy} className="pref-btn" onClick={() => confirm(false)}>
                    取消移除
                  </button>
                  <button
                    className="pref-btn danger"
                    type="button"
                    disabled={!!busy}
                    onClick={() => void perform('retire')}
                  >
                    确认移除
                  </button>
                </div>
              </>
            ) : (
              <div>
                <span>
                  <Plugs size={15} />
                  仅保存到本机
                </span>
                <button className="pref-btn" disabled={!!busy} type="button" onClick={() => start(null)}>
                  取消
                </button>
                <button className="pref-btn solid" disabled={!!busy} type="submit">
                  {busy === 'save' ? '保存中…' : form.id ? '保存更改' : '保存并添加'}
                </button>
              </div>
            )}
          </div>
        </form>
      )}
    </div>
  )
}
