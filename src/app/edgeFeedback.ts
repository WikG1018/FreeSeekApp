import { listenMediaQuery } from '../utils/mediaQuery.js'

// A horizontal chart can explicitly yield vertical movement to its scrollport.
// Keep editable fields and every other input out of the gesture recognizer.
const DIRECT_INPUT =
  'input:not([data-edge-pan-y]), textarea, select, [contenteditable], [data-preview-zoomed], [data-edge-disabled]'
const DECAY = 0.019
const SLOPE = 0.59
const EPSILON = 0.18

type Surface = {
  owner: HTMLElement
  height: number
  zoom: number
  limit: number
  floating: boolean
  travelPage?: string
}
type Drag = {
  target: Element
  surface?: Surface
  id: number
  x: number
  y: number
  vertical: boolean
  last: number
  lastAt: number
  velocity: number
  pull: number
}
type Motion = { surface: Surface; distance: number }

// Discover the actual scrollport, including nested lists, menus and future pages.
// A short page can still stretch, but a short inner list must not steal its parent's scroll.
const ownerOf = (target: EventTarget | null) => {
  if (!(target instanceof Element) || target.closest(DIRECT_INPUT)) {
    return
  }
  let fallback: HTMLElement | undefined
  for (
    let item: Element | null = target;
    item && item !== document.body;
    item = item.parentElement
  ) {
    if (!(item instanceof HTMLElement)) {
      continue
    }
    const marked = item.hasAttribute('data-scroll-edge') || item.getAttribute('role') === 'dialog'
    const overflows = item.scrollHeight > item.clientHeight + 1
    if (
      (!marked && !overflows) ||
      !/^(auto|scroll|overlay)$/.test(getComputedStyle(item).overflowY)
    ) {
      continue
    }
    if (overflows) {
      return item
    }
    fallback ??= item
  }
  return fallback
}

const allowed = (node: HTMLElement, direction: number) => {
  const skip = node.dataset.edgeSkip
  return skip !== 'both' && skip !== (direction > 0 ? 'top' : 'bottom')
}
const atEdge = (node: HTMLElement, direction: number) =>
  allowed(node, direction) &&
  (direction > 0
    ? node.scrollTop <= 1
    : node.scrollTop + node.clientHeight + 1 >= node.scrollHeight)

const stretch = (pull: number, limit: number) =>
  (pull * SLOPE) / (1 + (Math.abs(pull) * SLOPE) / limit)
const unroll = (distance: number, limit: number) =>
  distance / (SLOPE * Math.max(0.08, 1 - Math.abs(distance) / limit))

const measure = (owner: HTMLElement): Surface => {
  const height = owner.offsetHeight
  // A free-standing menu already has a shadow and a rounded frame. Keep that
  // frame intact and constrain travel to the small gutter around it.
  const floating =
    getComputedStyle(owner).position === 'fixed' || owner.getAttribute('role') === 'dialog'
  return {
    owner,
    height,
    zoom: owner.getBoundingClientRect().height / height || 1,
    limit: Math.min(floating ? 12 : 82, height * 0.105),
    floating,
    travelPage: owner.dataset.edgeTravel,
  }
}

