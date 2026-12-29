import {
  checkpointMatchesHistory,
  compressionRefusals,
  mergeRetainedRanges,
  prefixSignature,
  summarySignature,
  type ContextRound,
} from './contextCompression.js'
import { subtractRoundRanges, validRetainedRanges } from './contextSummaryDetails.js'
import type { Connection } from '../providers.js'
import type { RetainedRetry } from './retainedCompression.js'
import type {
  CompressionCheckpoint,
  CompressionRetainedReason,
  CompressionSelection,
  ContextRoundRange,
  ContextSummary,
} from './types.js'

export type CompressionChoice =
  | { kind: 'repair' }
  | { kind: 'range'; start: number; end: number }
  | { kind: 'keep'; count: number }

export const turnCount = (ranges: ContextRoundRange[] = []) =>
  ranges.reduce((total, r) => total + r.end - r.start, 0)

const intersect = (a: ContextRoundRange, b: ContextRoundRange) => {
  const start = Math.max(a.start, b.start)
  const end = Math.min(a.end, b.end)
  return end > start ? { start, end } : undefined
}

const selectedRounds = (rounds: ContextRound[], ranges: ContextRoundRange[]) =>
  ranges.flatMap((r) => rounds.slice(r.start, r.end))

/** Project work offsets back onto the original timeline, without ever covering an excluded turn. */
const originalSpans = (ranges: ContextRoundRange[], spans: ContextRoundRange[]) => {
  const result: ContextRoundRange[] = []
  let offset = 0
  for (const r of ranges) {
    const end = offset + r.end - r.start
    for (const span of spans) {
      const part = intersect(span, { start: offset, end })
      if (part) {
        result.push({ start: r.start + part.start - offset, end: r.start + part.end - offset })
      }
    }
    offset = end
  }
  return result
}

export const selectionMatches = (
  rounds: ContextRound[],
  prior: ContextSummary | undefined,
  saved: CompressionCheckpoint
) => {
  const spec = saved.selection
  const source = saved.retainedSource
  if (
    !spec ||
    !source ||
    prior?.recentOnly ||
    prior?.signature !== spec.priorSignature ||
    !Array.isArray(spec.ranges) ||
    !spec.ranges.length ||
    !validRetainedRanges(spec.ranges, 0, rounds.length) ||
    !Array.isArray(spec.declined) ||
    !validRetainedRanges(spec.declined, 0, turnCount(spec.ranges)) ||
    source.start !== spec.ranges[0].start ||
    source.end !== spec.ranges.at(-1)?.end ||
    source.signature !== prefixSignature(rounds, source.end) ||
    saved.targetRounds !== turnCount(spec.ranges)
  ) {
    return false
  }
  return checkpointMatchesHistory(selectedRounds(rounds, spec.ranges), undefined, saved)
}

const projectedReasons = (
  selection: CompressionSelection,
  reasons: CompressionRetainedReason[] = []
): CompressionRetainedReason[] =>
  reasons.flatMap((r) =>
    originalSpans(selection.ranges, [r]).map((span) => ({ ...span, reason: r.reason }))
  )

/** Preserve the actual rejected group boundaries: neighbouring single refusals are not one group. */
export const refusalGroups = (
  rounds: ContextRound[],
  prior: ContextSummary | undefined,
  checkpoint?: CompressionCheckpoint,
  retry?: CompressionCheckpoint
) => {
  const groups = (prior?.retainedReasons ?? []).filter((r) => r.reason === 'refusal')
  if (
    checkpoint?.version === 2 &&
    checkpoint.retainedReasons?.length &&
    checkpointMatchesHistory(rounds, prior, checkpoint) &&
    validRetainedRanges(
      checkpoint.retainedReasons,
      prior?.coveredRounds ?? 0,
      checkpoint.targetRounds ?? 0
    )
  ) {
    groups.push(...checkpoint.retainedReasons.filter((r) => r.reason === 'refusal'))
  }
  // Even when an explicit repair yielded zero notes its smaller boundaries are durable.
  if (
    retry?.selection &&
    retry.phase === 'merge' &&
    !retry.nodes?.length &&
    retry.retainedReasons?.length &&
    selectionMatches(rounds, prior, retry)
  ) {
    const failed = projectedReasons(retry.selection, retry.retainedReasons).filter(
      (r) => r.reason === 'refusal'
    )
    return [...subtractRoundRanges(groups, failed), ...failed].sort((a, b) => a.start - b.start)
  }
  return groups
}

/** Selected attempts have a separate local checkpoint. A regular send must respect
 * its refusals even when no summary could be committed at all. */
export const skippedForSend = (
  connection: Connection,
  rounds: ContextRound[],
  prior: ContextSummary | undefined,
  checkpoint?: CompressionCheckpoint,
  retry?: CompressionCheckpoint
) => {
  const normal = compressionRefusals(connection, rounds, prior, checkpoint)
  if (
    !retry?.selection ||
    !retry.retainedReasons?.length ||
    !selectionMatches(rounds, prior, retry)
  ) {
    return normal
  }
  const rejected = projectedReasons(retry.selection, retry.retainedReasons).filter(
    (r) => r.reason === 'refusal' && r.start >= (prior?.coveredRounds ?? 0)
  )
  return [...subtractRoundRanges(normal, rejected), ...rejected].sort((a, b) => a.start - b.start)
}

