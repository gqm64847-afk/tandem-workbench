'use strict'
const { existsSync, readdirSync, statSync } = require('node:fs')
const {
  posix: { delimiter, join },
  isAbsolute,
} = require('node:path')

// Desktop sessions do not normally inherit the user's shell configuration.
// Resolve common installations without executing startup scripts.
function desktopPath(home, inherited = '', platform = process.platform) {
  if (platform === 'win32') return inherited
  const extra = [
    '.local/bin',
    '.npm-global/bin',
    '.volta/bin',
    '.bun/bin',
    '.cargo/bin',
    '.nvm/current/bin',
    '.fnm/current/bin',
    '.asdf/shims',
    '.local/share/mise/shims',
    '.opencode/bin',
    '.local/share/pnpm',
    'Library/pnpm',
    '.antigravity/antigravity/bin',
    '.antigravity/bin',
  ].map((p) => join(home, p))
  extra.push(
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/opt/local/bin',
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
    '/snap/bin',
  )
  for (const [base, suffix] of [
    ['.nvm/versions/node', 'bin'],
    ['.local/share/fnm/node-versions', 'installation/bin'],
    ['.local/share/mise/installs/node', 'bin'],
  ]) {
    const dir = join(home, base)
    try {
      for (const v of readdirSync(dir)
        .filter((n) => /^v?\d+(\.\d+){0,2}$/.test(n))
        .sort((a, b) => b.localeCompare(a, 'en', { numeric: true })))
        extra.push(join(dir, v, suffix))
    } catch {}
  }
  return Array.from(
    new Set(
      [...inherited.split(delimiter), ...extra].filter(
        (p) => p.startsWith('/') && !p.includes(delimiter) && !/[\r\n\0]/.test(p),
      ),
    ),
  ).join(delimiter)
}

function validURL(value) {
  return (
    typeof value === 'string' &&
    /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/\?launch=[\w-]{43}$/.test(value) &&
    Number(value.split(':')[2].split('/')[0]) <= 65535
  )
}

function windowOptions(saved, displays) {
  const initial = { width: 1400, height: 890 }
  if (!saved || !['x', 'y', 'width', 'height'].every((k) => Number.isSafeInteger(saved[k]))) return initial
  const { x, y, width, height } = saved
  if (width < 460 || height < 400 || width > 16000 || height > 12000) return initial
  const visible = displays.some(
    ({ workArea: r }) =>
      x + width >= r.x + 120 && x <= r.x + r.width - 120 && y >= r.y - 5 && y < r.y + r.height - 70,
  )
  return visible ? { x, y, width, height } : initial
}
function existingProject(value, home) {
  try {
    if (value && isAbsolute(value) && existsSync(value) && statSync(value).isDirectory()) return value
  } catch {}
  return home
}
module.exports = { desktopPath, validURL, windowOptions, existingProject }
