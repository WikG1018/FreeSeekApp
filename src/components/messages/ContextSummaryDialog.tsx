import { useMemo, useState } from 'react'
import { create } from 'zustand'
import { useTranslate, type TranslationMessage } from '../../i18n/index.js'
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
  restoreFullContext,
  stopReply,
  useChatStore,
} from '../../services/chat/store.js'
import type { CompressionRetainedReason, Session } from '../../services/chat/types.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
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
  const text = edit && edit.original === summary ? edit.text : (summary?.text ?? '')
  // 先算清楚这次能压几轮、压完是否真的省空间：太短的对话不该让用户点了才知道没意义。
  const isCompressing = Boolean(compressing)
  const preflight = useMemo(
    () => isCompressing ? { available: false, saves: false, refused: false, retryRounds: 0 } : compressionPreflight(session.id),
    [isCompressing, session]
  )
  const canCompress = preflight.available
  const noSavings = canCompress && !preflight.saves
  const editing = edit !== null && edit.original === summary
  const retryCheckpoint = session.retainedCompressionCheckpoint
  const checkpoint = retryCheckpoint && retainedCheckpointMatchesHistory(rounds, summary, retryCheckpoint)
    ? retryCheckpoint : session.compressionCheckpoint
  const savedProgress = !compressing && checkpoint?.offset && checkpoint.targetRounds &&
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
  const progress = compressing && compressionProgressMessage(compressing)
  const generate = async () => {
    setError(null)
    setRetained([])
    try {
      await compressSession(session.id, setRetained)
      setEdit(null)
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') {
        return
      }
      setError(describeCompressionFailure(e))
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
      closable
      title={t('compressTitle')}
      onClose={close}
      footer={
        <>
          {compressing ? (
            <Button variant="outlined" onClick={() => stopReply(session.id)}>
              {t('cancel')}
            </Button>
          ) : editing && summary ? (
            <>
              <Button variant="outlined" onClick={() => setEdit(null)}>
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
              {canCompress && (
                <Button
                  variant={summary ? 'outlined' : 'primary'}
                  disabled={busy || restoring || noSavings}
                  onClick={() => void generate()}
                >
                  {t(summary ? 'compressionMore' : 'compressionGenerate')}
                </Button>
              )}
              {summary?.recentOnly ? (
                <Button disabled={busy || restoring} onClick={() => void restore()}>
                  {t('compressionRestoreHistory')}
                </Button>
              ) : summary ? (
                <Button
                  disabled={busy}
                  onClick={() => setEdit({ original: summary, text: summary.text })}
                >
                  {t('compressionEdit')}
                </Button>
              ) : (
                !canCompress && <Button onClick={close}>{t('importFinish')}</Button>
              )}
            </>
          )}
        </>
      }
    >
      <p className={styles.hint}>
        {t(
          summary?.recentOnly
            ? 'compressionRestoreHistoryHint'
            : summary
              ? 'compressionSummaryHint'
              : 'compressionHelp'
        )}
      </p>
      {summary && !summary.recentOnly && (
        <section className={styles.label}>
          <strong>
            {summary.retainedRanges?.length
              ? t('compressionCoverageWithOriginals', {
                  count: compressedRoundCount(summary),
                  retained: summary.coveredRounds - compressedRoundCount(summary),
                })
              : t('compressionCoverage', { count: summary.coveredRounds })}
          </strong>
          {summary.historyEstimate && (
            <small>
              {t('compressionFinishedResult', compressionEstimateParams(summary.historyEstimate))}
            </small>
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
          {!editing && canCompress && <small>{t('compressionChargeHint')}</small>}
        </section>
      )}
      <div aria-live="polite" className={styles.status}>
        {restoring
          ? t('compressionRestoringHistory')
          : progress
            ? t(progress.key, progress.params)
            : error
              ? t(error.key, error.params)
              : preflight.refused
                ? t('compressionFailedRefused')
                : !summary && !canCompress
                  ? t('compressionUnavailable')
                  : noSavings
                    ? t('compressionShortHistory')
                    : null}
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
        {!compressing && preflight.retryRounds > 0 && (
          <div>{t('compressionRetainedRetryHint', { count: preflight.retryRounds })}</div>
        )}
        {!compressing && unknownRetained > 0 && (
          <div>{t('compressionRetainedUnknown', { count: unknownRetained })}</div>
        )}
        {!compressing && retainedNotes.length > 0 && <div>{retainedNotes.join(' ')}</div>}
      </div>
    </Modal>
  )
}
