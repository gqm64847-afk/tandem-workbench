const images: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
}
const texts =
  'txt md markdown rst csv tsv log json jsonl yaml yml toml ini xml html htm svg css scss sass less js jsx mjs cjs ts tsx vue svelte sql graphql go rs java kt swift c cpp h hpp cc cxx cs py ipynb rb php lua dart scala r diff patch tex'.split(
    ' ',
  )
export const extension = (name: string) => (name.includes('.') ? name.split('.').pop()!.toLowerCase() : '')
export const picture = (file: File) =>
  Object.hasOwn(images, extension(file.name)) ? images[extension(file.name)] : ''
export const isText = (file: File) => texts.includes(extension(file.name))
export const sizeOf = (size: number) => {
  if (size < 1024) return size + ' B'
  const unit = Math.min(5, Math.floor(Math.log(size) / Math.log(1024)))
  const value = size / 1024 ** unit
  return (
    (unit === 1 ? Math.ceil(value) : value.toFixed(value >= 100 ? 1 : 2)) +
    ' ' +
    ['B', 'KB', 'MB', 'GB', 'TB', 'PB'][unit]
  )
}
export function addFiles(existing: File[], incoming: File[]) {
  const added: File[] = []
  const names = new Set(existing.map((f) => f.name.toLowerCase()))
  const seen = new Set(existing.map((f) => [f.name.toLowerCase(), f.size, f.lastModified].join('|')))
  const suffixes = new Map<string, number>()
  let reason = ''
  for (const item of incoming) {
    const key = [item.name.toLowerCase(), item.size, item.lastModified].join('|')
    if (seen.has(key)) {
      reason = '已跳过同名重复文件'
      continue
    }
    let name = item.name
    const dot = name.lastIndexOf('.')
    const base = dot > 0 ? name.slice(0, dot) : name
    const tail = dot > 0 ? name.slice(dot) : ''
    let number = suffixes.get(item.name.toLowerCase()) ?? 2
    while (names.has(name.toLowerCase())) {
      const suffix = ' (' + number++ + ')'
      name = base.slice(0, Math.max(1, 255 - tail.length - suffix.length)) + suffix + tail
    }
    suffixes.set(item.name.toLowerCase(), number)
    names.add(name.toLowerCase())
    added.push(
      name === item.name
        ? item
        : new File([item], name, { lastModified: item.lastModified, type: item.type }),
    )
  }
  return { added, reason }
}
export async function encodeAttachment(file: File) {
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    const fail = () => reject(new Error('读取「' + file.name + '」失败，请重新添加。'))
    reader.onerror = fail
    reader.onabort = fail
    reader.onload = () =>
      typeof reader.result === 'string'
        ? resolve(reader.result.slice(reader.result.indexOf(',') + 1))
        : fail()
    reader.readAsDataURL(file)
  })
  return {
    name: file.name,
    type: picture(file) || (file.type.length <= 128 && file.type) || 'application/octet-stream',
    data,
  }
}
