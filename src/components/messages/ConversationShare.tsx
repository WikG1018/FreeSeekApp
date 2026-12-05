import clsx from 'clsx'
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import {
  canShareConversationImages,
  canSaveConversationImagesToGallery,
  deliverConversationImages,
  deliverConversationText,
  saveConversationImages,
  shareMessageBlocks,
  shareRoleKey,
  type ShareMessage,
} from '../../services/chat/conversationShare.js'
import type { MessageVersions } from '../../services/chat/branches.js'
import { beginDiagnosticOperation, diagnosticError } from '../../services/diagnostics/log.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import {
  IconCheckOutline16,
  IconChevronLeftOutline16,
  IconChevronRightOutline14,
  IconFileOutline16,
  IconImageOutline16,
  IconShareOutline16,
  IconDownloadOutline16,
} from '../base/icons.js'
import { Modal, closeTopModal, useModalStack } from '../base/Modal.js'
import { useDialogFocus } from '../base/useDialogFocus.js'
import { ExpandableContent } from './ExpandableContent.js'
import styles from './ConversationShare.module.css'

const PAGE = 28
const WINDOW = PAGE * 3

const ShareChoice = memo(function ShareChoice({
  entry,
  version,
  selected,
  disabled,
  toggle,
}: {
  entry: ShareMessage
  version?: MessageVersions
  selected: boolean
  disabled: boolean
  toggle: (id: string) => void
}) {
  const t = useTranslate()
  return (
    <div className={styles.row} data-checked={selected || undefined} data-share-entry={entry.id}>
      <button
        type="button"
        className={styles.check}
        role="checkbox"
        disabled={disabled}
        aria-checked={selected}
        aria-label={t('shareConversationSelectMessage', {
          role: t(shareRoleKey(entry.role)),
          text: entry.text.slice(0, 64),
        })}
        onClick={() => toggle(entry.id)}
      >
        <span>{selected && <IconCheckOutline16 />}</span>
      </button>
      <div
        className={clsx(styles.message, entry.role === 'user' && styles.question)}
        onClick={(event) => {
          if (!disabled && !(event.target as Element).closest('button')) {
            toggle(entry.id)
          }
        }}
      >
        {version && version.ids.length > 1 && (
          <p className={styles.versionNote}>
            {t('shareBranchVersion', { current: version.index + 1, total: version.ids.length })}
          </p>
        )}
        <ExpandableContent
          className={styles.body}
          text={entry.text}
          render={
            entry.role === 'assistant'
              ? (text) =>
                  shareMessageBlocks({ ...entry, text }).map((block, index) =>
                    block.kind === 'code' ? (
                      <pre className={styles.code} key={index}>
                        {block.text}
                      </pre>
                    ) : (
                      <p
                        className={block.kind === 'heading' ? styles.heading : undefined}
                        key={index}
                      >
                        {block.text}
                      </p>
                    )
                  )
              : undefined
          }
        />
      </div>
    </div>
  )
})

