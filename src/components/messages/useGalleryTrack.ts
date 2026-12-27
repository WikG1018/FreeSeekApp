import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { Point } from './imageViewerGeometry.js'
import type { PreviewImage } from './imageViewerState.js'

export const reducedImageMotion = () =>
  window.matchMedia('(prefers-reduced-motion: reduce)').matches
const gap = 10
export const slideOffset = (delta: number) =>
  'translate3d(calc(' + delta * 100 + '% + ' + delta * gap + 'px), 0, 0)'
const offset = (x: number) => 'translate3d(' + x + 'px,0,0)'
type Drag = { start: Point; at: number; axis?: 'x' | 'y'; from: number; width: number }

// Rebase the three visible slots during the same layout pass as the index
// change. Only the strip moves, never the backdrop, toolbar or modal focus.
export function useGalleryTrack(image: PreviewImage) {
  const track = useRef<HTMLSpanElement>(null)
  const drag = useRef<Drag>()
  const motion = useRef<Animation>()
  const pending = useRef<number>()
  const [index, setIndex] = useState(image.index ?? 0)
  const position = useRef(index)
  const last = (image.pictures?.length ?? 1) - 1

  const reset = useCallback(() => {
    motion.current?.cancel()
    drag.current = undefined
    pending.current = undefined
    if (track.current) {
      track.current.style.transform = ''
    }
  }, [])
  function freeze() {
    const node = track.current
    if (!node) {
      return 0
    }
    const x =
      node.getBoundingClientRect().left - (node.parentElement?.getBoundingClientRect().left ?? 0)
    motion.current?.cancel()
    motion.current = undefined
    node.style.transform = offset(x)
    return x
  }
  function settle(x: number, width: number) {
    const node = track.current
    if (!node) {
      return
    }
    motion.current?.cancel()
    node.style.transform = ''
    if (Math.abs(x) < 1 || reducedImageMotion() || !node.animate) {
      return
    }
    motion.current = node.animate([{ transform: offset(x) }, { transform: offset(0) }], {
      duration: Math.min(260, 155 + (Math.abs(x) / Math.max(1, width)) * 105),
      easing: 'cubic-bezier(.19,.82,.25,1)',
    })
  }
  function navigate(delta: number) {
    const node = track.current
    if (!node) {
      return
    }
    const next = position.current + delta
    const width = node.clientWidth + gap
    const x = freeze()
    drag.current = undefined
    if (next < 0 || next > last || !delta) {
      settle(x, width)
      return
    }
    pending.current = Math.max(-width, Math.min(width, x + delta * width))
    position.current = next
    setIndex(next)
  }
  useLayoutEffect(() => {
    if (pending.current !== undefined && track.current) {
      settle(pending.current, track.current.clientWidth + gap)
      pending.current = undefined
    }
  }, [index])
  useLayoutEffect(
    () => () => {
      motion.current?.cancel()
    },
    []
  )

  function start(at: Point, time: number) {
    if (!track.current) {
      return
    }
    const width = track.current.clientWidth
    drag.current = { start: at, at: time, from: freeze(), width }
  }
  function move(at: Point) {
    const current = drag.current
    if (!current || !track.current) {
      return false
    }
    const dx = at.x - current.start.x,
      dy = at.y - current.start.y
    if (!current.axis && Math.max(Math.abs(dx), Math.abs(dy)) > 6) {
      current.axis = Math.abs(dx) > Math.abs(dy) * 1.15 ? 'x' : 'y'
    }
    if (current.axis === 'x') {
      let x = current.from + dx
      if ((!index && x > 0) || (index === last && x < 0)) {
        const limit = current.width * 0.15
        x = Math.sign(x) * limit * (1 - Math.exp(-Math.abs(x) / Math.max(1, limit)))
      }
      track.current.style.transform = offset(Math.min(current.width, Math.max(-current.width, x)))
    }
    return true
  }
  function finish(at?: Point, time = 0) {
    const gesture = drag.current
    if (!gesture) {
      return false
    }
    drag.current = undefined
    const dx = at ? at.x - gesture.start.x : 0
    const elapsed = Math.max(1, time - gesture.at)
    const horizontal =
      at && gesture.axis !== 'y' && Math.abs(dx) > Math.abs(at.y - gesture.start.y) * 1.15
    const advance =
      horizontal &&
      (Math.abs(dx) > Math.min(82, gesture.width * 0.19) ||
        (Math.abs(dx) > 22 && Math.abs(dx) / elapsed > 0.46))
    navigate(advance ? (dx < 0 ? 1 : -1) : 0)
    // Catching an in-flight slide is not a tap to dismiss the viewer.
    return !!advance || gesture.axis !== undefined || Math.abs(gesture.from) > 6
  }
  return { track, index, navigate, start, move, finish, reset }
}
