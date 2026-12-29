import { useLayoutEffect, useRef, useState } from 'react'
import { usePreference } from './ui'

const clamp = (ratio: number, min: number) => Math.max(min, Math.min(100 - min, ratio))

type Grip = {
  pointer: number
  start: number
  initial: number
  available: number
  next: number
  frame: number
  moved: boolean
}

export function Divider() {
  const ref = useRef<HTMLDivElement>(null)
  const [ratio, save] = usePreference('ratio', '50' as string)
  const [minimum, setMinimum] = useState(35)
  const grip = useRef<Grip | null>(null)
  const value = clamp(Number(ratio) || 50, minimum)
  useLayoutEffect(() => {
    const handle = ref.current!
    const container = handle.parentElement!
    const measure = () => {
      const available = container.clientWidth - handle.offsetWidth
      setMinimum(Math.min(48, Math.max(33, 37300 / available)))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    return () => {
      observer.disconnect()
      if (grip.current) cancelAnimationFrame(grip.current.frame)
    }
  }, [])
  useLayoutEffect(() => {
    ref.current!.parentElement!.style.setProperty('--ratio', String(value))
  }, [value])
  function grab(handle: HTMLDivElement, pointer: number, x: number) {
    if (grip.current) return
    handle.setPointerCapture(pointer)
    grip.current = {
      pointer,
      start: x,
      initial: value,
      available: handle.parentElement!.clientWidth - handle.offsetWidth,
      next: value,
      frame: 0,
      moved: false,
    }
  }
  useLayoutEffect(() => {
    const el = ref.current!
    // While snapshots are visible Chromium may retarget a real press to
    // <html>. Capture it on the actual gutter, never as a page selection.
    function takeOver(event: PointerEvent) {
      if (event.target !== document.documentElement || event.button !== 0 || grip.current) return
      const r = el.getBoundingClientRect()
      if (
        event.clientX < r.left ||
        event.clientX > r.right ||
        event.clientY < r.top ||
        event.clientY > r.bottom
      )
        return
      event.preventDefault()
      grab(el, event.pointerId, event.clientX)
    }
    document.addEventListener('pointerdown', takeOver, true)
    return () => document.removeEventListener('pointerdown', takeOver, true)
  }, [value])
  function paint(n: number) {
    const handle = ref.current!
    handle.parentElement!.style.setProperty('--ratio', String(n))
    // Restore anchors in the same animation frame as the width change. A
    // just-interrupted view transition may defer ResizeObserver for a frame.
    handle.parentElement!.dispatchEvent(new Event('tandem:resize'))
    handle.setAttribute('aria-valuenow', String(Math.round(n)))
    handle.setAttribute('aria-valuetext', '左栏占 ' + Math.round(n) + '%')
  }
  const update = (n: number) => {
    const final = Number(clamp(n, minimum).toFixed(4))
    paint(final)
    save(String(final))
  }
  function release() {
    if (grip.current) cancelAnimationFrame(grip.current.frame)
    grip.current = null
    ref.current?.classList.remove('dragging')
  }
  return (
    <div
      ref={ref}
      role="separator"
      className="divider"
      title="拖动或点击调整分屏比例，按 Enter 等分"
      aria-label="调整两栏宽度"
      aria-orientation="vertical"
      tabIndex={0}
      aria-valuemin={Math.round(minimum)}
      aria-valuemax={Math.round(100 - minimum)}
      aria-valuenow={Math.round(value)}
      aria-valuetext={'左栏占 ' + Math.round(value) + '%'}
      onKeyDown={(e) => {
        if (!['ArrowLeft', 'ArrowRight', 'Enter', 'Home', 'End'].includes(e.key)) return
        e.preventDefault()
        if (e.key === 'Enter') update(50)
        else if (e.key === 'Home') update(minimum)
        else if (e.key === 'End') update(100 - minimum)
        else update(value + (e.key === 'ArrowLeft' ? -2 : 2))
      }}
      onPointerDown={(e) => {
        if (e.button !== 0 || grip.current) return
        e.preventDefault()
        e.currentTarget.focus({ preventScroll: true })
        grab(e.currentTarget, e.pointerId, e.clientX)
      }}
      onPointerMove={(e) => {
        const drag = grip.current
        if (!drag || drag.pointer !== e.pointerId) return
        const dx = e.clientX - drag.start
        if (!drag.moved && Math.abs(dx) < 3) return
        if (!drag.moved) e.currentTarget.classList.add('dragging')
        drag.moved = true
        // Preserve grab offset and sub-percent precision. Batch pointer events
        // into one CSS change per frame and only persist the final ratio.
        drag.next = clamp(drag.initial + (dx * 100) / drag.available, minimum)
        if (!drag.frame)
          drag.frame = requestAnimationFrame(() => {
            drag.frame = 0
            paint(drag.next)
          })
      }}
      onPointerUp={(e) => {
        const drag = grip.current
        if (!drag || drag.pointer !== e.pointerId) return
        release()
        update(drag.moved ? drag.next : value === 50 ? 60 : value > 50 ? 40 : 50)
      }}
      onLostPointerCapture={(e) => {
        if (grip.current?.pointer !== e.pointerId) return
        release()
        paint(value)
      }}
    />
  )
}
