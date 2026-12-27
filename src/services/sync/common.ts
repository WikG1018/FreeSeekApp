import type { SyncErrorCode } from './types.js'

// Only failures scoped to a single chat may be deferred. A busy database,
// cancelled transfer or another active sync must still stop the entire pass.
export class ConversationBusy extends Error {
  constructor() { super('SYNC_BUSY') }
}
export const deferredConversation = (error: unknown) =>
  error instanceof ConversationBusy || (error instanceof Error && error.message === 'SYNC_INCOMPLETE')

export const fail = (code: SyncErrorCode): never => {
  throw new Error(code)
}

export function requireSync(value: unknown, code: SyncErrorCode = 'SYNC_PROTOCOL'): asserts value {
  if (!value) {
    fail(code)
  }
}

export const check = (signal: AbortSignal) => requireSync(!signal.aborted, 'SYNC_CLOSED')
export const hexId = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{32}$/.test(value)

export const bytes = (length: number) => crypto.getRandomValues(new Uint8Array(length))
export const hex = (value: Uint8Array) =>
  Array.from(value, byte => byte.toString(16).padStart(2, '0')).join('')
export const randomId = () => hex(bytes(16))
export const encoder = new TextEncoder()
export const decode = (data: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(data)
export const hash = async (value: string) =>
  hex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))))

export const base64 = (bytes: Uint8Array) => {
  let text = ''
  for (let i = 0; i < bytes.length; i += 0x4000) {
    text += String.fromCharCode(...bytes.subarray(i, i + 0x4000))
  }
  return btoa(text)
}
export const binary = (value: string) => {
  const text = atob(value)
  const result = new Uint8Array(text.length)
  for (let index = 0; index < text.length; index++) {
    result[index] = text.charCodeAt(index)
  }
  return result
}

export const aesKey = (raw: Uint8Array<ArrayBuffer>) =>
  crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])

export const seal = async (key: CryptoKey, data: Uint8Array<ArrayBuffer>, purpose: string) => {
  const iv = bytes(12)
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(purpose) }, key, data
  )
  return base64(iv) + '.' + base64(new Uint8Array(cipher))
}

export const unseal = async (key: CryptoKey, packet: string, purpose: string) => {
  try {
    requireSync(packet.charAt(16) === '.')
    const plain = await crypto.subtle.decrypt({
      name: 'AES-GCM', iv: binary(packet.slice(0, 16)), additionalData: encoder.encode(purpose),
    }, key, binary(packet.slice(17)))
    return new Uint8Array(plain)
  } catch {
    return fail('SYNC_PROTOCOL')
  }
}

export const parseJson = (raw: string): unknown => {
  try {
    return JSON.parse(raw)
  } catch {
    return fail('SYNC_PROTOCOL')
  }
}

export const isObject = (data: unknown): data is Record<string, unknown> =>
  !!data && typeof data === 'object' && !Array.isArray(data)

export const maxBytes = 2 * 1024 * 1024 * 1024

export const validEndpoint = (address: string, port: number) =>
  /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(address) &&
  address.split('.').length === 4 && address.split('.').every(n => /^(?:0|[1-9]\d{0,2})$/.test(n) && Number(n) < 256) &&
  Number.isInteger(port) && port >= 1024 && port < 65536

/** Do not hold a socket open while a confirmation view is no longer mounted. */
export const confirmWithin = (answer: Promise<boolean>, signal: AbortSignal, timeout = 120_000) =>
  new Promise<void>((resolve, reject) => {
    let finished = false
    const finish = (error?: SyncErrorCode) => {
      if (finished) { return }
      finished = true
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      if (error) { reject(new Error(error)) }
      else { resolve() }
    }
    const cancel = () => finish('SYNC_CLOSED')
    const timer = setTimeout(() => finish('SYNC_TIMEOUT'), timeout)
    signal.addEventListener('abort', cancel)
    if (signal.aborted) { cancel() }
    void answer.then(value => finish(value ? undefined : 'SYNC_CLOSED'), cancel)
  })
