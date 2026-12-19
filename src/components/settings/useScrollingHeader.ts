import { useLayoutEffect, useRef, type RefObject } from 'react'
import { listenMediaQuery } from '../../utils/mediaQuery.js'

// Ignore small changes of direction. Make it easier to bring Back into reach
// than to dismiss it, including midway through a long list.
const HIDE_AFTER = 14
const SHOW_AFTER = 7

export const useScrollingHeader = (
  scroll: RefObject<HTMLElement>,
  page: string,
  split: boolean
) => {
  const header = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const bar = header.current
    const list = scroll.current
    if (!bar || !list) {
      return
    }

    const reduced = matchMedia('(prefers-reduced-motion: reduce)')
    let height = 0
    let previous = list.scrollTop
    let anchor = previous
    let hidden = false
    let following = false
    let idle = 0
    let userScrollUntil = 0
    // Layout changes, focus and restoring a saved position can all move the
    // list. Only a gesture should take the navigation controls out of reach.
    const gesture = () => {
      userScrollUntil = performance.now() + 240
    }
    const drag = (event: PointerEvent) => {
      if (event.buttons === 1) {
        gesture()
      }
    }
    const scrollKey = (event: KeyboardEvent) => {
      if (
        ['PageDown', 'PageUp', 'Home', 'End', 'ArrowUp', 'ArrowDown'].includes(event.key) &&
        !(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
      ) {
        gesture()
      }
    }

    const settle = (hide: boolean) => {
      window.clearTimeout(idle)
      hidden = hide
      following = false
      bar.toggleAttribute('data-tucked', hide)
      bar.style.removeProperty('transform')
      bar.style.removeProperty('transition')
    }
    const reveal = () => {
      userScrollUntil = 0
      previous = anchor = list.scrollTop
      settle(false)
    }
    const measure = () => {
      height = bar.offsetHeight
      list.style.setProperty('--settings-header-height', height + 'px')
      reveal()
    }
    const onScroll = () => {
      const max = list.scrollHeight - list.clientHeight
      const top = Math.max(0, Math.min(max, list.scrollTop))
      if (top === previous) {
        return
      }
      const down = top > previous
      previous = top
      if (top <= 1 || max < height || performance.now() > userScrollUntil) {
        anchor = top
        if (hidden || following) {
          settle(false)
        }
        return
      }
      gesture() // Include momentum after the finger lifts.
      if (hidden) {
        anchor = Math.max(anchor, top)
        if (anchor - top >= SHOW_AFTER || top < height - SHOW_AFTER) {
          anchor = top
          settle(false)
        }
        return
      }
      anchor = Math.min(anchor, top)
      if (!down && following) {
        anchor = top
        settle(false)
        return
      }
      const travel = top - anchor
      if (!down || travel < HIDE_AFTER) {
        return
      }
      if (top >= height && (travel >= height || reduced.matches)) {
        anchor = top
        settle(true)
      } else if (!reduced.matches) {
        // Track the finger without changing scroll height or restarting CSS easing.
        following = true
        const offset = ((travel - HIDE_AFTER) * height) / (height - HIDE_AFTER)
        bar.style.transition = 'none'
        bar.style.transform = 'translateY(-' + offset + 'px)'
        window.clearTimeout(idle)
        idle = window.setTimeout(() => {
          anchor = previous
          settle(previous >= height)
        }, 105)
      }
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(bar)
    observer.observe(list)
    const stop = listenMediaQuery(reduced, reveal)
    list.addEventListener('touchmove', gesture, { passive: true })
    list.addEventListener('wheel', gesture, { passive: true })
    list.addEventListener('pointermove', drag, { passive: true })
    list.addEventListener('keydown', scrollKey)
    list.addEventListener('scroll', onScroll, { passive: true })
    bar.addEventListener('focusin', reveal)
    return () => {
      observer.disconnect()
      stop()
      list.removeEventListener('touchmove', gesture)
      list.removeEventListener('wheel', gesture)
      list.removeEventListener('pointermove', drag)
      list.removeEventListener('keydown', scrollKey)
      list.removeEventListener('scroll', onScroll)
      bar.removeEventListener('focusin', reveal)
      settle(false)
    }
  }, [page, scroll, split])
  return header
}
