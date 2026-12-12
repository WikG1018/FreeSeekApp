import { listenMediaQuery } from '../utils/mediaQuery.js'

const EDGE = '[data-scroll-edge]'
const CONTENT = '[data-scroll-edge-content]'
const DIRECT_INPUT = 'input, textarea, select, [contenteditable], [data-preview-zoomed]'
const MAX_PULL = 56
const RESISTANCE = 120
const DECAY_PER_MS = 0.022
const shiftForPull = (pull: number) => MAX_PULL * pull / (RESISTANCE + Math.abs(pull))

type Drag = {
  owner: HTMLElement
  id: number
  x: number
  y: number
  last: number
  lastAt: number
  scale: number
  pull: number
  /** 最近一次手势的位移速度（px/ms），松手时作为弹簧初速度 */
  velocity: number
}

const ownerOf = (target: EventTarget | null) => {
  if (!(target instanceof Element) || target.closest(DIRECT_INPUT) || !target.closest(EDGE)) {
    return null
  }
  for (let item: Element | null = target; item; item = item.parentElement) {
    if (!(item instanceof HTMLElement) || item.scrollHeight <= item.clientHeight + 1) {
      continue
    }
    const style = getComputedStyle(item)
    if (!/auto|scroll|overlay/.test(style.overflowY)) {
      continue
    }
    return item.matches(EDGE) ? item : null
  }
  return null
}

const edgeAt = (node: HTMLElement, displacement: number) => {
  if (displacement > 0 && node.scrollTop <= 1) {
    return 'top'
  }
  if (displacement < 0 && node.scrollTop + node.clientHeight + 1 >= node.scrollHeight) {
    return 'bottom'
  }
  return null
}

/** Normal drags stay native. Animate only the remaining distance at a scroll edge. */
export const bindEdgeFeedback = () => {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let drag: Drag | undefined
  let frame = 0
  let returning: HTMLElement | undefined
  const clear = (node: HTMLElement) => {
    delete node.dataset.edgeMotion
    node.style.removeProperty('--fs-edge-shift')
  }
  const reset = () => {
    cancelAnimationFrame(frame)
    if (returning) {
      clear(returning)
      returning = undefined
    }
    if (drag) {
      clear(drag.owner)
      drag = undefined
    }
  }
  const settle = () => {
    // An unrelated touchend must not cancel the only frame that clears a previous pull.
    if (!drag) {
      return
    }
    const { owner, velocity, pull, lastAt } = drag
    drag = undefined
    if (returning) {
      return
    }
    cancelAnimationFrame(frame)
    // The final move and release can share a frame, including a last-moment reversal.
    const initial = shiftForPull(pull)
    if (!initial || reduced.matches || document.hidden) {
      clear(owner)
      return
    }
    // Time-based critical damping gives 60, 90 and 120 Hz screens the same travel time.
    const start = performance.now()
    const slope = MAX_PULL * RESISTANCE / (RESISTANCE + Math.abs(pull)) ** 2
    const speed = initial * velocity > 0 && start - lastAt < 90
      ? Math.sign(velocity) * Math.min(0.55, Math.abs(velocity) * slope) : 0
    returning = owner
    owner.dataset.edgeMotion = 'settle'
    owner.style.setProperty('--fs-edge-shift', initial.toFixed(2) + 'px')
    const step = (time: number) => {
      const elapsed = Math.max(0, time - start)
      const position = (initial + (speed + DECAY_PER_MS * initial) * elapsed) * Math.exp(-DECAY_PER_MS * elapsed)
      if (!owner.isConnected || Math.abs(position) < 0.25) {
        returning = undefined
        clear(owner)
        return
      }
      owner.style.setProperty('--fs-edge-shift', position.toFixed(2) + 'px')
      frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
  }
  const start = (event: TouchEvent) => {
    settle()
    if (reduced.matches || event.touches.length !== 1) {
      return
    }
    const touch = event.touches[0]
    const owner = ownerOf(event.target)
    if (
      !owner ||
      !touch ||
      !owner.querySelector(':scope > ' + CONTENT) ||
      document.getSelection()?.type === 'Range'
    ) {
      return
    }
    drag = {
      owner,
      id: touch.identifier,
      x: touch.clientX,
      y: touch.clientY,
      last: touch.clientY,
      lastAt: event.timeStamp,
      scale: owner.getBoundingClientRect().height / owner.offsetHeight || 1,
      pull: 0,
      velocity: 0,
    }
  }
  const move = (event: TouchEvent) => {
    const touch = event.touches[0]
    if (!drag) {
      return
    }
    if (
      !touch ||
      event.touches.length !== 1 ||
      touch.identifier !== drag.id ||
      Math.abs(touch.clientX - drag.x) > Math.max(8, Math.abs(touch.clientY - drag.y)) ||
      document.getSelection()?.type === 'Range'
    ) {
      settle()
      return
    }
    const { owner, last, lastAt, pull } = drag
    const dy = (touch.clientY - last) / drag.scale
    const now = event.timeStamp
    const elapsed = Math.max(1, now - lastAt)
    drag.last = touch.clientY
    drag.lastAt = now
    // Smooth over time rather than a fixed number of touch samples.
    const weight = 1 - 0.6 ** (elapsed / (1000 / 60))
    drag.velocity += (dy / elapsed - drag.velocity) * weight
    const edge = edgeAt(owner, dy)
    if (!edge && !pull && returning !== owner) {
      return
    }
    let previous = pull
    if (returning) {
      const shift = parseFloat(returning.style.getPropertyValue('--fs-edge-shift')) || 0
      if (returning === owner) {
        previous = RESISTANCE * shift / Math.max(1, MAX_PULL - Math.abs(shift))
      } else {
        clear(returning)
      }
      returning = undefined
    }
    const next = previous + dy
    drag.pull = previous === 0 || Math.sign(previous) === Math.sign(next) ? next : 0
    const offset = shiftForPull(drag.pull)
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      if (!owner.isConnected) {
        return
      }
      owner.dataset.edgeMotion = 'drag'
      owner.style.setProperty('--fs-edge-shift', offset.toFixed(2) + 'px')
    })
  }
  const options = { passive: true, capture: true }
  const unlisten = listenMediaQuery(reduced, reset)
  document.addEventListener('visibilitychange', reset)
  document.addEventListener('touchstart', start, options)
  document.addEventListener('touchmove', move, options)
  document.addEventListener('touchend', settle, options)
  document.addEventListener('touchcancel', settle, options)
  return () => {
    reset()
    unlisten()
    document.removeEventListener('visibilitychange', reset)
    document.removeEventListener('touchstart', start, true)
    document.removeEventListener('touchmove', move, true)
    document.removeEventListener('touchend', settle, true)
    document.removeEventListener('touchcancel', settle, true)
  }
}
