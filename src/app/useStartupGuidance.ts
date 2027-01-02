import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { hasOpenModal, modalClosedEvent } from '../components/base/Modal.js'
import { hasTransientPanel, transientPanelClosedEvent } from '../components/base/transientPanel.js'
import { useSearchPanel } from '../components/search/searchPanelState.js'
import { hasSettingsOpen } from '../components/settings/settingsDialogState.js'
import { useMobileSider } from '../components/sider/mobileSiderState.js'
import { useChatStore } from '../services/chat/store.js'
import { logEvent } from '../services/diagnostics/log.js'
import {
  ensureNotificationPermission,
  needsNotificationPermissionPrompt,
  notificationPromptInProgress,
} from '../services/notifications.js'
import {
  hasHandledIntro,
  markIntroHandled,
  planStartupGuidance,
  type UpgradeIntro,
} from '../services/onboarding.js'
import { hasChatConnection } from '../services/providers.js'
import { useSettings } from '../services/settings.js'
import { isStartupVisible, startupEndedEvent } from '../services/startup.js'
import {
  requestPersistentStorage,
  storagePersistencePromptInProgress,
  storagePersistenceSettledEvent,
} from '../services/storagePersistence.js'

type Launch = ReturnType<typeof planStartupGuidance> & { open: boolean }

const launchEvents = [
  startupEndedEvent,
  modalClosedEvent,
  transientPanelClosedEvent,
  storagePersistenceSettledEvent,
  'focus',
  'storage',
] as const

const editingSelector = 'textarea, input, [contenteditable="true"]'
let editingField: Element | null = null

const trackEditing = () => {
  const engage = (event: Event) => {
    if (event.target instanceof Element) {
      editingField = event.target.closest(editingSelector)
    }
  }
  const disengage = (event: FocusEvent) => {
    if (event.target === editingField) {
      editingField = null
    }
  }
  const inputEvents = ['pointerdown', 'keydown', 'input', 'compositionstart'] as const
  for (const event of inputEvents) {
    document.addEventListener(event, engage, true)
  }
  document.addEventListener('focusout', disengage)
  return () => {
    for (const event of inputEvents) {
      document.removeEventListener(event, engage, true)
    }
    document.removeEventListener('focusout', disengage)
    editingField = null
  }
}

// Desktop focuses the composer on mount. Only interaction with an editable control is busy.
export const hasEditingFocus = () =>
  editingField !== null && editingField.contains(document.activeElement)

const canPresent = () =>
  !document.hidden &&
  !isStartupVisible() &&
  !hasSettingsOpen() &&
  !useMobileSider.getState().open &&
  useSearchPanel.getState().entry === null &&
  !hasOpenModal() &&
  !hasTransientPanel() &&
  !notificationPromptInProgress() &&
  !storagePersistencePromptInProgress() &&
  !hasEditingFocus()

/** Recheck at delivery time because a popup, editing session or background transition can intervene. */
const useIdleLaunch = (enabled: boolean, run: () => void, delay = 0) => {
  useEffect(() => {
    if (!enabled) {
      return
    }
    let frame = 0
    let timer = 0
    const deliver = () => {
      if (canPresent()) {
        run()
      }
    }
    const schedule = () => {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
      frame = requestAnimationFrame(() => {
        if (canPresent()) {
          if (delay) {
            timer = window.setTimeout(deliver, delay)
          } else {
            deliver()
          }
        }
      })
    }
    for (const event of launchEvents) {
      window.addEventListener(event, schedule)
    }
    document.addEventListener('visibilitychange', schedule)
    document.addEventListener('focusout', schedule)
    if (delay) {
      document.addEventListener('pointerdown', schedule)
      document.addEventListener('keydown', schedule)
    }
    schedule()
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
      for (const event of launchEvents) {
        window.removeEventListener(event, schedule)
      }
      document.removeEventListener('visibilitychange', schedule)
      document.removeEventListener('focusout', schedule)
      if (delay) {
        document.removeEventListener('pointerdown', schedule)
        document.removeEventListener('keydown', schedule)
      }
    }
  }, [enabled, run, delay])
}

export const useStartupGuidance = (ready: boolean, blocked: boolean, recovering: boolean) => {
  const [launch, setLaunch] = useState<Launch>()
  const recoveryAtStartup = useRef(false)
  useEffect(trackEditing, [])
  useLayoutEffect(() => {
    if (recovering && (!launch || launch.intro)) {
      recoveryAtStartup.current = true
      // A restore may also start while an introduction is waiting behind
      // settings or an active editor. Drop it for this launch without marking it read.
      if (launch?.intro) {
        logEvent('app', 'onboarding.intro-deferred-for-history', { feature: launch.intro })
        setLaunch({ ...launch, intro: null, open: launch.open && !!launch.onboarding })
      }
    }
    if (ready && !launch) {
      const hasContent = Boolean(
        hasChatConnection() ||
        useSettings.getState().apiKey ||
        useChatStore.getState().sessions.length
      )
      const guidance = planStartupGuidance(hasContent, recoveryAtStartup.current)
      if (recoveryAtStartup.current && guidance.intro) {
        logEvent('app', 'onboarding.intro-deferred-for-history', { feature: guidance.intro })
      }
      setLaunch({
        ...guidance,
        intro: recoveryAtStartup.current ? null : guidance.intro,
        open: false,
      })
    }
  }, [launch, ready, recovering])

  const present = useCallback(() => {
    if (!launch || launch.open || (recoveryAtStartup.current && !launch.onboarding)) {
      return
    }
    if (!launch.onboarding && launch.intro && hasHandledIntro(launch.intro)) {
      setLaunch({ ...launch, intro: null })
      return
    }
    logEvent('app', 'onboarding.prompt-opened', { kind: launch.onboarding ?? launch.intro })
    setLaunch({ ...launch, open: true })
  }, [launch])

  useIdleLaunch(
    ready && !blocked && !!launch && !launch.open && !!(launch.onboarding || launch.intro),
    present
  )
  const finishOnboarding = useCallback(() => {
    setLaunch((state) => state && { ...state, onboarding: null, open: false })
  }, [])
  // A page that failed to load has not been seen. Offer it again on the next launch.
  const deferIntro = useCallback(() => {
    setLaunch((state) => state && { ...state, intro: null, open: false })
  }, [])
  const finishIntro = useCallback((feature: UpgradeIntro) => {
    markIntroHandled(feature, 'dismissed')
    setLaunch((state) =>
      state?.intro === feature
        ? { ...state, intro: null, open: Boolean(state.onboarding && state.open) }
        : state
    )
  }, [])
  return {
    onboarding: launch?.open ? launch.onboarding : null,
    intro: launch?.open && !launch.onboarding ? launch.intro : null,
    pending: !launch || !!(launch.onboarding || launch.intro),
    recoveredOnLaunch: recoveryAtStartup.current,
    hasExistingContent: launch?.hasExistingContent ?? false,
    finishOnboarding,
    deferIntro,
    finishIntro,
  }
}

const secureHistoryStorage = () => {
  void requestPersistentStorage()
}
const promptNotifications = () => {
  void ensureNotificationPermission()
}

export const useStartupPermissions = (enabled: boolean, mayPromptForNotifications: boolean) => {
  useIdleLaunch(enabled, secureHistoryStorage)
  useIdleLaunch(
    enabled && mayPromptForNotifications && needsNotificationPermissionPrompt(),
    promptNotifications,
    6000
  )
}