const ImagePreview = ({
  files,
  gallery,
  close,
}: {
  files: readonly File[]
  gallery: boolean
  close: () => void
}) => {
  const t = useTranslate()
  const [urls, setUrls] = useState<string[]>([])
  const [index, setIndex] = useState(0)
  const [pending, setPending] = useState<'share' | 'save'>()
  const [saved, setSaved] = useState(false)
  const [feedback, setFeedback] = useState<TranslationKey>()
  const imageRef = useRef<HTMLImageElement>(null)
  const shareAvailable = canShareConversationImages(files)
  useEffect(() => {
    const next = files.map((file) => URL.createObjectURL(file))
    setUrls(next)
    return () => next.forEach((url) => URL.revokeObjectURL(url))
  }, [files])
  useLayoutEffect(() => {
    const viewport = imageRef.current?.parentElement
    if (viewport) {
      viewport.scrollTop = 0
    }
  }, [index])
  const exportImages = async (destination: 'share' | 'save') => {
    if (pending) {
      return
    }
    setPending(destination)
    setFeedback(undefined)
    try {
      if (destination === 'share') {
        await deliverConversationImages(files)
      } else if (await saveConversationImages(files, gallery)) {
        setSaved(gallery)
        setFeedback(gallery ? 'shareConversationGallerySaved' : 'shareConversationImageSaved')
      }
    } catch {
      setFeedback(
        destination === 'share' ? 'shareConversationFailed' : 'shareConversationSaveFailed'
      )
    } finally {
      setPending(undefined)
    }
  }
  return (
    <Modal
      ariaLabel={t('shareConversationImagePreview')}
      className={styles.preview}
      titleClassName={styles.previewTitle}
      mainClassName={styles.previewContent}
      title={
        <>
          <IconButton
            icon={<IconChevronLeftOutline16 />}
            size="xl"
            tone="primary"
            aria-label={t('back')}
            data-modal-initial-focus=""
            disabled={!!pending}
            onClick={closeTopModal}
          />
          <span>{t('shareConversationImagePreview')}</span>
        </>
      }
      onClose={close}
      dismissible={!pending}
      footer={
        <div className={styles.previewFooter}>
          {urls.length > 1 && (
            <div className={styles.previewPages}>
              <IconButton
                size="m"
                hitArea="layout"
                icon={<IconChevronLeftOutline16 />}
                aria-label={t('shareConversationPreviousImage')}
                disabled={index === 0}
                onClick={() => setIndex(index - 1)}
              />
              <span aria-live="polite">
                {t('shareConversationImagePage', { index: index + 1, count: urls.length })}
              </span>
              <IconButton
                size="m"
                hitArea="layout"
                icon={<IconChevronRightOutline14 />}
                aria-label={t('shareConversationNextImage')}
                disabled={index + 1 === urls.length}
                onClick={() => setIndex(index + 1)}
              />
            </div>
          )}
          {feedback && <p role="status">{t(feedback)}</p>}
          <div className={styles.previewActions}>
            <Button
              variant={shareAvailable ? 'outlined' : undefined}
              disabled={!!pending || !urls.length || saved}
              onClick={() => void exportImages('save')}
            >
              <IconDownloadOutline16 />
              {t(
                pending === 'save'
                  ? 'shareConversationSavingImage'
                  : gallery
                    ? 'shareConversationSaveToGallery'
                    : 'shareConversationSaveImage'
              )}
            </Button>
            {shareAvailable && (
              <Button
                disabled={!!pending || !urls.length}
                onClick={() => void exportImages('share')}
              >
                <IconShareOutline16 />
                {t(
                  pending === 'share' ? 'shareConversationPreparing' : 'shareConversationShareImage'
                )}
              </Button>
            )}
          </div>
        </div>
      }
    >
      {urls[index] && (
        <img
          ref={imageRef}
          src={urls[index]}
          className={styles.shareImage}
          alt={t('shareConversationImagePage', { index: index + 1, count: urls.length })}
        />
      )}
    </Modal>
  )
}

