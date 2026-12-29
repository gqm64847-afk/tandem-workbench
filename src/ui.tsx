import { preferences } from './persistence'
import {
  useRef,
  useState,
  useEffect,
  useId,
  useLayoutEffect,
  type ReactNode,
  type MouseEventHandler,
  type ComponentProps,
} from 'react'
import { createPortal } from 'react-dom'
import { Check, X } from '@phosphor-icons/react'
import codexIcon from '@lobehub/icons-static-svg/icons/codex.svg?raw'
import agyIcon from '@lobehub/icons-static-svg/icons/antigravity-color.svg'
import museIcon from '@lobehub/icons-static-svg/icons/muse-color.svg'
import deepseekIcon from '@lobehub/icons-static-svg/icons/deepseek-color.svg'
import claudeIcon from '@lobehub/icons-static-svg/icons/claude-color.svg'
import googleIcon from '@lobehub/icons-static-svg/icons/gemini-color.svg'
import geminiIcon from '@lobehub/icons-static-svg/icons/geminicli-color.svg'
import kimiIcon from '@lobehub/icons-static-svg/icons/kimi-color.svg'
import openCodeIcon from '@lobehub/icons-static-svg/icons/opencode.svg'
import copilotIcon from '@lobehub/icons-static-svg/icons/githubcopilot.svg'
import openaiIcon from '@lobehub/icons-static-svg/icons/openai.svg'
import qwenIcon from '@lobehub/icons-static-svg/icons/qwen-color.svg'
import ollamaIcon from '@lobehub/icons-static-svg/icons/ollama.svg'
import routerIcon from '@lobehub/icons-static-svg/icons/openrouter-color.svg'
import studioIcon from '@lobehub/icons-static-svg/icons/lmstudio.svg'
import { profileFor, contrastInk } from './providers'
import { names, totals, type Change } from './data'
import type { Agent } from './workspace'
const codexMask = 'url("data:image/svg+xml,' + encodeURIComponent(codexIcon) + '")'

export function Brand() {
  return (
    <div className="brand">
      <svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true">
        <path
          fill="var(--dim)"
          d="m2 18.8 6.4-3.2 7.6 3.8 7.6-3.8 6.4 3.2q1.1.6 0 1.2L17.3 26.6a3 3 0 0 1-2.6 0L2 20q-1.1-.6 0-1.2Z"
        />
        <path
          fill="currentColor"
          d="M2 10.4 14.6 4a3 3 0 0 1 2.8 0L30 10.4q1.1.6 0 1.2L17.4 18a3 3 0 0 1-2.8 0L2 11.6q-1.1-.6 0-1.2Z"
        />
        <path
          fill="var(--sub)"
          d="M2 10.4 14.6 4A3 3 0 0 1 16 3.65V18.35A3 3 0 0 1 14.6 18L2 11.6q-1.1-.6 0-1.2Z"
        />
      </svg>
      Tandem
    </div>
  )
}

const icons: Record<string, string> = {
  claude: claudeIcon,
  agy: agyIcon,
  dsh: deepseekIcon,
  muse: museIcon,
  gemini: geminiIcon,
  google: googleIcon,
  kimi: kimiIcon,
  opencode: openCodeIcon,
  copilot: copilotIcon,
  openai: openaiIcon,
  qwen: qwenIcon,
  ollama: ollamaIcon,
  openrouter: routerIcon,
  lmstudio: studioIcon,
}
export function ServiceIcon({
  brand,
  color,
  name,
  size = 20,
  label = false,
}: {
  brand: string
  color?: string
  name: string
  size?: number
  label?: boolean
}) {
  const src = Object.hasOwn(icons, brand) ? icons[brand] : undefined
  if (!src)
    return (
      <span
        className="agent-logo custom-monogram"
        style={{
          width: size,
          height: size,
          fontSize: Math.floor(size * 0.55),
          background: color || 'var(--agent)',
          color: color ? contrastInk(color) : undefined,
        }}
        aria-hidden={!label}
        aria-label={label ? name : undefined}
      >
        {Array.from(name || 'A')[0]?.toUpperCase()}
      </span>
    )
  return (
    <img
      src={src}
      className={
        'agent-logo ' +
        (['opencode', 'copilot', 'openai', 'ollama', 'lmstudio', 'kimi'].includes(brand) ? 'mono-logo' : '')
      }
      alt={label ? name : ''}
      width={size}
      height={size}
    />
  )
}
export function AgentIcon({
  agent,
  size = 20,
  label = false,
}: {
  agent: Agent
  size?: number
  label?: boolean
}) {
  const profile = profileFor(agent)
  return agent === 'codex' ? (
    <span
      className="agent-logo codex"
      style={{ width: size, height: size, maskImage: codexMask }}
      role={label ? 'img' : undefined}
      aria-label={label ? names[agent] : undefined}
      aria-hidden={!label}
    />
  ) : (
    <ServiceIcon
      brand={profile?.brand ?? agent}
      color={profile?.color}
      name={names[agent]}
      label={label}
      size={size}
    />
  )
}
export function Button({
  label,
  children,
  className = '',
  ...rest
}: ComponentProps<'button'> & { label: string }) {
  return (
    <button type="button" aria-label={label} title={label} className={'icon-btn ' + className} {...rest}>
      {children}
    </button>
  )
}
export function Stats({ rows }: { rows: Change[] }) {
  const [plus, minus] = totals(rows)
  return (
    <span className="stats">
      <span>+{plus}</span>
      <span>−{minus}</span>
    </span>
  )
}

