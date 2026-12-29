import type { CompressionRetainedReason, CompressionSplit, ContextRoundRange } from './types.js'

type Weight = (start: number, end: number) => number

/** Choose the closest whole-turn boundary to half the serialized input, not half the turn count. */
export const balancedBoundary = ({ start, end }: ContextRoundRange, tokens: Weight) => {
  const half = tokens(start, end) / 2
  let lo = start + 1
  let hi = end - 1
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (tokens(start, mid) < half) {
      lo = mid + 1
    } else {
      hi = mid
    }
  }
  return lo > start + 1 && half - tokens(start, lo - 1) < tokens(start, lo) - half ? lo - 1 : lo
}

/** A checkpoint must never introduce work outside the exact groups still stored verbatim. */
export const verifiedSplits = (
  queue: CompressionSplit[] | undefined,
  retained: CompressionRetainedReason[]
): CompressionSplit[] => {
  if (!Array.isArray(queue) || queue.length > retained.length) {
    return []
  }
  const declined = new Map(
    retained.filter((r) => r.reason === 'refusal').map((r) => [r.start, r.end])
  )
  const result: CompressionSplit[] = []
  for (const item of queue) {
    if (!item) {
      return []
    }
    const { start, end, middle, leftAccepted } = item
    const first = middle ?? start
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      end - start < 2 ||
      (middle !== undefined &&
        (!Number.isSafeInteger(middle) ||
          middle <= start ||
          middle >= end ||
          typeof leftAccepted !== 'boolean')) ||
      declined.get(first) !== end ||
      !declined.delete(first)
    ) {
      return []
    }
    result.push({ start, end, middle, leftAccepted })
  }
  return result
}

/** One successful half is evidence that isolating the other half can pay off.
 * If both fail, keep their individual boundaries for an explicit follow-up. */
export const afterSplit = (
  [pair, ...rest]: CompressionSplit[],
  child: ContextRoundRange,
  accepted: boolean,
  retained: CompressionRetainedReason[]
) => {
  if (pair.middle === undefined) {
    return [{ ...pair, middle: child.end, leftAccepted: accepted }, ...rest]
  }
  if (pair.leftAccepted !== accepted) {
    const start = accepted ? pair.start : pair.middle
    const end = accepted ? pair.middle : pair.end
    if (
      end - start > 1 &&
      retained.some((r) => r.start === start && r.end === end && r.reason === 'refusal')
    ) {
      rest.push({ start, end })
    }
  }
  return rest
}
