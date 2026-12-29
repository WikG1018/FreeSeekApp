import { abortReason } from './abort.js'

/**
 * WebKit can refuse to read a picker-backed File (or slice) through arrayBuffer()
 * even when FileReader can read it. Never accept a partial read as the original.
 * Callers that only need a header pass a bounded slice.
 */
export async function readLocalBytes(
  source: Blob,
  signal?: AbortSignal,
  onRecovered?: (bytes: number) => void
): Promise<ArrayBuffer> {
  signal?.throwIfAborted()
  try {
    const buffer = await source.arrayBuffer()
    signal?.throwIfAborted()
    if (buffer.byteLength === source.size) {
      return buffer
    }
  } catch {
    signal?.throwIfAborted()
  }
  const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader()
    const abort = () => reader.abort()
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer && reader.result.byteLength === source.size) {
        resolve(reader.result)
      } else {
        reject(new DOMException('Incomplete local file', 'NotReadableError'))
      }
    }
    reader.onerror = () => reject(reader.error)
    reader.onabort = () => reject(abortReason(signal))
    reader.onloadend = () => signal?.removeEventListener('abort', abort)
    reader.readAsArrayBuffer(source)
    signal?.addEventListener('abort', abort, { once: true })
  }).catch(() => {
    signal?.throwIfAborted()
    throw new DOMException('Local file unavailable', 'NotReadableError')
  })
  signal?.throwIfAborted()
  onRecovered?.(bytes.byteLength)
  return bytes
}
