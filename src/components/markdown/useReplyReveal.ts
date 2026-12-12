import { useLayoutEffect, useRef, useState } from 'react'
import { onMotionInterrupted } from '../../utils/uiMotion.js'

export type ReplyRevealRange = { start: number; end: number; at: number }

const GLYPH_INTERVAL_MS = 20
const MAX_STAGGER_MS = 520
const CATCH_UP_STAGGER_MS = 220
const CATCH_UP_BACKLOG = 24
// Past a normal packet, shorten the stagger gradually. Keep a new paint opportunity
// about every 10ms even for a very large packet on a high refresh rate display.
const NORMAL_PACKET = 48
const CATCH_UP_PACKET = 144
const DENSE_BATCH_SPANS = 22
export const REPLY_REVEAL_MS = 95
const segmenter = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : undefined

const appendRanges = (added: string, start: number, at: number, backlog: number, ranges: ReplyRevealRange[]) => {
  if (!added) {
    return
  }
  const segments = segmenter?.segment(added)
  // A queued burst catches up within a fraction of a second, even when parsing coalesces packets.
  const density = Math.min(1, Math.max(0, (added.length - NORMAL_PACKET) / (CATCH_UP_PACKET - NORMAL_PACKET)))
  const count = Math.min(added.length, Math.round(NORMAL_PACKET - density * (NORMAL_PACKET - DENSE_BATCH_SPANS)))
  const catchUp = Math.min(1, Math.max(density, backlog / CATCH_UP_BACKLOG))
  const budget = MAX_STAGGER_MS - catchUp * (MAX_STAGGER_MS - CATCH_UP_STAGGER_MS)
  const interval = Math.min(GLYPH_INTERVAL_MS, budget / count)
  for (let offset = 0, i = 1; offset < added.length; i++) {
    let end = Math.max(offset + 1, Math.round(i * added.length / count))
    if (end < added.length) {
      // Preserve graphemes where available and surrogate pairs on legacy WebViews.
      const segment = segments?.containing(end - 1)
      end = segment ? segment.index + segment.segment.length : end
      const next = added.charCodeAt(end)
      if (next >= 0xdc00 && next <= 0xdfff) {
        end++
      }
    }
    ranges.push({ start: start + offset, end: start + end, at })
    offset = end
    at += interval
  }
}

type Snapshot = { key: string; content: string; offset: number; loading: boolean; ranges?: ReplyRevealRange[] }

/** Pace the paint of appended text. All its line boxes exist from the first render. */
export const useReplyReveal = (
  key: string,
  content: string,
  loading: boolean,
  enabled: boolean,
  { nearTail = true, offset = 0, animateInitial = true } = {}
) => {
  const committed = useRef<Snapshot>()
  const [finished, setFinished] = useState<Snapshot>()
  const previous = committed.current?.key === key ? committed.current : undefined
  let ranges: ReplyRevealRange[] | undefined
  const previousEnd = previous ? previous.offset + previous.content.length : offset
  if (enabled && (previous || animateInitial) && (loading || previous?.loading || previous?.ranges) && !document.hidden &&
    window.matchMedia('(prefers-reduced-motion: no-preference)').matches) {
    if (previous?.content === content && previous.offset === offset) {
      ranges = previous === finished ? undefined : previous.ranges
    } else if (!previous || (offset >= previous.offset &&
      content.startsWith(previous.content.slice(offset - previous.offset)))) {
      const now = performance.now()
      const pending = previous?.ranges?.find((range) => range.at > now && range.end > offset)
      ranges = previous?.ranges?.filter((range) => range.end > offset &&
        range.at <= now && range.at + REPLY_REVEAL_MS > now) ?? []
      if (nearTail) {
        const start = Math.max(offset, pending?.start ?? previousEnd)
        const at = pending?.at ?? now
        const added = content.slice(start - offset)
        appendRanges(added, start, at, previousEnd - start, ranges)
      }
    }
  }
  useLayoutEffect(() => {
    const snapshot = { key, content, offset, loading, ranges }
    committed.current = snapshot
    const last = ranges?.at(-1)
    if (loading || !last) {
      return undefined
    }
    const timer = window.setTimeout(() => {
      if (window.getSelection()?.isCollapsed !== false) {
        setFinished(snapshot)
      }
    }, Math.max(0, last.at + REPLY_REVEAL_MS - performance.now()) + 20)
    return () => clearTimeout(timer)
  }, [content, key, loading, offset, ranges])
  const hasReveal = !!ranges?.length
  useLayoutEffect(() => {
    if (!hasReveal) {
      return undefined
    }
    return onMotionInterrupted(() => {
      const active = committed.current
      if (active?.ranges) {
        setFinished(active)
      }
    })
  }, [hasReveal])
  return ranges
}