export const ConversationShare = ({
  anchor,
  entries,
  versions,
  title,
  branched,
  close,
}: {
  anchor: string
  entries: readonly ShareMessage[]
  versions: ReadonlyMap<string, MessageVersions>
  title: string
  branched: boolean
  close: () => void
}) => {
  const t = useTranslate()
  const initial = entries.findIndex((entry) => entry.id === anchor)
  const [selected, setSelected] = useState(() => {
    const message = entries[initial]
    if (!message) {
      return new Set<string>()
    }
    const companion = entries[initial + (message.role === 'user' ? 1 : -1)]
    return new Set(
      companion?.turn === message.turn && companion.role !== message.role
        ? [anchor, companion.id]
        : [anchor]
    )
  })
  const [range, setRange] = useState(() => ({
    start: Math.max(0, initial - 10),
    end: Math.min(entries.length, Math.max(PAGE, initial + PAGE - 10)),
  }))
  const selection = entries.filter(({ id }) => selected.has(id))
  const rootRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const scrollAnchor = useRef<string | undefined>(anchor)
  const [exiting, setExiting] = useState(false)
  const exitTimer = useRef<number>()
  const operation = useRef<AbortController>()
  const [pending, setPending] = useState<'image' | 'text'>()
  const [feedback, setFeedback] = useState<TranslationKey>()
  const [preview, setPreview] = useState<{ files: readonly File[]; gallery: boolean }>()
  const requestClose = () => {
    if (exiting || pending === 'text') {
      return
    }
    operation.current?.abort()
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      close()
    } else {
      setExiting(true)
      exitTimer.current = window.setTimeout(close, 155)
    }
  }
  const isTop = useModalStack(requestClose)
  useDialogFocus(rootRef, isTop)
  useEffect(
    () => () => {
      clearTimeout(exitTimer.current)
      operation.current?.abort()
    },
    []
  )
  useLayoutEffect(() => {
    const row =
      scrollAnchor.current &&
      scrollRef.current?.querySelector<HTMLElement>(
        '[data-share-entry="' + CSS.escape(scrollAnchor.current) + '"]'
      )
    if (row && scrollRef.current) {
      scrollRef.current.scrollTop = Math.max(0, row.offsetTop - 12)
    }
    scrollAnchor.current = undefined
  }, [range])
  const paginate = (direction: 'earlier' | 'later') => {
    if (direction === 'earlier') {
      const start = Math.max(0, range.start - PAGE)
      scrollAnchor.current = entries[Math.max(start, range.start - 8)]?.id
      setRange({ start, end: Math.min(range.end, start + WINDOW) })
    } else {
      const end = Math.min(entries.length, range.end + PAGE)
      scrollAnchor.current = entries[Math.min(end - 1, range.end)]?.id
      setRange({ start: Math.max(range.start, end - WINDOW), end })
    }
  }
  const toggle = useCallback((id: string) => {
    setFeedback(undefined)
    setSelected((previous) => {
      const next = new Set(previous)
      if (!next.delete(id)) {
        next.add(id)
      }
      return next
    })
  }, [])
  const makeImages = async () => {
    if (!selection.length || pending || exiting) {
      return
    }
    const controller = new AbortController()
    operation.current = controller
    setFeedback(undefined)
    setPending('image')
    const finish = beginDiagnosticOperation('chat', 'conversation.render-share-images', {
      messages: selection.length,
    })
    try {
      const { renderConversationImages } = await import('../../services/chat/shareImages.js')
      const [next, gallery] = await Promise.all([
        renderConversationImages(selection, controller.signal),
        canSaveConversationImagesToGallery(),
      ])
      controller.signal.throwIfAborted()
      if (!next.length) {
        throw new Error('Empty share image')
      }
      setPreview({ files: next, gallery })
      finish('completed', {
        images: next.length,
        bytes: next.reduce((total, image) => total + image.size, 0),
      })
    } catch (error) {
      if (controller.signal.aborted) {
        finish('cancelled')
      } else {
        setFeedback(
          error instanceof Error && error.name === 'ShareImageLimitError'
            ? 'shareConversationImageLimit'
            : 'shareConversationImageFailed'
        )
        finish('failed', diagnosticError(error))
      }
    } finally {
      if (operation.current === controller) {
        operation.current = undefined
      }
      if (!controller.signal.aborted) {
        setPending(undefined)
      }
    }
  }
  const shareText = async () => {
    if (!selection.length || pending || exiting) {
      return
    }
    setFeedback(undefined)
    setPending('text')
    try {
      if ((await deliverConversationText(selection)) === 'copied') {
        setFeedback('shareConversationCopied')
      }
    } catch {
      setFeedback('shareConversationFailed')
    } finally {
      setPending(undefined)
    }
  }
  return (
    <div
      className={styles.panel}
      data-exiting={exiting || undefined}
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label={t('shareConversation')}
      data-testid="conversation-share"
      tabIndex={-1}
    >
      <header className={styles.header}>
        <IconButton
          icon={<IconChevronLeftOutline16 />}
          size="xl"
          tone="primary"
          aria-label={t('back')}
          data-dialog-initial=""
          disabled={pending === 'text'}
          onClick={requestClose}
        />
        <div className={styles.headerTitle}>
          <h2>{t('shareConversation')}</h2>
          <div className={styles.shareOrigin}>
            {branched && <span>{t('branchChatLabel')}</span>}
            <p className={styles.sessionTitle} title={title}>{title}</p>
          </div>
        </div>
        <button
          type="button"
          className={styles.selectAll}
          disabled={!!pending}
          onClick={() => {
            setFeedback(undefined)
            setSelected(
              selected.size === entries.length ? new Set() : new Set(entries.map(({ id }) => id))
            )
          }}
        >
          {t(
            selected.size === entries.length
              ? 'shareConversationClearAll'
              : 'shareConversationSelectAll'
          )}
        </button>
      </header>
      <div className={styles.scroll} ref={scrollRef}>
        <div className={styles.list}>
          {range.start > 0 && (
            <button
              className={styles.paging}
              type="button"
              disabled={!!pending}
              onClick={() => paginate('earlier')}
            >
              {t('loadEarlierMessages', { count: range.start })}
            </button>
          )}
          {entries.slice(range.start, range.end).map((entry) => (
            <ShareChoice
              key={entry.id}
              entry={entry}
              version={versions.get(entry.id)}
              selected={selected.has(entry.id)}
              disabled={!!pending}
              toggle={toggle}
            />
          ))}
          {range.end < entries.length && (
            <button
              className={styles.paging}
              type="button"
              disabled={!!pending}
              onClick={() => paginate('later')}
            >
              {t('loadLaterMessages', { count: entries.length - range.end })}
            </button>
          )}
        </div>
      </div>
      <footer className={styles.dock}>
        {feedback && (
          <p className={styles.feedback} role="status">
            {t(feedback)}
          </p>
        )}
        <p className={styles.count} aria-live="polite">
          {t('shareConversationSelected', { count: selected.size })}
        </p>
        <div className={styles.actions}>
          <Button
            variant="outlined"
            disabled={!selected.size || !!pending}
            onClick={() => void shareText()}
          >
            <IconFileOutline16 />
            {t(pending === 'text' ? 'shareConversationPreparing' : 'shareConversationText')}
          </Button>
          <Button disabled={!selected.size || !!pending} onClick={() => void makeImages()}>
            <IconImageOutline16 />
            {t(pending === 'image' ? 'shareConversationGenerating' : 'shareConversationMakeImage')}
          </Button>
        </div>
      </footer>
      {preview && <ImagePreview {...preview} close={() => setPreview(undefined)} />}
    </div>
  )
}
