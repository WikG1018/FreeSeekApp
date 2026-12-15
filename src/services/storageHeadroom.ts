import { Capacitor } from '@capacitor/core'
import { create } from 'zustand'
import { logEvent } from './diagnostics/log.js'
import { NativeDiagnostics, type StorageHeadroom } from './diagnostics/native.js'

// navigator.storage.estimate() reports the site's quota, not free space on the phone.
export const useStorageHeadroom = create<{ sample?: StorageHeadroom }>(() => ({}))
const level = (sample: StorageHeadroom) =>
  sample.storageFreeBytes < sample.pressureBytes
    ? 'critical'
    : sample.storageFreeBytes < sample.reserveBytes
      ? 'low'
      : 'normal'

let reading: Promise<void> | undefined
export const refreshStorageHeadroom = () => {
  if (Capacitor.getPlatform() !== 'android' || !Capacitor.isPluginAvailable('Diagnostics')) {
    return
  }
  return (reading ??= NativeDiagnostics.storageHeadroom()
    .then((sample) => {
      if (!sample) {
        return
      }
      const { storageFreeBytes, storageTotalBytes, pressureBytes, reserveBytes } = sample
      if (
        ![storageFreeBytes, storageTotalBytes, pressureBytes, reserveBytes].every(
          Number.isSafeInteger
        ) ||
        storageFreeBytes < 0 ||
        storageFreeBytes > storageTotalBytes ||
        pressureBytes <= 0 ||
        pressureBytes > reserveBytes ||
        reserveBytes > storageTotalBytes
      ) {
        return
      }
      const before = useStorageHeadroom.getState().sample
      const next = { storageFreeBytes, storageTotalBytes, pressureBytes, reserveBytes }
      useStorageHeadroom.setState({ sample: next })
      const state = level(next)
      if (!before || state !== level(before)) {
        logEvent('storage', 'history.disk-' + state, next, state === 'normal' ? 'info' : 'warn')
      }
    })
    .catch(() => {
      // A missing bridge or unreadable disk stats are not evidence that the disk is full.
    })
    .finally(() => {
      reading = undefined
    }))
}

export const watchStorageHeadroom = () => {
  if (Capacitor.getPlatform() !== 'android') {
    return
  }
  let timer: number | undefined
  const check = () => {
    window.clearInterval(timer)
    if (document.hidden) {
      return
    }
    void refreshStorageHeadroom()
    timer = window.setInterval(() => void refreshStorageHeadroom(), 60000)
  }
  check()
  document.addEventListener('visibilitychange', check)
  window.addEventListener('freeseek:native-foreground', check)
  return () => {
    window.clearInterval(timer)
    document.removeEventListener('visibilitychange', check)
    window.removeEventListener('freeseek:native-foreground', check)
  }
}
