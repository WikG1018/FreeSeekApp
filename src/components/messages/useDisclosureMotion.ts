import { useLayoutEffect, useRef, useState } from 'react'
import { watchUiMotion } from '../../utils/uiMotion.js'

/** Grow from the painted height and keep the outgoing body inert until the fold completes. */
export const useDisclosureMotion = (open: boolean, interrupt = false) => {
  const panel = useRef<HTMLDivElement>(null)
  const beforeToggle = useRef<number>()
  const [leaving, setLeaving] = useState(false)
  useLayoutEffect(() => {
    const element = panel.current
    const from = beforeToggle.current
    beforeToggle.current = undefined
    element?.toggleAttribute('inert', leaving)
    if (!element || from === undefined || interrupt) {
      if (leaving) {
        setLeaving(false)
      }
      return undefined
    }
    const preview = element.querySelector<HTMLElement>('[data-thought-preview-frame]')
    let target = leaving ? (preview?.offsetHeight ?? 0) : element.offsetHeight
    if (target === from || document.hidden || !element.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      if (leaving) {
        setLeaving(false)
      }
      return undefined
    }
    const duration = Math.min(245, 155 + Math.abs(target - from) * 0.15)
    const until = performance.now() + duration
    let observer: ResizeObserver | undefined
    const start = (height: number, ms: number) => {
      const animation = element.animate([
        { height: height + 'px', overflow: 'hidden' },
        { height: target + 'px', overflow: 'hidden' },
      ], {
        duration: ms,
        easing: 'cubic-bezier(0.25, 0.54, 0.3, 1)',
        fill: leaving ? 'forwards' : 'none',
      })
      return watchUiMotion(animation, () => {
        observer?.disconnect()
        if (leaving) {
          setLeaving(false)
        }
      })
    }
    let cancel = start(from, duration)
    // A worker can replace a short Markdown preview with the full trace during entry.
    // Retarget only this transition, without holding up an ongoing stream.
    if (open && typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(() => {
        const remaining = until - performance.now()
        if (remaining <= 0 || element.scrollHeight <= target + 1) {
          return
        }
        const current = element.offsetHeight
        target = element.scrollHeight
        cancel()
        cancel = start(current, Math.max(90, remaining))
      })
      for (const child of element.children) {
        observer.observe(child)
      }
    }
    return () => {
      observer?.disconnect()
      cancel()
    }
  }, [open, leaving, interrupt])
  return {
    panel,
    leaving,
    prepareToggle: (keepText: boolean) => {
      beforeToggle.current = panel.current?.offsetHeight
      setLeaving(open && keepText && !!panel.current && 'inert' in HTMLElement.prototype)
    },
  }
}