export const bindEdgeFeedback = () => {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let drag: Drag | undefined
  let motion: Motion | undefined
  let frame = 0
  let stopWatching: (() => void) | undefined

  const clear = () => {
    cancelAnimationFrame(frame)
    frame = 0
    if (!motion) {
      return
    }
    const { owner } = motion.surface
    delete owner.dataset.edgeMotion
    delete owner.dataset.edgeEnd
    delete owner.dataset.edgeFloating
    owner.style.removeProperty('--fs-edge-scale')
    owner.style.removeProperty('--fs-edge-shift')
    motion = undefined
  }
  const reset = () => {
    stopWatching?.()
    drag = undefined
    clear()
  }
  const paint = (surface: Surface, distance: number, phase: 'drag' | 'settle') => {
    const { owner, height, floating } = surface
    if (
      !owner.isConnected ||
      owner.dataset.edgeTravel !== surface.travelPage ||
      !distance ||
      !allowed(owner, distance)
    ) {
      clear()
      return
    }
    if (!motion || motion.surface !== surface) {
      motion = { surface, distance }
    }
    motion.distance = distance
    const end = distance > 0 ? 'top' : 'bottom'
    if (owner.dataset.edgeMotion !== phase) {
      owner.dataset.edgeMotion = phase
    }
    if (owner.dataset.edgeEnd !== end) {
      owner.dataset.edgeEnd = end
    }
    if (floating && !owner.hasAttribute('data-edge-floating')) {
      owner.dataset.edgeFloating = ''
    }
    // In Settings half the pull moves the near edge with the finger, the
    // other half stretches the visible rows. Do not scale a whole long list.
    const scale = 1 + (Math.abs(distance) / height) * (surface.travelPage ? 0.5 : 1)
    owner.style.setProperty('--fs-edge-scale', scale.toFixed(6))
    // Inset is applied before scaling. Keep the opposite edge inside its original bounds.
    owner.style.setProperty('--fs-edge-shift', (distance / scale).toFixed(2) + 'px')
  }

  // Analytic spring, in pixels and milliseconds. A release and a fling hitting
  // the boundary use the same curve, with different initial displacement/speed.
  const spring = (surface: Surface, initial: number, velocity: number) => {
    cancelAnimationFrame(frame)
    const direction = Math.sign(initial || velocity)
    const speed =
      direction *
      Math.max(
        -DECAY * Math.abs(initial),
        Math.min(velocity * direction, (surface.limit - Math.abs(initial)) * DECAY * 2)
      )
    const start = performance.now()
    if (initial) {
      paint(surface, initial, 'settle')
    }
    const step = (time: number) => {
      const t = Math.max(0, time - start)
      const d = (initial + (speed + DECAY * initial) * t) * Math.exp(-DECAY * t)
      const { owner } = surface
      if (
        !owner.isConnected ||
        owner.dataset.edgeTravel !== surface.travelPage ||
        !allowed(owner, direction) ||
        (t > 54 && Math.abs(d) < EPSILON)
      ) {
        clear()
        return
      }
      if (d) {
        paint(surface, d, 'settle')
      }
      frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
  }

  // A short flick can arrive with almost no velocity left. A small, bounded
  // impulse keeps the last visible row moving even when the scroll ends there.
  const impact = (surface: Surface, velocity: number) => {
    const speed = surface.travelPage
      ? Math.sign(velocity) * Math.min(2.6, 0.9 + Math.abs(velocity) * 0.75)
      : velocity
    spring(surface, 0, speed)
  }

  // Native momentum often reaches an edge well after touchend. Observe only the
  // released scrollport and use measured scroll speed, never a programmatic jump.
  const watchFling = (surface: Surface, velocity: number) => {
    const { owner, height } = surface
    const direction = Math.sign(velocity)
    if (!allowed(owner, direction) || atEdge(owner, direction)) {
      return
    }
    let top = owner.scrollTop
    let last = performance.now()
    let speed = Math.min(4, Math.abs(velocity))
    const stop = () => {
      owner.removeEventListener('scroll', onScroll)
      window.clearTimeout(timeout)
      stopWatching = undefined
    }
    const onScroll = () => {
      const now = performance.now()
      const dt = now - last
      const current = owner.scrollTop
      const delta = (top - current) * direction
      if (!delta) {
        return
      }
      if (
        dt > 115 ||
        delta < 0 ||
        delta > height * 0.55 ||
        owner.dataset.edgeTravel !== surface.travelPage ||
        !allowed(owner, direction) ||
        document.getSelection()?.type === 'Range' ||
        Math.abs(owner.offsetHeight - height) > 1
      ) {
        stop()
        return
      }
      if (atEdge(owner, direction)) {
        stop()
        if (speed > 0.22) {
          impact(surface, direction * speed * 0.65)
        }
        return
      }
      if (dt >= 4) {
        speed = Math.min(4, 0.35 * speed + (0.65 * delta) / dt)
      }
      top = current
      last = now
    }
    const timeout = window.setTimeout(stop, 1250)
    stopWatching = stop
    owner.addEventListener('scroll', onScroll, { passive: true })
  }

  const start = (event: TouchEvent) => {
    stopWatching?.()
    const touch = event.touches[0]
    if (
      reduced.matches ||
      event.touches.length !== 1 ||
      !touch ||
      document.hidden ||
      document.getSelection()?.type === 'Range'
    ) {
      reset()
      return
    }
    const target = event.target
    if (!(target instanceof Element) || target.closest(DIRECT_INPUT)) {
      reset()
      return
    }
    // A tap must not force layout. Reuse the visible spring if touched again;
    // discover and measure the scrollport only after a vertical drag starts.
    if (
      !motion?.surface.owner.contains(target) ||
      motion.surface.owner.dataset.edgeTravel !== motion.surface.travelPage
    ) {
      clear()
    }
    cancelAnimationFrame(frame)
    frame = 0
    drag = {
      target,
      surface: motion?.surface,
      id: touch.identifier,
      x: touch.clientX,
      y: touch.clientY,
      vertical: false,
      last: touch.clientY,
      lastAt: event.timeStamp,
      velocity: 0,
      pull: motion ? unroll(motion.distance, motion.surface.limit) : 0,
    }
    if (motion) {
      paint(motion.surface, motion.distance, 'drag')
    }
  }

  const move = (event: TouchEvent) => {
    if (!drag) {
      return
    }
    const touch = event.touches[0]
    const { target, last, lastAt } = drag
    if (
      !touch ||
      event.touches.length !== 1 ||
      touch.identifier !== drag.id ||
      !target.isConnected ||
      target.closest('[data-preview-zoomed]') ||
      document.getSelection()?.type === 'Range'
    ) {
      reset()
      return
    }
    if (!drag.vertical) {
      const x = Math.abs(touch.clientX - drag.x)
      const y = Math.abs(touch.clientY - drag.y)
      if (Math.max(x, y) < 5) {
        return
      }
      if (x > y) {
        reset()
        return
      }
      const owner = ownerOf(target)
      if (!owner || !owner.offsetHeight || owner.dataset.edgeSkip === 'both') {
        reset()
        return
      }
      if (drag.surface?.owner !== owner) {
        clear()
        drag.surface = measure(owner)
        drag.pull = 0
      }
      drag.vertical = true
    }
    const { surface, pull } = drag
    if (!surface) {
      return
    }
    const { owner, zoom, limit } = surface
    const dy = (touch.clientY - last) / zoom
    const dt = Math.max(1, event.timeStamp - lastAt)
    drag.last = touch.clientY
    drag.lastAt = event.timeStamp
    if (!dy) {
      return
    }
    const weight = 1 - Math.exp(-dt / 24)
    drag.velocity += (dy / dt - drag.velocity) * weight
    if (!pull && !atEdge(owner, dy)) {
      return
    }
    // A long pull has progressively more resistance. On reversal, release
    // visible stretch directly so the finger needn't undo that entire pull.
    const next = pull * dy < 0 ? unroll(stretch(pull, limit) + dy * SLOPE, limit) : pull + dy
    drag.pull = pull && Math.sign(next) !== Math.sign(pull) ? 0 : next
    if (!frame) {
      frame = requestAnimationFrame(() => {
        frame = 0
        if (drag) {
          paint(surface, stretch(drag.pull, limit), 'drag')
        }
      })
    }
  }
  const end = (event: TouchEvent) => {
    if (!drag) {
      return
    }
    const current = drag
    drag = undefined
    const { surface, pull, velocity, lastAt } = current
    if (!surface) {
      return
    }
    const { owner, limit } = surface
    if (
      !owner.isConnected ||
      document.hidden ||
      reduced.matches ||
      event.type === 'touchcancel' ||
      document.getSelection()?.type === 'Range'
    ) {
      clear()
      return
    }
    const speed = current.vertical && event.timeStamp - lastAt < 85 ? velocity : 0
    const initial = stretch(pull, limit)
    if (Math.abs(initial) > EPSILON) {
      const slope = SLOPE * (1 - Math.abs(initial) / limit) ** 2
      spring(surface, initial, speed * slope)
    } else {
      clear()
      if (Math.abs(speed) > 0.25) {
        if (atEdge(owner, speed)) {
          impact(surface, speed * 0.55)
        } else {
          watchFling(surface, speed)
        }
      }
    }
  }

  // A mouse notch is a short impact. Don't replay it for every event in a
  // trackpad's deceleration tail, or for a zoom or sideways scroll gesture.
  let wheelAt = -Infinity
  const wheel = (event: WheelEvent) => {
    if (
      drag ||
      reduced.matches ||
      document.hidden ||
      event.defaultPrevented ||
      event.ctrlKey ||
      event.shiftKey ||
      event.metaKey ||
      Math.abs(event.deltaY) <= Math.abs(event.deltaX) ||
      document.getSelection()?.type === 'Range'
    ) {
      return
    }
    const owner = ownerOf(event.target)
    if (!owner || !owner.offsetHeight) {
      return
    }
    const dy =
      -event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? owner.clientHeight : 1)
    if (motion && (motion.surface.owner !== owner || motion.distance * dy < 0)) {
      clear()
    }
    const gap = event.timeStamp - wheelAt
    wheelAt = event.timeStamp
    if (Math.abs(dy) < 3 || !allowed(owner, dy)) {
      return
    }
    const remaining =
      dy > 0 ? owner.scrollTop : owner.scrollHeight - owner.clientHeight - owner.scrollTop
    if (remaining > Math.abs(dy) + 1 || (gap < 110 && (motion || frame))) {
      return
    }
    stopWatching?.()
    const surface = motion?.surface ?? measure(owner)
    const speed = Math.sign(dy) * Math.min(0.95, Math.abs(dy) / 115)
    if (remaining <= 1) {
      if (motion) {
        spring(surface, motion.distance, speed)
      } else {
        impact(surface, speed)
      }
    } else {
      watchFling(surface, speed)
    }
  }

  const options = { passive: true, capture: true }
  const unlisten = listenMediaQuery(reduced, reset)
  document.addEventListener('visibilitychange', reset)
  document.addEventListener('touchstart', start, options)
  document.addEventListener('touchmove', move, options)
  document.addEventListener('touchend', end, options)
  document.addEventListener('touchcancel', end, options)
  document.addEventListener('wheel', wheel, { passive: true })
  window.addEventListener('resize', reset)
  return () => {
    reset()
    unlisten()
    document.removeEventListener('visibilitychange', reset)
    document.removeEventListener('touchstart', start, true)
    document.removeEventListener('touchmove', move, true)
    document.removeEventListener('touchend', end, true)
    document.removeEventListener('touchcancel', end, true)
    document.removeEventListener('wheel', wheel)
    window.removeEventListener('resize', reset)
  }
}
