import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useModalStack } from '../base/Modal.js'
import { useDialogFocus } from '../base/useDialogFocus.js'
import { onMotionInterrupted } from '../../utils/uiMotion.js'

const canAnimate = () => !document.hidden && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
const MIRROR_SAMPLE_LENGTH = 1024
const ACTION_HEIGHT = 44
const FOLD_MS = 160
const FOLD_EASING = 'cubic-bezier(.4,0,.24,1)'

const rememberScroll = (editor: HTMLTextAreaElement) => ({
  top: editor.scrollTop,
  start: editor.selectionStart,
  end: editor.selectionEnd,
  direction: editor.selectionDirection,
  edited: false,
})
type ScrollPosition = ReturnType<typeof rememberScroll>

/** Preserve independent reading offsets until the user edits or moves the selection. */
const restoreScroll = (
  editor: HTMLTextAreaElement,
  mirror: HTMLElement,
  saved: ScrollPosition
) => {
  const { selectionStart, selectionEnd, selectionDirection } = editor
  if (
    !saved.edited &&
    saved.start === selectionStart &&
    saved.end === selectionEnd &&
    saved.direction === selectionDirection
  ) {
    editor.scrollTop = saved.top
    return
  }
  const caret = selectionDirection === 'backward' ? selectionStart : selectionEnd
  if (!caret || editor.scrollHeight <= editor.clientHeight) {
    editor.scrollTop = 0
    return
  }
  if (caret === editor.value.length) {
    editor.scrollTop = editor.scrollHeight
    return
  }
  // Measure once at the new wrapping width. Never reset the IME selection or focus.
  const ruler = mirror.cloneNode(false) as HTMLElement
  const style = getComputedStyle(editor)
  const line = parseFloat(style.lineHeight)
  ruler.style.cssText = 'display:block;position:absolute;max-height:none'
  // Keep the fractional wrapping width at non-integer font scales.
  ruler.style.width = `calc(100% - ${editor.offsetWidth - editor.clientWidth}px)`
  ruler.style.padding = style.padding
  ruler.textContent = editor.value.slice(0, caret) + '\u200b'
  mirror.after(ruler)
  const top = ruler.scrollHeight - line
  ruler.remove()
  editor.scrollTop = Math.max(0, top - Math.floor(editor.clientHeight / line / 2) * line)
}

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
    unlisten()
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
  const unlisten = onMotionInterrupted(complete)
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
  const compactScroll = useRef<ScrollPosition>()
  const expandedScroll = useRef<ScrollPosition>()
  const previousSession = useRef(sessionId)
  const stopMotion = useRef<() => void>()
  const closing = useRef(false)
  const [open, setOpen] = useState(false)
  const [overflow, setOverflow] = useState(false)
  // The compact editor shows at most four lines. Measure a prefix first so that
  // editing the end of a long draft does not lay out a second copy of the document.
  const [measureFullText, setMeasureFullText] = useState(false)
  const longDraft = text.length > MIRROR_SAMPLE_LENGTH
  const truncated = longDraft && !measureFullText
  const mirrorText = truncated ? text.slice(0, MIRROR_SAMPLE_LENGTH) : text
  const scrollbarFrame = useRef<number>()
  const updateScrollbar = useCallback(() => {
    scrollbarFrame.current = undefined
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
  const requestScrollbar = useCallback(() => {
    if (scrollbarFrame.current === undefined) {
      scrollbarFrame.current = requestAnimationFrame(updateScrollbar)
    }
  }, [updateScrollbar])
  const measure = useCallback(() => {
    const mirror = mirrorRef.current
    const wrapper = textareaWrapperRef.current
    if (!mirror || !wrapper || open) {
      return
    }
    const height = mirror.clientHeight
    const nextHeight = `${height}px`
    const overflowing = mirror.scrollHeight > height + 1
    if (truncated && !overflowing) {
      // A prefix of combining or zero-width characters might occupy less than four lines.
      setMeasureFullText(true)
      return
    }
    if (measureFullText && !longDraft) {
      setMeasureFullText(false)
    }
    if (wrapper.style.height !== nextHeight) {
      wrapper.style.height = nextHeight
    }
    if (wrapper.style.transition === 'none') {
      // Commit the compact layout once. Later edits can animate line count changes again.
      void wrapper.offsetHeight
      wrapper.style.removeProperty('transition')
    }
    setOverflow(overflowing)
  }, [open, measureFullText, truncated, longDraft])
  useLayoutEffect(measure, [measure, mirrorText])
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
      compactScroll.current = undefined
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
    compactScroll.current = rememberScroll(editor)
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
      expandedScroll.current = rememberScroll(editor)
    }
    const height = surface?.offsetHeight ?? 0
    const slot = slotRef.current
    const mirror = mirrorRef.current
    const wrapper = textareaWrapperRef.current
    if (!surface || !slot || !mirror || !wrapper) {
      finish()
      return
    }
    closing.current = true
    stopMotion.current?.()
    if (editor) {
      const spare = Math.max(0, wrapper.clientHeight - editor.offsetHeight)
      surface.style.setProperty('--editor-tail-space', spare + 'px')
    }
    // A draft can shrink, gain attachments or rotate while open. Measure its
    // actual compact layout before the next paint, preserving the same IME owner.
    wrapper.style.transition = 'none'
    const expanded = slot.getAttribute('data-expanded') ?? ''
    slot.removeAttribute('data-expanded')
    surface.style.removeProperty('height')
    const textHeight = mirror.clientHeight
    const fits = mirror.scrollHeight <= textHeight + 1
    // The compact IME shows just two lines. Its expand and send actions stack
    // vertically only after React replaces the collapse action.
    wrapper.style.height = Math.max(textHeight, fits ? 0 : 2 * ACTION_HEIGHT) + 'px'
    const target = surface.offsetHeight
    slot.setAttribute('data-expanded', expanded)
    if (!canAnimate() || height <= target + 1) {
      finish()
      return
    }
    stopMotion.current = moveSurface(
      surface,
      height,
      target + 'px',
      FOLD_MS,
      FOLD_EASING,
      finish
    )
    // A short draft must move beside the buttons before the second grid row disappears.
    slot.style.setProperty('--editor-fold', `${FOLD_MS}ms ${FOLD_EASING}`)
    slot.style.setProperty('--editor-compact-height', target + 'px')
    if (fits) {
      wrapper.style.removeProperty('transition')
      slot.dataset.editorInline = textHeight < ACTION_HEIGHT ? 'single' : 'multi'
    }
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
    const editor = input.current
    const mirror = mirrorRef.current
    if (!open && editor && mirror && compactScroll.current && expandedScroll.current) {
      restoreScroll(editor, mirror, compactScroll.current)
      compactScroll.current = undefined
    }
    if (!open || !slot || !surface || !boundary) {
      return
    }
    boundary.setAttribute('data-composer-expanded', '')
    measureRoom(slot, boundary)
    if (editor) {
      // Calculate the unused space below the final complete line only once.
      // Rounding on every frame used to bounce the caret by a full line.
      surface.style.removeProperty('height')
      const wrapper = textareaWrapperRef.current
      if (wrapper) {
        const tailSpace = Math.max(0, wrapper.clientHeight - editor.offsetHeight)
        surface.style.setProperty('--editor-tail-space', tailSpace + 'px')
      }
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
          surface.style.removeProperty('--editor-tail-space')
        }
      )
    } else {
      surface.style.removeProperty('height')
      surface.style.removeProperty('--editor-tail-space')
    }
    if (editor && mirror) {
      if (expandedScroll.current) {
        restoreScroll(editor, mirror, expandedScroll.current)
        expandedScroll.current = undefined
      } else {
        editor.scrollTop = compactScroll.current?.top ?? 0
      }
    }
    const observer = new ResizeObserver((entries) => {
      if (entries.some(({ target }) => target === boundary)) {
        measureRoom(slot, boundary)
      }
      requestScrollbar()
    })
    observer.observe(boundary)
    if (editor) {
      observer.observe(editor)
      editor.addEventListener('scroll', requestScrollbar, { passive: true })
    }
    return () => {
      observer.disconnect()
      editor?.removeEventListener('scroll', requestScrollbar)
      if (scrollbarFrame.current !== undefined) {
        cancelAnimationFrame(scrollbarFrame.current)
        scrollbarFrame.current = undefined
      }
      stopMotion.current?.()
      stopMotion.current = undefined
      surface.style.removeProperty('height')
      surface.style.removeProperty('--editor-tail-space')
      closing.current = false
      boundary.removeAttribute('data-composer-expanded')
      slot.style.removeProperty('--editor-room')
      slot.style.removeProperty('--editor-compact-height')
      slot.style.removeProperty('--editor-fold')
      delete slot.dataset.editorInline
    }
  }, [input, open, requestScrollbar])
  useLayoutEffect(() => {
    if (open) { requestScrollbar() }
  }, [open, text, requestScrollbar])
  useLayoutEffect(() => {
    // Invalidate the offset even if a replacement leaves the caret at the same index.
    if (compactScroll.current) {
      compactScroll.current.edited = true
    }
    if (expandedScroll.current) {
      expandedScroll.current.edited = true
    }
  }, [text])
  return {
    slotRef,
    surfaceRef,
    textareaWrapperRef,
    mirrorRef,
    mirrorText,
    scrollbarRef,
    open,
    overflow,
    expand,
    collapse,
    finish,
  }
}
