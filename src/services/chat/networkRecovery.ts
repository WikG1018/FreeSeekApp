import { abortableDelay } from '../../utils/abort.js'
import { streamIdle } from '../api/sse.js'

/** Only an observed connection loss can trigger automatic recovery. */
export const watchReplyConnection = () => {
  let online = navigator.onLine !== false
  let restoredAt: number | undefined
  const onOffline = () => {
    online = false
    restoredAt = undefined
  }
  const onOnline = () => {
    if (!online) {
      restoredAt = performance.now()
    }
    online = true
  }
  window.addEventListener('offline', onOffline)
  window.addEventListener('online', onOnline)
  return {
    get offline() {
      return !online || navigator.onLine === false
    },
    waitForRecovery: async (signal: AbortSignal, bodyDisconnected: boolean): Promise<boolean> => {
      if (bodyDisconnected && online && restoredAt === undefined) {
        // The socket can close before the browser reports a change in connectivity.
        await abortableDelay(650, signal).catch(() => {})
      }
      if (signal.aborted) {
        return false
      }
      if (online && navigator.onLine !== false) {
        return bodyDisconnected || (restoredAt !== undefined &&
          performance.now() - restoredAt <= streamIdle.reconnectWaitMs)
      }
      return new Promise((resolve) => {
        const finish = (recovered: boolean) => {
          clearTimeout(timer)
          signal.removeEventListener('abort', abort)
          window.removeEventListener('online', restored)
          resolve(recovered)
        }
        const restored = () => finish(!signal.aborted)
        const abort = () => finish(false)
        const timer = setTimeout(() => finish(false), streamIdle.reconnectWaitMs)
        window.addEventListener('online', restored, { once: true })
        signal.addEventListener('abort', abort, { once: true })
      })
    },
    dispose: () => {
      window.removeEventListener('offline', onOffline)
      window.removeEventListener('online', onOnline)
    },
  }
}
