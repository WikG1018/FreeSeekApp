import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useModalStack } from '../base/Modal.js'
import { useDialogFocus } from '../base/useDialogFocus.js'

const canAnimate = () => !window.matchMedia('(prefers-reduced-motion: reduce)').matches

const moveSurface = (
  surface: HTMLElement,
  from: number,
  target: string,
  duration: number,
  easing: string,
  onFinish: () => void
) => {
  surface.style.transition = 'none'
  surface.style.height = from + 'px'
  // Let older WebViews lay out the controls at the starting height before transitioning.
  surface.getBoundingClientRect()
  surface.style.transition = `height ${duration}ms ${easing}`
  surface.style.height = target
  const stop = () => {
    window.clearTimeout(timer)
    surface.removeEventListener('transitionend', onEnd)
    surface.style.removeProperty('transition')
  }
  const complete = () => {
    stop()
    onFinish()
  }
  const onEnd = (event: TransitionEvent) => {
    if (event.target === surface && event.propertyName === 'height') {
      complete()
    }
  }
  const timer = window.setTimeout(complete, duration + 60)
  surface.addEventListener('transitionend', onEnd)
  return stop
}

const measureRoom = (slot: HTMLElement, boundary: HTMLElement) => {
  const area = boundary.getBoundingClientRect()
  const scale = boundary.offsetHeight ? area.height / boundary.offsetHeight : 1
  const room = (slot.getBoundingClientRect().bottom - area.top) / (scale || 1)
  slot.style.setProperty('--editor-room', Math.max(0, Math.floor(room)) + 'px')
}

