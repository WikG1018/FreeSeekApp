import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Source } from '../../services/chat/view.js'
import { onMotionInterrupted } from '../../utils/uiMotion.js'
import { toMdAst } from '../../services/markdown/parse.js'
import { diagnosticError, logEvent } from '../../services/diagnostics/log.js'
import { useSettings } from '../../services/settings.js'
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

// Start with the real layout: an estimated row height would move the scroll
// anchor when loading earlier messages. Let the browser skip only distant,
// settled text, and restore normal painting well before it reaches the screen.
function deferDistantText(element: HTMLElement) {
  const container = element.parentElement
  if (
    !container?.hasAttribute('data-message-share-body') ||
    !('contentVisibility' in container.style) || !('containIntrinsicBlockSize' in container.style) ||
    typeof IntersectionObserver !== 'function' || typeof ResizeObserver !== 'function' ||
    element.querySelector('img, video, svg, canvas, pre, table, math, [data-reply-reveal]')
  ) {
    return
  }
  let far = false
  let width = 0
  let height = 0
  let remeasure = 0
  let disposed = false
  const restore = () => {
    container.style.removeProperty('content-visibility')
    container.style.removeProperty('contain-intrinsic-block-size')
  }
  const update = () => {
    if (far && height > 0) {
      container.style.containIntrinsicBlockSize = height + 'px'
      container.style.contentVisibility = 'auto'
    } else {
      restore()
    }
  }
  const invalidate = () => {
    if (disposed || !container.style.contentVisibility) {
      return
    }
    restore()
    height = 0
    size.unobserve(container)
    remeasure = requestAnimationFrame(() => size.observe(container))
  }
  const size = new ResizeObserver(([entry]) => {
    if (disposed) {
      return
    }
    const box = entry.contentRect
    const resized = width !== box.width
    width = box.width
    if (resized && container.style.contentVisibility) {
      // The previous width's height is no longer valid, even far off screen.
      invalidate()
      return
    }
    height = box.height
    update()
  })
  const proximity = new IntersectionObserver(([entry]) => {
    if (disposed) {
      return
    }
    far = !entry.isIntersecting
    update()
  }, { root: container.closest('[data-testid="message-scroll"]'), rootMargin: '1200px 0px' })
  size.observe(container)
  proximity.observe(container)
  // Android text zoom can rewrap lines without changing the width of the view.
  const off = useSettings.subscribe((state, previous) => {
    if (state.fontScale !== previous.fontScale || state.useSystemFont !== previous.useSystemFont) {
      invalidate()
    }
  })
  document.fonts?.addEventListener?.('loadingdone', invalidate)
  return () => {
    disposed = true
    off()
    document.fonts?.removeEventListener?.('loadingdone', invalidate)
    cancelAnimationFrame(remeasure)
    proximity.disconnect()
    size.disconnect()
    restore()
  }
}

// A single Markdown list can contain thousands of rows. Append a bounded
// prefix per frame only on explicit expansion, never when displaying a live
// reply or measuring the height of history above the reader.
const BLOCK_BATCH = 128
function useExpandedBlocks(ast: Document['ast'] | null, expanded: boolean) {
  const [limit, setLimit] = useState(BLOCK_BATCH)
  const visible = useMemo(() => {
    if (!expanded || !ast) {
      return ast
    }
    let remaining = limit
    for (const [index, node] of ast.children.entries()) {
      const count = node.type === 'list' ? node.children.length : 1
      if (count > remaining) {
        const children = ast.children.slice(0, index)
        if (node.type === 'list' && remaining) {
          children.push({ ...node, children: node.children.slice(0, remaining) })
        }
        return { ...ast, children }
      }
      remaining -= count
    }
    return ast
  }, [ast, limit, expanded])
  useEffect(() => {
    if (!expanded && limit !== BLOCK_BATCH) {
      setLimit(BLOCK_BATCH)
    } else if (visible !== ast) {
      const frame = requestAnimationFrame(() => setLimit((size) => size + BLOCK_BATCH))
      return () => cancelAnimationFrame(frame)
    }
    return undefined
  }, [expanded, visible, ast, limit])
  return visible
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
  deferOffscreen = false,
  exactLayout = false,
  expanded = false,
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
  deferOffscreen?: boolean
  exactLayout?: boolean
  expanded?: boolean
}) {
  const observedTail = useRef<{ key: string; near: boolean }>()
  const nearTail = observedTail.current?.key !== cacheKey || observedTail.current.near
  const throttledMarkdown = useThrottleMarkdownRender(content, loading, !nearTail)
  const keepLinkLabels = !disableLink && (loading || stabilizeLinks)
  const request = useMemo(() => ({
    content: throttledMarkdown,
    options: { sources, disableLink, stabilizeLinks: keepLinkLabels },
    expanded,
  }), [throttledMarkdown, sources, disableLink, keepLinkLabels, expanded])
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
  const reveal = useReplyReveal(cacheKey, ast ? renderedText : '', loading, revealText, {
    nearTail,
    animateInitial: revealInitial,
  })
  const wasLoading = useRef(false)
  const visibleAst = useExpandedBlocks(ast, expanded && renderedText === content)
  const layoutPending = (parser.asynchronous && (parser.pending || renderedText !== content)) || visibleAst !== ast
  useLayoutEffect(() => {
    body.current?.toggleAttribute('data-formatting', request.expanded && layoutPending)
  }, [request.expanded, layoutPending, ast])
  const canDefer = deferOffscreen && !loading && !layoutPending && renderedText.length >= 512
  useLayoutEffect(() => {
    if (canDefer && ast && body.current) {
      return deferDistantText(body.current)
    }
    return undefined
  }, [canDefer, ast, cacheKey])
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
  return visibleAst ? (
    <>
      <MarkdownAstRenderer
        key={cacheKey}
        rootRef={body}
        className={className}
        ast={visibleAst}
        exactLayout={exactLayout || expanded}
        loading={loading}
        reveal={reveal}
      />
      {trackTail && <span ref={tail} className="ds-reply-tail" aria-hidden="true" />}
    </>
  ) : null
})
