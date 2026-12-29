import { spawn } from 'node:child_process'
import { constants, existsSync } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'

const LIMIT = 16 * 1024 * 1024
const windows = process.platform === 'win32'
const raster = new Map([
  ['png', 'image/png'],
  ['apng', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['gif', 'image/gif'],
  ['bmp', 'image/bmp'],
  ['webp', 'image/webp'],
  ['avif', 'image/avif'],
])
const documents = new Set(
  'pdf docx xlsx pptx mp4 m4v mkv mov webm avi wmv mpg mpeg wav ogg flac mp3 m4a aac'.split(' '),
)
const plain = new Set('txt md markdown rst csv tsv log'.split(' '))
const externalSource = new Set('py ts tsx js jsx mjs css go rs java kt c cpp h cs vue swift'.split(' '))
// These are sent to a fixed text editor, never to the platform's file association.
const source = new Set(
  (
    'ts tsx jsx js mjs cjs css scss sass less vue svelte html htm svg xml json jsonl yaml yml ' +
    'toml ini sql graphql go rs java kt swift c cpp h hpp cs cc cpp cxx py pyw ipynb rb php lua dart scala r'
  ).split(' '),
)
const forbiddenName =
  /^(?:\.(?!tmp$|output$)|windows$|winnt$|system32$|syswow64$|programdata$|program files(?: \(x86\))?$|local state$|login data$|web data$|keychain|keyrings?|id_(?:rsa|dsa|ecdsa|ed25519)|authorized_keys|known_hosts|ssh_host_|session_index\.|rollout-.*\.jsonl$|ntuser\.)/i
const secrets =
  /(?:^|[_.\s-])(?:api[_.-]?keys?|auth(?:entication)?|credentials?|cookies?|passw(?:or)?ds?|secrets?|private[_.-]?keys?|tokens?|keychains?|wallets?|keystore|oauth|bearer)(?:[_.\s-]|$)/i
const device = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])(?:\.|$)/i
const unsafe = /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069<>"|?*]/

class MediaError extends Error {}
const check = (ok, message = '这条消息没有引用该文件。') => {
  if (!ok) throw new MediaError(message)
}

