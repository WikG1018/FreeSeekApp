import type { CompressionRetainedReason, ContextRoundRange, ContextSummary } from './types.js'

export const MAX_SUMMARY_CHARS = 262144

export const compressionRetentionReasons = [
  'refusal',
  'output-limit',
  'context-limit',
  'response-limit',
  'incomplete',
  'empty',
  'no-savings',
] as const satisfies readonly CompressionRetainedReason['reason'][]

export const validRetainedRanges = (ranges: ContextRoundRange[], start: number, end: number) =>
  ranges.every(
    (range, index) =>
      range &&
      Number.isSafeInteger(range.start) &&
      Number.isSafeInteger(range.end) &&
      range.start >= (ranges[index - 1]?.end ?? start) &&
      range.end > range.start &&
      range.end <= end
  )

export const rangesContain = (ranges: ContextRoundRange[], target: ContextRoundRange) =>
  ranges.some((range) => range.start <= target.start && range.end >= target.end)

export const retainedRetryRanges = (summary?: ContextSummary) =>
  summary?.retainedReasons?.filter(({ reason }) => reason !== 'refusal') ?? []

export const subtractRoundRanges = <T extends ContextRoundRange>(
  ranges: T[],
  cuts: ContextRoundRange[]
): T[] =>
  ranges.flatMap((range) => {
    const pieces: T[] = []
    let start = range.start
    for (const cut of cuts) {
      if (cut.end <= start) {
        continue
      }
      if (cut.start >= range.end) {
        break
      }
      if (cut.start > start) {
        pieces.push({ ...range, start, end: cut.start })
      }
      start = cut.end
    }
    if (start < range.end) {
      pieces.push({ ...range, start })
    }
    return pieces
  })
export const remainingSummaryChars = (summary?: ContextSummary) =>
  MAX_SUMMARY_CHARS -
  (summary?.supplements?.reduce((size, note) => size + note.text.length, 0) ?? 0)

export const validContextSummaryDetails = (summary: ContextSummary) => {
  if (summary.recentOnly && (summary.retainedReasons?.length || summary.supplements?.length)) {
    return false
  }
  const { retainedReasons, supplements, deferredRanges } = summary
  if (summary.positioned !== undefined && (summary.positioned !== true || summary.recentOnly)) {
    return false
  }
  if (
    deferredRanges &&
    (summary.recentOnly ||
      !Array.isArray(deferredRanges) ||
      !validRetainedRanges(deferredRanges, 0, summary.coveredRounds) ||
      deferredRanges.some((r) => !rangesContain(summary.retainedRanges ?? [], r)))
  ) {
    return false
  }
  if (
    retainedReasons &&
    (!Array.isArray(retainedReasons) ||
      !validRetainedRanges(retainedReasons, 0, summary.coveredRounds) ||
      retainedReasons.some(
        (range) =>
          !compressionRetentionReasons.includes(range.reason) ||
          !rangesContain(summary.retainedRanges ?? [], range)
      ))
  ) {
    return false
  }
  if (
    deferredRanges?.length &&
    retainedReasons?.length &&
    !validRetainedRanges(
      [...deferredRanges, ...retainedReasons].sort((a, b) => a.start - b.start),
      0,
      summary.coveredRounds
    )
  ) {
    return false
  }
  if (!supplements) {
    return true
  }
  if (!Array.isArray(supplements)) {
    return false
  }
  const covered: ContextRoundRange[] = [...(summary.retainedRanges ?? [])]
  let previousStart = -1
  for (const note of supplements) {
    if (
      !note ||
      !Array.isArray(note.ranges) ||
      !note.ranges.length ||
      !validRetainedRanges(note.ranges, 0, summary.coveredRounds) ||
      note.ranges[0].start <= previousStart ||
      typeof note.text !== 'string' ||
      !note.text.trim() ||
      !Number.isFinite(note.firstAt) ||
      !Number.isFinite(note.lastAt)
    ) {
      return false
    }
    previousStart = note.ranges[0].start
    covered.push(...note.ranges)
  }
  covered.sort((a, b) => a.start - b.start)
  return (
    validRetainedRanges(covered, 0, summary.coveredRounds) &&
    summary.text.length <= remainingSummaryChars(summary)
  )
}

const sourceDate = (timestamp: number) => new Date(timestamp).toJSON() ?? 'date unavailable'
export const formatSummaryRoundRange = ({ start, end }: ContextRoundRange) =>
  start + 1 === end ? String(end) : start + 1 + '–' + end

/** Attach a selected note to the first remaining user turn after its source. */
export const positionedNotes = (summary: ContextSummary) => {
  const kept = summary.retainedRanges ?? []
  const additional = summary.supplements ?? []
  const excluded = [...kept, ...additional.flatMap((note) => note.ranges)].sort(
    (a, b) => a.start - b.start
  )
  const main = subtractRoundRanges([{ start: 0, end: summary.coveredRounds }], excluded)
  const notes = [{ ranges: main, text: summary.text }, ...additional]
  return notes
    .map(({ ranges, text }) => {
      const start = ranges[0]?.start ?? 0
      const index = kept.reduce((n, r) => n + Math.max(0, Math.min(start, r.end) - r.start), 0)
      const turns = ranges.map(formatSummaryRoundRange).join(', ')
      return {
        index,
        start,
        text:
          '[Earlier conversation summary · turns ' +
          turns +
          ']\n' +
          text +
          '\n[End of earlier summary]\n\n',
      }
    })
    .sort((a, b) => a.start - b.start)
}

/** Recovered notes precede the main summary and carry their original historical positions. */
export const summarySupplementsNote = (summary?: Pick<ContextSummary, 'supplements'>) => {
  if (!summary?.supplements?.length) {
    return ''
  }
  const notes = summary.supplements.map(
    ({ ranges, text, firstAt, lastAt }) =>
      '[Recovered original turns ' +
      ranges.map(formatSummaryRoundRange).join(', ') +
      '; ' +
      sourceDate(firstAt) +
      (lastAt === firstAt ? '' : ' through ' + sourceDate(lastAt)) +
      ']\n' +
      text
  )
  return (
    'The recovered notes below describe their original positions in the conversation. ' +
    'Use the original order and dates. An explicitly later correction takes precedence wherever it appears. ' +
    'When the order cannot be determined, keep that uncertainty.\n\n' +
    notes.join('\n\n') +
    '\n\n[Main summary of the other earlier turns]\n'
  )
}
