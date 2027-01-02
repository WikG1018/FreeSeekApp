import { Capacitor, registerPlugin } from '@capacitor/core'
import { createId } from '../../utils/id.js'
import { abortReason } from '../../utils/abort.js'
import { fetchApiRequest } from './windowsTransport.js'
import { ApiError } from './errorTypes.js'
import { MAX_PROVIDER_REQUEST_BYTES } from './types.js'

export const PROVIDER_JSON_TIMEOUT_MS = 300_000

const Native = registerPlugin<{
  appendRequest(options: { id: string; index: number; part: string }): Promise<void>
  start(options: {
    id: string
    requestId?: string
    url: string
    method: string
    headers: Record<string, string>
    body?: string
    stagedBytes?: number
    chunks?: number
    waitForJson?: boolean
    extendedStreamIdle?: boolean
  }): Promise<{
    status: number
    contentType: string
    mcpSessionId?: string
    retryAfter?: string
    requestId?: string
    dsRequestId?: string
  }>
  read(options: { id: string }): Promise<{ data: string } | { done: true }>
  cancel(options: { id: string }): Promise<void>
  requestLocalNetwork(): Promise<{ granted: boolean }>
}>('CustomHttp')

const androidResponses = new WeakSet<Response>()
export const isAndroidProviderResponse = (response: Response) => androidResponses.has(response)

// Keep the JSON envelope parsed by Capacitor small. The native client sends one
// fixed-length POST, only after all chunks and the original UTF-8 byte count match.
const BRIDGE_CHARS = 256 * 1024
const nativeRequestBody = async (id: string, body: string | undefined, signal: AbortSignal, byteLength?: number) => {
  if (!body || body.length <= BRIDGE_CHARS) {
    return { body }
  }
  const stagedBytes = byteLength ?? new Blob([body]).size
  if (stagedBytes > MAX_PROVIDER_REQUEST_BYTES) {
    throw new ApiError('protocol', { key: 'providerRequestTooLarge' })
  }
  let chunks = 0
  for (let start = 0; start < body.length;) {
    signal.throwIfAborted()
    let end = Math.min(start + BRIDGE_CHARS, body.length)
    const last = body.charCodeAt(end - 1)
    if (end < body.length && last >= 0xd800 && last <= 0xdbff) {
      end--
    }
    await Native.appendRequest({ id, index: chunks++, part: body.slice(start, end) })
    start = end
  }
  return { stagedBytes, chunks }
}

const nativeBodyFailure = (error: unknown) => {
  switch ((error as { code?: unknown } | undefined)?.code) {
    case 'TIMEOUT': return new ApiError('network', { key: 'streamIdleTimeout' })
    case 'BUFFER_ERROR': return new ApiError('network', { key: 'providerResponseBufferFailed' })
    case 'RESPONSE_TOO_LARGE': return new ApiError('protocol', { key: 'providerResponseTooLarge' })
    default: return new ApiError('network', { key: 'streamConnectionLost' })
  }
}

/** Android keeps receiving in native code and WebView pulls the bytes when it can run. */
export const providerFetch = async (
  url: string,
  init: {
    method: string; headers: Record<string, string>; body?: string; signal: AbortSignal;
    waitForJson?: boolean; extendedStreamIdle?: boolean;
  },
  requestId?: string,
  allowPermission = true,
  byteLength?: number
): Promise<Response> => {
  init.signal.throwIfAborted()
  if (Capacitor.getPlatform() !== 'android') {
    return fetchApiRequest(url, { ...init, redirect: 'error', credentials: 'omit' })
  }
  const id = createId()
  let controller: ReadableStreamDefaultController<Uint8Array>
  let ended = false
  const clean = () => {
    ended = true
    init.signal.removeEventListener('abort', onAbort)
  }
  const finish = (error?: unknown) => {
    if (ended) {
      return
    }
    clean()
    if (error) {
      controller.error(error)
    } else {
      controller.close()
    }
  }
  const cancel = () => {
    clean()
    return Native.cancel({ id }).catch(() => {})
  }
  const onAbort = () => {
    finish(abortReason(init.signal))
    void cancel()
  }
  const body = new ReadableStream<Uint8Array>({
    start(value) {
      controller = value
    },
    async pull() {
      try {
        const part = await Native.read({ id })
        if (ended) {
          return
        }
        if ('done' in part) {
          finish()
          return
        }
        const binary = atob(part.data)
        controller.enqueue(Uint8Array.from(binary, (c) => c.charCodeAt(0)))
      } catch (error) {
        if (!ended) {
          finish(init.signal.aborted ? abortReason(init.signal) : nativeBodyFailure(error))
          void cancel()
        }
      }
    },
    cancel,
  }, { highWaterMark: 0 })
  init.signal.addEventListener('abort', onAbort, { once: true })
  try {
    const payload = await nativeRequestBody(id, init.body, init.signal, byteLength)
    init.signal.throwIfAborted()
    const response = await Native.start({
      id,
      requestId,
      url,
      method: init.method,
      headers: init.headers,
      ...payload,
      waitForJson: init.waitForJson,
      extendedStreamIdle: init.extendedStreamIdle,
    })
    init.signal.throwIfAborted()
    const noBody = [101, 204, 205, 304].includes(response.status)
    const result = new Response(noBody ? null : body, {
      status: response.status,
      headers: {
        'Content-Type': response.contentType,
        ...(response.mcpSessionId && { 'Mcp-Session-Id': response.mcpSessionId }),
        ...(response.retryAfter && { 'Retry-After': response.retryAfter }),
        ...(response.requestId && { 'x-request-id': response.requestId }),
        ...(response.dsRequestId && { 'x-ds-request-id': response.dsRequestId }),
      },
    })
    if (noBody) {
      void cancel()
    }
    androidResponses.add(result)
    return result
  } catch (error) {
    void cancel()
    if (!init.signal.aborted && (error as { code?: string })?.code === 'REQUEST_BUFFER_ERROR') {
      throw new ApiError('protocol', { key: 'providerRequestBufferFailed' })
    }
    if (
      !init.signal.aborted &&
      allowPermission &&
      (error as { code?: string })?.code === 'LOCAL_NETWORK_PERMISSION'
    ) {
      const result = await Native.requestLocalNetwork()
      if (result.granted) {
        return providerFetch(url, init, requestId, false, byteLength)
      }
    }
    throw init.signal.aborted ? abortReason(init.signal) : error
  }
}
