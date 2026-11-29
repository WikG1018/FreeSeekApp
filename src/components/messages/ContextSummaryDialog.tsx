import { useMemo, useState } from 'react'
import { create } from 'zustand'
import { useTranslate, type TranslationMessage } from '../../i18n/index.js'
import { useAssistantLibrary } from '../../services/assistants/library.js'
import { useProviders } from '../../services/providers.js'
import { getVisibleMessages } from '../../services/chat/branches.js'
import {
  applicableSummary,
  checkpointMatchesHistory,
  compressedRoundCount,
  compressionEstimateParams,
  contextRounds,
  describeCompressionFailure,
} from '../../services/chat/contextCompression.js'
import { formatSummaryRoundRange, remainingSummaryChars } from '../../services/chat/contextSummaryDetails.js'
import { retainedCheckpointMatchesHistory } from '../../services/chat/retainedCompression.js'
import {
  compressSession,
  compressionPreflight,
  compressionProgressMessage,
  editContextSummary,
  manualCompressionFailure,
  manualCompressionFor,
  restoreFullContext,
  stopManualCompression,
  stopReply,
  useChatStore,
} from '../../services/chat/store.js'
import type { CompressionRetainedReason, Session } from '../../services/chat/types.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { openProviderModelSettings } from '../settings/settingsDialogState.js'
import styles from './ContextSummaryDialog.module.css'

const useTarget = create(() => ({ id: '' }))
export const openContextSummary = (id: string) => useTarget.setState({ id })
const close = () => useTarget.setState({ id: '' })

const retentionMessages = {
  refusal: 'compressionRetainedRefusal',
  'output-limit': 'compressionRetainedOutputLimit',
  'context-limit': 'compressionRetainedContextLimit',
  'response-limit': 'compressionRetainedResponseLimit',
  incomplete: 'compressionRetainedIncomplete',
  empty: 'compressionRetainedEmpty',
  'no-savings': 'compressionRetainedNoSavings',
} as const

export function ContextSummaryDialog() {
  const target = useTarget((s) => s.id)
  const session = useChatStore((s) => target && s.activeId === target && s.sessionCache[target])
  return session ? <SummaryEditor key={session.id} session={session} /> : null
}

