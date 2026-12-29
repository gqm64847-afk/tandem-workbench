import { names } from './data'
import { relayBody } from '../server/relay-text.mjs'
import {
  Component,
  createContext,
  memo,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import highlight from 'rehype-highlight'
import type { Root, Nodes } from 'mdast'
import {
  ArrowSquareOut,
  ArrowsOutSimple,
  Check,
  Copy,
  FileText,
  FolderOpen,
  ImageBroken,
  MagnifyingGlassPlus,
  MagnifyingGlassMinus,
} from '@phosphor-icons/react'
import { Button, Modal } from './ui'
import { accessMedia } from './native'
import type { Message } from './store'

type Address = { chatId: string; messageId: string }
const Origin = createContext<Address>({ chatId: '', messageId: '' })
const picture = /\.(?:jpe?g|a?png|gif|bmp|webp|avif)$/i
const web = /^https?:\/\/[^\s]/i
const pathLike =
  /^(?:[a-z]:[\\/]|\.?\/|file:\/|sandbox:\/mnt\/data\/|[\w.-]+[\\/])|^[^\\/:*?"<>|\s]+\.(?:tsx?|jsx?|mjs|py|rs|go|css|vue|json|md|txt|pdf|docx|xlsx|pptx|csv|mp4|webm|mov|a?png|jpe?g|gif|webp|avif)(?:#L\d+|:\d+)?$/i
const fileName = (path: string) => {
  try {
    return decodeURIComponent(path).split(/[\\/]/).pop() || path
  } catch {
    return path
  }
}

// Keep the exact chat reference for the local broker. Standard URI normalization
// would percent-encode drive letters, backslashes and non-ASCII filenames.
function fileReferences() {
  return (tree: Root) => {
    const previews = new Set<string>()
    function walk(node: Nodes) {
      if (node.type === 'link' || node.type === 'image') {
        const duplicate = node.type === 'link' && previews.has(node.url)
        if (node.type === 'image') previews.add(node.url)
        node.data = {
          ...node.data,
          hProperties: {
            [node.type === 'link' ? 'href' : 'src']: node.url,
            ...(duplicate ? { 'data-attachment': 'true' } : {}),
          },
        }
        return
      }
      if (!('children' in node) || node.type === 'linkReference') return
      const next: Nodes[] = []
      for (const child of node.children) {
        if (child.type !== 'text' && child.type !== 'inlineCode') {
          walk(child)
          next.push(child)
          continue
        }
        const text = child.value
        function link(ref: string) {
          next.push({
            type: 'link',
            url: ref,
            data: { hProperties: { href: ref } },
            children: [{ type: 'text', value: fileName(ref) }],
          })
        }
        if (child.type === 'inlineCode') {
          if (pathLike.test(text) && !text.includes('\n') && text.includes('.')) link(text)
          else next.push(child)
          continue
        }
        const matches = text.matchAll(
          /(?:^|(?<=[\s（(【\[：，。；、=]))(?:[a-z]:[\\/]|\.\/)[^<>"|\r\n，。！？；、]*?\.[a-z0-9]{1,10}(?:#L\d+(?:C\d+)?|:\d+(?::\d+)?)?(?=$|[\s）)】\]，。！？；、,;])/gim,
        )
        let start = 0
        for (const m of matches) {
          if (m.index > start) next.push({ type: 'text', value: text.slice(start, m.index) })
          link(m[0])
          start = m.index + m[0].length
        }
        if (!start) next.push(child)
        else if (start < text.length) next.push({ type: 'text', value: text.slice(start) })
      }
      node.children = next as typeof node.children
    }
    walk(tree)
  }
}

function useFile(target: string) {
  const { chatId, messageId } = useContext(Origin)
  const [error, setError] = useState('')
  async function show(action: 'open' | 'reveal') {
    setError('')
    try {
      await accessMedia(chatId, messageId, target, action)
    } catch (e) {
      setError((e as Error).message)
    }
  }
  return { show, error }
}
function FileLink({ target, children }: { target: string; children: ReactNode }) {
  const { show, error } = useFile(target)
  return (
    <span className="file-link">
      <button onClick={() => void show('open')} title={'打开 ' + target}>
        <FileText size={16} />
        <span>{children}</span>
      </button>
      <button
        aria-label={'在文件夹中显示 ' + fileName(target)}
        className="locate"
        title="在文件夹中显示"
        onClick={() => void show('reveal')}
      >
        <FolderOpen size={15} />
      </button>
      {error && <small role="alert">{error}</small>}
    </span>
  )
}
function WebLink({ url, children }: { url: string; children: ReactNode }) {
  return (
    <a href={url} title={url} target="_blank" rel="noopener noreferrer">
      {children}
      <ArrowSquareOut size={14} />
    </a>
  )
}

function Picture({ target, label }: { target: string; label: string }) {
  const { chatId, messageId } = useContext(Origin)
  const box = useRef<HTMLSpanElement>(null)
  const [url, setURL] = useState('')
  const [failed, fail] = useState('')
  const [retry, reload] = useState(0)
  const [opened, open] = useState(false)
  const [zoom, setZoom] = useState(false)
  const { show, error } = useFile(target)
  const embedded = target.startsWith('inline:')
  useEffect(() => {
    let disposed = false,
      blob = ''
    setURL('')
    fail('')
    open(false)
    if (web.test(target) || !box.current) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return
        observer.disconnect()
        accessMedia(chatId, messageId, target, 'preview')
          .then((result) => {
            if (disposed) return
            if (!(result instanceof Blob)) throw Error('无法识别图片')
            blob = URL.createObjectURL(result)
            setURL(blob)
          })
          .catch((e) => {
            if (!disposed) fail(e.message)
          })
      },
      { rootMargin: '360px' },
    )
    observer.observe(box.current)
    return () => {
      disposed = true
      observer.disconnect()
      if (blob) URL.revokeObjectURL(blob)
    }
  }, [chatId, messageId, target, retry])
  if (web.test(target)) return <WebLink url={target}>{label || '查看外部图片'}</WebLink>
  return (
    <span ref={box} className="chat-image">
      {failed ? (
        <span className="broken">
          <ImageBroken />
          {label} · {failed}{' '}
          <button type="button" onClick={() => reload((n) => n + 1)}>
            重试
          </button>
        </span>
      ) : url ? (
        <button
          type="button"
          aria-label={'放大图片 ' + label}
          onClick={() => {
            open(true)
            setZoom(false)
          }}
        >
          <img src={url} alt={label} decoding="async" onError={() => fail('图片格式无法预览')} />
          <span className="enlarge">
            <ArrowsOutSimple size={18} />
          </span>
        </button>
      ) : (
        <span className="loading-image">
          <span className="spin" />
          载入图片…
        </span>
      )}
      {opened &&
        url &&
        createPortal(
          <Modal wide title={label || '图片预览'} onClose={() => open(false)}>
            <div className={'image-canvas' + (zoom ? ' zoom' : '')}>
              <button onClick={() => setZoom(!zoom)} aria-label={zoom ? '适应窗口' : '原始尺寸'}>
                <img src={url} alt={label} />
              </button>
            </div>
            <div className="image-actions">
              <Button label={zoom ? '适应窗口' : '原始尺寸'} onClick={() => setZoom(!zoom)}>
                {zoom ? <MagnifyingGlassMinus /> : <MagnifyingGlassPlus />}
              </Button>
              {!embedded && (
                <>
                  <button onClick={() => void show('reveal')}>
                    <FolderOpen />
                    显示位置
                  </button>
                  <button onClick={() => void show('open')}>
                    <ArrowSquareOut />
                    打开原图
                  </button>
                </>
              )}
              {error && <small role="alert">{error}</small>}
            </div>
          </Modal>,
          document.body,
        )}
    </span>
  )
}

function Source({ children }: { children?: ReactNode }) {
  const el = useRef<HTMLPreElement>(null)
  const [state, setState] = useState('')
  const [lang, language] = useState('')
  useEffect(() => {
    language(el.current?.firstElementChild?.className.match(/language-([\w#+.-]+)/)?.[1] || '代码')
  }, [children])
  return (
    <div className="source-block">
      <div>
        <span>{lang}</span>
        <button
          onClick={async () => {
            try {
              await navigator.clipboard.writeText((el.current?.textContent || '').replace(/\n$/, ''))
              setState('已复制')
            } catch {
              setState('复制失败')
            }
            setTimeout(() => setState(''), 1500)
          }}
        >
          {state === '已复制' ? <Check size={15} /> : <Copy size={15} />}
          {state || '复制代码'}
        </button>
      </div>
      <pre ref={el}>{children}</pre>
    </div>
  )
}

const components: Components = {
  pre: Source,
  br: () => null,
  table: ({ children }) => (
    <div className="md-table">
      <table>{children}</table>
    </div>
  ),
  a: ({ href, children, node }) => {
    if (!href) return <>{children}</>
    if (web.test(href)) return <WebLink url={href}>{children}</WebLink>
    if (!pathLike.test(href) && /^[a-z][a-z\d+.-]*:|^#|^\/\//i.test(href)) return <>{children}</>
    if (picture.test(href) && !node?.properties?.['data-attachment'])
      return <Picture target={href} label={fileName(href)} />
    return <FileLink target={href}>{children}</FileLink>
  },
  img: ({ src, alt }) =>
    typeof src === 'string' && src ? <Picture target={src} label={alt || fileName(src)} /> : null,
}
class SafeMarkdown extends Component<{ text: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? (
      <div style={{ whiteSpace: 'pre-wrap' }}>{this.props.text}</div>
    ) : (
      this.props.children
    )
  }
}

const MarkdownText = memo(function MarkdownText({ text }: { text: string }) {
  return (
    <Markdown
      components={components}
      urlTransform={(v) => v}
      remarkPlugins={[remarkGfm, fileReferences]}
      rehypePlugins={text.length <= 100000 ? [highlight] : []}
    >
      {text}
    </Markdown>
  )
})
export const MessageBody = memo(function MessageBody({
  chatId,
  message,
}: {
  chatId: string
  message: Message
}) {
  const text = relayBody(message, message.relay ? names[message.relay.from] : undefined)
  return (
    <Origin.Provider value={{ chatId, messageId: message.id }}>
      <div className="md">
        {message.images?.map(({ ref, alt }) => (
          <Picture key={ref} target={ref} label={alt} />
        ))}
        {text && (
          <SafeMarkdown text={text}>
            <MarkdownText text={text} />
          </SafeMarkdown>
        )}
      </div>
    </Origin.Provider>
  )
})
