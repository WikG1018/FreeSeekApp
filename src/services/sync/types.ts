export type CloudConfig = {
  baseUrl: string
  username: string
  password: string
  passphrase: string
}

export type SyncReport = {
  memoryFailed?:'yes'
  sent: number
  received: number
  copies: number
  skipped: number
  pairing?: 'saved' | 'declined' | 'failed'
}

export type SyncProgress = {
  phase: 'connecting' | 'waiting' | 'comparing' | 'sending' | 'receiving' | 'saving'
  completed?: number
  total?: number
}

export type SyncOptions = {
  automatic?: boolean
  signal: AbortSignal
  onProgress: (progress: SyncProgress) => void
}

export type LanOptions = SyncOptions & {
  onConfirm: (pin: string, canRemember?: boolean) => Promise<boolean>
  trustRequested?: () => boolean
  onInvite: (code: string) => void
}

export type CloudOptions = SyncOptions & {
  onCreate: () => Promise<boolean>
}

export type SyncErrorCode =
  | 'SYNC_SETUP'
  | 'SYNC_INVALID' | 'SYNC_BUSY' | 'SYNC_PERMISSION' | 'SYNC_NO_LAN' | 'SYNC_TIMEOUT'
  | 'SYNC_CLOSED' | 'SYNC_NETWORK' | 'SYNC_DIRECT_PROXY' | 'SYNC_TOO_LARGE' | 'SYNC_PROTOCOL' | 'SYNC_SECRET'
  | 'SYNC_CHANGED' | 'SYNC_INCOMPLETE' | 'SYNC_STORAGE' | 'SYNC_AUTH' | 'SYNC_PASSWORD'
  | 'SYNC_PAIRING' | 'SYNC_UNSUPPORTED' | 'SYNC_QUOTA' | 'SYNC_RATE_LIMIT'

export type SyncApi = {
  supportsNativeSync: () => boolean
  readCloudConfig: () => Promise<CloudConfig | null>
  saveCloudConfig: (config: CloudConfig) => Promise<void>
  forgetCloudConfig: () => Promise<void>
  syncCloud: (config: CloudConfig, options: CloudOptions) => Promise<SyncReport>
  hostLan: (options: LanOptions) => Promise<SyncReport>
  joinLan: (code: string, options: LanOptions) => Promise<SyncReport>
  syncErrorCode: (error: unknown) => SyncErrorCode
}
