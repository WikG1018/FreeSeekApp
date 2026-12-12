import { memo, type ReactNode } from 'react'
import { REPLY_REVEAL_MS, type ReplyRevealRange } from './useReplyReveal.js'

export const REPLY_REVEAL_ANIMATION = 'reply-text-in'

const RevealedText = memo(function RevealedText({ children, at, end }: { children: string; at: number; end: number }) {
  return (
    <span
      data-reply-reveal={end}
      style={{ animationDelay: `${at - performance.now()}ms`, animationDuration: `${REPLY_REVEAL_MS}ms` }}
    >
      {children}
    </span>
  )
})

/** Keep painted text and pending glyphs in the same line boxes. */
export const renderRevealedText = (text: string, offset: number, ranges?: ReplyRevealRange[]) => {
  if (!ranges?.length) {
    return text
  }
  const parts: ReactNode[] = []
  let shown = 0
  for (const range of ranges) {
    if (range.end <= offset) {
      continue
    }
    if (range.start >= offset + text.length) {
      break
    }
    const start = Math.max(0, range.start - offset)
    const end = Math.min(text.length, range.end - offset)
    if (start > shown) {
      parts.push(text.slice(shown, start))
    }
    parts.push(
      <RevealedText key={range.start} at={range.at} end={offset + end}>{text.slice(start, end)}</RevealedText>
    )
    shown = end
  }
  parts.push(text.slice(shown))
  return parts
}