function SummaryEditor({ session }: { session: Session }) {
  const t = useTranslate()
  const { messages, rootMessageId, inherited, contextSummary } = session
  const { rounds, summary } = useMemo(() => {
    const rounds = contextRounds(getVisibleMessages({ messages, rootMessageId }), inherited)
    return { rounds, summary: applicableSummary(contextSummary, rounds) }
  }, [messages, rootMessageId, inherited, contextSummary])
  const [edit, setEdit] = useState<{ original: NonNullable<typeof summary>; text: string } | null>(
    null
  )
  const [error, setError] = useState<TranslationMessage | null>(null)
  const [retained, setRetained] = useState<CompressionRetainedReason[]>([])
  const [saving, setSaving] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const busy = useChatStore((s) => Boolean(s.streaming[session.id]) || s.importingHistory)
  const compressing = useChatStore((s) => s.compressing[session.id])
  const manual = useChatStore((s) => manualCompressionFor(s, session.id))
  const library = useAssistantLibrary()
  const providers = useProviders()
  const text = edit && edit.original === summary ? edit.text : (summary?.text ?? '')
  // 先算清楚这次能压几轮、压完是否真的省空间：太短的对话不该让用户点了才知道没意义。
  const isCompressing = Boolean(manual || compressing)
  const preflight = useMemo(
    () => isCompressing ? undefined : compressionPreflight(session.id, providers, library),
    [isCompressing, library, providers, session]
  )
  const canCompress = preflight?.available ?? false
  const noSavings = preflight?.available && !preflight.saves
  const model = manual?.model ?? compressing?.model ?? preflight?.model
  const modelSettings = model?.settings
  const editing = edit !== null && edit.original === summary
  const retryCheckpoint = session.retainedCompressionCheckpoint
  const checkpoint = retryCheckpoint && retainedCheckpointMatchesHistory(rounds, summary, retryCheckpoint)
    ? retryCheckpoint : session.compressionCheckpoint
  const savedProgress = !isCompressing && checkpoint?.offset && checkpoint.targetRounds &&
    (checkpoint.retainedSource || checkpointMatchesHistory(rounds, summary, checkpoint)) ? checkpoint : undefined
  const retainedByReason = summary?.retainedReasons ?? savedProgress?.retainedReasons ?? retained
  const unknownRetained = summary
    ? summary.coveredRounds - compressedRoundCount(summary) -
      (summary.retainedReasons ?? []).reduce((count, range) => count + range.end - range.start, 0)
    : 0
  const retainedNotes = Object.entries(retentionMessages).flatMap(([reason, key]) => {
    const count = retainedByReason.reduce(
      (total, range) => total + (range.reason === reason ? range.end - range.start : 0), 0
    )
    return count ? [t(key, { count })] : []
  })
  if (unknownRetained > 0) {
    retainedNotes.push(t('compressionRetainedUnknown', { count: unknownRetained }))
  }
  const progress = compressing && compressionProgressMessage(compressing)
  const availability: TranslationMessage | undefined = noSavings ? { key: 'compressionShortHistory' }
    : !summary && !canCompress
      ? { key: preflight?.refused ? 'compressionFailedRefused' : 'compressionUnavailable' }
      : undefined
  const status: TranslationMessage | undefined = (restoring ? { key: 'compressionRestoringHistory' } : undefined) ??
    (manual?.stopping ? { key: 'compressionStopping' } : undefined) ?? progress ??
    (manual ? { key: 'compressionManualRunning' } : undefined) ??
    error ?? manualCompressionFailure(session) ?? preflight?.failure ?? availability
  const generate = async () => {
    setError(null)
    setRetained([])
    try {
      await compressSession(session.id, setRetained)
      setEdit(null)
    } catch (e) {
      const failure = manualCompressionFailure(session) ?? describeCompressionFailure(e)
      if (useChatStore.getState().activeId === session.id) {
        if (useTarget.getState().id === session.id) {
          setError(failure)
        } else {
          showToast({ ...failure, type: failure.key === 'compressionCancelled' ? undefined : 'error' })
        }
      }
    }
  }
  const save = async () => {
    if (!summary) {
      return
    }
    setError(null)
    setSaving(true)
    try {
      if (await editContextSummary(session.id, summary, text)) {
        setEdit(null)
        showToast({ key: 'compressionSaved' })
      } else {
        setError({ key: 'compressionFailedSave' })
      }
    } finally {
      setSaving(false)
    }
  }
  const restore = async () => {
    if (!summary?.recentOnly) {
      return
    }
    setError(null)
    setRestoring(true)
    try {
      await restoreFullContext(session.id, summary)
      showToast({ key: 'compressionHistoryRestored' })
      close()
    } catch {
      setError({ key: 'compressionRestoreHistoryFailed' })
    } finally {
      setRestoring(false)
    }
  }
  return (
    <Modal
      centered
      title={t('compressTitle')}
      onClose={close}
      footer={
        <>
          {isCompressing ? (
            <>
              <Button variant="outlined" onClick={close}>
                {t(manual ? 'compressionReturnToChat' : 'close')}
              </Button>
              <Button disabled={manual?.stopping}
                onClick={() => (manual ? stopManualCompression : stopReply)(session.id)}>
                {t('compressionStop')}
              </Button>
            </>
          ) : editing && summary ? (
            <>
              <Button variant="outlined" onClick={close}>
                {t('cancel')}
              </Button>
              <Button
                disabled={busy || saving || !text.trim() || text.trim() === summary.text}
                onClick={() => void save()}
              >
                {t('compressionSave')}
              </Button>
            </>
          ) : (
            <>
              {!summary && <Button variant={canCompress ? 'outlined' : 'primary'} onClick={close}>{t('close')}</Button>}
              {canCompress && (
                <Button
                  variant={summary ? 'outlined' : 'primary'}
                  disabled={busy || restoring || noSavings}
                  onClick={() => void generate()}
                >
                  {t(preflight?.retryGroup
                    ? 'compressionRetryRetained'
                    : summary ? 'compressionMore' : 'compressionGenerate')}
                </Button>
              )}
              {summary?.recentOnly ? (
                <Button variant="outlined" disabled={busy || restoring} onClick={() => void restore()}>
                  {t('compressionRestoreHistory')}
                </Button>
              ) : null}
              {summary && <Button onClick={close}>{t('compressionContinueChat')}</Button>}
            </>
          )}
        </>
      }
    >
      {(!summary || summary.recentOnly || editing) && (
        <p className={styles.hint}>
          {t(summary?.recentOnly ? 'compressionRestoreHistoryHint'
            : editing ? 'compressionSummaryHint' : 'compressionHelp')}
        </p>
      )}
      <div aria-live="polite" className={styles.status}>
        {status && t(status.key, status.params)}
        {manual && !manual.stopping && <small>{t('compressionBackgroundHint')}</small>}
        {compressing?.details?.retainedRounds ? (
          <div>{t('compressionProgressRetained', { count: compressing.details.retainedRounds })}</div>
        ) : null}
        {savedProgress && (
          <div>{t('compressionProgressSaved', {
            processedRounds: savedProgress.processedRounds ?? 0,
            totalRounds: (savedProgress.targetRounds ?? 0) -
              (savedProgress.retainedSource ? 0 : summary?.coveredRounds ?? 0),
          })}</div>
        )}
        {summary && !summary.recentOnly && !editing && !isCompressing && (
          <>
            <strong>{t('compressionSaved')}</strong>
            <div>{summary.retainedRanges?.length
              ? t('compressionCoverageWithOriginals', {
                  count: compressedRoundCount(summary),
                  retained: summary.coveredRounds - compressedRoundCount(summary),
                })
              : t('compressionCoverage', { count: summary.coveredRounds })}</div>
          </>
        )}
        {!isCompressing && !editing && retainedNotes.length > 0 && (
          <ul className={styles.reasons}>
            {retainedNotes.map((note) => <li key={note}>{note}</li>)}
          </ul>
        )}
        {!editing && preflight?.retryGroup && (
          <div>{t('compressionRetainedRetryHint', {
            range: formatSummaryRoundRange(preflight.retryGroup),
          })}</div>
        )}
        {summary && !summary.recentOnly && !editing && !isCompressing && summary.historyEstimate && (
          <small>{t('compressionHistoryEstimate', compressionEstimateParams(summary.historyEstimate))}</small>
        )}
        {summary && !editing && canCompress && !noSavings && <small>{t('compressionChargeHint')}</small>}
      </div>
      {model && !editing && (
        <div className={styles.modelInfo}>
          <div>
            <strong>{t('compressionModelLabel', { model: model.name })}</strong>
            <small>{t(model.estimated ? 'compressionWindowEstimated' : 'compressionWindowKnown', {
              tokens: model.windowTokens.toLocaleString(),
            })}</small>
          </div>
          {modelSettings && !busy && (
            <Button size="s" variant="outlined" onClick={() => {
              if (openProviderModelSettings(modelSettings)) {
                close()
              }
            }}>
              {t('compressionModelSettings')}
            </Button>
          )}
        </div>
      )}
      {summary && !summary.recentOnly && (
        <section className={styles.label}>
          {!editing && !isCompressing && (
            <div className={styles.editAction}>
              <Button size="s" variant="outlined" disabled={busy}
                onClick={() => setEdit({ original: summary, text: summary.text })}>
                {t('compressionEdit')}
              </Button>
            </div>
          )}
          {editing ? (
            <textarea
              aria-label={t('compressionSummary')}
              value={text}
              disabled={busy || saving}
              maxLength={remainingSummaryChars(summary)}
              onChange={(event) => setEdit({ original: summary, text: event.target.value })}
            />
          ) : (
            <div className={styles.summaryText}>{summary.text}</div>
          )}
          {summary.supplements?.map((note) => (
            <div key={note.ranges[0].start}>
              <small>{t('compressionRecoveredTurns', {
                ranges: note.ranges.map(formatSummaryRoundRange).join(', '),
                date: new Date(note.firstAt).toLocaleDateString(),
              })}</small>
              <div className={styles.summaryText}>{note.text}</div>
            </div>
          ))}
        </section>
      )}
    </Modal>
  )
}
