import {
  applicableSummary,
  checkpointMatchesHistory,
  mergeRetainedRanges,
  prefixSignature,
  summarySignature,
  validRetainedRanges,
  type ContextRound,
} from './contextCompression.js'
import { selectionMatches } from './targetedCompression.js'
import { rangesContain, retainedRetryRanges, subtractRoundRanges } from './contextSummaryDetails.js'
import type {
  CompressionCheckpoint,
  CompressionRetainedReason,
  ContextRoundRange,
  ContextSummary,
} from './types.js'

type RetainedSource = NonNullable<CompressionCheckpoint['retainedSource']>
export type RetainedRetry = {
  selection?: CompressionCheckpoint['selection']
  rounds: ContextRound[]
  source: RetainedSource
  checkpoint?: CompressionCheckpoint
  knownRefusals: ContextRoundRange[]
}

export const retainedCheckpointMatchesHistory = (
  rounds: ContextRound[],
  prior: ContextSummary | undefined,
  checkpoint?: CompressionCheckpoint
) => {
  if (checkpoint?.selection) {
    return selectionMatches(rounds, prior, checkpoint)
  }
  const source = checkpoint?.retainedSource
  if (
    !checkpoint ||
    !source ||
    !prior ||
    !validRetainedRanges([source], 0, prior.coveredRounds) ||
    !rangesContain(mergeRetainedRanges(retainedRetryRanges(prior)), source) ||
    checkpoint.targetRounds !== source.end - source.start
  ) {
    return false
  }
  const selected = rounds.slice(source.start, source.end)
  return (
    source.signature === prefixSignature(selected, selected.length) &&
    checkpointMatchesHistory(selected, undefined, checkpoint)
  )
}

const knownRefusalsFrom = (
  checkpoint: CompressionCheckpoint | undefined,
  size: number
): ContextRoundRange[] => {
  const reasons = Array.isArray(checkpoint?.retainedReasons) ? checkpoint.retainedReasons : []
  const known = Array.isArray(checkpoint?.knownRefusals) ? checkpoint.knownRefusals : []
  const ranges = [...reasons.filter((range) => range?.reason === 'refusal'), ...known].filter(
    (range) => validRetainedRanges([range], 0, size)
  )
  return validRetainedRanges(ranges, 0, size) ? ranges : mergeRetainedRanges(ranges)
}

/** Use one contiguous span per click. Omitted or refusal-only ranges never enter the retry. */
export const retainedRetryWork = (
  rounds: ContextRound[],
  prior: ContextSummary | undefined,
  checkpoint?: CompressionCheckpoint
): RetainedRetry | undefined => {
  const saved =
    !checkpoint?.selection && retainedCheckpointMatchesHistory(rounds, prior, checkpoint)
      ? checkpoint
      : undefined
  const groups = mergeRetainedRanges(retainedRetryRanges(prior))
  const priorRange = saved?.retainedSource
  const priorRefusals = knownRefusalsFrom(saved, priorRange ? priorRange.end - priorRange.start : 0)
  // An entirely unsuccessful group holds no paid result to reuse. Give the next distinct
  // group a chance on a later click, while keeping every refusal in any saved progress.
  const next =
    saved?.retryRetained && priorRange && !priorRefusals.length && groups.length > 1
      ? (groups.find(({ start }) => start >= priorRange.end) ?? groups[0])
      : undefined
  const range = next ?? priorRange ?? groups[0]
  if (!range) {
    return undefined
  }
  const selected = rounds.slice(range.start, range.end)
  return {
    rounds: selected,
    source: {
      start: range.start,
      end: range.end,
      signature: prefixSignature(selected, selected.length),
    },
    checkpoint: next ? undefined : saved,
    knownRefusals: next ? [] : priorRefusals,
  }
}

const moveRanges = (ranges: ContextRoundRange[], base: number) =>
  ranges.map(({ start, end }) => ({ start: start + base, end: end + base }))

/** Update only the selected source. Apply new refusals even when that retry saved no new notes. */
export const applyRetainedRetry = (
  rounds: ContextRound[],
  prior: ContextSummary,
  work: RetainedRetry,
  generated?: ContextSummary,
  checkpoint?: CompressionCheckpoint
) => {
  const base = work.source.start
  const refused = moveRanges(knownRefusalsFrom(checkpoint, work.rounds.length), base)
  const covered = generated
    ? moveRanges(
        subtractRoundRanges(
          [{ start: 0, end: generated.coveredRounds }],
          generated.retainedRanges ?? []
        ),
        base
      )
    : []
  if (!covered.length && !refused.length) {
    return undefined
  }
  const retainedRanges = subtractRoundRanges(prior.retainedRanges ?? [], covered)
  const reasons = subtractRoundRanges(
    prior.retainedReasons ?? [],
    mergeRetainedRanges([...covered, ...refused])
  )
  const retainedReasons: CompressionRetainedReason[] = [
    ...reasons,
    ...refused.map((range) => ({ ...range, reason: 'refusal' as const })),
  ].sort((a, b) => a.start - b.start)
  const supplements = [...(prior.supplements ?? [])]
  if (generated && covered.length) {
    supplements.push({
      ranges: covered,
      firstAt: rounds[covered[0].start][0].createdAt,
      lastAt: rounds[covered[covered.length - 1].end - 1][0].createdAt,
      text: generated.text,
    })
    supplements.sort((a, b) => a.ranges[0].start - b.ranges[0].start)
  }
  return {
    ...prior,
    retainedRanges: retainedRanges.length ? retainedRanges : undefined,
    retainedReasons: retainedReasons.length ? retainedReasons : undefined,
    supplements: supplements.length ? supplements : undefined,
    signature: summarySignature(rounds, prior.coveredRounds, retainedRanges),
    updatedAt: Date.now(),
  }
}

/** Older readers use the original rounds covered by supplements they cannot interpret. */
export const contextSummaryForArchive = (
  summary: ContextSummary | undefined,
  rounds: ContextRound[]
) => {
  if (
    !summary?.retainedReasons?.length &&
    !summary?.supplements?.length &&
    !summary?.deferredRanges?.length &&
    !summary?.positioned
  ) {
    return summary
  }
  if (!applicableSummary(summary, rounds)) {
    return undefined
  }
  const { retainedReasons, supplements, deferredRanges, positioned, ...base } = summary
  const legacyRanges = mergeRetainedRanges([
    ...(summary.retainedRanges ?? []),
    ...(supplements ?? []).flatMap((note) => note.ranges),
  ])
  return {
    ...base,
    ...(deferredRanges?.length && { deferredRanges }),
    ...(positioned && { positioned }),
    ...(supplements?.length && { historyEstimate: undefined }),
    retainedRanges: legacyRanges.length ? legacyRanges : undefined,
    signature: summarySignature(rounds, summary.coveredRounds, legacyRanges),
    ...(retainedReasons?.length || supplements?.length
      ? {
          retainedContextDetails: {
            version: 1,
            signature: summary.signature,
            historyEstimate: summary.historyEstimate,
            retainedRanges: summary.retainedRanges,
            retainedReasons,
            supplements,
          },
        }
      : {}),
  }
}
