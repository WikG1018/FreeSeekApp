import { Capacitor } from '@capacitor/core'
import { useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { useTranslate } from '../../i18n/index.js'
import { copyText } from '../../utils/clipboard.js'
import { showToast } from '../base/toastState.js'
import { useTransientPanel } from '../base/transientPanel.js'
import {
  messageCaretAtPoint,
  messageInteractive,
  nativeMessageText,
} from './messageTextSelection.js'
import styles from './MessageSelectionHandles.module.css'

type Point = { x: number; y: number }
type Edges = { start: DOMRect; end: DOMRect; viewport: DOMRect; visible: boolean }
type Drag = {
  id: number
  start: boolean
  fixed: Range
  dx: number
  dy: number
  frame: number
  point: Point
  flipped: boolean
  lastFrame: number
  preview?: { left: string; right: string }
}

const endpoint = (range: Range, start: boolean) => {
  const caret = range.cloneRange()
  caret.collapse(start)
  return caret
}

const readingArea = (scroll: HTMLElement) => {
  const rect = scroll.getBoundingClientRect()
  const style = getComputedStyle(scroll)
  const scale = scroll.offsetWidth ? rect.width / scroll.offsetWidth : 1
  const inset = (value: string) => Math.min(rect.height / 3, (parseFloat(value) || 0) * scale)
  const top = Math.max(0, rect.top + inset(style.scrollPaddingTop))
  const bottom = Math.min(innerHeight, rect.bottom - inset(style.scrollPaddingBottom))
  return new DOMRect(rect.left, top, rect.width, Math.max(1, bottom - top))
}
let sequence = 0

export const MessageSelectionHandles = ({
  body,
  onClose,
}: {
  body: HTMLElement
  onClose: () => void
}) => {
  const t = useTranslate()
  const [edges, setEdges] = useState<Edges>()
  const [webCopy, setWebCopy] = useState(false)
  const drag = useRef<Drag>()
  const saved = useRef<Range>()
  const refresh = useRef<() => void>()
  const scroll = body.closest<HTMLElement>('[data-testid="message-scroll"]')
  useTransientPanel(true, onClose)

  useLayoutEffect(() => {
    if (!scroll) {
      return
    }
    let live = true
    let frame = 0
    let menuId = ''
    let lastAnchor = ''
    let native = Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('MessageText')
    setWebCopy(!native)
    const hideMenu = () => {
      if (menuId) {
        void nativeMessageText.dismissCopyMenu({ id: menuId }).catch(() => {})
      }
      menuId = ''
      lastAnchor = ''
    }
    const update = () => {
      frame = 0
      const selection = window.getSelection()
      if (!body.isConnected || !selection) {
        onClose()
        return
      }
      const current =
        selection.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : null
      if (current && body.contains(current.commonAncestorContainer)) {
        saved.current = current.cloneRange()
      } else if (
        current ||
        !saved.current ||
        saved.current.collapsed ||
        !body.contains(saved.current.commonAncestorContainer)
      ) {
        onClose()
        return
      } else {
        // Some WebViews collapse their DOM selection during a scroll or when ActionMode moves.
        selection.removeAllRanges()
        selection.addRange(saved.current.cloneRange())
      }
      const range = saved.current
      const start = endpoint(range, true).getBoundingClientRect()
      const end = endpoint(range, false).getBoundingClientRect()
      const viewport = readingArea(scroll)
      const visible = end.bottom > viewport.top && start.top < viewport.bottom
      setEdges({ start, end, viewport, visible })
      if (!visible || drag.current) {
        hideMenu()
        return
      }
      if (!native) {
        return
      }
      const x = Math.min(innerWidth - 16, Math.max(16, start.top >= viewport.top ? start.x : end.x))
      const y = Math.max(viewport.top + 1, Math.min(viewport.bottom, start.top))
      const key = Math.round(x) + '/' + Math.round(y)
      if (lastAnchor === key) {
        return
      }
      lastAnchor = key
      const position = { x: x / innerWidth, y: y / innerHeight }
      if (menuId) {
        void nativeMessageText.moveCopyMenu({ id: menuId, ...position }).catch(() => {})
        return
      }
      const id = String(++sequence)
      menuId = id
      const result = (value: string) => {
        if (!live || menuId !== id) {
          return
        }
        menuId = ''
        if (value === 'copied') {
          onClose()
          return
        }
        // A dismissed system toolbar is not a request to discard the selected text.
        native = false
        setWebCopy(true)
      }
      void nativeMessageText
        .presentCopyMenu({ id, ...position, copyLabel: t('copy') })
        .then(({ result: action }) => result(action))
        .catch(() => result('unavailable'))
    }
    const schedule = () => {
      if (!frame) {
        frame = requestAnimationFrame(update)
      }
    }
    refresh.current = schedule
    let tap: { id: number; x: number; y: number; top: number } | undefined
    const down = (e: globalThis.PointerEvent) => {
      const target = e.target
      tap = undefined
      if (!(target instanceof Element) || target.closest('[data-message-selection-controls]')) {
        return
      }
      if (!scroll.contains(target) || target.closest(messageInteractive)) {
        onClose()
        return
      }
      if (e.isPrimary) {
        tap = { id: e.pointerId, x: e.clientX, y: e.clientY, top: scroll.scrollTop }
      }
    }
    const moved = (e: globalThis.PointerEvent) => {
      if (tap?.id === e.pointerId && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 8) {
        tap = undefined
      }
    }
    const up = (e: globalThis.PointerEvent) => {
      moved(e)
      if (tap?.id === e.pointerId && Math.abs(scroll.scrollTop - tap.top) < 2) {
        onClose()
      }
      tap = undefined
    }
    const cancel = () => {
      tap = undefined
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    update()
    document.addEventListener('selectionchange', schedule)
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('pointermove', moved, true)
    document.addEventListener('pointerup', up, true)
    document.addEventListener('pointercancel', cancel, true)
    document.addEventListener('keydown', escape)
    scroll.addEventListener('scroll', schedule, true)
    window.addEventListener('resize', schedule)
    window.visualViewport?.addEventListener('resize', schedule)
    return () => {
      live = false
      refresh.current = undefined
      cancelAnimationFrame(frame)
      cancelAnimationFrame(drag.current?.frame ?? 0)
      drag.current = undefined
      hideMenu()
      document.removeEventListener('selectionchange', schedule)
      document.removeEventListener('pointerdown', down, true)
      document.removeEventListener('pointermove', moved, true)
      document.removeEventListener('pointerup', up, true)
      document.removeEventListener('pointercancel', cancel, true)
      document.removeEventListener('keydown', escape)
      scroll.removeEventListener('scroll', schedule, true)
      window.removeEventListener('resize', schedule)
      window.visualViewport?.removeEventListener('resize', schedule)
    }
  }, [body, scroll, onClose, t])

  const move = () => {
    const active = drag.current
    if (!active || !scroll) {
      return
    }
    active.frame = 0
    const area = readingArea(scroll)
    const bounds = body.getBoundingClientRect()
    const { x, y } = active.point
    const band = Math.min(48, area.height / 5)
    const now = performance.now()
    const frameLength = Math.min(32, Math.max(1, now - active.lastFrame))
    active.lastFrame = now
    const speed = (distance: number) => Math.min(1, distance / band) * frameLength
    let delta = 0
    if (y < area.top + band) {
      delta = -Math.min(Math.max(0, area.top - bounds.top), speed(area.top + band - y))
    }
    if (y > area.bottom - band) {
      delta = Math.min(Math.max(0, bounds.bottom - area.bottom), speed(y - area.bottom + band))
    }
    const before = scroll.scrollTop
    if (delta) {
      scroll.scrollTop += delta
    }
    const current = body.getBoundingClientRect()
    const hit = messageCaretAtPoint(
      body,
      Math.max(current.left + 1, Math.min(current.right - 1, x + active.dx)),
      Math.max(
        area.top + 1,
        current.top + 1,
        Math.min(area.bottom - 1, current.bottom - 1, y + active.dy)
      )
    )
    if (hit) {
      active.preview = {
        left: Array.from(hit.node.data.slice(Math.max(0, hit.offset - 24), hit.offset))
          .slice(-6)
          .join(''),
        right: Array.from(hit.node.data.slice(hit.offset, hit.offset + 24))
          .slice(0, 6)
          .join(''),
      }
    }
    if (
      hit &&
      (hit.node !== active.fixed.startContainer || hit.offset !== active.fixed.startOffset)
    ) {
      const afterFixed = active.fixed.comparePoint(hit.node, hit.offset) > 0
      active.flipped = active.start === afterFixed
      window
        .getSelection()
        ?.setBaseAndExtent(
          active.fixed.startContainer,
          active.fixed.startOffset,
          hit.node,
          hit.offset
        )
    }
    refresh.current?.()
    if (delta && scroll.scrollTop !== before) {
      active.frame = requestAnimationFrame(move)
    }
  }
  const startDrag = (e: PointerEvent<HTMLSpanElement>, start: boolean, edge: DOMRect) => {
    const range = saved.current
    if (!e.isPrimary || !range || drag.current) {
      return
    }
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = {
      id: e.pointerId,
      start,
      fixed: endpoint(range, !start),
      frame: 0,
      flipped: false,
      lastFrame: performance.now() - 16,
      dx: edge.x - e.clientX,
      dy: edge.y + edge.height / 2 - e.clientY,
      point: { x: e.clientX, y: e.clientY },
    }
    refresh.current?.()
  }
  const endDrag = (e: PointerEvent<HTMLSpanElement>) => {
    const active = drag.current
    if (active?.id !== e.pointerId) {
      return
    }
    cancelAnimationFrame(active.frame)
    if (e.type === 'pointerup') {
      active.point = { x: e.clientX, y: e.clientY }
      move()
      cancelAnimationFrame(active.frame)
    }
    drag.current = undefined
    refresh.current?.()
  }
  if (!edges) {
    return null
  }
  const handle = (start: boolean) => {
    const logicalStart = drag.current?.flipped ? !start : start
    const edge = logicalStart ? edges.start : edges.end
    const left = Math.max(0, Math.min(innerWidth - 44, edge.x - (logicalStart ? 44 : 0)))
    const visible =
      edge.height > 0 && edge.bottom >= edges.viewport.top && edge.top < edges.viewport.bottom
    return (
      <span
        aria-hidden="true"
        data-handle={logicalStart ? 'start' : 'end'}
        className={styles.handle}
        style={
          {
            left,
            top: edge.bottom,
            '--handle-tip': edge.x - left + 'px',
            visibility: visible || drag.current?.start === start ? 'visible' : 'hidden',
          } as CSSProperties
        }
        onPointerDown={(e) => startDrag(e, start, edge)}
        onPointerMove={(e) => {
          const active = drag.current
          if (!active || active.id !== e.pointerId) {
            return
          }
          active.point = { x: e.clientX, y: e.clientY }
          if (!active.frame) {
            active.frame = requestAnimationFrame(move)
          }
        }}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
      />
    )
  }
  return createPortal(
    <div data-message-selection-controls="" data-dragging={drag.current ? '' : undefined}>
      {handle(true)}
      {handle(false)}
      {drag.current?.preview && (
        <div
          aria-hidden="true"
          className={styles.loupe}
          dir="auto"
          style={{
            left: Math.max(86, Math.min(innerWidth - 86, drag.current.point.x)),
            top:
              drag.current.point.y - 64 >= edges.viewport.top
                ? drag.current.point.y - 64
                : Math.min(edges.viewport.bottom - 40, drag.current.point.y + 32),
          }}
        >
          <span>{drag.current.preview.left}</span>
          <i />
          <span>{drag.current.preview.right}</span>
        </div>
      )}
      {webCopy && edges.visible && !drag.current && (
        <button
          type="button"
          className={styles.copy}
          style={{
            left: Math.max(36, Math.min(innerWidth - 36, edges.start.x)),
            top: Math.max(edges.viewport.top, edges.start.top - 44),
          }}
          onPointerDown={(e) => e.preventDefault()}
          onClick={async () => {
            const text = window.getSelection()?.toString() || saved.current?.toString()
            if (text && (await copyText(text))) {
              onClose()
            } else {
              showToast(t('copyFailed'))
            }
          }}
        >
          {t('copy')}
        </button>
      )}
    </div>,
    document.body
  )
}
