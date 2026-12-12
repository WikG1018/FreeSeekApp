import { useEffect, useState, type ReactNode } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { logEvent } from '../../services/diagnostics/log.js'
import styles from './ExpandableContent.module.css'

const FORMAT_PREVIEW_LENGTH = 1_800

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
}: {
  text: string
  className?: string
  render?: (text: string) => ReactNode
  streaming?: boolean
  messageBody?: boolean
}) => {
  const t = useTranslate(),
    [expanded, setExpanded] = useState(streaming)
  useEffect(() => {
    if (streaming) {
      setExpanded(true)
    }
  }, [streaming])
  const long = text.length > 16000
  const collapsed = long && !expanded && !streaming
  const content = collapsed ? (
    render ? render(formattedPreview(text)) : (
      <div className={styles.preview}>{text.slice(0, 6000)}…</div>
    )
  ) : render ? render(text) : text
  return (
    <div className={className} data-message-select-surface={messageBody ? '' : undefined}>
      {messageBody ? <div data-message-share-body="">{content}</div> : content}
      {long && !streaming ? (
        <button
          type="button"
          className={styles.toggle}
          aria-expanded={expanded}
          onClick={() => {
            logEvent('ui', 'long-content.toggled', { expanded: !expanded, characters: text.length })
            setExpanded((value) => !value)
          }}
        >
          {expanded
            ? t('collapseFullContent')
            : t('expandFullContent', { count: text.length.toLocaleString() })}
        </button>
      ) : null}
    </div>
  )
}
