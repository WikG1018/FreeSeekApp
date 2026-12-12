import { translate, type TranslationMessage } from '../../i18n/index.js'

export type ApiErrorKind = 'http' | 'stream' | 'network' | 'interrupted' | 'protocol'

export const retryAfterDelay = (header: string | null): number | undefined => {
  if (!header || header.length > 96) {
    return
  }
  const value = header.trim()
  const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now()
  return Number.isSafeInteger(delay) ? Math.max(0, delay) : undefined
}

export class ApiError extends Error {
  readonly localMessage?: TranslationMessage
  constructor(
    readonly kind: ApiErrorKind,
    message: string | TranslationMessage,
    readonly status?: number,
    localMessage?: TranslationMessage,
    readonly retryAfterMs?: number
  ) {
    super(typeof message === 'string' ? message : translate(message.key, message.params))
    this.name = 'ApiError'
    this.localMessage = localMessage ?? (typeof message === 'string' ? undefined : message)
  }
}

export class ReplyConnectionLost extends ApiError {
  constructor(readonly endingReceived: boolean) {
    super('network', { key: 'streamConnectionLost' })
  }
}
