// Use deterministic heights for large lists. A snippet has room for two
// lines. Keeping prefix offsets lets keyboard jumps bypass intervening rows.
export const rowGap = 2
export function searchOffsets(rows: { hit?: unknown; draft: string }[]) {
  const offsets = new Float64Array(rows.length + 1)
  for (let i = 0; i < rows.length; i++) {
    const height = rows[i].hit || rows[i].draft ? 106 : 66
    offsets[i + 1] = offsets[i] + height + rowGap
  }
  return offsets
}

export function rowAt(offsets: Float64Array, top: number) {
  let first = 0
  let last = offsets.length - 1
  while (first < last) {
    const pivot = (first + last) >>> 1
    if (offsets[pivot + 1] <= top) first = pivot + 1
    else last = pivot
  }
  return Math.min(first, offsets.length - 2)
}

// Overscan both ways and retain the active descendant for assistive tech
// even when the mouse wheel scrolls it far outside the visible window.
export function renderIndices(offsets: Float64Array, top: number, active: number) {
  const count = offsets.length - 1
  const first = count <= 32 ? 0 : Math.max(0, rowAt(offsets, top) - 6)
  const end = count <= 32 ? count : Math.min(count, rowAt(offsets, top + 720) + 7)
  const rows = Array.from({ length: end - first }, (_, i) => first + i)
  if (active >= 0 && active < first) rows.unshift(active)
  else if (active >= end && active < count) rows.push(active)
  return rows
}
