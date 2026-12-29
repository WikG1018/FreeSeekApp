import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { create } from 'zustand'
import { useTranslate, type TranslationMessage } from '../../i18n/index.js'
import {
  compressedRoundCount,
  describeCompressionFailure,
} from '../../services/chat/contextCompression.js'
import {
  compressSession,
  compressionPreflight,
  currentContextSummary,
  latestCompressionSuggestion,
  manualCompressionFailure,
  manualCompressionFor,
  stopReply,
  useChatStore,
  type CompressionReceipt,
} from '../../services/chat/store.js'
import type { Session } from '../../services/chat/types.js'
import { turnCount, type CompressionChoice } from '../../services/chat/targetedCompression.js'
import { CompressionDetails } from './CompressionDetails.js'
import {
  IconBookOutline16,
  IconCheckOutline16,
  IconChevronDownOutline14,
  IconClockOutline16,
  IconInfoOutline16,
  IconWarningOutline16,
} from '../base/icons.js'
import { closeTransientPanel } from '../base/transientPanel.js'
import styles from './ContextSummary.module.css'

// A sidebar request reveals the controls in the conversation, never a second overlay.
const useRequest = create(() => ({ id: '' }))
export const openContextSummary = (id: string) => {
  closeTransientPanel()
  useRequest.setState({ id })
}
const clearRequest = (id: string) => {
  if (useRequest.getState().id === id) {
    useRequest.setState({ id: '' })
  }
}

export function useCompressionRow(session: Session, latest?: string, question?: string) {
  const id = session.id
  const request = useRequest((s) => (s.id === id ? s : undefined))
  const manual = useChatStore((s) => Boolean(manualCompressionFor(s, id)))
  const compressing = useChatStore((s) => !!s.compressing[id])
  const receipt = useChatStore((s) => s.compressionReceipts.get(id))
  const pending = useChatStore((s) => s.sendQueues.get(id)?.pause)
  const streaming = useChatStore((s) => !!s.streaming[id])
  const idleSnapshot = streaming || receipt || request ? undefined : session
  // Avoid re-hashing long history on stream frames. A stale marker alone must
  // not display a repair prompt on a different reply branch.
  const recoverable = useMemo(() => {
    if (!idleSnapshot) {
      return 0
    }
    const possible = [
      idleSnapshot.contextSummary,
      idleSnapshot.compressionCheckpoint,
      idleSnapshot.retainedCompressionCheckpoint,
    ].some((s) => s?.retainedReasons?.some((r) => r.reason === 'refusal' && r.end - r.start > 1))
    return possible ? compressionPreflight(id).repairRounds : 0
  }, [id, idleSnapshot])
  const running = manual || compressing
  const awaitingChoice = !!request && !!latestCompressionSuggestion(session)
  const failure = running ? undefined : manualCompressionFailure(session)
  const stoppedReply =
    !running && pending?.replyId === latest && pending?.detail?.key === 'compressionCancelled'
  const summary = session.contextSummary
  const applied =
    receipt &&
    (receipt.result === 'continued' || (summary && receipt.signature === summary.signature))
      ? receipt
      : undefined
  // Keep the row at its original turn when a queued message starts, even if the reply grows.
  const after = running
    ? manual
      ? latest
      : question
    : request || failure || stoppedReply || recoverable
      ? latest
      : applied?.after
  const opened = useRef<{ request: typeof request; latest?: string }>()
  useLayoutEffect(() => () => clearRequest(id), [id])
  useLayoutEffect(() => {
    if (
      request &&
      (running ||
        awaitingChoice ||
        (opened.current?.request === request && opened.current.latest !== latest))
    ) {
      clearRequest(id)
    }
    opened.current = { request, latest }
  }, [running, awaitingChoice, request, id, latest])
  // A question is already waiting for consent. Reveal its own actions instead of
  // starting an independent compression that would leave that question unanswered.
  if (awaitingChoice) {
    return { request, after: latest, node: null }
  }
  if (!running && !request && !failure && !stoppedReply && !applied && !recoverable) {
    return undefined
  }
  return {
    after,
    request,
    node: (
      <CompressionRow
        key={'compression-' + id}
        session={session}
        receipt={applied}
        recoverable={recoverable}
        requested={!!request}
        failure={failure}
        stoppedReply={stoppedReply}
      />
    ),
  }
}

