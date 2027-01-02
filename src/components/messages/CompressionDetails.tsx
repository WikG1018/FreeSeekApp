import { displayLocale } from '../../i18n/numbers.js'
import { useMemo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { useAssistantLibrary } from '../../services/assistants/library.js'
import { useProviders } from '../../services/providers.js'
import { getVisibleMessages } from '../../services/chat/branches.js'
import {
  applicableSummary,
  checkpointMatchesHistory,
  compressedRoundCount,
  contextRounds,
  estimateContextHistory,
  type ContextRound,
} from '../../services/chat/contextCompression.js'
import {
  formatSummaryRoundRange,
  remainingSummaryChars,
} from '../../services/chat/contextSummaryDetails.js'
import { retainedCheckpointMatchesHistory } from '../../services/chat/retainedCompression.js'
import {
  canSendPendingWithContext,
  compressionPreflight,
  editContextSummary,
  restoreFullContext,
  resumeSendQueue,
  useChatStore,
  type CompressionReceipt,
} from '../../services/chat/store.js'
import type { ContextSummary, Session } from '../../services/chat/types.js'
import { CompressionRange } from './CompressionRange.js'
import { openCustomCompression } from './customCompressionState.js'
import { turnCount, type CompressionChoice } from '../../services/chat/targetedCompression.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { openProviderModelSettings } from '../settings/settingsDialogState.js'
import styles from './ContextSummary.module.css'

const retentionMessages = {
  refusal: 'compressionRetainedRefusal',
  'output-limit': 'compressionRetainedOutputLimit',
  'context-limit': 'compressionRetainedContextLimit',
  'response-limit': 'compressionRetainedResponseLimit',
  incomplete: 'compressionRetainedIncomplete',
  empty: 'compressionRetainedEmpty',
  'no-savings': 'compressionRetainedNoSavings',
} as const

export function CompressionDetails({
  session,
  generate,
  close,
  failed,
  stoppedReply,
  noGain,
  retried,
}: {
  retried?: CompressionReceipt['retried']
  session: Session
  generate: (choice?: CompressionChoice) => Promise<void>
  close: () => void
  failed: boolean
  stoppedReply: boolean
  noGain: boolean
}) {
  const t = useTranslate()
  const id = session.id
  const providers = useProviders()
  const library = useAssistantLibrary()
  const busy = useChatStore((s) => Boolean(s.streaming[id]) || s.importingHistory)
  const [restoring, setRestoring] = useState(false)
  const [confirmRestore, setConfirmRestore] = useState(false)
  const [restoreError, setRestoreError] = useState(false)
  const [reading, setReading] = useState(false)
  const [choice, setChoice] = useState<Exclude<CompressionChoice, { kind: 'repair' }>>()
  const [showEstimate, setShowEstimate] = useState(false)
  // Reuse the saved state during generation. Rebuilding a long compression plan for
  // every streamed token blocks input on slower phones.
  const idleSession = busy ? undefined : session
  const { saved, rounds, plan, checkpoint } = useMemo(() => {
    const session = idleSession ?? useChatStore.getState().sessionCache[id]
    const rounds = contextRounds(getVisibleMessages(session), session.inherited)
    const saved = applicableSummary(session.contextSummary, rounds)
    const retry = session.retainedCompressionCheckpoint
    const candidate =
      retry && retainedCheckpointMatchesHistory(rounds, saved, retry)
        ? retry
        : session.compressionCheckpoint
    const checkpoint =
      candidate?.offset &&
      candidate.targetRounds &&
      (candidate.retainedSource || checkpointMatchesHistory(rounds, saved, candidate))
        ? candidate
        : undefined
    return { saved, rounds, checkpoint, plan: compressionPreflight(id, providers, library) }
  }, [id, idleSession, providers, library])
  const kept = saved ? saved.coveredRounds - compressedRoundCount(saved) : 0
  const turns = (count: number) =>
    t(count === 1 ? 'compressionTurn' : 'compressionTurns', { count })
  const reasons = (saved ? saved.retainedReasons : checkpoint?.retainedReasons) ?? []
  const unknown = kept - turnCount(reasons) - turnCount(saved?.deferredRanges)
  const canRepair = !choice && !plan.resumingSelection && plan.repairRounds > 0 && !stoppedReply
  const single = turnCount(plan.declined) - plan.repairRounds
  const notes = Object.entries(retentionMessages).flatMap(([reason, key]) => {
    const n = reasons.reduce((n, r) => n + (r.reason === reason ? r.end - r.start : 0), 0)
    if (reason === 'refusal' && plan.repairRounds > 0) {
      return [t('compressionDeclinedGroups', { count: turns(turnCount(plan.declined)) })]
    }
    return n ? [t(key, { count: turns(n) })] : []
  })
  if (unknown > 0) {
    notes.push(t('compressionRetainedUnknown', { count: turns(unknown) }))
  }
  const { retryGroup: retry, model } = plan
  const count = retry ? retry.end - retry.start : 0
  const actionable = Boolean(choice) || (plan.available && plan.saves)
  const queue = useChatStore((s) => s.sendQueues.get(id))
  const useExisting = stoppedReply && !busy && canSendPendingWithContext(session, queue)
  const queueBusy = !!(queue?.working || queue?.editing)
  const restore = async () => {
    if (!saved) {
      return
    }
    setRestoreError(false)
    setRestoring(true)
    try {
      await restoreFullContext(id, saved)
      setConfirmRestore(false)
      showToast({ key: 'compressionHistoryRestored' })
      close()
    } catch {
      setRestoreError(true)
    } finally {
      setRestoring(false)
    }
  }
  if (saved?.recentOnly) {
    return (
      <div className={styles.panel}>
        <p>{t('compressionRestoreHistoryHint')}</p>
        {restoreError && (
          <p className={styles.issue} role="alert">
            {t('compressionRestoreHistoryFailed')}
          </p>
        )}
        <div className={styles.actions}>
          <Button size="s" disabled={busy || restoring} onClick={() => void restore()}>
            {t(restoring ? 'compressionRestoringHistory' : 'compressionRestoreHistory')}
          </Button>
        </div>
      </div>
    )
  }
  if (reading && saved) {
    return <SummaryReader summary={saved} id={id} busy={busy} back={() => setReading(false)} />
  }
  const message = () => {
    if (noGain) {
      return t('compressionFailedNoGainHint')
    }
    if (failed || stoppedReply || checkpoint) {
      return t(saved ? 'compressionPriorKept' : 'compressionPreserved')
    }
    if (saved || plan.failure) {
      return null
    }
    if (plan.refused) {
      return t('compressionFailedRefused')
    }
    if (!actionable) {
      return t(plan.available ? 'compressionShortHistory' : 'compressionUnavailable')
    }
    return t('compressionHelp')
  }
  const hint = canRepair || choice || plan.resumingSelection ? null : message()
  const action = choice
    ? t('compressionRangeStart')
    : plan.resumingSelection
      ? t('compressionResumeSelection')
      : canRepair && !retry
        ? t('compressionNewTurns')
        : stoppedReply
          ? t('compressionResume')
          : retry
            ? t('compressionRetrySome', { count: turns(count) })
            : failed || checkpoint
              ? t('compressionResume')
              : saved
                ? t('compressionMore')
                : t('compressionGenerate')
  return (
    <div className={styles.panel}>
      {plan.failure && <p className={styles.issue}>{t(plan.failure.key, plan.failure.params)}</p>}
      {hint && (!plan.failure || saved) && <p>{hint}</p>}
      {saved && !failed && !stoppedReply && !choice && !plan.resumingSelection && (
        <strong>{t('compressionSavedCount', { count: compressedRoundCount(saved) })}</strong>
      )}
      {canRepair && <p>{t('compressionRepairHint', { count: plan.repairRounds })}</p>}
      {!!single && !choice && !canRepair && !failed && !hint && (
        <p>{t('compressionKeptSingle', { count: single })}</p>
      )}
      {!busy &&
        !queueBusy &&
        !stoppedReply &&
        !plan.failure &&
        !plan.resumingSelection &&
        !!rounds.length && (
          <CompressionRange
            rounds={rounds}
            prior={saved}
            declined={plan.declined}
            value={choice}
            onChange={setChoice}
          />
        )}
      {checkpoint && !canRepair && !choice && (
        <small>
          {t('compressionProgressSaved', {
            processedRounds: checkpoint.processedRounds ?? 0,
            totalRounds:
              (checkpoint.targetRounds ?? 0) -
              (checkpoint.retainedSource ? 0 : (saved?.coveredRounds ?? 0)),
          })}
        </small>
      )}
      {canRepair || choice ? (
        <small>{t('compressionRangeCost')}</small>
      ) : (
        (actionable || stoppedReply) && (
          <small>
            {t(
              retry && !stoppedReply && !failed
                ? 'compressionRetryCost'
                : saved
                  ? 'compressionChargeHint'
                  : 'compressionStartCost'
            )}
          </small>
        )
      )}
      <div className={styles.actions}>
        {useExisting && (
          <Button
            size="s"
            variant="outlined"
            disabled={queueBusy}
            onClick={() => resumeSendQueue(id, 'send')}
          >
            {t('compressionSendOnce')}
          </Button>
        )}
        {saved && (
          <Button
            size="s"
            variant="outlined"
            onClick={() => {
              setShowEstimate(false)
              setReading(true)
            }}
          >
            {t('compressionReadAction')}
          </Button>
        )}
        {!busy && !queueBusy && !stoppedReply && !plan.failure && !plan.resumingSelection && !!rounds.length && (
          <Button
            size="s"
            variant="outlined"
            onClick={() => openCustomCompression(id)}
          >
            {t('compressionCustomOpen')}
          </Button>
        )}
        {saved && !saved.recentOnly && !busy && !queueBusy && (
          <Button
            size="s"
            variant="outlined"
            disabled={restoring}
            onClick={() => {
              setRestoreError(false)
              setConfirmRestore(true)
            }}
          >
            {t('compressionRestoreAction')}
          </Button>
        )}
        {(actionable || stoppedReply) && (
          <Button
            size="s"
            variant={
              canRepair || (saved && !choice && !plan.resumingSelection) ? 'outlined' : 'primary'
            }
            disabled={busy || queueBusy}
            onClick={() => (stoppedReply ? resumeSendQueue(id, 'compress') : void generate(choice))}
          >
            {action}
          </Button>
        )}
        {canRepair && (
          <Button
            size="s"
            disabled={busy || queueBusy}
            onClick={() => void generate({ kind: 'repair' })}
          >
            {t('compressionRepair')}
          </Button>
        )}
      </div>
      {(model || saved || retry || notes.length > 0) && (
        <details
          className={styles.technical}
          onToggle={(event) => setShowEstimate(event.currentTarget.open)}
        >
          <summary>{t('compressionDetails')}</summary>
          {saved && !failed && !stoppedReply && retried && retried.processed > 0 && (
            <small>{t('compressionAddedRounds', { count: retried.processed })}</small>
          )}
          {notes.map((note) => (
            <small key={note}>{note}</small>
          ))}
          {saved && showEstimate && <CompressionEstimate rounds={rounds} saved={saved} />}
          {retry && !stoppedReply && !choice && (
            <small>
              {t('compressionRetainedRetryHint', {
                range: t(count === 1 ? 'compressionTurnRange' : 'compressionTurnsRange', {
                  range: formatSummaryRoundRange(retry),
                }),
              })}
            </small>
          )}
          {model && (
            <div className={styles.modelInfo}>
              <div>
                <strong>
                  {t(saved ? 'compressionNextModel' : 'compressionModelLabel', {
                    model: model.name,
                  })}
                </strong>
                <small>
                  {t(model.estimated ? 'compressionWindowEstimated' : 'compressionWindowKnown', {
                    tokens: model.windowTokens.toLocaleString(displayLocale()),
                  })}
                </small>
              </div>
              {model.settings && !busy && (
                <Button
                  size="s"
                  variant="outlined"
                  onClick={() => {
                    if (model.settings && openProviderModelSettings(model.settings)) {
                      close()
                    }
                  }}
                >
                  {t('compressionModelSettings')}
                </Button>
              )}
            </div>
          )}
        </details>
      )}
      {confirmRestore && saved && (
        <Modal
          centered
          closable
          dismissible={!restoring}
          title={t('compressionRestoreConfirmTitle')}
          onClose={() => setConfirmRestore(false)}
          footer={(closeModal) => (
            <>
              <Button variant="outlined" disabled={restoring} onClick={closeModal}>
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                disabled={busy || restoring}
                onClick={() => void restore()}
              >
                {t(restoring ? 'compressionRestoringHistory' : 'compressionRestoreHistory')}
              </Button>
            </>
          )}
        >
          <p>{t('compressionRestoreConfirmBody')}</p>
          {restoreError && (
            <p className={styles.issue} role="alert">
              {t('compressionRestoreHistoryFailed')}
            </p>
          )}
        </Modal>
      )}
    </div>
  )
}

function CompressionEstimate({ rounds, saved }: { rounds: ContextRound[]; saved: ContextSummary }) {
  const t = useTranslate()
  // historyEstimate measures the last operation against a possibly compressed history.
  // Compare the original turns actually replaced by this summary, including supplements.
  const { original, summary, retained, recent, total } = useMemo(() => {
    const active = estimateContextHistory(rounds, saved)
    const covered = estimateContextHistory(rounds.slice(0, saved.coveredRounds))
    const recent = active.sizes.reduce((sum, n) => sum + n, 0)
    return {
      original: covered.tokens - active.retainedTokens,
      summary: active.tokens - active.retainedTokens - recent,
      retained: active.retainedTokens,
      recent,
      total: active.tokens,
    }
  }, [rounds, saved])
  const compressed = compressedRoundCount(saved)
  const turns = (count: number) =>
    t(count === 1 ? 'compressionTurn' : 'compressionTurns', { count })
  return (
    <div className={styles.estimate}>
      <strong>
        {original > summary
          ? t('compressionSavedTokens', { count: (original - summary).toLocaleString(displayLocale()) })
          : t('compressionNoSavingsNow')}
      </strong>
      <dl>
        <dt>{t('compressionOriginalSize', { count: turns(compressed) })}</dt>
        <dd>{original.toLocaleString(displayLocale())}</dd>
        <dt>{t('compressionSummarySize')}</dt>
        <dd>{summary.toLocaleString(displayLocale())}</dd>
        {retained > 0 && (
          <>
            <dt>{t('compressionKeptSize', { count: turns(saved.coveredRounds - compressed) })}</dt>
            <dd>{retained.toLocaleString(displayLocale())}</dd>
          </>
        )}
        {recent > 0 && (
          <>
            <dt>
              {t('compressionRecentSize', { count: turns(rounds.length - saved.coveredRounds) })}
            </dt>
            <dd>{recent.toLocaleString(displayLocale())}</dd>
          </>
        )}
        <dt>{t('compressionCurrentSize')}</dt>
        <dd>{total.toLocaleString(displayLocale())}</dd>
      </dl>
    </div>
  )
}

function SummaryReader({
  summary,
  id,
  busy,
  back,
}: {
  summary: ContextSummary
  id: string
  busy: boolean
  back: () => void
}) {
  const t = useTranslate()
  const [edit, setEdit] = useState<{
    original: ContextSummary
    text: string
    supplementIndex?: number
  }>()
  const [saving, setSaving] = useState(false)
  const [edited, setEdited] = useState(false)
  const [error, setError] = useState(false)
  const editing = edit && (edit.original === summary || saving)
  const supplementIndex = editing ? edit.supplementIndex : undefined
  const originalText =
    supplementIndex !== undefined
      ? (summary.supplements?.[supplementIndex]?.text ?? '')
      : summary.text
  const text = editing ? edit.text : originalText
  const maxEditChars =
    supplementIndex !== undefined
      ? remainingSummaryChars(summary) + originalText.length
      : remainingSummaryChars(summary)
  const save = async () => {
    setSaving(true)
    try {
      if (await editContextSummary(id, summary, text, supplementIndex)) {
        setEdit(undefined)
        setEdited(true)
      } else {
        setError(true)
      }
    } finally {
      setSaving(false)
    }
  }
  return (
    <div className={styles.panel}>
      <strong role="status">
        {t(editing ? 'compressionEdit' : edited ? 'compressionSaved' : 'compressionReadTitle')}
      </strong>
      {editing ? (
        <>
          <small>{t('compressionSummaryHint')}</small>
          <textarea
            aria-label={t('compressionSummary')}
            value={text}
            disabled={busy || saving}
            autoFocus
            maxLength={maxEditChars}
            onChange={(event) => {
              setError(false)
              setEdit({
                original: summary,
                text: event.target.value,
                supplementIndex,
              })
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !event.nativeEvent.isComposing && !saving) {
                event.preventDefault()
                setError(false)
                setEdit(undefined)
              }
            }}
          />
          {error && (
            <p className={styles.issue} role="alert">
              {t('compressionSummarySaveError')}
            </p>
          )}
        </>
      ) : (
        <div className={styles.summaryText} data-scroll-edge="">
          {summary.text}
          {summary.supplements?.map((note, index) => (
            <section className={styles.supplement} key={note.ranges[0].start}>
              <div className={styles.supplementHead}>
                <small>
                  {t('compressionRecoveredTurns', {
                    ranges: note.ranges.map(formatSummaryRoundRange).join(', '),
                    date: new Date(note.firstAt).toLocaleDateString(displayLocale()),
                  })}
                </small>
                <button
                  type="button"
                  className={styles.supplementEditBtn}
                  disabled={busy}
                  onClick={() => {
                    setEdited(false)
                    setError(false)
                    setEdit({ original: summary, text: note.text, supplementIndex: index })
                  }}
                >
                  {t('compressionEditSupplement')}
                </button>
              </div>
              {note.text}
            </section>
          ))}
        </div>
      )}
      <div className={styles.actions}>
        <Button
          size="s"
          variant="outlined"
          disabled={saving}
          onClick={() => {
            if (editing) {
              setError(false)
              setEdit(undefined)
            } else {
              back()
            }
          }}
        >
          {t(editing ? 'cancel' : 'back')}
        </Button>
        {editing ? (
          <Button
            size="s"
            disabled={busy || saving || !text.trim() || text.trim() === originalText}
            onClick={() => void save()}
          >
            {t('compressionSave')}
          </Button>
        ) : (
          <Button
            size="s"
            variant="outlined"
            disabled={busy}
            onClick={() => {
              setEdited(false)
              setError(false)
              setEdit({ original: summary, text: summary.text })
            }}
          >
            {t('compressionEdit')}
          </Button>
        )}
      </div>
    </div>
  )
}
