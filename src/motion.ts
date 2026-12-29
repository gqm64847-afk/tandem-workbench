import { flushSync } from 'react-dom'

let running: ViewTransition | undefined
// Only explicit layout commands trigger snapshots. Dragging always follows the pointer.
export function changeLayout(update: () => void) {
  if (
    !document.startViewTransition ||
    document.documentElement.dataset.motion === 'reduced' ||
    matchMedia('(prefers-reduced-motion: reduce)').matches ||
    document.hidden
  ) {
    update()
    return
  }
  running?.skipTransition()
  const transition = document.startViewTransition(() => flushSync(update))
  running = transition
  const interrupt = () => transition.skipTransition()
  document.addEventListener('pointerdown', interrupt, true)
  document.addEventListener('keydown', interrupt, true)
  void transition.ready.catch(() => {})
  void transition.finished.finally(() => {
    document.removeEventListener('pointerdown', interrupt, true)
    document.removeEventListener('keydown', interrupt, true)
    if (running === transition) running = undefined
  })
}