type RowProps = {
  session: Session
  receipt?: CompressionReceipt
  recoverable: number
  requested: boolean
  stoppedReply: boolean
  failure?: TranslationMessage
}

function CompressionRow({
  session,
  requested,
  receipt,
  failure,
  stoppedReply,
  recoverable,
}: RowProps) {
  const t = useTranslate()
  const id = session.id
  const progress = useChatStore((s) => s.compressing[id])
  const manual = useChatStore((s) => manualCompressionFor(s, id))
  const cancelling = useChatStore(
    (s) => s.sendQueues.get(id)?.pause?.detail?.key === 'compressionCancelled'
  )
  const [open, setOpen] = useState(false)
  const [localError, setLocalError] = useState<TranslationMessage>()
  const root = useRef<HTMLDivElement>(null)

  const running = Boolean(manual || progress)
  const stopping = manual?.stopping || cancelling
  const error = failure ?? localError
  const interrupted =
    stoppedReply ||
    error?.key === 'compressionCancelled' ||
    error?.key === 'compressionFailedPaused'
  const noGain = error?.key === 'compressionFailedNoSavings'
  const continued =
    !running && !requested && !error && !stoppedReply && receipt?.result === 'continued'
  const saved = useMemo(
    () =>
      requested && session.contextSummary ? currentContextSummary(session) : session.contextSummary,
    [requested, session]
  )
  const kept = saved
    ? saved.coveredRounds - compressedRoundCount(saved) - turnCount(saved.deferredRanges)
    : 0
  const capacity = receipt?.windowTokens
  const estimate =
    !running && !error && !continued && receipt?.result === 'saved' && saved?.historyEstimate
  const ratio = (n: number) => Math.round((n * 100) / (capacity || 1)) + '%'
  const change = capacity &&
    estimate &&
    ratio(estimate.before) !== ratio(estimate.after) && {
      before: ratio(estimate.before),
      after: ratio(estimate.after),
    }
  const retry = receipt?.retried
  const retryDone = retry && retry.processed === retry.requested
  const expanded = !running && !continued && (requested || open)
  const issue = error && !interrupted && !noGain
  // Reveal only an explicitly opened panel. Background progress must not take over reading.
  useLayoutEffect(() => {
    const element = root.current
    const viewport = element?.closest<HTMLElement>('[data-scroll-edge]')
    if (!element || !viewport || !expanded) {
      return
    }
    const reveal = () => {
      const rect = element.getBoundingClientRect()
      const screen = viewport.getBoundingClientRect()
      const style = getComputedStyle(viewport)
      const scale = screen.height / (viewport.clientHeight || 1)
      const top = screen.top + (parseFloat(style.scrollPaddingTop) || 0) * scale
      const bottom = screen.bottom - (parseFloat(style.scrollPaddingBottom) || 0) * scale
      if (
        (rect.bottom <= bottom && rect.top >= top) ||
        rect.bottom < screen.top ||
        rect.top > screen.bottom
      ) {
        return
      }
      const delta = rect.top < top ? rect.top - top : Math.min(rect.bottom - bottom, rect.top - top)
      if (Math.abs(delta) > 1) {
        viewport.scrollBy({
          top: delta / scale,
          behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
        })
      }
    }
    const observer = new ResizeObserver(reveal)
    observer.observe(element)
    const visible =
      typeof IntersectionObserver === 'function'
        ? new IntersectionObserver(
            ([entry]) => {
              if (entry.isIntersecting) {
                viewport.setAttribute('data-reading-compression', '')
              } else {
                viewport.removeAttribute('data-reading-compression')
              }
            },
            { root: viewport }
          )
        : undefined
    visible?.observe(element)
    return () => {
      observer.disconnect()
      visible?.disconnect()
      viewport.removeAttribute('data-reading-compression')
    }
  }, [expanded])
  const toggle = () => {
    if (expanded) {
      clearRequest(id)
      setOpen(false)
    } else {
      setOpen(true)
    }
  }
  useLayoutEffect(() => {
    if (running) {
      setOpen(false)
      setLocalError(undefined)
    }
  }, [running])
  const generate = async (choice?: CompressionChoice) => {
    setLocalError(undefined)
    try {
      await compressSession(id, choice)
      setOpen(false)
    } catch (cause) {
      setLocalError(manualCompressionFailure(session) ?? describeCompressionFailure(cause))
    }
  }
  const label = () => {
    if (running) {
      if (stopping) {
        return t('compressionStopping')
      }
      if (progress?.details?.phase === 'split') {
        return t('compressionSplitting')
      }
      return t(
        progress?.details?.phase === 'merge' ? 'compressionMergeStage' : 'compressionManualRunning'
      )
    }
    if (continued) {
      return t('compressionAutoContinued')
    }
    if (interrupted) {
      return t('compressionStoppedTitle')
    }
    if (noGain) {
      return t('compressionNoGainTitle')
    }
    if (issue) {
      return t('compressionFailureTitle')
    }
    if (recoverable && !expanded) {
      return t('compressionRepairReady', { count: recoverable })
    }
    if (saved?.recentOnly) {
      return t('compressionRecentTitle')
    }
    if (!saved) {
      return t('compressTitle')
    }
    if (retryDone && !requested) {
      return t('compressionRetrySucceeded')
    }
    return t(kept ? 'compressionPartialTitle' : 'compressionCompleteTitle')
  }
  const status = label()
  const line = (
    <>
      <span className={styles.icon} aria-hidden="true">
        {running ? (
          <span className={styles.spinner} />
        ) : interrupted ? (
          <IconClockOutline16 />
        ) : issue ? (
          <IconWarningOutline16 />
        ) : continued || kept || noGain ? (
          <IconInfoOutline16 />
        ) : saved && !saved.recentOnly ? (
          <IconCheckOutline16 />
        ) : (
          <IconBookOutline16 />
        )}
      </span>
      <span aria-live="polite">{status}</span>
      {running && progress?.percent !== undefined && (
        <span className={styles.figure} aria-hidden="true">
          {progress.percent}%
        </span>
      )}
      {!!change && (
        <span className={styles.figure} aria-label={t('compressionUsageChange', change)}>
          {change.before} → {change.after}
        </span>
      )}
    </>
  )
  return (
    <div
      className={styles.entry}
      ref={root}
      data-testid="compression-inline"
      data-running={running || undefined}
    >
      {running || continued ? (
        <div className={styles.live}>
          {line}
          {running && (
            <button
              type="button"
              className={styles.stop}
              disabled={stopping}
              aria-label={t('compressionStop')}
              onClick={() => stopReply(id)}
            >
              {t('compressionStopShort')}
            </button>
          )}
        </div>
      ) : (
        <button
          type="button"
          className={styles.trigger}
          aria-expanded={expanded}
          data-reading-toggle=""
          onClick={toggle}
        >
          {line}
          <span className={styles.arrow} aria-hidden="true">
            <IconChevronDownOutline14 />
          </span>
        </button>
      )}
      {running && (
        <div
          role="progressbar"
          aria-valuenow={progress?.percent}
          aria-label={status}
          aria-valuetext={progress?.details && t('compressionDockRounds', progress.details)}
          className={styles.track}
        >
          <div style={{ width: (progress?.percent ?? 0) + '%' }} />
        </div>
      )}
      {issue && (
        <p className={styles.issue} role="status">
          {t(
            error.key === 'compressionFailedNetwork'
              ? 'compressionFailedNetworkHint'
              : error.key === 'compressionFailedOutput'
                ? 'compressionFailedOutputHint'
                : error.key,
            error.params
          )}
        </p>
      )}
      {expanded && (
        <CompressionDetails
          session={session}
          generate={generate}
          close={toggle}
          retried={requested ? undefined : retry}
          failed={!!error}
          stoppedReply={stoppedReply}
          noGain={noGain}
        />
      )}
    </div>
  )
}
