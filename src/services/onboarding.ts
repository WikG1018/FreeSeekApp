import { diagnosticError, logEvent } from './diagnostics/log.js'

const GUIDE_KEY = 'freeseek:onboarded'
const NOTICE_KEY = 'freeseek:notice-version'
const NOTICE_VERSION = '1'
const introKeys = {
  'author-note': 'freeseek:author-note-seen',
  themes: 'freeseek:theme-intro-seen',
  'role-voice': 'freeseek:role-voice-intro-seen',
} as const
export type UpgradeIntro = keyof typeof introKeys
export type OnboardingStep = 'notice' | 'guide'
const introPriority: readonly UpgradeIntro[] = ['author-note', 'themes', 'role-voice']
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

export const hasHandledIntro = (feature: UpgradeIntro) => stored(introKeys[feature]) === '1'
export const markIntroHandled = (feature: UpgradeIntro, reason: 'dismissed' | 'fresh-install') => {
  if (!hasHandledIntro(feature)) {
    remember(introKeys[feature], '1', 'onboarding.' + feature + '-intro.' + reason)
  }
}

const onboardingStep = (hasExistingContent: boolean): OnboardingStep | null => {
  if (
    process.env.NODE_ENV === 'development' &&
    new URLSearchParams(window.location.search).has('e2e')
  ) {
    return null
  }
  if (stored(NOTICE_KEY) !== NOTICE_VERSION) {
    return 'notice'
  }
  return hasExistingContent || hasSeenOnboarding() ? null : 'guide'
}

/** Only decide after local history has been read. Previous builds did not record their version. */
export const planStartupGuidance = (hasExistingContent: boolean, historyUncertain = false) => {
  const returning = hasExistingContent || stored(NOTICE_KEY) != null || hasSeenOnboarding()
  // An incomplete database upgrade can look like an empty, first-time installation.
  if (!returning && !historyUncertain) {
    for (const intro of introPriority) {
      markIntroHandled(intro, 'fresh-install')
    }
  }
  return {
    hasExistingContent,
    onboarding: onboardingStep(hasExistingContent),
    // Pick the latest unseen introduction once per launch, including when versions were skipped.
    intro: returning ? (introPriority.find((feature) => !hasHandledIntro(feature)) ?? null) : null,
  }
}
