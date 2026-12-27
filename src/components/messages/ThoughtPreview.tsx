import { useCallback, useLayoutEffect, useReducer, useRef, type AnimationEvent } from 'react'
import type { ThinkingStep } from '../../services/chat/view.js'
import { listenMediaQuery } from '../../utils/mediaQuery.js'
import { watchUiMotion } from '../../utils/uiMotion.js'
import { REPLY_REVEAL_ANIMATION, renderRevealedText } from '../markdown/renderRevealedText.js'
import { useReplyReveal, type ReplyRevealRange } from '../markdown/useReplyReveal.js'
import styles from './ReplyArea.module.css'

const KEEP_CHARACTERS = 4_096
const MAX_CHARACTERS = 2 * KEEP_CHARACTERS
const EXIT_MS = 180

type Preview = { key: string; text: string; offset: number; reveal?: ReplyRevealRange[] }

const canAnimate = () => !document.hidden &&
  window.matchMedia('(prefers-reduced-motion: no-preference)').matches

const textRowBottom = (body: HTMLElement, end: number, line: number) => {
  if (end <= 0) { return line }
  const height = body.offsetHeight
  if (end >= (body.textContent?.length ?? 0)) {
    return height
  }
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  for (let leaf = walker.nextNode() as Text | null; leaf; leaf = walker.nextNode() as Text | null) {
    if (end > leaf.length) {
      end -= leaf.length
    } else if (end > 0) {
      const range = document.createRange()
      range.setStart(leaf, end - 1)
      range.setEnd(leaf, end)
      const glyph = range.getBoundingClientRect()
      // Fonts with tall ink can extend past their line box, especially at large text sizes.
      const bounds = body.getBoundingClientRect()
      // Range rectangles include app zoom. The row height and transform use local pixels.
      const scale = height && bounds.height ? bounds.height / height : 1
      const middle = ((glyph.top + glyph.bottom) / 2 - bounds.top) / scale
      return Math.min(height, (Math.floor(Math.max(0, middle) / line) + 1) * line)
    }
  }
  return line
}

// When a very long paragraph rolls out of the preview, drop only complete visual lines.
const lineStartNear = (head: Text, probe: number) => {
  const range = document.createRange()
  const top = (index: number) => {
    range.setStart(head, index)
    range.setEnd(head, index + 1)
    return range.getBoundingClientRect().top
  }
  const rowTop = top(probe)
  let low = 0
  let high = probe
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (top(middle) < rowTop - 1) {
      low = middle + 1
    } else {
      high = middle
    }
  }
  return low
}

