export type PeakSchedule = {
  days: 'daily' | 'weekdays' | 'weekends' | 'workdays'
  /** Minutes after midnight in Beijing. End is exclusive and may fall on the next day. */
  periods: { start: number; end: number }[]
}

export const defaultPeakSchedule: PeakSchedule = {
  days: 'workdays',
  periods: [
    { start: 540, end: 720 },
    { start: 840, end: 1080 },
  ],
}

export const MAX_PEAK_PERIODS = 12
const minute = (n: number) => Number.isInteger(n) && n >= 0 && n < 1440

// Split overnight ranges at midnight so adjacent intervals remain valid.
export const scheduleError = (value: unknown) => {
  const schedule = value as PeakSchedule | null
  if (
    !schedule ||
    !['daily', 'weekdays', 'weekends', 'workdays'].includes(schedule.days) ||
    !Array.isArray(schedule.periods) ||
    !schedule.periods.length ||
    schedule.periods.length > MAX_PEAK_PERIODS
  ) {
    return 'usagePeakIncomplete'
  }
  const spans: [number, number][] = []
  for (const period of schedule.periods) {
    if (!period || !minute(period.start) || !minute(period.end)) {
      return 'usagePeakIncomplete'
    }
    const { start, end } = period
    if (start === end) {
      return 'usagePeakEqual'
    }
    if (start > end) {
      spans.push([start, 1440])
      if (end > 0) {
        spans.push([0, end])
      }
    } else {
      spans.push([start, end])
    }
  }
  spans.sort((a, b) => a[0] - b[0])
  return spans.some(([start], i) => i > 0 && spans[i - 1][1] > start)
    ? 'usagePeakOverlap'
    : undefined
}

// Inclusive MMDD ranges from the State Council's published holiday schedules.
const beijingHolidays: Record<number, [start: number, end: number][]> = {
  // https://www.gov.cn/zhengce/zhengceku/202511/content_7047091.htm
  2026: [
    [101, 103],
    [215, 223],
    [404, 406],
    [501, 505],
    [619, 621],
    [925, 927],
    [1001, 1007],
  ],
  // https://www.gov.cn/zhengce/content/202611/content_7085101.htm
  2027: [
    [101, 103],
    [205, 213],
    [403, 405],
    [501, 505],
    [609, 609],
    [915, 915],
    [1001, 1007],
  ],
}

const activeDay = (day: Date, rule: PeakSchedule['days']) => {
  if (rule === 'daily') {
    return true
  }
  const weekend = day.getUTCDay() === 0 || day.getUTCDay() === 6
  if (rule === 'weekends') {
    return weekend
  }
  if (weekend || rule === 'weekdays') {
    return !weekend
  }
  const monthDay = (day.getUTCMonth() + 1) * 100 + day.getUTCDate()
  return !beijingHolidays[day.getUTCFullYear()]?.some(
    ([start, end]) => monthDay >= start && monthDay <= end
  )
}

export const isPeakBeijing = (timestamp: number, schedule = defaultPeakSchedule): boolean => {
  const day = new Date(timestamp + 8 * 3600_000)
  const time = day.getUTCHours() * 60 + day.getUTCMinutes()
  for (const { start, end } of schedule.periods) {
    if (start > end && time < end) {
      // A Friday night window remains active into Saturday morning.
      day.setUTCDate(day.getUTCDate() - 1)
      return activeDay(day, schedule.days)
    }
    if (time >= start && (time < end || start > end)) {
      return activeDay(day, schedule.days)
    }
  }
  return false
}