export const chooseRanges = (
  total: number,
  prior: ContextSummary | undefined,
  declined: ContextRoundRange[],
  choice: CompressionChoice | { kind: 'deferred'; end: number }
) => {
  if (choice.kind === 'keep' && (!Number.isSafeInteger(choice.count) || choice.count < 1)) {
    return undefined
  }
  const start = prior?.coveredRounds ?? 0
  const until =
    choice.kind === 'keep' ? total - choice.count : choice.kind === 'repair' ? total : choice.end
  const target = { start: choice.kind === 'range' ? choice.start : 0, end: until }
  if (!validRetainedRanges([target], 0, total)) {
    return undefined
  }
  const raw = choice.kind === 'deferred' ? prior?.deferredRanges : prior?.retainedRanges
  const eligible =
    choice.kind === 'repair'
      ? declined.filter((r) => r.end - r.start > 1)
      : subtractRoundRanges(
          mergeRetainedRanges([...(raw ?? []), ...(start < total ? [{ start, end: total }] : [])]),
          declined.filter((r) => choice.kind === 'deferred' || r.end === r.start + 1)
        )
  const ranges = eligible.map((r) => intersect(r, target)).filter((r) => !!r)
  if (!ranges.length) {
    return undefined
  }
  const retry: ContextRoundRange[] = []
  let offset = 0
  for (const r of ranges) {
    for (const group of declined) {
      const hit = intersect(group, r)
      if (hit && hit.end - hit.start > 1) {
        retry.push({ start: offset + hit.start - r.start, end: offset + hit.end - r.start })
      }
    }
    offset += r.end - r.start
  }
  return {
    kind: choice.kind === 'keep' ? 'range' : choice.kind,
    ranges,
    declined: retry,
    priorSignature: prior?.signature,
  } satisfies CompressionSelection
}

export const pendingSelection = (
  rounds: ContextRound[],
  prior: ContextSummary | undefined,
  checkpoint?: CompressionCheckpoint
) =>
  checkpoint?.selection &&
  selectionMatches(rounds, prior, checkpoint) &&
  (checkpoint.phase !== 'merge' || checkpoint.nodes?.length)
    ? checkpoint.selection
    : undefined

export const selectedWork = (
  rounds: ContextRound[],
  selection: CompressionSelection,
  saved?: CompressionCheckpoint
): RetainedRetry => {
  const { ranges } = selection
  const end = ranges[ranges.length - 1].end
  return {
    selection,
    rounds: selectedRounds(rounds, ranges),
    source: { start: ranges[0].start, end, signature: prefixSignature(rounds, end) },
    knownRefusals: [],
    checkpoint: saved?.selection === selection ? saved : undefined,
  }
}

/** Keep the editable main summary untouched when filling holes or appending a custom selection. */
export const applySelection = (
  rounds: ContextRound[],
  prior: ContextSummary | undefined,
  selection: CompressionSelection,
  generated: ContextSummary,
  declined: CompressionRetainedReason[],
  sections: (ContextRoundRange & { text: string })[]
): ContextSummary | undefined => {
  const finished = originalSpans(selection.ranges, [{ start: 0, end: generated.coveredRounds }])
  const accepted = originalSpans(
    selection.ranges,
    subtractRoundRanges(
      [{ start: 0, end: generated.coveredRounds }],
      generated.retainedRanges ?? []
    )
  )
  if (!accepted.length) {
    return undefined
  }
  const start = prior?.coveredRounds ?? 0
  const end = Math.max(start, finished[finished.length - 1].end, declined.at(-1)?.end ?? 0)
  const tail = end > start ? [{ start, end }] : []
  const retained = subtractRoundRanges(
    mergeRetainedRanges([...(prior?.retainedRanges ?? []), ...tail]),
    accepted
  )
  const reasons = [
    ...subtractRoundRanges(
      [...(prior?.retainedReasons ?? []).filter((r) => r.reason !== 'refusal'), ...declined],
      finished
    ),
    ...projectedReasons(selection, generated.retainedReasons),
  ].sort((a, b) => a.start - b.start)
  const deferred = subtractRoundRanges(
    mergeRetainedRanges([...(prior?.deferredRanges ?? []), ...tail]),
    mergeRetainedRanges([...finished, ...reasons])
  )
  const supplements = [...(prior?.supplements ?? [])]
  const mapped = sections.map((section) => ({
    ranges: originalSpans(selection.ranges, [section]),
    text: section.text,
  }))
  const replaced = mapped.flatMap((section) => section.ranges)
  if (
    !validRetainedRanges(replaced, 0, end) ||
    turnCount(replaced) !== turnCount(accepted) ||
    subtractRoundRanges(accepted, replaced).length
  ) {
    return undefined
  }
  const text = prior?.text ?? mapped.shift()?.text
  if (!text) {
    return undefined
  }
  for (const note of mapped) {
    supplements.push({
      ...note,
      firstAt: rounds[note.ranges[0].start][0].createdAt,
      lastAt: rounds[note.ranges[note.ranges.length - 1].end - 1][0].createdAt,
    })
  }
  supplements.sort((a, b) => a.ranges[0].start - b.ranges[0].start)
  return {
    text,
    coveredRounds: end,
    positioned: true,
    retainedRanges: retained.length ? retained : undefined,
    retainedReasons: reasons.length ? reasons : undefined,
    deferredRanges: deferred.length ? deferred : undefined,
    supplements: supplements.length ? supplements : undefined,
    updatedAt: Date.now(),
    signature: summarySignature(rounds, end, retained),
  }
}
