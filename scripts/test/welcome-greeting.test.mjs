import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  nextWelcomeGreeting,
  pickWelcomeGreeting,
  resolveWelcomeMood,
  timeSlotForHour,
} from '../../src/components/session/welcomeGreeting.ts'

test('timeSlotForHour maps all 24 hours to the six daily warmth windows', () => {
  assert.equal(timeSlotForHour(4), 'lateNight')
  assert.equal(timeSlotForHour(5), 'earlyMorning')
  assert.equal(timeSlotForHour(8), 'earlyMorning')
  assert.equal(timeSlotForHour(9), 'morning')
  assert.equal(timeSlotForHour(11), 'morning')
  assert.equal(timeSlotForHour(12), 'noon')
  assert.equal(timeSlotForHour(13), 'noon')
  assert.equal(timeSlotForHour(14), 'afternoon')
  assert.equal(timeSlotForHour(17), 'afternoon')
  assert.equal(timeSlotForHour(18), 'evening')
  assert.equal(timeSlotForHour(21), 'evening')
  assert.equal(timeSlotForHour(22), 'lateNight')
  assert.equal(timeSlotForHour(0), 'lateNight')
})

test('resolveWelcomeMood adapts to weekday hours, Friday evening, weekend, themes, and user history', () => {
  // Wednesday morning, first visit, classic theme
  const firstMorning = resolveWelcomeMood({
    now: new Date(2026, 4, 6, 9, 30),
    sessionCount: 0,
    fsTheme: 'classic',
  })
  assert.equal(firstMorning.slot, 'morning')
  assert.equal(firstMorning.moodKey, 'welcomeMoodMorning')
  assert.equal(firstMorning.moodIcon, 'sun')
  assert.ok(firstMorning.candidates.includes('welcomeGreetingMorning1'))
  assert.ok(firstMorning.candidates.includes('welcomeGreetingMorning3'))
  assert.ok(firstMorning.candidates.includes('welcomeGreetingFirstVisit'))
  assert.ok(firstMorning.candidates.includes('welcomeMessageChat250808'))

  // Friday evening, dusk theme
  const fridayDusk = resolveWelcomeMood({
    now: new Date(2026, 4, 8, 19, 15),
    sessionCount: 4,
    lastSessionUpdatedAt: new Date(2026, 4, 8, 10, 0).getTime(),
    fsTheme: 'dusk',
  })
  assert.equal(fridayDusk.slot, 'evening')
  assert.equal(fridayDusk.moodKey, 'welcomeMoodEvening')
  assert.equal(fridayDusk.moodIcon, 'sunset')
  assert.ok(fridayDusk.candidates.includes('welcomeGreetingFriday'))
  assert.ok(fridayDusk.candidates.includes('welcomeGreetingDusk'))
  assert.ok(!fridayDusk.candidates.includes('welcomeGreetingFirstVisit'))

  // Saturday afternoon, dawn theme
  const weekendDawn = resolveWelcomeMood({
    now: new Date(2026, 4, 9, 15, 0),
    sessionCount: 3,
    lastSessionUpdatedAt: new Date(2026, 4, 9, 12, 0).getTime(),
    fsTheme: 'dawn',
  })
  assert.equal(weekendDawn.slot, 'afternoon')
  assert.equal(weekendDawn.moodKey, 'welcomeMoodWeekend')
  assert.ok(weekendDawn.candidates.includes('welcomeGreetingWeekend1'))
  assert.ok(weekendDawn.candidates.includes('welcomeGreetingWeekend2'))
  assert.ok(weekendDawn.candidates.includes('welcomeGreetingDawn'))

  // Late night weekend keeps quiet night mood instead of weekend daytime mood
  const weekendNight = resolveWelcomeMood({
    now: new Date(2026, 4, 9, 23, 30),
    sessionCount: 2,
    lastSessionUpdatedAt: new Date(2026, 4, 9, 20, 0).getTime(),
    fsTheme: 'firefly',
  })
  assert.equal(weekendNight.slot, 'lateNight')
  assert.equal(weekendNight.moodKey, 'welcomeMoodLateNight')
  assert.equal(weekendNight.moodIcon, 'moon')
  assert.ok(weekendNight.candidates.includes('welcomeGreetingFirefly'))
  assert.ok(weekendNight.candidates.includes('welcomeGreetingNight1'))

  // Returning user after >= 3 days
  const returning = resolveWelcomeMood({
    now: new Date(2026, 4, 12, 10, 0),
    sessionCount: 5,
    lastSessionUpdatedAt: new Date(2026, 4, 7, 10, 0).getTime(),
    fsTheme: 'classic',
  })
  assert.equal(returning.moodKey, 'welcomeMoodReturning')
  assert.equal(returning.moodIcon, 'sparkle')
  assert.equal(returning.candidates[0], 'welcomeGreetingReturning')

  // New Year's Day
  const newYear = resolveWelcomeMood({
    now: new Date(2027, 0, 1, 8, 0),
    sessionCount: 1,
    lastSessionUpdatedAt: new Date(2026, 11, 31, 22, 0).getTime(),
    fsTheme: 'classic',
  })
  assert.equal(newYear.slot, 'earlyMorning')
  assert.equal(newYear.moodKey, 'welcomeMoodNewYear')
  assert.equal(newYear.moodIcon, 'sparkle')
  assert.equal(newYear.candidates[0], 'welcomeGreetingNewYear')
})

test('pickWelcomeGreeting avoids consecutive repeats and nextWelcomeGreeting cycles cleanly', () => {
  const pool = [
    'welcomeGreetingMorning1',
    'welcomeGreetingMorning2',
    'welcomeGreetingMorning3',
  ]
  for (let seed = 0; seed < 12; seed += 1) {
    assert.notEqual(pickWelcomeGreeting(pool, 'welcomeGreetingMorning1', seed), 'welcomeGreetingMorning1')
  }
  assert.equal(nextWelcomeGreeting(pool, 'welcomeGreetingMorning1'), 'welcomeGreetingMorning2')
  assert.equal(nextWelcomeGreeting(pool, 'welcomeGreetingMorning2'), 'welcomeGreetingMorning3')
  assert.equal(nextWelcomeGreeting(pool, 'welcomeGreetingMorning3'), 'welcomeGreetingMorning1')
  assert.equal(nextWelcomeGreeting(pool, 'welcomeMessageChat250808'), 'welcomeGreetingMorning1')
  assert.equal(pickWelcomeGreeting([]), 'welcomeMessageChat250808')
  assert.equal(nextWelcomeGreeting([], 'welcomeGreetingMorning1'), 'welcomeMessageChat250808')
})