// A request must carry exactly the target from the visible message, not a
// substring of a path, a link's label, or an unrelated file under the same cwd.
function references(text, ref) {
  let found = false
  const link = /!?\[[^\]\n]{0,1024}\]\(\s*(<[^>\n]{1,4096}>|(?:[^()\n\\]|\\.|(?:\([^()\n]*\)))+?)\s*\)/g
  const rest = text.replace(link, (_, target) => {
    const raw = target
      .trim()
      .replace(/\s+(?:"[^"]*"|'[^']*')$/, '')
      .replace(/^<(.+)>$/, '$1')
    if (raw === ref || raw.replace(/\\([() ])/g, '$1') === ref) found = true
    return ' '
  })
  if (found) return true
  for (const line of rest.split('\n')) {
    if (line.trim() === ref) return true
    for (const match of line.matchAll(/`([^`]+)`|"([^"]+)"|'([^']+)'|<([^<>]+)>/g)) {
      if (match.slice(1).includes(ref)) return true
    }
    if (!/[\\/.]/.test(ref)) continue
    let from = 0
    while (from < line.length) {
      const i = line.indexOf(ref, from)
      if (i === -1) break
      const end = i + ref.length
      if (
        (!i || /[\s（(【\[：，。；、=]/.test(line[i - 1])) &&
        (end === line.length || /[\s）)】\]，。！？；、,;]/.test(line[end]))
      )
        return true
      from = end
    }
  }
  return false
}

function checkName(name) {
  const normalAuthCode = /^auth\.(?:tsx?|jsx?|mjs|py|rs|go|cs|java|cpp|vue)$/i.test(name)
  check(
    !unsafe.test(name) &&
      !name.includes(':') &&
      !/[ .]$/.test(name) &&
      !device.test(name) &&
      !forbiddenName.test(name) &&
      (normalAuthCode || !secrets.test(name)),
    '该路径受保护，不能在工作台打开。',
  )
}

function resolveRef(ref, cwd) {
  let target = decodeURIComponent(ref).replaceAll('\\', '/')
  check(target && !unsafe.test(target) && !target.startsWith('//'), '仅支持本地文件。')
  if (/^file:/i.test(target)) {
    check(
      /^file:(?:\/{1,3}(?!\/)|[a-z]:\/)/i.test(target) && !/^file:\/\/[^/]/i.test(target),
      '仅支持本地文件。',
    )
    target = target.replace(/^file:(?:\/\/)?/i, '')
    check(target.startsWith('/') || /^[a-z]:\//i.test(target), '文件路径无效。')
  }
  target = target.replace(/^sandbox:(?=\/mnt\/data\/)/, '').replace(/^\/(?=[a-z]:\/)/i, '')
  target = target.replace(/(?:#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?|:\d+(?::\d+)?)$/i, '')
  check(target && !target.startsWith('//') && !target.split('/').includes('..'), '仅支持本地文件。')
  const root = typeof cwd === 'string' ? cwd.replace(/^\\\\\?\\(?=[a-z]:)/i, '') : ''
  const localRoot = (windows ? /^[a-z]:[\\/]/i : /^\/(?!\/)/).test(root)
  if (windows && target.startsWith('/')) check(target.startsWith('/mnt/data/'), '文件路径无效。')
  if (!windows) check(!/^[a-z]:/i.test(target), '文件路径无效。')
  const relative = !path.isAbsolute(target)
  check(!relative || localRoot, '此会话没有可用的本地项目目录。')
  check(!target.replace(/^[a-z]:\//i, '').includes(':'), '文件路径无效。')
  const file = relative ? path.resolve(root, target) : path.resolve(target)
  const offset = localRoot ? path.relative(root, file) : '..'
  const inWorkspace = !path.isAbsolute(offset) && offset !== '..' && !offset.startsWith('..' + path.sep)
  return { file, inWorkspace }
}

// Only recognized raster artifact locations may cross a hidden provider folder.
// For Antigravity the enclosing conversation must match the displayed message.
function checkPath(file, home, row) {
  const { root } = path.parse(file)
  check(root && root !== file && (!windows || /^[a-z]:\\$/i.test(root)), '仅支持本地文件。')
  const segments = file.slice(root.length).split(path.sep)
  const parts = path.relative(home, file).split(path.sep)
  const prefix = (n) => {
    const value = parts.slice(0, n).join('/')
    return windows ? value.toLowerCase() : value
  }
  const artifact =
    parts.length >= 5 &&
    row?.agent === 'agy' &&
    ['.gemini/antigravity/brain', '.gemini/antigravity-cli/brain'].includes(prefix(3)) &&
    /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(parts[3]) &&
    parts[3].toLowerCase() === row.sessionId?.toLowerCase()
  const cache =
    artifact || (parts.length >= 3 && ['.codex/generated_images', '.claude/image-cache'].includes(prefix(2)))
  if (cache) {
    check(
      raster.has(path.extname(file).slice(1).toLowerCase()) &&
        !parts.slice(2).some((name) => name.startsWith('.')),
      '此目录仅支持查看图片。',
    )
  }
  const exception = cache ? segments.length - parts.length : -1
  segments.forEach((name, index) => {
    if (index !== exception) checkName(name)
  })
  return { root, segments, cache }
}

async function localFile(file, row) {
  const home = os.homedir()
  const { root, segments, cache } = checkPath(file, home, row)
  let current = root
  let stat
  for (const name of segments) {
    current = path.join(current, name)
    stat = await lstat(current)
    check(!stat.isSymbolicLink(), '不能打开链接或重定向目录。')
  }
  check(stat?.isFile() || stat?.isDirectory(), '文件不可用。')
  const canonical = await realpath(file)
  if (windows) check(/^[a-z]:\\/i.test(canonical), '仅支持本地文件。')
  const checked = checkPath(canonical, cache ? await realpath(home) : home, row)
  check(cache === checked.cache && (!cache || stat.isFile()), '文件不可用。')
  check(stat.isDirectory() || stat.nlink === 1, '不能打开链接文件。')
  return { stat, canonical, cache }
}

function verifyImage({ data, mime }) {
  check(Buffer.isBuffer(data) && data.length && data.length <= LIMIT, '图片为空或超过 16 MB。')
  const ascii = (a, b) => data.toString('latin1', a, b)
  const valid = {
    'image/png': data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')),
    'image/jpeg': ascii(0, 3) === '\xff\xd8\xff',
    'image/gif': /^GIF8[79]a$/.test(ascii(0, 6)),
    'image/bmp': ascii(0, 2) === 'BM' && data.length >= 26,
    'image/webp': ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP',
    'image/avif': /^ftypavi[fs]$/.test(ascii(4, 12)),
  }
  check(valid[mime] === true, '图片格式不受支持或文件已损坏。')
  return { data, mime }
}

async function readImage(file, stat, mime) {
  check(mime, '请在系统应用中查看此文件。')
  check(stat.size > 0 && stat.size <= LIMIT, '图片为空或超过 16 MB。')
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
  try {
    const current = await handle.stat()
    check(
      current.isFile() && stat.ino === current.ino && stat.dev === current.dev && stat.size === current.size,
      '文件已变更，请重试。',
    )
    const data = Buffer.alloc(stat.size)
    let pos = 0
    while (pos < data.length) {
      const { bytesRead } = await handle.read(data, pos, data.length - pos, pos)
      check(bytesRead, '文件已变更，请重试。')
      pos += bytesRead
    }
    return verifyImage({ data, mime })
  } finally {
    await handle.close()
  }
}

function launch(file, mode) {
  const system = process.env.SystemRoot || 'C:\\Windows'
  const [app, args] = windows
    ? mode === 'edit'
      ? [path.join(system, 'System32', 'notepad.exe'), [file]]
      : [path.join(system, 'explorer.exe'), mode === 'reveal' ? ['/select,', file] : [file]]
    : process.platform === 'darwin'
      ? ['/usr/bin/open', mode === 'reveal' ? ['-R', file] : mode === 'edit' ? ['-t', file] : [file]]
      : mode === 'edit'
        ? [
            ['gnome-text-editor', 'kate', 'xed', 'mousepad', 'pluma', 'gedit']
              .map((name) => '/usr/bin/' + name)
              .find(existsSync) || '/usr/bin/gedit',
            [file],
          ]
        : ['/usr/bin/xdg-open', [mode === 'reveal' ? path.dirname(file) : file]]
  return new Promise((resolve, reject) => {
    const child = spawn(app, args, { shell: false, detached: true, stdio: 'ignore' })
    child.once('error', () => reject(new MediaError('无法打开本地查看器。')))
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}

export async function mediaFor({ row, records, messages, messageId, ref, action }, openViewer = launch) {
  try {
    check(typeof messageId === 'string' && messageId && Array.isArray(messages))
    check(typeof ref === 'string' && ref.trim() === ref && ref.length > 0 && ref.length <= 4096)
    check(['preview', 'open', 'reveal'].includes(action), '不支持的文件操作。')
    const message = messages.find((entry) => entry.id === messageId)
    check(message && (message.role === 'user' || message.role === 'assistant'))
    if (ref.startsWith('inline:')) {
      check(action === 'preview', '内嵌图片只能在工作台内预览。')
      check(message.images?.some((image) => image.ref === ref))
      const image = await records.inlineImage(row, messageId, ref)
      check(image, '找不到内嵌图片，请刷新对话。')
      return verifyImage(image)
    }
    const changed =
      action !== 'preview' &&
      Array.isArray(message.changes) &&
      message.changes.some((change) => change?.path === ref)
    check(changed || (typeof message.text === 'string' && references(message.text, ref)))
    const { file, inWorkspace } = resolveRef(ref, row?.cwd)
    const { stat, canonical, cache } = await localFile(file, row)
    const ext = path.extname(canonical).slice(1).toLowerCase()
    const folder = stat.isDirectory()
    const edit = plain.has(ext) || (inWorkspace ? source : externalSource).has(ext)
    const mime = raster.get(ext)
    check(folder || edit || mime || documents.has(ext), '不支持此文件类型。')
    if (action === 'preview' || cache) {
      const image = await readImage(canonical, stat, !folder && mime)
      if (action === 'preview') return image
    }
    await openViewer(canonical, action === 'reveal' ? 'reveal' : edit && !folder ? 'edit' : 'open')
    return { ok: true }
  } catch (error) {
    if (error instanceof MediaError) throw error
    throw new MediaError('文件不存在、已移动或不可访问。')
  }
}
