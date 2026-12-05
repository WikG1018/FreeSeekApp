import { useEffect } from 'react'
import { hasOpenModal } from '../components/base/Modal.js'
import { hasTransientPanel } from '../components/base/transientPanel.js'
import { hasSettingsOpen, openSettings } from '../components/settings/settingsDialogState.js'
import { closeMobileSider, openMobileSider } from '../components/sider/mobileSiderState.js'
import { newChat, regenerateReply, useChatStore } from '../services/chat/store.js'
import { setSiderCollapsed, type Locale } from '../services/settings.js'

type Command = 'new-chat' | 'search' | 'settings' | 'regenerate'

const browserCommands: Record<string, Command | undefined> = {
  n: 'new-chat',
  f: 'search',
  ',': 'settings',
}

export const useAppShortcuts = (enabled: boolean, mobile: boolean, locale: Locale) => {
  useEffect(() => window.freeseekDesktopMenu?.setLocale(locale), [locale])
  useEffect(() => {
    if (!enabled) {
      return
    }
    let composing = false
    let focusFrame: number | undefined
    const desktop = window.freeseekDesktopMenu

    const run = (command: Command) => {
      const state = useChatStore.getState()
      if (composing || state.importingHistory || hasSettingsOpen() || hasOpenModal() || hasTransientPanel()) {
        return false
      }
      switch (command) {
        case 'new-chat': {
          const anchor = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-chat-mode-anchor]'))
            .find((button) => button.getClientRects().length > 0 && !button.closest('[aria-hidden="true"]'))
          newChat(anchor)
          if (!useChatStore.getState().chatModePrompt) {
            closeMobileSider()
          }
          return true
        }
        case 'search':
          if (mobile) {
            openMobileSider()
          } else {
            setSiderCollapsed(false)
          }
          if (focusFrame !== undefined) {
            cancelAnimationFrame(focusFrame)
          }
          focusFrame = requestAnimationFrame(() => {
            document.querySelector<HTMLInputElement>('[data-sider-search]')?.focus({ preventScroll: true })
            focusFrame = undefined
          })
          return true
        case 'settings':
          openSettings('home')
          return true
        case 'regenerate':
          if (state.activeId !== null && !state.streaming[state.activeId]) {
            void regenerateReply(state.activeId)
            return true
          }
          return false
      }
    }

    const compositionStarted = () => (composing = true)
    const compositionEnded = () => (composing = false)
    const keyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat ||
        (!event.ctrlKey && !event.metaKey) || event.altKey || event.shiftKey
      ) {
        return
      }
      const command = browserCommands[event.key.toLowerCase()]
      if (command && run(command)) {
        event.preventDefault()
      }
    }

    // Electron menu accelerators go through the bridge. The browser uses its own key listener.
    const unsubscribe = desktop?.subscribe(run)
    if (!desktop) {
      document.addEventListener('keydown', keyDown)
    }
    document.addEventListener('compositionstart', compositionStarted)
    document.addEventListener('compositionend', compositionEnded)
    document.addEventListener('focusout', compositionEnded)
    return () => {
      unsubscribe?.()
      document.removeEventListener('keydown', keyDown)
      document.removeEventListener('compositionstart', compositionStarted)
      document.removeEventListener('compositionend', compositionEnded)
      document.removeEventListener('focusout', compositionEnded)
      if (focusFrame !== undefined) {
        cancelAnimationFrame(focusFrame)
      }
    }
  }, [enabled, mobile])
}
