let previous: {
  sessionId: string
  position?: { x: number; bottom: number }
  keepFocus: boolean
  time: number
} | undefined

const canMove = (element: HTMLElement) =>
  !document.hidden && !element.closest('[data-ime-open], [data-ime-compact]') &&
  window.matchMedia('(prefers-reduced-motion: no-preference)').matches

export const rememberComposerHandoff = (sessionId: string, element: HTMLElement, isMobile: boolean) => {
  const keepFocus = !isMobile && element.contains(document.activeElement)
  let position: { x: number; bottom: number } | undefined
  if (canMove(element) && !element.querySelector('[data-editor-expanded]')) {
    const { x, width, bottom } = element.getBoundingClientRect()
    position = { x: x + width / 2, bottom }
  }
  if (position || keepFocus) {
    previous = { sessionId, position, keepFocus, time: performance.now() }
  }
}

export const applyComposerHandoff = (sessionId: string, element: HTMLElement, editor: HTMLTextAreaElement | null) => {
  if (previous?.sessionId !== sessionId) {
    return undefined
  }
  const start = previous
  previous = undefined
  if (performance.now() - start.time > 300) {
    return undefined
  }
  if (start.keepFocus && document.activeElement === document.body) {
    editor?.focus({ preventScroll: true })
  }
  if (!start.position || !canMove(element) || !element.animate) {
    return undefined
  }
  const { x, width, bottom } = element.getBoundingClientRect()
  const scale = element.offsetWidth && width ? width / element.offsetWidth : 1
  const dx = (start.position.x - x - width / 2) / scale
  const dy = (start.position.bottom - bottom) / scale
  if (Math.abs(dx) + Math.abs(dy) < 2) {
    return undefined
  }
  const motion = element.animate([
    { transform: `translate(${dx}px, ${dy}px)` },
    { transform: 'none' },
  ], { duration: 290, easing: 'cubic-bezier(0.35, 0, 0.25, 1)' })
  return () => motion.cancel()
}
