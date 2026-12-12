import { memo, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import type { Source } from '../../services/chat/view.js'
import { onMotionInterrupted } from '../../utils/uiMotion.js'
import { toMdAst } from '../../services/markdown/parse.js'
import { diagnosticError, logEvent } from '../../services/diagnostics/log.js'
import { MarkdownAstRenderer } from './MarkdownAstRenderer.js'
import { REPLY_REVEAL_ANIMATION } from './renderRevealedText.js'
import { REPLY_REVEAL_MS, useReplyReveal } from './useReplyReveal.js'
import { useStreamingMarkdown } from './useStreamingMarkdown.js'
import { useThrottleMarkdownRender } from './useThrottleMarkdownRender.js'
import './markdown.css'
import './highlight.css'

type ParseOptions = Parameters<typeof toMdAst>[1]
export type ReplySettling = 'layout' | 'reveal' | null
type Document = {
  content: string
  sources: string | undefined
  disableLink: boolean
  stabilizeLinks: boolean | undefined
  ast: ReturnType<typeof toMdAst>
  size: number
}
const settledDocuments = new Map<string, Document>()
const MAX_DOCUMENTS = 120
const MAX_CACHED_TEXT = 384 * 1024
let cachedText = 0

const parseSettled = (key: string, content: string, options: ParseOptions) => {
  const sources = options.sources && JSON.stringify(options.sources)
  const previous = settledDocuments.get(key)
  if (previous) {
    settledDocuments.delete(key)
    if (previous.content === content && previous.sources === sources &&
      previous.disableLink === options.disableLink && previous.stabilizeLinks === options.stabilizeLinks) {
      settledDocuments.set(key, previous)
      return previous.ast
    }
    cachedText -= previous.size
  }
  const ast = toMdAst(content, options)
  const size = content.length + (sources?.length ?? 0)
  if (size > MAX_CACHED_TEXT / 8) {
    return ast
  }
  settledDocuments.set(key, {
    content, sources, disableLink: options.disableLink, stabilizeLinks: options.stabilizeLinks, ast, size,
  })
  cachedText += size
  for (const [oldKey, old] of settledDocuments) {
    if (settledDocuments.size <= MAX_DOCUMENTS && cachedText <= MAX_CACHED_TEXT) {
      break
    }
    settledDocuments.delete(oldKey)
    cachedText -= old.size
  }
  return ast
}

/**
 * 渲染链路：节流 → 解析 AST → 渲染。
 * 传入 sources 时把正文里的 [citation:N] 渲染为角标。
 */
export const Markdown = memo(function Markdown({
  content,
  loading,
  cacheKey,
  className,
  disableLink,
  sources,
  revealText = false,
  revealInitial = true,
  stabilizeLinks = false,
  onRevealSettling,
}: {
  content: string
  loading: boolean
  cacheKey: string
  className?: string
  disableLink: boolean
  sources?: Source[]
  revealText?: boolean
  revealInitial?: boolean
  stabilizeLinks?: boolean
  onRevealSettling?: (pending: ReplySettling) => void
}) {
  const throttledMarkdown = useThrottleMarkdownRender(content, loading)
  const keepLinkLabels = !disableLink && (loading || stabilizeLinks)
  const request = useMemo(() => ({
    content: throttledMarkdown,
    options: { sources, disableLink, stabilizeLinks: keepLinkLabels },
  }), [throttledMarkdown, sources, disableLink, keepLinkLabels])
  const parser = useStreamingMarkdown(cacheKey, request, loading)
  const previousAst = useRef<{
    key: string
    ast: Document['ast']
    content: string
  }>()
  const previous = previousAst.current?.key === cacheKey ? previousAst.current : undefined
  const firstText = parser.asynchronous ? throttledMarkdown.slice(0, 1_600) : throttledMarkdown
  const synchronousAst = useMemo(() => {
    if (parser.asynchronous && (previousAst.current?.key === cacheKey || parser.ast)) {
      return null
    }
    if (!firstText) {
      return null
    }
    try {
      return loading || parser.asynchronous
        ? toMdAst(firstText, request.options) : parseSettled(cacheKey, firstText, request.options)
    } catch (error) {
      // A failed worker can reach the same parser here. Keep the message usable as text.
      logEvent('ui', 'markdown.plain-fallback', diagnosticError(error), 'warn')
      return {
        type: 'root',
        children: [{ type: 'paragraph', children: [{ type: 'text', value: firstText }] }],
      } satisfies Document['ast']
    }
  }, [cacheKey, firstText, loading, parser.asynchronous, parser.ast, request.options])
  const ast = parser.asynchronous
    ? parser.ast ?? previous?.ast ?? synchronousAst
    : synchronousAst
  const renderedText = parser.asynchronous
    ? parser.content ?? previous?.content ?? firstText
    : firstText
  const body = useRef<HTMLDivElement>(null)
  const tail = useRef<HTMLSpanElement>(null)
  const observedTail = useRef<{ key: string; near: boolean }>()
  const trackTail = !!ast && revealText && loading
  useEffect(() => {
    const marker = tail.current
    if (!trackTail || !marker || typeof IntersectionObserver !== 'function') {
      return undefined
    }
    const observer = new IntersectionObserver(([entry]) => {
      observedTail.current = { key: cacheKey, near: entry.isIntersecting }
    }, {
      root: marker.closest('[data-testid="message-scroll"]'),
      rootMargin: '0px 0px 144px',
    })
    observer.observe(marker)
    return () => observer.disconnect()
  }, [cacheKey, trackTail])
  const nearTail = observedTail.current?.key !== cacheKey || observedTail.current.near
  const reveal = useReplyReveal(cacheKey, ast ? renderedText : '', loading, revealText, {
    nearTail,
    animateInitial: revealInitial,
  })
  const wasLoading = useRef(false)
  const layoutPending = parser.asynchronous && (parser.pending || renderedText !== content)
  useLayoutEffect(() => {
    if (!onRevealSettling) {
      return undefined
    }
    if (loading) {
      if (!wasLoading.current) {
        wasLoading.current = true
        onRevealSettling('reveal')
      }
      return undefined
    }
    const finish = () => {
      wasLoading.current = false
      onRevealSettling(null)
    }
    if (!wasLoading.current || !revealText) {
      finish()
      return undefined
    }
    // The worker can still be formatting the final packet after the model has stopped.
    if (layoutPending) {
      onRevealSettling('layout')
      return undefined
    }
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    // Link destinations and other formatting syntax do not paint glyphs.
    const glyphs = reveal?.length ? body.current?.querySelectorAll<HTMLElement>('[data-reply-reveal]') : undefined
    const last = glyphs?.length ? glyphs[glyphs.length - 1] : undefined
    const end = Number(last?.dataset.replyReveal)
    const lastGlyph = reveal?.find((range) => range.start < end && end <= range.end)
    const remaining = lastGlyph ? lastGlyph.at + REPLY_REVEAL_MS - performance.now() : 0
    if (!last || !lastGlyph || motion.matches || document.hidden ||
      (remaining <= 0 && getComputedStyle(last).opacity === '1')) {
      finish()
      return undefined
    }
    onRevealSettling('reveal')
    // The browser can start the final glyph several frames after React schedules it.
    // Follow its actual animation. Keep a fallback for WebViews that drop events.
    const timer = window.setTimeout(settle, Math.max(0, remaining) + 250)
    const unlisten = onMotionInterrupted(settle)
    const painted = (event: AnimationEvent) => {
      if (event.animationName === REPLY_REVEAL_ANIMATION) {
        settle()
      }
    }
    const cleanup = () => {
      clearTimeout(timer)
      last.removeEventListener('animationend', painted)
      unlisten()
    }
    function settle() {
      cleanup()
      finish()
    }
    last.addEventListener('animationend', painted)
    return cleanup
  }, [layoutPending, loading, onRevealSettling, reveal, revealText])
  useLayoutEffect(() => {
    previousAst.current = ast ? { key: cacheKey, ast, content: renderedText } : undefined
  }, [ast, cacheKey, renderedText])
  return ast ? (
    <>
      <MarkdownAstRenderer
        key={cacheKey}
        rootRef={body}
        className={className}
        ast={ast}
        loading={loading}
        reveal={reveal}
      />
      {trackTail && <span ref={tail} className="ds-reply-tail" aria-hidden="true" />}
    </>
  ) : null
})
