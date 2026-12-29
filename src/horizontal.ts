import { useLayoutEffect, useRef, useState } from 'react'

// A conventional mouse should reach the same off-screen agents as a touchpad.
// At either end, give scrolling back to the surrounding surface.
export function useHorizontal(key: string, follow = false, controls = false) {
  const ref = useRef<HTMLDivElement>(null)
  const [edges, set] = useState({ back: false, next: false })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    function measure() {
      if (!el) return
      if (follow) {
        const picked = el.querySelector<HTMLElement>('[aria-pressed=true]')
        if (picked && el.scrollWidth > el.clientWidth) {
          const view = el.getBoundingClientRect(),
            item = picked.getBoundingClientRect()
          if (item.left < view.left) el.scrollLeft -= view.left - item.left + 8
          else if (item.right > view.right) el.scrollLeft += item.right - view.right + 8
        }
      }
      check()
    }
    function check() {
      if (!el || !controls) return
      const back = el.scrollLeft > 1
      const next = el.scrollLeft + el.clientWidth < el.scrollWidth - 1
      set((old) => (old.back === back && old.next === next ? old : { back, next }))
    }
    function wheel(e: WheelEvent) {
      if (!el || e.ctrlKey || e.shiftKey || e.deltaX || !e.deltaY) return
      const before = el.scrollLeft
      el.scrollLeft += e.deltaY * (e.deltaMode === 1 ? 24 : 1)
      if (el.scrollLeft !== before) e.preventDefault()
    }
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    if (controls) for (const item of el.children) observer.observe(item)
    el.addEventListener('wheel', wheel, { passive: false })
    el.addEventListener('scroll', check)
    measure()
    return () => {
      observer.disconnect()
      el.removeEventListener('wheel', wheel)
      el.removeEventListener('scroll', check)
    }
  }, [key, follow, controls])
  function move(direction: number) {
    const el = ref.current
    if (!el) return
    const reduced =
      document.documentElement.dataset.motion === 'reduced' ||
      matchMedia('(prefers-reduced-motion: reduce)').matches
    el.scrollBy({
      left: direction * Math.max(100, el.clientWidth * 0.72),
      behavior: reduced ? 'instant' : 'smooth',
    })
  }
  return { ref, ...edges, move }
}
