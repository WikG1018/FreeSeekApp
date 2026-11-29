import { abortReason } from '../../utils/abort.js'
import { fetchProviderModelLimits } from '../api/providerClient.js'
import { diagnosticError, logEvent } from '../diagnostics/log.js'
import { cachedCatalogLookup, cacheCatalogLimits, modelCapabilityKey } from '../providerCatalogLimits.js'
import { providerModelContextWindow, type Connection } from '../providers.js'

const LOOKUP_TIMEOUT_MS = 2_000
const pending = new Map<string, Promise<void>>()

const lookup = async (key: string, { profile, model }: Extract<Connection, { kind: 'custom' }>) => {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const deadline = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => {
        resolve(undefined)
        controller.abort()
      }, LOOKUP_TIMEOUT_MS)
    })
    const limits = await Promise.race([fetchProviderModelLimits(profile, model, controller.signal), deadline])
    const timedOut = controller.signal.aborted
    cacheCatalogLimits(key, limits, timedOut)
    logEvent('chat', 'compression.model-capacity', {
      protocol: profile.protocol,
      result: timedOut ? 'timeout' : limits?.totalWindow || limits?.inputWindow ? 'published' : 'unavailable',
      totalWindowTokens: limits?.totalWindow,
      inputWindowTokens: limits?.inputWindow,
      outputLimitTokens: limits?.outputLimit,
    })
  } catch (error) {
    cacheCatalogLimits(key, undefined, true)
    logEvent('chat', 'compression.model-capacity', {
      protocol: profile.protocol, result: 'failed', ...diagnosticError(error),
    }, 'warn')
  } finally {
    clearTimeout(timer)
  }
}

/** Optional, metadata-only lookup. A stopped chat stops waiting without cancelling another chat's lookup. */
export const prepareCompressionLimits = async (connection: Connection, signal: AbortSignal) => {
  signal.throwIfAborted()
  if (connection.kind !== 'custom' || providerModelContextWindow(connection.profile, connection.model) !== undefined) {
    return
  }
  const key = modelCapabilityKey(connection.profile, connection.model)
  if (cachedCatalogLookup(key)) {
    return
  }
  let shared = pending.get(key)
  if (!shared) {
    shared = lookup(key, connection).finally(() => pending.delete(key))
    pending.set(key, shared)
  }
  await new Promise<void>((resolve, reject) => {
    const abort = () => reject(abortReason(signal))
    signal.addEventListener('abort', abort, { once: true })
    void shared.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
  signal.throwIfAborted()
}
