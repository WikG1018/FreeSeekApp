import { Capacitor, registerPlugin } from '@capacitor/core'
import { useSyncExternalStore } from 'react'
import type { FsTheme, Locale } from './settings.js'

export const Appearance = registerPlugin<{
  setLanguage(options: { locale: Locale }): Promise<void>
  setTheme(options: { dark: boolean; style: FsTheme; followSystem: boolean }): Promise<void>
  getIcon(): Promise<{ classic: boolean }>
  selectIcon(options: { classic: boolean }): Promise<void>
}>('Appearance')

// This is a per-device choice. A sync/import must not change the launcher on another device.
export type AppIcon = 'whales' | 'classic'
const key = 'freeseek:app-icon'
const android = Capacitor.getPlatform() === 'android'
const read = (): AppIcon => {
  try {
    return localStorage.getItem(key) === 'classic' ? 'classic' : 'whales'
  } catch {
    return 'whales'
  }
}
let selected = read()
let revision = 0
let saving = false
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
export const markFor = (icon: AppIcon) =>
  icon === 'classic' ? './startup-classic.png' : './startup-mark.png'
export const getAppIcon = () => selected
export const currentMark = () => markFor(selected)
export const useAppIcon = () => useSyncExternalStore(subscribe, getAppIcon)
export const useAppMark = () => markFor(useAppIcon())

const display = (icon: AppIcon, updateShortcuts = false) => {
  selected = icon
  const classic = icon === 'classic'
  const root = document.documentElement
  root.dataset.fsIcon = icon
  const link = (rel: string, href: string) => {
    const node = document.querySelector<HTMLLinkElement>('link[rel="' + rel + '"]')
    if (node && node.getAttribute('href') !== href) {
      node.setAttribute('href', href)
    }
  }
  link('icon', currentMark())
  link('manifest', classic ? './manifest-classic.webmanifest' : './manifest.webmanifest')
  link('apple-touch-icon', classic ? './apple-touch-icon-classic.png' : './apple-touch-icon.png')
  const startup = document.getElementById('fs-startup-mark')
  if (startup && startup.getAttribute('src') !== currentMark()) {
    startup.setAttribute('src', currentMark())
  }
  window.freeseekCaption?.icon?.(classic, updateShortcuts)
  listeners.forEach((listener) => listener())
}

export const initAppIcon = () => {
  // A Windows upgrade may have recreated the installer shortcuts.
  display(selected, selected === 'classic')
  if (android) {
    // Android retains component state even when the WebView store is cleared.
    const initial = revision
    void Appearance.getIcon()
      .then(({ classic }) => {
        const nativeIcon = classic ? 'classic' : 'whales'
        if (revision !== initial || selected === nativeIcon) {
          return
        }
        display(nativeIcon)
        try {
          localStorage.setItem(key, nativeIcon)
        } catch {
          /* Android keeps the choice. */
        }
      })
      .catch(() => {})
  } else {
    window.addEventListener('storage', (event) => {
      if (event.key === key || event.key === null) {
        display(read())
      }
    })
  }
}

export const setAppIcon = async (icon: AppIcon) => {
  if (saving) {
    return false
  }
  if (selected === icon) {
    return true
  }
  saving = true
  revision++
  try {
    if (android) {
      await Appearance.selectIcon({ classic: icon === 'classic' })
      try {
        localStorage.setItem(key, icon)
      } catch {
        /* Restored on next launch. */
      }
    } else {
      localStorage.setItem(key, icon)
    }
    display(icon, true)
    return true
  } catch {
    return false
  } finally {
    saving = false
  }
}
