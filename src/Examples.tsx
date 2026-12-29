import { memo } from 'react'
import { ArrowsOutSimple, CaretRight, Copy, Eye, Files, GlobeSimple } from '@phosphor-icons/react'
import { changes, snippet } from './data'
import { Stats, Button } from './ui'
import { Mountain } from './Mountain'
import type { Actions } from './App'

const tokens: Record<string, string> = {
  export: 'kw',
  function: 'kw',
  const: 'kw',
  return: 'kw',
  useAuth: 'func',
  useMutation: 'func',
  signIn: 'func',
  '=>': 'kw',
  LoginData: 'type',
  login: 'prop',
  loading: 'prop',
  error: 'prop',
  mutationFn: 'prop',
  auth: 'obj',
  data: 'obj',
  mutateAsync: 'obj',
  isPending: 'obj',
  message: 'obj',
}
const lines = snippet.split('\n').map((line, i) => (
  <div key={i} className="code-line">
    <span className="number" aria-hidden="true">
      {i + 1}
    </span>
    <code>
      {line.split(/(\w+|=>)/g).map((part, j) =>
        tokens[part] ? (
          <span key={j} className={tokens[part]}>
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </code>
  </div>
))

export const LoginPreview = memo(function LoginPreview() {
  return (
    <div
      className="preview"
      role="img"
      aria-label="Aurora 登录页设计稿，左边是紫色山景和落日，右边是邮箱、密码和登录按钮"
    >
      <div className="art">
        <Mountain />
        <div className="aurora">
          <svg viewBox="0 0 26 22" fill="currentColor" aria-hidden="true">
            <path d="m.65 21 11-19q1.35-2.4 2.7 0l3.5 6L10 21ZM13 21l6.4-10.5L25.6 21Z" />
          </svg>
          Aurora
        </div>
      </div>
      <div className="mock-screen" aria-hidden="true">
        <div className="mock-form">
          <div className="mock-title">欢迎回来</div>
          <div className="mock-sub">登录你的 Aurora 账户</div>
          <div className="mock-field">邮箱地址</div>
          <div className="mock-field">
            密码 <Eye />
          </div>
          <div className="mock-submit">登录</div>
          <div className="mock-register">
            还没有账户？ <span>立即注册</span>
          </div>
        </div>
      </div>
    </div>
  )
})
export function Example({
  type,
  actions,
  copy,
}: {
  type: 'code' | 'review'
  actions: Actions
  copy: (text: string) => void
}) {
  const files = changes[type]
  return (
    <>
      {type === 'code' ? (
        <div className="artifact source">
          <div className="artifact-head">
            <span className="ts">TS</span>src/hooks/useAuth.ts
            <Button label="复制代码" onClick={() => copy(snippet)}>
              <Copy size={16} />
            </Button>
          </div>
          <div className="code-scroll" role="region" aria-label="TypeScript 代码" tabIndex={0}>
            {lines}
          </div>
        </div>
      ) : (
        <button
          className="artifact browser"
          aria-label="放大登录页预览"
          title="放大登录页预览"
          onClick={() => actions.open({ kind: 'preview' })}
        >
          <div className="artifact-head">
            <GlobeSimple size={15} />
            localhost:5173/login
            <ArrowsOutSimple size={16} />
          </div>
          <LoginPreview />
        </button>
      )}
      <button className="summary" onClick={() => actions.open({ kind: 'changes', files })}>
        <Files size={17} />
        已修改 {files.length} 个文件
        <Stats rows={files} />
        <CaretRight size={14} />
      </button>
    </>
  )
}
