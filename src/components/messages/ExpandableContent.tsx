import { displayLocale } from '../../i18n/numbers.js'
import { memo, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { logEvent } from '../../services/diagnostics/log.js'
import styles from './ExpandableContent.module.css'

const FORMAT_PREVIEW_LENGTH = 1_800
const TEXT_BATCH = 6_000

// Preserve the exact characters for selection, sharing and search. Break only
// at natural boundaries, never in a word, URL, surrogate pair or emoji sequence.
const PlainText = memo(function PlainText({ text }: { text: string }) {
  const first = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const sample = first.current
    const host = sample?.parentElement
    if (!sample || !host) {
      return
    }
    // Use the actual font and available width, including after rotation.
    const measure = () => host.style.setProperty('--fs-text-page-height', sample.offsetHeight + 'px')
    measure()
    const size = new ResizeObserver(measure)
    size.observe(sample)
    return () => {
      size.disconnect()
      host.style.removeProperty('--fs-text-page-height')
    }
  }, [text])
  if (text.length < TEXT_BATCH * 8 || !globalThis.CSS?.supports?.('contain-intrinsic-block-size', 'auto 1px')) {
    return text
  }
  const parts: ReactNode[] = []
  const boundary = /\n|[。！？]|[ \t]+/g
  let start = 0
  while (start < text.length) {
    boundary.lastIndex = start + TEXT_BATCH
    const end = boundary.exec(text) ? boundary.lastIndex : text.length
    parts.push(<span className={styles.plainPart} key={start} ref={start === 0 ? first : undefined}>
      {text.slice(start, end)}
    </span>)
    start = end
  }
  return parts
})

const formattedPreview = (text: string) => {
  const paragraphEnd = text.lastIndexOf('\n\n', FORMAT_PREVIEW_LENGTH)
  const end = paragraphEnd >= FORMAT_PREVIEW_LENGTH / 3 ? paragraphEnd : FORMAT_PREVIEW_LENGTH
  return text.slice(0, end)
}

/** 仅折叠显示；复制、备份与发给模型的内容始终使用完整原文。 */
export const ExpandableContent = ({
  text,
  className,
  render,
  streaming = false,
  messageBody = false,
  matchedText,
}: {
  text: string
  className?: string
  render?: (text: string, expanded: boolean) => ReactNode
  streaming?: boolean
  messageBody?: boolean
  matchedText?: string
}) => {
  const t = useTranslate()
  const [display, setDisplay] = useState<'preview' | 'live' | 'full'>(streaming ? 'live' : 'preview')
  const long = text.length > 16000
  const preview = long && display === 'preview' && !streaming
    ? (render ? formattedPreview(text) : text.slice(0, TEXT_BATCH)) : null
  const reveal = Boolean(matchedText && preview !== null && !preview.includes(matchedText))
  const collapsed = preview !== null && !reveal
  const collapseAnchor = useRef<{ button: HTMLElement; scroll: HTMLElement; top: number }>()
  useLayoutEffect(() => {
    if (streaming || reveal) {
      setDisplay(streaming ? 'live' : 'full')
    }
    const anchor = collapseAnchor.current
    if (anchor && collapsed) {
      const { button, scroll, top } = anchor
      const scale = scroll.getBoundingClientRect().height / scroll.offsetHeight || 1
      scroll.scrollTop += (button.getBoundingClientRect().top - top) / scale
      collapseAnchor.current = undefined
    }
  }, [streaming, reveal, collapsed])
  const content = collapsed ? (
    render ? render(preview, false) : (
      <div className={styles.preview}>{preview}…</div>
    )
  ) : render ? render(text, !streaming && long && (display === 'full' || reveal))
    : long ? <PlainText text={text} /> : text
  return (
    <div className={className} data-message-select-surface={messageBody ? '' : undefined}>
      {messageBody ? <div data-message-share-body="" dir={render ? undefined : "auto"}>{content}</div> : content}
      {long && !streaming ? (
        <button
          type="button"
          className={styles.toggle}
          data-reading-toggle=""
          aria-expanded={!collapsed}
          onClick={({ currentTarget: button }) => {
            const scroll = !collapsed && button.closest<HTMLElement>('[data-testid="message-scroll"]')
            if (scroll) {
              collapseAnchor.current = { scroll, button, top: button.getBoundingClientRect().top }
            }
            logEvent('ui', 'long-content.toggled', { expanded: collapsed, characters: text.length })
            setDisplay(collapsed ? 'full' : 'preview')
          }}
        >
          {!collapsed
            ? t('collapseFullContent')
            : t('expandFullContent', { count: text.length.toLocaleString(displayLocale()) })}
        </button>
      ) : null}
    </div>
  )
}
