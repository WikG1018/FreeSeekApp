const GUIDE_KEY = 'freeseek:onboarded'
const NOTICE_KEY = 'freeseek:notice-version'
const NOTICE_VERSION = '1'
const introKeys = {
  themes: 'freeseek:theme-intro-seen',
  'role-voice': 'freeseek:role-voice-intro-seen',
} as const
type Feature = keyof typeof introKeys
type UpgradeIntro = { feature: Feature; state: 'pending' | 'open' } | 'fresh-install' | null
const volatile = new Map<string, string>()

const stored = (key: string) => {
  try {
    return volatile.get(key) ?? localStorage.getItem(key)
  } catch {
    return volatile.get(key)
  }
}

const remember = (key: string, value: string, event: string) => {
  volatile.set(key, value)
  try {
    localStorage.setItem(key, value)
    logEvent('app', event, { persisted: true })
  } catch (error) {
    // The current launch still remembers the reader's choice.
    logEvent('app', event, { persisted: false, ...diagnosticError(error) }, 'warn')
  }
}

export const hasSeenOnboarding = () => stored(GUIDE_KEY) === '1'
export const markOnboardingSeen = () => remember(GUIDE_KEY, '1', 'onboarding.guide-seen')
export const acceptUsageNotice = () =>
  remember(NOTICE_KEY, NOTICE_VERSION, 'onboarding.notice-accepted')
export const initialUpgradeIntro = (configured: boolean): UpgradeIntro => {
  const themesSeen = stored(introKeys.themes) === '1'
  const voiceSeen = stored(introKeys['role-voice']) === '1'
  if (themesSeen && voiceSeen) {
    return null
  }
  if (!configured && !voiceSeen && stored(NOTICE_KEY) === null && !hasSeenOnboarding()) {
    return 'fresh-install'
  }
  // Offer one introduction per launch when several releases were skipped.
  return { feature: themesSeen ? 'role-voice' : 'themes', state: 'pending' }
}

export const markIntroHandled = (feature: Feature, reason: 'shown' | 'fresh-install') => {
  if (stored(introKeys[feature]) === '1') {
    return false
  }
  remember(introKeys[feature], '1', 'onboarding.' + feature + '-intro.' + reason)
  return true
}

export type OnboardingStep = 'notice' | 'guide'
export const initialOnboardingStep = (configured: boolean): OnboardingStep | null => {
  if (
    process.env.NODE_ENV === 'development' &&
    new URLSearchParams(window.location.search).has('e2e')
  ) {
    return null
  }
  if (stored(NOTICE_KEY) !== NOTICE_VERSION) {
    return 'notice'
  }
  return configured || hasSeenOnboarding() ? null : 'guide'
}
import { diagnosticError, logEvent } from './diagnostics/log.js'