/** Expands the same input surface so IME composition, focus and selections keep their owner. */
export const useComposerEditor = (
  input: RefObject<HTMLTextAreaElement>,
  text: string,
  sessionId: string | null,
  disabled: boolean
) => {
  const slotRef = useRef<HTMLDivElement>(null)
  const surfaceRef = useRef<HTMLDivElement>(null)
  const textareaWrapperRef = useRef<HTMLDivElement>(null)
  const mirrorRef = useRef<HTMLDivElement>(null)
  const scrollbarRef = useRef<HTMLSpanElement>(null)
  const boundaryRef = useRef<HTMLElement | null>(null)
  const compactHeight = useRef(0)
  const compactScroll = useRef(0)
  const expandedScroll = useRef<number>()
  const previousSession = useRef(sessionId)
  const stopMotion = useRef<() => void>()
  const closing = useRef(false)
  const [open, setOpen] = useState(false)
  const [overflow, setOverflow] = useState(false)
  const updateScrollbar = useCallback(() => {
    const editor = input.current
    const track = scrollbarRef.current
    if (!editor || !track) {
      return
    }
    const height = track.clientHeight
    const remaining = editor.scrollHeight - editor.clientHeight
    const thumb = Math.min(
      height,
      Math.max(18, (height * editor.clientHeight) / editor.scrollHeight)
    )
    track.toggleAttribute('data-visible', remaining > 1)
    track.style.setProperty('--editor-thumb-size', thumb + 'px')
    track.style.setProperty(
      '--editor-thumb-offset',
      Math.max(0, (editor.scrollTop / Math.max(1, remaining)) * (height - thumb)) + 'px'
    )
  }, [input])
  const measure = useCallback(() => {
    const mirror = mirrorRef.current
    const wrapper = textareaWrapperRef.current
    if (!mirror || !wrapper || open) {
      return
    }
    wrapper.style.height = mirror.offsetHeight + 'px'
    setOverflow(mirror.scrollHeight > mirror.clientHeight + 1)
  }, [open])
  useLayoutEffect(measure, [measure, text])
  useLayoutEffect(() => {
    const mirror = mirrorRef.current
    if (!mirror || open) {
      return
    }
    const observer = new ResizeObserver(measure)
    observer.observe(mirror)
    return () => observer.disconnect()
  }, [measure, open])
  const finish = useCallback(() => {
    setOpen(false)
  }, [])
  useLayoutEffect(() => {
    const changed = previousSession.current !== sessionId
    if (changed) {
      previousSession.current = sessionId
      expandedScroll.current = undefined
      compactScroll.current = 0
    }
    if (open && (disabled || changed)) {
      finish()
    }
  }, [disabled, finish, open, sessionId])
  const expand = () => {
    const slot = slotRef.current
    const surface = surfaceRef.current
    const editor = input.current
    const boundary = slot?.closest<HTMLElement>('[data-composer-boundary]')
    if (open || !overflow || disabled || !slot || !surface || !editor || !boundary) {
      return
    }
    const height = surface.offsetHeight
    boundaryRef.current = boundary
    compactHeight.current = height
    compactScroll.current = editor.scrollTop
    slot.style.setProperty('--editor-compact-height', height + 'px')
    surface.style.height = height + 'px'
    setOpen(true)
    if (document.activeElement !== editor) {
      editor.focus({ preventScroll: true })
    }
  }
  const collapse = useCallback(() => {
    if (!open || closing.current) {
      return
    }
    const surface = surfaceRef.current
    const editor = input.current
    if (editor) {
      expandedScroll.current = editor.scrollTop
    }
    const height = surface?.offsetHeight ?? 0
    if (!surface || !canAnimate() || height <= compactHeight.current) {
      finish()
      return
    }
    closing.current = true
    stopMotion.current?.()
    stopMotion.current = moveSurface(
      surface,
      height,
      compactHeight.current + 'px',
      160,
      'cubic-bezier(.4,0,.24,1)',
      finish
    )
  }, [finish, input, open])
  const isTop = useModalStack(collapse, open)
  useDialogFocus(surfaceRef, isTop, open)
  useLayoutEffect(() => {
    const boundary = boundaryRef.current
    const surface = surfaceRef.current
    if (!open || !boundary || !surface) {
      return
    }
    const dismissOutside = (event: Event) => {
      const target = event.target
      if (
        !event.isTrusted ||
        !isTop() ||
        !(target instanceof Node) ||
        !boundary.contains(target) ||
        surface.contains(target)
      ) {
        return
      }
      // Preserve tap-to-close and the IME without painting an overlay over the chat.
      event.preventDefault()
      event.stopPropagation()
      if (event.type === 'click') {
        collapse()
      }
    }
    document.addEventListener('pointerdown', dismissOutside, true)
    document.addEventListener('click', dismissOutside, true)
    return () => {
      document.removeEventListener('pointerdown', dismissOutside, true)
      document.removeEventListener('click', dismissOutside, true)
    }
  }, [collapse, isTop, open])
  useLayoutEffect(() => {
    const slot = slotRef.current
    const surface = surfaceRef.current
    const boundary = boundaryRef.current
    if (!open || !slot || !surface || !boundary) {
      return
    }
    boundary.setAttribute('data-composer-expanded', '')
    measureRoom(slot, boundary)
    const editor = input.current
    if (editor) {
      editor.scrollTop = expandedScroll.current ?? compactScroll.current
    }
    if (canAnimate()) {
      stopMotion.current = moveSurface(
        surface,
        compactHeight.current,
        'var(--editor-full-height)',
        210,
        'cubic-bezier(.2,.7,.22,1)',
        () => {
          stopMotion.current = undefined
          surface.style.removeProperty('height')
        }
      )
    } else {
      surface.style.removeProperty('height')
    }
    const observer = new ResizeObserver((entries) => {
      if (entries.some(({ target }) => target === boundary)) {
        measureRoom(slot, boundary)
      }
      updateScrollbar()
    })
    observer.observe(boundary)
    if (editor) {
      observer.observe(editor)
      editor.addEventListener('scroll', updateScrollbar, { passive: true })
    }
    return () => {
      observer.disconnect()
      editor?.removeEventListener('scroll', updateScrollbar)
      stopMotion.current?.()
      stopMotion.current = undefined
      surface.style.removeProperty('height')
      closing.current = false
      boundary.removeAttribute('data-composer-expanded')
      slot.style.removeProperty('--editor-room')
      slot.style.removeProperty('--editor-compact-height')
      if (editor?.isConnected) {
        editor.scrollTop = compactScroll.current
      }
    }
  }, [input, open, updateScrollbar])
  useLayoutEffect(updateScrollbar, [open, text, updateScrollbar])
  useLayoutEffect(() => {
    // A fresh draft has no meaningful offset from the last expanded editor.
    if (!text) {
      compactScroll.current = 0
      expandedScroll.current = undefined
    }
  }, [text])
  return {
    slotRef,
    surfaceRef,
    textareaWrapperRef,
    mirrorRef,
    scrollbarRef,
    open,
    overflow,
    expand,
    collapse,
    finish,
  }
}