interface Option {
  text: string
  icon?: ReactNode
  selected?: boolean
  onSelect: () => void
  danger?: boolean
}
interface MenuProps {
  label: string
  children: ReactNode
  items: Option[] | (() => Option[])
  className?: string
  align?: 'left' | 'right'
  title?: string
}
export function Menu({ label, children, items, className = 'icon-btn', align = 'right', title }: MenuProps) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const toggle = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  function close() {
    setOpen(false)
    toggle.current?.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    if (!open) return
    const { top, bottom, left, right } = toggle.current!.getBoundingClientRect()
    const el = popup.current!
    const x = align === 'right' ? right - el.offsetWidth : left
    const y = bottom + el.offsetHeight + 12 > window.innerHeight ? top - el.offsetHeight - 6 : bottom + 6
    el.style.left = Math.max(8, Math.min(x, window.innerWidth - el.offsetWidth - 8)) + 'px'
    el.style.top = Math.max(8, y) + 'px'
    el.querySelector('button')?.focus({ preventScroll: true })
    function outside(e: Event) {
      if (!el.contains(e.target as Node) && !toggle.current?.contains(e.target as Node)) setOpen(false)
    }
    function dismiss() {
      setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    window.addEventListener('resize', dismiss)
    function scrolled(event: Event) {
      if (event.target instanceof Node && event.target.contains(toggle.current)) dismiss()
    }
    window.addEventListener('scroll', scrolled, true)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      window.removeEventListener('resize', dismiss)
      window.removeEventListener('scroll', scrolled, true)
    }
  }, [open, align])
  return (
    <>
      <button
        type="button"
        ref={toggle}
        className={className}
        title={title || label}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
      >
        {children}
      </button>
      {open &&
        createPortal(
          <div
            className="menu"
            id={id}
            role="menu"
            aria-label={label}
            ref={popup}
            onKeyDown={(e) => {
              if (e.key === 'Escape' || e.key === 'Tab') {
                e.preventDefault()
                close()
                return
              }
              const buttons = Array.from(popup.current!.querySelectorAll('button'))
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                buttons[
                  (buttons.indexOf(e.target as HTMLButtonElement) +
                    (e.key === 'ArrowDown' ? 1 : -1) +
                    buttons.length) %
                    buttons.length
                ]?.focus()
              }
            }}
          >
            {(typeof items === 'function' ? items() : items).map((item, i) => (
              <button
                key={i}
                role="menuitem"
                className={item.danger ? 'danger' : ''}
                onClick={() => {
                  close()
                  item.onSelect()
                }}
              >
                {item.icon}
                <span className="truncate">{item.text}</span>
                {item.selected && <Check size={16} />}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  )
}

export function Modal({
  headingAction,
  title,
  children,
  onClose,
  wide = false,
  className,
}: {
  headingAction?: ReactNode
  title: string
  children: ReactNode
  onClose: () => void
  wide?: boolean
  className?: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    ;(el.querySelector<HTMLElement>('[data-autofocus]') ?? el.querySelector('input'))?.focus()
    return () => {
      el.close()
    }
  }, [])
  const backdrop: MouseEventHandler<HTMLDialogElement> = (e) => {
    if (e.target !== ref.current) return
    const rect = ref.current.getBoundingClientRect()
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom)
      onClose()
  }
  return (
    <dialog
      ref={ref}
      aria-labelledby={id}
      onClick={backdrop}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      className={wide ? 'wide' : className}
    >
      <div className="modal-heading">
        <h2 id={id}>{title}</h2>
        {headingAction}
        <Button label="关闭" onClick={onClose}>
          <X />
        </Button>
      </div>
      {children}
    </dialog>
  )
}

export function useMedia(query: string) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const match = window.matchMedia(query)
    function sync() {
      setMatches(match.matches)
    }
    match.addEventListener('change', sync)
    sync()
    return () => match.removeEventListener('change', sync)
  }, [query])
  return matches
}

export function usePreference<T extends string>(key: string, fallback: T) {
  const [value, set] = useState<T>(() => {
    try {
      return (preferences.getItem('tandem.' + key) as T) || fallback
    } catch {
      return fallback
    }
  })
  useLayoutEffect(() => {
    try {
      preferences.setItem('tandem.' + key, value)
    } catch {
      /* Private window */
    }
  }, [key, value])
  return [value, set] as const
}
