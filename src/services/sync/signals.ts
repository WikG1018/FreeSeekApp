import type { SyncErrorCode, SyncReport } from './types.js'

export type Method = 'syncCloud' | 'syncLan'
export type SyncState = {
  last?: number
  phase?: 'waiting' | 'running' | 'offline'
  error?: SyncErrorCode
  skipped?: number
  copies?: number
}

export const flagKey = (method: Method) => 'freeseek:' + method + '-enabled'
export const isEnabled = (method: Method) => {
  try { return localStorage.getItem(flagKey(method)) === '1' } catch { return false }
}
const autoKey = (method: Method) => 'freeseek:' + method + '-auto'
export const optedIn = (method: Method) => {
  try { return localStorage.getItem(autoKey(method)) === '1' } catch { return false }
}
export const automatic = (method: Method) => isEnabled(method) && optedIn(method)

const states: Partial<Record<Method, SyncState>> = {}
const statusKey = (method: Method) => 'freeseek:' + method + '-status'
export const getStatus = (method: Method): SyncState => {
  if (!states[method]) {
    let saved: SyncState = {}
    try {
      const data = JSON.parse(localStorage.getItem(statusKey(method)) ?? '{}')
      if (Number.isFinite(data.last)) { saved = { last: data.last, skipped: data.skipped, copies: data.copies } }
    } catch { /* Optional display metadata. */ }
    states[method] = saved
  }
  return states[method]
}
const subscribers = new Set<() => void>()
export const watchSync = (fn: () => void) => {
  subscribers.add(fn)
  return () => { subscribers.delete(fn) }
}
const publish = () => subscribers.forEach(fn => fn())
export const showStatus = (method: Method, update: SyncState) => {
  states[method] = { ...getStatus(method), phase: undefined, error: undefined, ...update }
  publish()
}
export const noteSync = (method: Method, report: SyncReport) => {
  const summary = { last: Date.now(), skipped: report.skipped, copies: report.copies }
  try { localStorage.setItem(statusKey(method), JSON.stringify(summary)) } catch { /* Private mode. */ }
  showStatus(method, summary)
}
export const clearStatus = (method: Method) => {
  try { localStorage.removeItem(statusKey(method)) } catch { /* Private mode. */ }
  states[method] = {}
  publish()
}

export const configureSync = () => {
  window.dispatchEvent(new Event('freeseek:sync-settings'))
  publish()
}
export const setAutomatic = (method: Method, value: boolean) => {
  localStorage.setItem(autoKey(method), value ? '1' : '0')
  configureSync()
}

// Lightweight hook for successful local commits only. Never schedule from a partial stream.
let changed: (() => void) | undefined
export const bindSyncEdits = (fn?: () => void) => { changed = fn }
export const committedForSync = () => { changed?.() }

let pendingManual = 0
let interrupt: (() => Promise<void>) | undefined
export const bindAutoStop = (stop?: () => Promise<void>) => { interrupt = stop }
export const manualActive = () => pendingManual > 0
export const runManually = async <T>(action: () => Promise<T>) => {
  pendingManual++
  try {
    await interrupt?.()
    return await action()
  } finally {
    pendingManual--
    if (!pendingManual) { configureSync() }
  }
}
