import { useTranslate } from '../../i18n/index.js'
import clsx from 'clsx'
import { memo, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import { IconBookOutline16, IconEditOutline16, IconEllipsisOutline16 } from '../base/icons.js'
import { editMessage, retryUpload, useChatStore } from '../../services/chat/store.js'
import { useAssistantLibrary, undoAutomaticMemory } from '../../services/assistants/library.js'
import type { UserMessage as UserMessageType } from '../../services/chat/types.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { ensureApiKey, openSettings } from '../settings/settingsDialogState.js'
import { openMemoryEditor } from '../settings/memoryEditorState.js'
import { useSessionAgent } from '../session/SessionAssistant.js'
import {
  BranchSwitcher,
  type MessageVersions,
  type SelectMessageVersion,
} from './BranchSwitcher.js'
import { MessageFile } from './MessageFile.js'
import { CopyButton } from './CopyButton.js'
import { ExpandableContent } from './ExpandableContent.js'
import styles from './UserMessage.module.css'

export const UserMessage = memo(function UserMessage({
  sessionId,
  message,
  retryUploadId,
  matchedText,
  isFirst,
  isLast,
  busy,
  versions,
  onSelectVersion,
  onMessageActions,
}: {
  sessionId: string
  message: UserMessageType
  /** 回答因补传附件失败可重试时为该回答 id */
  retryUploadId: string | null
  matchedText?: string
  isFirst: boolean
  isLast: boolean
  busy: boolean
  versions: MessageVersions
  onSelectVersion: SelectMessageVersion
  onMessageActions?: (event: MouseEvent<HTMLElement>) => void
}) {
  const t = useTranslate()
  const memoryEnabled = useAssistantLibrary((state) => state.data.enabled)
  const changes = useAssistantLibrary(({ data }) =>
    data.enabled && message.memoryPermit
      ? data.activity
          .filter(
            (e) =>
              !e.undone &&
              e.current.source?.messageId === message.id &&
              e.current.source.sessionId === sessionId &&
              data.memories.some((n) => n.id === e.current.id && n.revision === e.current.revision)
          )
          .map((e) => e.id)
          .join(',')
      : ''
  )
  const [undoError, setUndoError] = useState(false)
  const agent = useSessionAgent(sessionId)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(message.content)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const filesRef = useRef<HTMLDivElement>(null)
  const isMobile = useIsMobile()
  const canSend = !busy && (draft.trim() !== '' || message.files.length > 0)
  // 刚发送的消息（挂载时创建不足 800ms）播放一次气泡入场动画，历史消息不受影响
  const [fresh] = useState(() => Date.now() - message.createdAt < 800)
  // Start reading originals shortly before the attachments come into view.
  const [filesNear, setFilesNear] = useState(
    () => message.files.length === 0 || typeof IntersectionObserver !== 'function'
  )
  useEffect(() => {
    if (filesNear) {
      return
    }
    const element = filesRef.current
    if (!element) {
      setFilesNear(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setFilesNear(true)
          observer.disconnect()
        }
      },
      { rootMargin: '600px 0px' }
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [filesNear])

  useLayoutEffect(() => {
    const textarea = textareaRef.current
    if (editing && textarea) {
      textarea.style.height = 'auto'
      textarea.style.height = `${Math.min(textarea.scrollHeight, 202)}px`
    }
  }, [editing, draft])

  const sendEdit = () => {
    if (
      canSend &&
      (agent?.model || ensureApiKey()) &&
      editMessage(sessionId, message.id, draft.trim())
    ) {
      setEditing(false)
    }
  }

  return (
    <div
      className={clsx(styles.container, isFirst && styles.isFirst, fresh && styles.fresh)}
      data-message-id={message.id}
    >
      {message.files.length > 0 ? (
        <div
          ref={filesRef}
          className={clsx(
            styles.files,
            message.files.some((file) => !file.isImage) && styles.filesWithDocuments
          )}
        >
          {message.files.map((file) => (
            <MessageFile
              key={file.id}
              file={file}
              sessionId={sessionId}
              createdAt={message.createdAt}
              lazy={!filesNear}
              onRetry={retryUploadId ? () => retryUpload(sessionId, retryUploadId) : null}
            />
          ))}
        </div>
      ) : null}
      {editing ? (
        <div className={styles.editor}>
          <textarea
            ref={textareaRef}
            dir="auto"
            className={styles.textarea}
            aria-label={t('editMessage')}
            autoFocus
            rows={1}
            value={draft}
            disabled={busy}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) {
                return
              }
              if (event.key === 'Escape') {
                setEditing(false)
              } else if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !isMobile) {
                event.preventDefault()
                sendEdit()
              }
            }}
          />
          <div className={styles.editorActions}>
            <Button size="s" variant="outlined" onClick={() => setEditing(false)}>
              {t('cancel')}
            </Button>
            <Button size="s" disabled={!canSend} onClick={sendEdit}>
              {t('send')}
            </Button>
          </div>
        </div>
      ) : (
        <>
          {message.content ? (
            <ExpandableContent
              className={styles.bubble}
              text={message.content}
              matchedText={matchedText}
              messageBody
            />
          ) : null}
          <div className={styles.bottom}>
            {changes && (
              <span className={styles.remembered} role="status">
                <button
                  type="button"
                  onClick={() => openSettings('memorySuggestions', { backToConversation: true })}
                >
                  {t('memoryRemembered', { count: changes.split(',').length })}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setUndoError(false)
                    void undoAutomaticMemory(changes.split(',')).catch(() => setUndoError(true))
                  }}
                >
                  {t('memoryUndo')}
                </button>
                {undoError && <span role="alert">{t('memoryUnchanged')}</span>}
              </span>
            )}
            <div className={clsx(styles.actions, isLast && styles.alwaysShow)}>
              {message.content ? <CopyButton text={message.content} /> : null}
              {memoryEnabled && !changes && message.content.trim() && (
                <IconButton
                  hitArea="layout"
                  icon={<IconBookOutline16 />}
                  tooltip={t('assistantSaveFromMessage')}
                  tooltipPlacement="bottom"
                  onClick={() =>
                    openMemoryEditor({
                      text: message.content,
                      agentId: useChatStore.getState().sessionCache[sessionId]?.agent?.id,
                      source: { sessionId, messageId: message.id },
                    })
                  }
                />
              )}
              <IconButton
                hitArea="layout"
                icon={<IconEditOutline16 />}
                tooltip={t('editMessage')}
                tooltipPlacement="bottom"
                disabled={busy}
                onClick={() => {
                  setDraft(message.content)
                  setEditing(true)
                }}
              />
              {message.content && onMessageActions && (
                <IconButton
                  hitArea="layout"
                  icon={<IconEllipsisOutline16 />}
                  tooltip={t('messageActions')}
                  tooltipPlacement="bottom"
                  aria-haspopup="dialog"
                  onClick={onMessageActions}
                />
              )}
            </div>
            <BranchSwitcher versions={versions} disabled={busy} onSelect={onSelectVersion} />
          </div>
        </>
      )}
    </div>
  )
})
