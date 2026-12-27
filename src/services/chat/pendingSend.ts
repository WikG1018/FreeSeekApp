import type { TranslationMessage } from '../../i18n/index.js'
import type { ConnectionRef } from '../providers.js'
import type { AgentGoalDraft } from '../tasks/runState.js'
import type { FileAttachment } from './types.js'

export type PendingSend = {
  memoryPermit?: string
  id: string
  text: string
  files: FileAttachment[]
  connection: ConnectionRef
  model: string
  anchorId?: string
  goal?: AgentGoalDraft
}

export type PendingSendRecord = {
  sessionId: string
  revision: string
  items: PendingSend[]
}

export type PendingSendMove = {
  id: string
  before: PendingSendRecord
  after?: PendingSendRecord
}

export type SendQueuePause = {
  kind: 'restored' | 'compression' | 'reply' | 'connection' | 'storage'
  detail?: TranslationMessage
  /** An earlier reply awaiting its compression decision. It's already in the chat. */
  replyId?: string
  contextRejected?: boolean
}

export type SendQueue = {
  saved?: PendingSendRecord
  pause?: SendQueuePause
  editing?: string
  working?: boolean
  error?: TranslationMessage
}
