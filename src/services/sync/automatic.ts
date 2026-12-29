import { useChatStore } from '../chat/store.js'
import { readCloudConfig, supportsNativeSync, syncCloud, syncErrorCode } from './index.js'
import { startNearby } from './nearby.js'
import { automatic, bindAutoStop, bindSyncEdits, getStatus, manualActive, noteSync, showStatus, watchCloudPause } from './signals.js'
import type { SyncErrorCode } from './types.js'

const delayAfterSave = 6000
const checkInterval = 180_000
const minimumGap = 25_000
const retryable = new Set<SyncErrorCode>([
  'SYNC_BUSY', 'SYNC_CHANGED', 'SYNC_CLOSED', 'SYNC_TIMEOUT', 'SYNC_NETWORK', 'SYNC_DIRECT_PROXY', 'SYNC_RATE_LIMIT',
])

// An automatic pass never prompts for credentials or creates a new remote library.
export const startAutomatic = () => {
  let timer: ReturnType<typeof setTimeout> | undefined
  let controller: AbortController | undefined
  let nextTry = 0
  let attempts = 0
  let runAgain = false
  let active = true
  let blocked = false
  let flight: Promise<void> | undefined
  let nearby: ReturnType<typeof startNearby> | undefined
  const online = () => navigator.onLine !== false
  const available = () => {
    const s = useChatStore.getState()
    return active && document.visibilityState !== 'hidden' && !manualActive() &&
      s.ready && !s.importingHistory && !s.initError && !s.historyMissing &&
      !Object.keys(s.streaming).length && !Object.keys(s.sessionSaveErrors).length &&
      !Object.keys(s.compressing).length && !Object.keys(s.manualCompression).length
  }

  const schedule = (ms: number) => {
    if (!active || blocked || !automatic('syncCloud')) { return }
    if (flight) { runAgain = true; return }
    clearTimeout(timer)
    if (!online()) {
      showStatus('syncCloud', { phase: 'offline' })
      return
    }
    timer = setTimeout(() => {
      if (!available()) { schedule(delayAfterSave); return }
      flight = Promise.resolve().then(run)
    }, Math.max(ms, nextTry - Date.now()))
  }
  const run = async () => {
    const control = controller = new AbortController()
    const signal = control.signal
    let wait = checkInterval
    try {
      if (!automatic('syncCloud') || !online()) { return }
      const config = await readCloudConfig()
      if (!config) { throw new Error('SYNC_SETUP') }
      if (!available() || !automatic('syncCloud') || signal.aborted) { wait = delayAfterSave; return }
      showStatus('syncCloud', { phase: 'running' })
      nextTry = Date.now() + minimumGap
      const result = await syncCloud(config, {
        automatic: true, signal, onProgress: () => {}, onCreate: async () => false,
      })
      if (!active || signal.aborted) { return }
      attempts = 0
      noteSync('syncCloud', result)
      if (result.received) { nearby?.changed() }
    } catch (error) {
      if (!active || signal.aborted) { return }
      const code = syncErrorCode(error)
      if (code === 'SYNC_BUSY' || code === 'SYNC_CHANGED') {
        nextTry = 0
        wait = delayAfterSave
        showStatus('syncCloud', { phase: 'waiting' })
      } else {
        blocked = !retryable.has(code)
        wait = code === 'SYNC_RATE_LIMIT' ? 30 * 60_000 : Math.min(300_000, 20_000 * 2 ** Math.min(attempts++, 4))
        if (code === 'SYNC_RATE_LIMIT') { nextTry = Date.now() + wait }
        showStatus('syncCloud', { error: code })
      }
    } finally {
      controller = undefined
      flight = undefined
      if (active) { schedule(runAgain ? delayAfterSave : wait) }
      runAgain = false
    }
  }
  const changed = () => {
    nearby?.changed()
    schedule(delayAfterSave)
  }
  if (automatic('syncLan')) {
    nearby = startNearby({ available, received: () => schedule(delayAfterSave) })
  }
  const unwatch = watchCloudPause((paused) => {
    if (paused) {
      clearTimeout(timer)
      controller?.abort()
      runAgain = false
      if (getStatus('syncCloud').phase) { showStatus('syncCloud', {}) }
    } else {
      schedule(1300)
    }
  })
  bindSyncEdits(changed)
  schedule(1300)
  return async () => {
    active = false
    clearTimeout(timer)
    unwatch()
    bindSyncEdits()
    controller?.abort()
    await Promise.all([flight, nearby?.stop()])
    for (const method of ['syncCloud', 'syncLan'] as const) {
      if (getStatus(method).phase) { showStatus(method, {}) }
    }
  }
}

// Hold at most one scheduler per app. Native close is awaited before reopening a
// receiver or starting a user-initiated sync. Disabled installs never read secrets.
export const bindAutomaticSync = () => {
  let clean: (() => Promise<void>) | undefined
  let debounce: ReturnType<typeof setTimeout> | undefined
  let stopping: Promise<void> = Promise.resolve()
  let alive = true
  const stop = () => {
    clearTimeout(debounce)
    if (clean) {
      stopping = clean()
      clean = undefined
    }
    return stopping
  }
  const refresh = () => {
    void stop()
    if (!alive || manualActive() || document.visibilityState === 'hidden' || !supportsNativeSync() ||
      (!automatic('syncCloud') && !automatic('syncLan'))) { return }
    debounce = setTimeout(() => {
      void stopping.then(() => {
        if (!alive || clean || manualActive() || document.visibilityState === 'hidden' ||
          (!automatic('syncCloud') && !automatic('syncLan'))) { return }
        clean = startAutomatic()
      })
    }, 250)
  }
  const events = ['pageshow', 'online', 'offline', 'freeseek:native-foreground', 'freeseek:sync-settings']
  bindAutoStop(stop)
  for (const event of events) { window.addEventListener(event, refresh) }
  document.addEventListener('visibilitychange', refresh)
  window.addEventListener('pagehide', stop)
  refresh()
  return () => {
    alive = false
    bindAutoStop()
    void stop()
    for (const event of events) { window.removeEventListener(event, refresh) }
    document.removeEventListener('visibilitychange', refresh)
    window.removeEventListener('pagehide', stop)
  }
}
