import { useCallback, useLayoutEffect, useRef, type RefObject, type KeyboardEvent } from 'react'

type Frame = { value: string; start: number; end: number }
type Caret = { start: number; end: number }
const read = (area: HTMLTextAreaElement): Frame => ({
  value: area.value,
  start: area.selectionStart,
  end: area.selectionEnd,
})

// Chromium has one undo manager for the entire document. In a split view
// native Undo can jump focus and delete a change in the opposite pane.
export function createEdits(initial: string) {
  let text = initial
  let prior: Frame[] = []
  let next: Frame[] = []
  let lastType = ''
  let lastTime = 0
  let lastEnd = -1

  function push(list: Frame[], frame: Frame) {
    list.push(frame)
    let cost = 0
    for (let i = list.length - 1; i >= 0; i--) {
      cost += list[i].value.length
      if (list.length - i > 80 || cost > 1024 * 1024) {
        list.splice(0, i + 1)
        break
      }
    }
  }
  function boundary() {
    lastType = ''
  }
  return {
    boundary,
    sync(value: string) {
      if (value === text) return
      text = value
      prior = []
      next = []
      boundary()
    },
    record(before: Frame | undefined, after: Frame, type: string, now: number) {
      if (text === after.value) return
      const start = before?.value === text ? before : { value: text, start: text.length, end: text.length }
      const grouped =
        type &&
        lastType === type &&
        (type === 'composition' ||
          (now - lastTime < 750 &&
            start.start === start.end &&
            start.start === lastEnd &&
            ['insertText', 'deleteContentBackward', 'deleteContentForward'].includes(type)))
      if (!grouped) push(prior, start)
      next = []
      lastType = type
      lastEnd = after.end
      lastTime = now
      text = after.value
    },
    move(current: Frame, redo: boolean) {
      boundary()
      if (current.value !== text) return
      const target = (redo ? next : prior).pop()
      if (target) {
        push(redo ? prior : next, current)
        text = target.value
      }
      return target
    },
  }
}

export function useComposerHistory(
  input: RefObject<HTMLTextAreaElement | null>,
  key: string,
  draft: string,
  update: (value: string, at: number) => void,
) {
  const history = useRef<ReturnType<typeof createEdits> | null>(null)
  const before = useRef<{ frame: Frame; type: string } | undefined>(undefined)
  const composing = useRef(false)
  const restore = useRef<Caret | null>(null)
  const refocus = useRef<{ id: string; caret: Caret } | null>(null)
  const callback = useRef(update)
  // React detaches the old ref before removing the editor. At the next
  // layout effect document.activeElement may already point at the body.
  const attach = useCallback(
    (area: HTMLTextAreaElement | null) => {
      const old = input.current
      if (!area && old && old === document.activeElement)
        refocus.current = {
          id: old.dataset.chat || '',
          caret: { start: old.selectionStart, end: old.selectionEnd },
        }
      input.current = area
    },
    [input],
  )
  function step(redo: boolean) {
    const area = input.current
    if (!area || document.activeElement !== area || composing.current) return
    const frame = history.current?.move(read(area), redo)
    if (!frame) return
    restore.current = { start: frame.start, end: frame.end }
    callback.current(frame.value, frame.start)
  }
  useLayoutEffect(() => {
    const area = input.current
    history.current = createEdits(draft)
    composing.current = false
    before.current = undefined
    restore.current = null
    if (!area) return
    const focus = refocus.current
    refocus.current = null
    if (focus && focus.id === area.dataset.chat && area.getClientRects().length) {
      area.focus({ preventScroll: true })
      restore.current = focus.caret
    }
    function capture(e: InputEvent) {
      if (!area || document.activeElement !== area) return
      if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
        if (e.cancelable && !composing.current) {
          e.preventDefault()
          step(e.inputType === 'historyRedo')
        }
        return
      }
      const block = e.inputType === 'insertText' && (e.data?.length ?? 0) > 1
      before.current = { frame: read(area), type: block ? 'insertBlock' : e.inputType }
    }
    function begin() {
      composing.current = true
      history.current?.boundary()
    }
    function end() {
      composing.current = false
      history.current?.boundary()
    }
    // Menu and mouse-driven undo can target the last edited field. Capture
    // it at document level, only when this pane owns the focused editor.
    document.addEventListener('beforeinput', capture, true)
    function point() {
      history.current?.boundary()
    }
    area.addEventListener('pointerdown', point)
    area.addEventListener('compositionstart', begin)
    area.addEventListener('compositionend', end)
    area.addEventListener('blur', end)
    return () => {
      document.removeEventListener('beforeinput', capture, true)
      area.removeEventListener('pointerdown', point)
      area.removeEventListener('compositionstart', begin)
      area.removeEventListener('compositionend', end)
      area.removeEventListener('blur', end)
    }
  }, [key, input])
  useLayoutEffect(() => {
    callback.current = update
    history.current?.sync(draft)
    const cursor = restore.current
    if (cursor && input.current) input.current.setSelectionRange(cursor.start, cursor.end)
    restore.current = null
  })
  return {
    attach,
    change(area: HTMLTextAreaElement) {
      const event = before.current
      before.current = undefined
      history.current?.record(
        event?.frame,
        read(area),
        composing.current ? 'composition' : event?.type || '',
        performance.now(),
      )
      update(area.value, area.selectionStart)
    },
    handle(e: KeyboardEvent<HTMLTextAreaElement>) {
      if (/^(Arrow|Home|End|Page)/.test(e.key) && !composing.current) history.current?.boundary()
      if (
        !(e.ctrlKey || e.metaKey) ||
        e.altKey ||
        e.nativeEvent.isComposing ||
        composing.current ||
        e.keyCode === 229
      )
        return false
      const key = e.key.toLowerCase()
      if (key !== 'z' && key !== 'y' && e.code !== 'KeyZ' && e.code !== 'KeyY') return false
      e.preventDefault()
      e.stopPropagation()
      step(e.shiftKey || key === 'y' || e.code === 'KeyY')
      return true
    },
  }
}
