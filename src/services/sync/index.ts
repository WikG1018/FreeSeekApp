import { logEvent, warnRecoveryFailure } from '../diagnostics/log.js'
import { check, fail, randomId } from './common.js'
import { nativeSync, supportsNativeSync } from './transport.js'
import type { CloudConfig, CloudOptions, LanOptions, SyncErrorCode, SyncOptions, SyncReport } from './types.js'

export type * from './types.js'
export { supportsNativeSync, saveCloudConfig, hasCloudConfig, readCloudConfig, forgetCloudConfig } from './transport.js'

const codes = new Set<SyncErrorCode>([
  'SYNC_SETUP',
  'SYNC_INVALID', 'SYNC_BUSY', 'SYNC_PERMISSION', 'SYNC_NO_LAN', 'SYNC_TIMEOUT', 'SYNC_CLOSED',
  'SYNC_NETWORK', 'SYNC_DIRECT_PROXY', 'SYNC_TOO_LARGE', 'SYNC_PROTOCOL', 'SYNC_SECRET', 'SYNC_CHANGED', 'SYNC_INCOMPLETE',
  'SYNC_STORAGE', 'SYNC_AUTH', 'SYNC_PASSWORD', 'SYNC_PAIRING', 'SYNC_UNSUPPORTED', 'SYNC_QUOTA',
  'SYNC_RATE_LIMIT',
])

// Never surface a raw platform error, address, invitation or account in diagnostic logs.
export const syncErrorCode = (error: unknown): SyncErrorCode => {
  const failure = error as { message?: unknown; code?: unknown } | null
  for (const value of [failure?.code, failure?.message]) {
    const code = typeof value === 'string' && /(?:^|\b)(SYNC_[A-Z_]+)$/.exec(value)?.[1]
    if (codes.has(code as SyncErrorCode)) { return code as SyncErrorCode }
  }
  return 'SYNC_NETWORK'
}

let active = false
export const perform = async (
  { signal, onProgress }: SyncOptions,
  work: (id: string, report: SyncReport) => Promise<void>
): Promise<SyncReport> => {
  check(signal)
  if (!globalThis.crypto?.subtle) { return fail('SYNC_UNSUPPORTED') }
  if (active) { return fail('SYNC_BUSY') }
  const id = randomId()
  const report = { sent: 0, received: 0, copies: 0, skipped: 0 }
  const release = async () => {
    if (supportsNativeSync()) {
      await nativeSync().close({ id }).catch((error) => {
        if (!signal.aborted && syncErrorCode(error) !== 'SYNC_CLOSED') {
          warnRecoveryFailure('storage', 'sync.session-close-failed', error)
        }
      })
    }
  }
  const cancel = () => { void release() }
  const run = async () => {
    check(signal)
    onProgress({ phase: 'connecting' })
    await work(id, report)
    check(signal)
    return report
  }
  active = true
  signal.addEventListener('abort', cancel)
  try {
    return navigator.locks?.request
      ? await navigator.locks.request('freeseek-sync', { ifAvailable: true }, lock => lock ? run() : fail('SYNC_BUSY'))
      : await run()
  } catch (error) {
    check(signal)
    const code = syncErrorCode(error)
    if (code !== 'SYNC_CLOSED' && code !== 'SYNC_BUSY') {
      logEvent('storage', 'sync.transfer-failed', { reason: code }, 'warn')
    }
    return fail(code)
  } finally {
    signal.removeEventListener('abort', cancel)
    try { await release() } finally { active = false }
  }
}

export const syncCloud = (config: CloudConfig, options: CloudOptions) =>
  perform(options, async (id, report) => (await import('./cloud.js')).runCloud(id, config, options, report))
export const hostLan = (options: LanOptions) =>
  perform(options, async (id, report) => (await import('./lan.js')).exchange(id, options, report))
export const joinLan = (code: string, options: LanOptions) =>
  perform(options, async (id, report) => (await import('./lan.js')).exchange(id, options, report, code))