/** Follow only the newest five revealed lines, and keep their text during the exit. */
export const ThoughtPreview = ({ step, show, close }: { step?: ThinkingStep; show: boolean; close: boolean }) => {
  const frame = useRef<HTMLDivElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const current = useRef<Preview>()
  const lastKey = useRef<string>()
  const lastGlyph = useRef(0)
  const trimAt = useRef(0)
  const nextFrame = useRef<number>()
  const paintedHeight = useRef<number>()
  const [, finishExit] = useReducer((value: number) => value + 1, 0)
  const source = show ? step?.blocks.map(({ thinking }) => thinking).join('').trimEnd() ?? '' : ''
  const key = step?.key ?? ''
  const showing = source !== ''
  const previous = current.current
  let offset = previous?.key === key ? previous.offset : 0
  if (source.length - offset > MAX_CHARACTERS) {
    const start = source.length - KEEP_CHARACTERS
    const newline = source.indexOf('\n', start)
    const aligned = previous?.key === key ? trimAt.current : 0
    const available = aligned > source.length - MAX_CHARACTERS && aligned <= start
    offset = available ? aligned : start
    if (!available && newline >= 0 && newline - start < 512) {
      offset = newline + 1
    }
    const first = source.charCodeAt(offset)
    if (first >= 0xdc00 && first <= 0xdfff) {
      offset++
    }
  }
  const text = source.slice(offset)
  const reveal = useReplyReveal(showing ? key : '', text, showing, showing, {
    offset,
    nearTail: !frame.current?.closest('[data-motion-paused]'),
    animateInitial: lastKey.current !== key,
  })
  const closing = !showing && close && !!previous && canAnimate()
  const content = showing ? { key, text, offset, reveal } : closing ? previous : undefined

  const position = useCallback((instant = false) => {
    const preview = current.current
    if (!viewport.current || !body.current || !preview) {
      return
    }
    const panel = viewport.current
    const flow = body.current
    const line = parseFloat(getComputedStyle(panel).lineHeight)
    const row = textRowBottom(flow, lastGlyph.current - preview.offset, line)
    const height = Math.min(row, 5 * line)
    const transform = `translateY(${-Math.max(0, row - height)}px)`
    const heightStyle = `${height}px`
    if (flow.style.transform === transform && panel.style.height === heightStyle) {
      return
    }
    if (instant) {
      panel.dataset.repositioning = ''
    }
    panel.style.height = heightStyle
    flow.style.transform = transform
    if (instant) {
      void flow.offsetHeight
      delete panel.dataset.repositioning
    }
  }, [])

  const queuePosition = useCallback(() => {
    if (nextFrame.current !== undefined) { return }
    nextFrame.current = requestAnimationFrame(() => {
      nextFrame.current = undefined
      position()
    })
  }, [position])

  useLayoutEffect(() => {
    if (!showing || !content || !body.current) {
      return
    }
    const fresh = lastKey.current !== key || !previous
    const cropped = !fresh && previous.offset !== offset
    const firstPending = reveal?.[0]?.start ?? offset + text.length
    lastGlyph.current = fresh ? firstPending : Math.max(offset, lastGlyph.current, firstPending)
    current.current = content
    // An incoming packet and the animation starts for its glyphs often land
    // together. Measure their common row once, after the DOM changes settle.
    if (!fresh && !cropped && reveal?.length && canAnimate()) {
      queuePosition()
    } else {
      // A new viewport has no previous height to transition from.
      position(!fresh && (cropped || !canAnimate()))
    }
    lastKey.current = key
    if (fresh || cropped) {
      trimAt.current = offset
    }
    const head = body.current.firstChild
    if (trimAt.current === offset && head instanceof Text && head.length >= KEEP_CHARACTERS * 1.5) {
      trimAt.current = offset + lineStartNear(head, head.length - KEEP_CHARACTERS)
    }
  })

  useLayoutEffect(() => {
    const flow = body.current
    if (!showing || !flow) {
      return undefined
    }
    const surface = frame.current
    let width: number | undefined
    paintedHeight.current = undefined
    const observer = typeof ResizeObserver === 'function'
      ? new ResizeObserver(entries => {
          for (const entry of entries) {
            if (entry.target === surface) {
              paintedHeight.current = entry.contentRect.height
            } else {
              const resized = width !== undefined && width !== entry.contentRect.width
              width = entry.contentRect.width
              if (resized) {
                trimAt.current = current.current?.offset ?? 0
                position(true)
              }
            }
          }
        }) : undefined
    observer?.observe(flow)
    if (surface) { observer?.observe(surface) }
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    const revealImmediately = () => {
      const view = current.current
      if (view && (reduced.matches || document.hidden)) {
        lastGlyph.current = view.offset + view.text.length
        position(true)
      }
    }
    const unlisten = listenMediaQuery(reduced, revealImmediately)
    document.addEventListener('visibilitychange', revealImmediately)
    return () => {
      observer?.disconnect()
      unlisten()
      document.removeEventListener('visibilitychange', revealImmediately)
      if (nextFrame.current !== undefined) {
        cancelAnimationFrame(nextFrame.current)
        nextFrame.current = undefined
      }
    }
  }, [position, showing])

  useLayoutEffect(() => {
    if (showing || !current.current) {
      return undefined
    }
    const element = frame.current
    if (!closing || !element || typeof element.animate !== 'function') {
      current.current = undefined
      if (closing) {
        finishExit()
      }
      return undefined
    }
    const animation = element.animate([
      { height: `${paintedHeight.current ?? element.offsetHeight}px`, opacity: 1 },
      { height: '0px', opacity: 0 },
    ], { duration: EXIT_MS, easing: 'cubic-bezier(0.23, 0.65, 0.3, 1)', fill: 'forwards' })
    return watchUiMotion(animation, () => {
      current.current = undefined
      finishExit()
    })
  }, [closing, showing])

  const revealGlyph = (event: AnimationEvent<HTMLDivElement>) => {
    if (!showing || event.animationName !== REPLY_REVEAL_ANIMATION || !(event.target instanceof HTMLElement)) {
      return
    }
    const end = Number(event.target.dataset.replyReveal)
    if (end > lastGlyph.current) {
      lastGlyph.current = end
      queuePosition()
    }
  }

  return content ? (
    <div ref={frame} className={styles.thoughtPreviewFrame} data-thought-preview-frame="" data-thought-exiting={closing || undefined} aria-hidden="true">
      <div ref={viewport} className={styles.thoughtPreview} data-testid={showing ? 'thought-preview' : undefined}>
        <div ref={body} onAnimationStart={revealGlyph} className={styles.thoughtPreviewText}>
          {renderRevealedText(content.text, content.offset, content.reveal)}
        </div>
      </div>
    </div>
  ) : null
}
