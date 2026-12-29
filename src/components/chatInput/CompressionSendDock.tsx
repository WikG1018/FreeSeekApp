import { memo, useMemo, type RefObject } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { modelLabel, type ModelSelection } from '../../services/providers.js'
import {
  cancelPendingEdit,
  cancelPendingSend,
  canSendPendingWithContext,
  editPendingSend,
  latestCompressionSuggestion,
  manualCompressionFor,
  rebindPendingSend,
  resumeSendQueue,
  stopReply,
  useChatStore,
} from '../../services/chat/store.js'
import { IconChevronDownOutline14, IconClockOutline16, IconFileOutline16, IconWarningOutline16 } from '../base/icons.js'
import { useOptionPanel } from '../base/OptionPanel.js'
import styles from './CompressionSendDock.module.css'

export const CompressionSendDock = memo(function CompressionSendDock({ sessionId, editorRef, hasDraft, busy, selection }: {
  sessionId: string
  editorRef: RefObject<HTMLTextAreaElement>
  hasDraft: boolean
  busy: boolean
  selection: ModelSelection
}) {
  const t = useTranslate()
  const session = useChatStore((state) => state.sessionCache[sessionId])
  const queue = useChatStore((state) => state.sendQueues.get(sessionId))
  const progress = useChatStore((state) => state.compressing[sessionId])
  const manual = useChatStore((state) => manualCompressionFor(state, sessionId))
  const importing = useChatStore((state) => state.importingHistory)
  const running = Boolean(progress || manual)
  const suggestion = useMemo(() => busy ? undefined : latestCompressionSuggestion(session), [busy, session])
  const pause = queue?.pause
  const items = queue?.saved?.items ?? []
  const count = items.length
  // Compression itself lives in the transcript. Only use composer space for a real queue.
  const visible = Boolean(count || queue?.working || queue?.error || queue?.editing)
  const panel = useOptionPanel(t('compressionDockDetails'), {
    kind: 'compression', side: 'top', editorRef, disabled: !visible || importing,
    focusFirst: false,
  })
  const canUseHistory = useMemo(() => session && pause?.kind === 'compression' && !busy
    ? canSendPendingWithContext(session, queue) : false, [session, pause?.kind, queue, busy])
  if (!visible) {
    return null
  }

  const stopping = manual?.stopping || (running && pause?.detail?.key === 'compressionCancelled')
  const collapsedTitle = stopping ? 'compressionStopping' : running ? 'sendQueueAfterCompression'
    : suggestion ? 'compressionDockSuggested' : pause?.kind === 'compression' ? 'compressionDockPaused'
      : pause?.kind === 'restored' ? 'sendQueueWaitConfirm' : pause ? 'sendQueuePaused'
        : busy ? 'sendQueueReplying' : queue?.editing ? 'sendQueueEditing'
          : queue?.error ? 'sendQueuePaused' : 'sendQueueSaving'
  const unknownLimit = suggestion?.error?.localMessage?.params?.unknownLimit === 1
  const progressTitle = progress?.details?.phase === 'split' ? 'compressionSplitting' :
    progress?.details?.phase === 'merge' ? 'compressionMergeStage' : 'compressionManualRunning'
  const title = running && !stopping ? progressTitle : suggestion
    ? unknownLimit ? 'compressionLongHistoryTitle' : 'compressionPromptTitle'
    : !running && pause?.kind === 'restored' ? 'sendQueueRestored' : collapsedTitle
  const badge = count ? t('sendQueueCount', { count }) : running && hasDraft ? t('sendQueueAfterCompression') : ''
  const rounds = progress?.details && t('compressionDockRounds', progress.details)
  const pauseDetail = !running && !suggestion && pause?.detail
  const checkpoint = session?.retainedCompressionCheckpoint ?? session?.compressionCheckpoint
  const hasSavedProgress = Boolean(checkpoint && checkpoint.offset > 0)
  const editOrSave = importing || queue?.working
  const actionBlocked = editOrSave || busy || Boolean(queue?.editing)
  const limitedRecovery = pause?.detail?.key === 'compressionFailedRefused' ||
    pause?.detail?.key === 'compressionRefusalTooLong' || pause?.detail?.key === 'compressionStillTooLong'
  const action = (choice: 'compress' | 'send' | 'continue') => {
    resumeSendQueue(sessionId, choice)
    panel.close()
  }

  return (
    <div className={styles.dock} data-testid="compression-send-dock">
      <button className={styles.rail} type="button" ref={panel.anchorRef} {...panel.trigger}
        data-attention={!running && (pause?.kind === 'compression' || suggestion) ? '' : undefined}>
        <span className={styles.railLeading}>
          {running ? (
            <svg className={styles.ring} width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <circle className={styles.ringTrack} cx="10" cy="10" r="7" />
              <circle className={styles.ringFill} cx="10" cy="10" r="7" pathLength="100"
                strokeDasharray={`${Math.max(0, Math.min(100, progress?.percent ?? 0))} 100`} />
            </svg>
          ) : pause || suggestion ? <IconWarningOutline16 /> : <IconClockOutline16 />}
          <span className={styles.label}>{t(collapsedTitle)}</span>
        </span>
        <span className={styles.railTrailing}>
          {badge && <span className={styles.badge} role="status">{badge}</span>}
          <span className={styles.chevron}><IconChevronDownOutline14 /></span>
        </span>
      </button>
      {queue?.error && !panel.open && <p className={styles.inlineError} role="alert">{t(queue.error.key, queue.error.params)}</p>}
      {panel.render(
        <div className={styles.details}>
          <div className={styles.heading}>
            <strong>{t(title)}</strong>
            {rounds && !stopping && <span className={styles.rounds}>{rounds}</span>}
          </div>
          {running && !stopping && <div className={styles.meter} role="progressbar" aria-label={t(progressTitle)}
            aria-valuenow={progress?.percent} aria-valuetext={rounds}>
            <span style={{ width: `${progress?.percent ?? 0}%` }} />
          </div>}
          {suggestion && <p className={styles.note}>{t(unknownLimit ? 'compressionLongHistory' : 'compressionSuggested')}</p>}
          {pauseDetail && <p className={styles.issue} role="status"><IconWarningOutline16 /><span>{t(pauseDetail.key, pauseDetail.params)}</span></p>}
          {!running && !suggestion && pause?.kind === 'restored' && <p className={styles.note}>{t('sendQueueRestoreHint')}</p>}
          {!running && !suggestion && pause?.kind === 'compression' && (count > 0 || hasSavedProgress) && (
            <p className={styles.note}>{hasSavedProgress && t('sendQueueProgressSaved')} {count > 0 && t('sendQueueSaved')}</p>
          )}
          {count > 0 && <section className={styles.pending} aria-label={t('sendQueueList', { count })}>
            <strong>{t('sendQueueList', { count })}</strong>
            <ol className={styles.list}>
              {items.map((item) => {
                const preview = (item.text.trim() || item.files[0]?.name || '').slice(0, 200)
                return <li className={styles.item} key={item.id}>
                  <div className={styles.preview}>
                    <span title={preview}>{preview}</span>
                    {item.files.length > 0 && (item.text || item.files.length > 1) && <small title={item.files.map(({ name }) => name).join(', ')}>
                      <IconFileOutline16 /><span>{item.files.map(({ name }) => name).join(', ')}</span>
                    </small>}
                    {(item.model !== selection.model || item.connection.providerId !== selection.providerId) && (
                      <small><span>{t('sendQueueModel', { model: modelLabel(item.model) })}</span></small>
                    )}
                    {queue?.editing === item.id && <small>{t('sendQueueEditing')}</small>}
                  </div>
                  <button className={styles.edit} type="button" disabled={editOrSave || Boolean(queue?.editing)}
                    aria-label={t('sendQueueEditItem', { message: preview })} onClick={() => {
                      void editPendingSend(sessionId, item.id).then((edited) => {
                        if (edited) {
                          panel.close()
                          editorRef.current?.focus({ preventScroll: true })
                        }
                      })
                    }}>{t('sendQueueEditButton')}</button>
                  <button type="button" disabled={editOrSave} aria-label={t('sendQueueCancelItem', { message: preview })}
                    onClick={() => cancelPendingSend(sessionId, item.id)}>{t('cancel')}</button>
                </li>
              })}
            </ol>
            {(running || busy) && <p className={styles.note}>{t(running ? 'sendQueueOrder' : 'sendQueueAfterReply')}</p>}
          </section>}
          {queue?.error && <p className={styles.inlineError} role="alert">{t(queue.error.key, queue.error.params)}</p>}
          <div className={styles.actions}>
            {queue?.editing && <button type="button" disabled={editOrSave} onClick={() => cancelPendingEdit(sessionId)}>{t('sendQueueCancelEdit')}</button>}
            {running && <button type="button" disabled={stopping || importing} onClick={() => stopReply(sessionId)}>{t('compressionStop')}</button>}
            {!running && busy && <button type="button" onClick={() => stopReply(sessionId)}>{t('chatInputStopButtonTooltip')}</button>}
            {suggestion && <button type="button" disabled={actionBlocked} onClick={() => action('send')}>{t('compressionSendOnce')}</button>}
            {canUseHistory && !suggestion && <button type="button" disabled={actionBlocked} onClick={() => action('send')}>{t('sendQueueWithContext')}</button>}
            {!running && (suggestion || (pause?.kind === 'compression' && !limitedRecovery)) && (
              <button className={styles.primary} type="button" disabled={actionBlocked} onClick={() => action('compress')}>
                {t(suggestion ? 'compressionGenerate' : 'compressionResume')}
              </button>
            )}
            {!running && !suggestion && pause && pause.kind !== 'compression' && count > 0 && (
              <button className={styles.primary} type="button" disabled={actionBlocked} onClick={() => {
                if (pause.kind === 'connection') {
                  rebindPendingSend(sessionId)
                } else {
                  action('continue')
                }
              }}>{t(pause.kind === 'connection' ? 'sendQueueCurrentModel' : 'sendQueueContinue')}</button>
            )}
          </div>
        </div>
      )}
    </div>
  )
})
