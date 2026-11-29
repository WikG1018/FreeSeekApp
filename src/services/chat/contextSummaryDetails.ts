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

export const remainingSummaryChars = (summary?: ContextSummary) =>
  MAX_SUMMARY_CHARS -
  (summary?.supplements?.reduce((size, note) => size + note.text.length, 0) ?? 0)

export const validContextSummaryDetails = (summary: ContextSummary) => {
  if (summary.recentOnly && (summary.retainedReasons?.length || summary.supplements?.length)) {
    return false
  }
  const { retainedReasons, supplements } = summary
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
