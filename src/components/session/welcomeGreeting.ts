import type { TranslationKey } from '../../i18n/index.js'
import type { FsTheme } from '../../services/settings.js'

export type TimeSlot =
  | 'earlyMorning'
  | 'morning'
  | 'noon'
  | 'afternoon'
  | 'evening'
  | 'lateNight'

export type WelcomeMoodIcon = 'sunrise' | 'sun' | 'sunset' | 'moon' | 'sparkle'

export type WelcomeContext = {
  now: Date
  sessionCount: number
  lastSessionUpdatedAt?: number
  fsTheme: FsTheme
}

export type WelcomeMood = {
  slot: TimeSlot
  moodKey: TranslationKey
  moodIcon: WelcomeMoodIcon
  candidates: readonly TranslationKey[]
}

const RETURNING_GAP_MS = 3 * 24 * 60 * 60 * 1000

const slotMoodKeys: Record<TimeSlot, TranslationKey> = {
  earlyMorning: 'welcomeMoodEarlyMorning',
  morning: 'welcomeMoodMorning',
  noon: 'welcomeMoodNoon',
  afternoon: 'welcomeMoodAfternoon',
  evening: 'welcomeMoodEvening',
  lateNight: 'welcomeMoodLateNight',
}

const slotMoodIcons: Record<TimeSlot, WelcomeMoodIcon> = {
  earlyMorning: 'sunrise',
  morning: 'sun',
  noon: 'sun',
  afternoon: 'sun',
  evening: 'sunset',
  lateNight: 'moon',
}

const slotGreetings: Record<TimeSlot, readonly TranslationKey[]> = {
  earlyMorning: ['welcomeGreetingEarly1', 'welcomeGreetingEarly2', 'welcomeGreetingEarly3'],
  morning: ['welcomeGreetingMorning1', 'welcomeGreetingMorning2', 'welcomeGreetingMorning3'],
  noon: ['welcomeGreetingNoon1', 'welcomeGreetingNoon2', 'welcomeGreetingNoon3'],
  afternoon: ['welcomeGreetingAfternoon1', 'welcomeGreetingAfternoon2', 'welcomeGreetingAfternoon3'],
  evening: ['welcomeGreetingEvening1', 'welcomeGreetingEvening2', 'welcomeGreetingEvening3'],
  lateNight: ['welcomeGreetingNight1', 'welcomeGreetingNight2', 'welcomeGreetingNight3'],
}

const themeGreetings: Partial<Record<FsTheme, TranslationKey>> = {
  dawn: 'welcomeGreetingDawn',
  dusk: 'welcomeGreetingDusk',
  firefly: 'welcomeGreetingFirefly',
}

export const timeSlotForHour = (hour: number): TimeSlot => {
  if (hour >= 5 && hour < 9) {
    return 'earlyMorning'
  }
  if (hour >= 9 && hour < 12) {
    return 'morning'
  }
  if (hour >= 12 && hour < 14) {
    return 'noon'
  }
  if (hour >= 14 && hour < 18) {
    return 'afternoon'
  }
  if (hour >= 18 && hour < 22) {
    return 'evening'
  }
  return 'lateNight'
}

export const resolveWelcomeMood = ({
  now,
  sessionCount,
  lastSessionUpdatedAt,
  fsTheme,
}: WelcomeContext): WelcomeMood => {
  const hour = now.getHours()
  const day = now.getDay()
  const month = now.getMonth() + 1
  const date = now.getDate()
  const slot = timeSlotForHour(hour)
  const isNewYearDay = month === 1 && date === 1
  const isWeekend = day === 0 || day === 6
  const isFridayEvening = day === 5 && hour >= 18
  const isReturning =
    sessionCount > 0 &&
    typeof lastSessionUpdatedAt === 'number' &&
    now.getTime() - lastSessionUpdatedAt >= RETURNING_GAP_MS

  const candidates: TranslationKey[] = []
  const add = (key: TranslationKey | undefined) => {
    if (key && !candidates.includes(key)) {
      candidates.push(key)
    }
  }

  let moodKey: TranslationKey = slotMoodKeys[slot]
  let moodIcon: WelcomeMoodIcon = slotMoodIcons[slot]

  if (isNewYearDay) {
    moodKey = 'welcomeMoodNewYear'
    moodIcon = 'sparkle'
    add('welcomeGreetingNewYear')
  } else if (isReturning) {
    moodKey = 'welcomeMoodReturning'
    moodIcon = 'sparkle'
    add('welcomeGreetingReturning')
  } else if (isWeekend && slot !== 'lateNight') {
    moodKey = 'welcomeMoodWeekend'
  }

  for (const key of slotGreetings[slot]) {
    add(key)
  }

  if (isWeekend) {
    add('welcomeGreetingWeekend1')
    add('welcomeGreetingWeekend2')
  } else if (isFridayEvening) {
    add('welcomeGreetingFriday')
  }

  add(themeGreetings[fsTheme])

  if (sessionCount === 0) {
    add('welcomeGreetingFirstVisit')
  }

  add('welcomeMessageChat250808')

  return { slot, moodKey, moodIcon, candidates }
}

/** Pick a greeting from the active contextual pool, avoiding repeating the previous line when possible. */
export const pickWelcomeGreeting = (
  candidates: readonly TranslationKey[],
  previous?: TranslationKey,
  seed?: number
): TranslationKey => {
  if (!candidates.length) {
    return 'welcomeMessageChat250808'
  }
  const pool =
    previous && candidates.length > 1
      ? candidates.filter((key) => key !== previous)
      : candidates
  const raw =
    typeof seed === 'number' && Number.isFinite(seed)
      ? Math.abs(Math.floor(seed))
      : Math.floor(Math.random() * pool.length)
  return pool[raw % pool.length]
}

/** Advance deterministically to the next greeting in the contextual pool on user tap. */
export const nextWelcomeGreeting = (
  candidates: readonly TranslationKey[],
  current: TranslationKey
): TranslationKey => {
  if (!candidates.length) {
    return 'welcomeMessageChat250808'
  }
  const index = candidates.indexOf(current)
  return candidates[(index + 1) % candidates.length]
}
