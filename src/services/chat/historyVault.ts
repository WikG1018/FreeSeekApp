import { create } from 'zustand'
import { translate, type TranslationMessage } from '../../i18n/index.js'
import { blobBase64 } from '../../utils/blobBase64.js'
import { createId } from '../../utils/id.js'
import { diagnosticError, logEvent } from '../diagnostics/log.js'
import * as db from './db.js'
import { readJsonEntry } from './history/readJson.js'
import { jsonBlob } from './history/jsonBlob.js'
import { planNativeArchive, remapArchivedAttachments } from './history/nativeArchive.js'
import { BackupError } from './history/errors.js'
import { checkDiskOriginal, removeDiskOriginals, type DiskOriginal } from './historyFiles.js'
import { canSaveHistoryArchive, saveHistoryArchive } from '../saveBackup.js'
import { formatDate } from '../../utils/format.js'
import {
  historyVaultAvailable,
  NativeVault,
  type VaultStatus,
  type VaultOriginalEntry,
} from './historyVaultNative.js'
import { allSessionMessages, messageFiles, sessionOriginalIds } from './sessionData.js'
import type { Session } from './types.js'

export { historyVaultAvailable }
type Issue = 'space' | 'unreadable' | 'write' | 'changed' | 'busy' | 'unconfirmed'
type Phase = 'checking' | 'idle' | 'protecting' | 'restoring' | 'error'
type VaultState = {
  phase: Phase
  generation: number | null
  protectedSessions: number | null
  protectedOriginals: number | null
  protectedBytes: number | null
  missingOriginals: number | null
  totalSessions: number | null
  retainedCopies?: number
  processed: number
  total: number
  restoreStage?: 'sessions' | 'originals' | 'commit'
  resumeAt?: { sessions: number; originals: number }
  recoveredNotice?: TranslationMessage
  lastVerifiedAt?: number
  issue?: Issue
}
export const useHistoryVault = create<VaultState>(() => ({
  phase: 'checking',
  generation: null,
  protectedSessions: null,
  protectedOriginals: null,
  missingOriginals: null,
  protectedBytes: null,
  totalSessions: null,
  processed: 0,
  total: 0,
}))
const set = useHistoryVault.setState
const chunkSize = 256 * 1024
const originalsPerRead = 8
let tail: Promise<unknown> = Promise.resolve()
let scan: Promise<boolean> | undefined
let scanVerifiesOriginals = false
let restore: Promise<RestoreResult | null> | undefined
let failureStage: string | undefined
const unsynchronized = new Set<string>()
const queuedProtection = new Map<string, { revision: string; queuedAt: number; writes: number }>()
let protectionTimer: ReturnType<typeof setTimeout> | undefined
let drainingProtection = false

const INTERACTIVE_PROTECTION_DELAY = 12_000
const INTERACTION_QUIET_MS = 800
const MAX_INTERACTION_DEFER_MS = 3_000
let lastInteraction = -Infinity
export const historyVaultProtectionDelayMs = { value: INTERACTIVE_PROTECTION_DELAY }
const isInteractive = () => document.visibilityState === 'visible'

const flushProtectionNow = () => {
  if (protectionTimer !== undefined) {
    window.clearTimeout(protectionTimer)
    protectionTimer = undefined
  }
  // 即使没有挂起的定时器也要排空：队列里可能还有等待中的会话。
  drainProtection()
}

const drainProtection = () => {
  if (drainingProtection || scan || restore || !queuedProtection.size) {
    return
  }
  const next = queuedProtection.entries().next()
  if (next.done) {
    return
  }
  const [id, job] = next.value
  const started = performance.now()
  drainingProtection = true
  void protectChangedSession(id).then((saved) => {
    logEvent('storage', 'history.vault-copy-finished', {
      saved,
      elapsedMs: Math.round(performance.now() - started),
      queuedMs: Math.round(started - job.queuedAt),
      writes: job.writes,
      remaining: queuedProtection.size,
    })
  }).finally(() => {
    drainingProtection = false
    scheduleProtection()
  })
}

if (typeof document !== 'undefined') {
  const markInteraction = () => {
    lastInteraction = performance.now()
  }
  document.addEventListener('input', markInteraction, { capture: true, passive: true })
  document.addEventListener('pointerdown', markInteraction, { capture: true, passive: true })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushProtectionNow()
    }
  })
  window.addEventListener('pagehide', flushProtectionNow)
}

const serial = <T>(task: () => Promise<T>): Promise<T> => {
  const result = tail.then(task, task)
  tail = result.catch(() => {})
  return result
}
const applyStatus = (state: VaultStatus) =>
  set({
    generation: state.generation,
    protectedSessions: state.sessionCount,
    protectedOriginals: state.originalCount,
    missingOriginals: state.missingOriginalCount,
    lastVerifiedAt: state.verifiedAt,
    protectedBytes: state.bytes,
    ...(state.retainedCopies !== undefined && { retainedCopies: state.retainedCopies }),
  })
const failed = (error: unknown, stage: string) => {
  failureStage = stage
  const { phase, restoreStage, processed, total } = useHistoryVault.getState()
  const code = (error as { code?: string } | null)?.code
  const issue: Issue =
    error instanceof BackupError && error.key === 'backupUnresolvedHistory' ? 'unconfirmed'
    : code === 'NO_SPACE' || (error instanceof DOMException && error.name === 'QuotaExceededError')
      ? 'space'
    : code === 'UNREADABLE' ? 'unreadable'
    : code === 'CHANGED' ? 'changed'
    : code === 'BUSY' ? 'busy'
    : 'write'
  set({ phase: 'error', issue })
  logEvent('storage', 'history.vault-failed', {
    ...diagnosticError(error), stage, reason: issue,
    ...(phase === 'restoring' && { restoreStage, processed, total }),
    ...(error instanceof BackupError && { localKey: error.key }),
  }, 'error')
}
const settledStatus = async (): Promise<VaultStatus> => {
  let state = await NativeVault.status()
  if (state.pendingId) {
    // Only an explicitly confirmed deletion/import may create a prepared batch. Its receipt is
    // written with the primary records. If the primary store disappeared, never resurrect a deletion.
    const proof = await db.vaultCommitProof()
    if (proof.id === state.pendingId || proof.emptyAfterLoss) {
      state = await NativeVault.commit({ id: state.pendingId })
    } else {
      await NativeVault.cancel({ id: state.pendingId })
      state = await NativeVault.status()
    }
  }
  applyStatus(state)
  return state
}

export const refreshHistoryVault = async () => {
  if (!historyVaultAvailable()) {
    return
  }
  try {
    await serial(settledStatus)
    const { useChatStore } = await import('./store.js')
    const primary = useChatStore.getState()
    const inspected = useHistoryVault.getState().phase === 'checking' || failureStage === 'inspect'
    if (failureStage === 'inspect') {
      failureStage = undefined
    }
    set({
      totalSessions: primary.ready && !primary.historyMissing ? primary.sessions.length : null,
      ...(inspected && !unsynchronized.size && { phase: 'idle', issue: undefined }),
    })
  } catch (error) {
    failed(error, 'inspect')
  }
}

async function* pages<T extends { id: string }>(
  generation: number,
  fetchPage: (options: {
    generation: number
    after?: string
    limit: number
  }) => Promise<{ items: T[]; next?: string }>
) {
  let after: string | undefined
  do {
    const page = await fetchPage({ generation, after, limit: 96 })
    if (!Array.isArray(page.items) || (page.next && (!page.items.length || page.next === after))) {
      throw new Error('Invalid recovery page')
    }
    yield* page.items
    after = page.next
  } while (after)
}

const writeBlob = async (id: string, blob: Blob) => {
  for (let start = 0; start < blob.size; start += chunkSize) {
    const data = await blobBase64(blob.slice(start, start + chunkSize))
    await NativeVault.append({ id, data })
  }
  await NativeVault.finishEntry({ id })
}

export type MissingAttachment = { name: string; chats: string[]; voiceSample: boolean }
type MissingDetails = Map<string, MissingAttachment>

// One row per original, but searchable under every chat that refers to it.
// Names stay in the manual check result, never in logs or persisted settings.
const addMissing = (details: MissingDetails, id: string, item: MissingAttachment) => {
  const existing = details.get(id)
  if (existing) {
    for (const chat of item.chats) {
      existing.chats.push(chat)
    }
  } else {
    details.set(id, item)
  }
}

const collectMissing = (details: MissingDetails, session: Session, ids: string[]) => {
  const remaining = new Set(ids)
  for (const message of allSessionMessages(session)) {
    for (const file of messageFiles(message)) {
      if (remaining.delete(file.id)) {
        addMissing(details, file.id, { name: file.name, chats: [session.title], voiceSample: false })
      }
    }
    if (!remaining.size) {
      return
    }
  }
  for (const role of [...(session.voiceRoles ?? []), ...(session.inherited?.voiceRoles ?? [])]) {
    const id = role.voiceSample?.id
    if (id && remaining.delete(id)) {
      addMissing(details, id, { name: '', chats: [session.title], voiceSample: true })
    }
  }
}

type Batch = {
  id: string
  knownSessions: number
  generation: number
  staged: boolean
  originals: Set<string>
  knownOriginals?: Map<string, VaultOriginalEntry>
  verifyExisting?: boolean
  revisions: Map<string, string>
}

/** Bound the number of originals held in memory while each native entry is copied. */
async function* readSessionOriginals(batch: Batch, ids: readonly string[]) {
  for (let offset = 0; offset < ids.length; offset += originalsPerRead) {
    const group = ids.slice(offset, offset + originalsPerRead)
    const loaded = await db.vaultOriginals(group.filter((id) => !batch.originals.has(id)), batch.staged)
    for (const id of group) {
      yield { id, file: loaded.get(id) }
    }
  }
}

const storeSession = async (
  batch: Batch,
  sessionId: string,
  savedRevision?: string,
  details?: MissingDetails
) => {
  const saved = await db.vaultSnapshot(sessionId, batch.staged, savedRevision, !!details)
  if (!saved) {
    if (batch.staged) {
      throw new Error('Staged chat unavailable')
    }
    return
  }
  const originalIds: string[] = [],
    missingIds: string[] = []
  for await (const { id: fileId, file: original } of readSessionOriginals(batch, saved.fileIds)) {
    if (!batch.originals.has(fileId)) {
      let file = original
      if (!batch.staged && file && 'disk' in file) {
        try {
          await checkDiskOriginal(file.disk)
        } catch (error) {
          if ((error as { code?: string } | null)?.code !== 'MISSING_ORIGINAL') {
            throw error
          }
          file = undefined
        }
      }
      if (!file) {
        if (!batch.staged && !batch.knownOriginals) {
          batch.knownOriginals = new Map()
          for await (const row of pages(batch.generation, (args) =>
            NativeVault.listOriginals(args)
          )) {
            batch.knownOriginals.set(row.id, row)
          }
        }
        const protectedFile = batch.knownOriginals?.get(fileId)
        if (!protectedFile) {
          missingIds.push(fileId)
          continue
        }
        if (batch.verifyExisting) {
          const { needsAppend } = await NativeVault.putOriginal({
            id: batch.id,
            fileId,
            size: protectedFile.size,
            type: protectedFile.type,
            sourceRevision: protectedFile.sourceRevision,
            sha256: protectedFile.sha256,
            verifyExisting: true,
          })
          if (needsAppend) {
            throw Object.assign(new Error('Original cannot be verified'), { code: 'UNREADABLE' })
          }
        }
      } else {
        const disk = 'disk' in file ? file.disk : undefined
        const source = 'blob' in file ? file.blob : file.disk
        const { needsAppend } = await NativeVault.putOriginal({
          id: batch.id,
          fileId,
          size: source.size,
          type: source.type,
          verifyExisting: batch.verifyExisting,
          ...(disk
            ? { diskKey: disk.key, sourceRevision: 'disk-' + disk.key }
            : { sourceRevision: file.revision }),
        })
        if (needsAppend) {
          if (!('blob' in file)) {
            throw new Error('Disk copy unfinished')
          }
          await writeBlob(batch.id, file.blob)
        }
      }
      batch.originals.add(fileId)
    }
    originalIds.push(fileId)
  }
  await NativeVault.putSession({
    id: batch.id,
    sessionId,
    size: saved.body.size,
    revision: saved.revision,
    originalIds,
    missingIds,
  })
  await writeBlob(batch.id, saved.body)
  batch.revisions.set(sessionId, saved.revision)
  if (details && missingIds.length && saved.describe) {
    collectMissing(details, await saved.describe(), missingIds)
  }
}
const newBatch = async (mode: 'merge' | 'replace', staged: boolean): Promise<Batch> => {
  const { generation, sessionCount } = await settledStatus()
  const { id } = await NativeVault.begin({ mode, generation })
  return { id, generation, staged, knownSessions: sessionCount, originals: new Set(), revisions: new Map() }
}
const abort = (id: string) => NativeVault.cancel({ id }).catch(() => {})
const writeCurrent = (ids: readonly string[], verifyExisting = false, details?: MissingDetails) =>
  serial(async () => {
    const revisions = new Map(ids.map((id) => [id, queuedProtection.get(id)?.revision]))
    for (const id of ids) {
      queuedProtection.delete(id)
    }
    const batch = await newBatch('merge', false)
    batch.verifyExisting = verifyExisting
    // A failed batch is retried one chat at a time. Only publish committed entries.
    const pending = details && new Map<string, MissingAttachment>()
    try {
      for (const id of ids) {
        await storeSession(batch, id, queuedProtection.get(id)?.revision ?? revisions.get(id), pending)
      }
      if (!batch.revisions.size) {
        await NativeVault.cancel({ id: batch.id })
      } else {
        applyStatus(await NativeVault.commit({ id: batch.id }))
        if (pending && details) {
          for (const id of batch.originals) {
            details.delete(id)
          }
          for (const [id, item] of pending) {
            if (!batch.originals.has(id)) {
              addMissing(details, id, item)
            }
          }
        }
      }
      for (const id of ids) {
        unsynchronized.delete(id)
        const queued = queuedProtection.get(id)
        if (queued && queued.revision === batch.revisions.get(id)) {
          queuedProtection.delete(id)
        }
      }
    } catch (error) {
      await abort(batch.id)
      throw error
    }
  })

export const protectChangedSession = async (id: string) => {
  if (restore) {
    unsynchronized.add(id)
    return false
  }
  try {
    if (!scan) {
      set({ phase: 'protecting', processed: 0, total: 1 })
    }
    await writeCurrent([id])
    const { useChatStore } = await import('./store.js')
    const main = useChatStore.getState()
    if (!scan && !restore) {
      const pending = queuedProtection.size
      set({
        phase: pending ? 'protecting' : unsynchronized.size ? 'error' : 'idle',
        issue: unsynchronized.size ? (useHistoryVault.getState().issue ?? 'unreadable') : undefined,
        processed: pending ? 0 : 1,
        total: pending || 1,
        totalSessions: main.ready ? main.sessions.length : null,
      })
    }
    return true
  } catch (error) {
    unsynchronized.add(id)
    // The primary history is committed. A failed independent copy can be retried without resending the chat.
    failed(error, 'protect-chat')
    return false
  }
}

const scheduleProtection = () => {
  if (protectionTimer !== undefined || drainingProtection || scan || restore || !queuedProtection.size) {
    return
  }
  // Give edits time to coalesce. If the user is still interacting, wait briefly for a pause.
  const delay = isInteractive() ? historyVaultProtectionDelayMs.value : 0
  const latestStart = performance.now() + delay + MAX_INTERACTION_DEFER_MS
  const start = () => {
    const wait = Math.min(lastInteraction + INTERACTION_QUIET_MS, latestStart) - performance.now()
    if (isInteractive() && wait > 0) {
      protectionTimer = setTimeout(start, wait)
      return
    }
    protectionTimer = undefined
    drainProtection()
  }
  protectionTimer = setTimeout(start, delay)
}
/** The primary commit is already durable. Keep only the newest revision awaiting a copy. */
export const queueChangedSession = (id: string, revision: string) => {
  const previous = queuedProtection.get(id)
  queuedProtection.set(id, {
    revision,
    queuedAt: previous?.queuedAt ?? performance.now(),
    writes: (previous?.writes ?? 0) + 1,
  })
  if (!scan && !restore && !drainingProtection && protectionTimer === undefined) {
    set({ phase: 'protecting', processed: 0, total: queuedProtection.size })
  }
  scheduleProtection()
}

type ScanOptions = {
  checkMissing?: boolean
  onCompared?: (intact: boolean) => void
  details?: MissingDetails
}

export const protectAllHistory = (
  force = true,
  checkMissing = false,
  onCompared?: ScanOptions['onCompared']
): Promise<boolean> => scanHistory(force, { checkMissing, onCompared })

export const checkHistoryBackup = async () => {
  const details: MissingDetails = new Map()
  if (!(await scanHistory(true, { details }))) {
    return undefined
  }
  const { generation, missingOriginals } = useHistoryVault.getState()
  return { generation, missingOriginals, attachments: Array.from(details.values()) }
}

const scanHistory = (force: boolean, options: ScanOptions): Promise<boolean> => {
  const { checkMissing, details, onCompared } = options
  if (!historyVaultAvailable() || restore) {
    return Promise.resolve(false)
  }
  if (scan) {
    // A version-only startup pass must not satisfy a request to check the actual bytes.
    return details || checkMissing || (force && !scanVerifiesOriginals)
      ? scan.then(() => scanHistory(force, options)) : scan
  }
  scanVerifiesOriginals = force
  scan = (async () => {
    try {
      const { useChatStore } = await import('./store.js')
      const main = useChatStore.getState()
      if (!main.ready || (main.historyMissing && !checkMissing) || main.importingHistory) {
        return false
      }
      const index = await db.vaultSessionIndex()
      let recoveryIssue: Issue | undefined
      const versions = await serial(async () => {
        const state = await settledStatus()
        const revisions = new Map<string, string>()
        if (!force) {
          for await (const row of pages(state.generation, (args) =>
            NativeVault.listSessions(args)
          )) {
            revisions.set(row.id, row.revision)
          }
        }
        return revisions
      })
      if (checkMissing) {
        const present = new Set(index.map(row => row.id))
        const missing = [...versions.keys()].filter(id => !present.has(id)).length
        if (missing && index.length && (await db.vaultCommitProof()).canRestoreMissing) {
          logEvent('storage', 'history.primary-rows-missing', {
            sessionCount: present.size, protectedCount: versions.size, missingCount: missing,
          }, 'warn')
          const result = await restoreHistoryVault({ automatic: 'missing' })
          recoveryIssue = result?.skipped ? 'unreadable' : !result ? useHistoryVault.getState().issue : undefined
          if (recoveryIssue && useChatStore.getState().ready) {
            useChatStore.setState({ historyMissing: true, historyRecoveryReason: 'partial-loss' })
          }
        }
        // Report even a fast or unsuccessful recovery. Don't wait for unrelated backup writes.
        onCompared?.(missing === 0)
      }
      const work = index.filter(
        (row) => force || unsynchronized.has(row.id) || versions.get(row.id) !== row.revision
      )
      for (const row of work) {
        unsynchronized.add(row.id)
      }
      set({
        phase: 'protecting',
        totalSessions: index.length,
        processed: index.length - work.length,
        total: index.length,
        issue: undefined,
      })
      for (let i = 0; i < work.length; i += 16) {
        if (useChatStore.getState().importingHistory || restore) {
          if (!restore) {
            set({ phase: 'idle' })
          }
          return false
        }
        const ids = work.slice(i, i + 16).map((row) => row.id)
        try {
          await writeCurrent(ids, force, details)
        } catch (error) {
          const code = (error as { code?: string } | null)?.code
          if (code === 'NO_SPACE' || code === 'BUSY' || code === 'CHANGED') {
            throw error
          }
          for (const id of ids) {
            try {
              await writeCurrent([id], force, details)
            } catch (individual) {
              unsynchronized.add(id)
              failed(individual, 'protect-chat')
            }
          }
        }
        set({ processed: index.length - work.length + Math.min(work.length, i + 16) })
        await new Promise<void>((resolve) => setTimeout(resolve, 0))
      }
      if (unsynchronized.size || recoveryIssue) {
        set({ phase: 'error', issue: recoveryIssue ?? useHistoryVault.getState().issue ?? 'unreadable' })
        return false
      }
      set({ phase: 'idle', issue: undefined })
      logEvent('storage', 'history.vault-protected', {
        sessionCount: index.length,
        updatedCount: work.length,
      })
      return true
    } catch (error) {
      failed(error, 'protect-history')
      return false
    }
  })().finally(() => {
    scan = undefined
    scanVerifiesOriginals = false
    scheduleProtection()
  })
  return scan
}

export const rebuildHistoryVault = async () => {
  if (!historyVaultAvailable() || scan || restore) {
    return false
  }
  const { useChatStore } = await import('./store.js')
  const canReadPrimary = () => {
    const main = useChatStore.getState()
    return main.ready && !main.historyMissing && !main.importingHistory && main.sessions.length > 0
  }
  try {
    const rebuilt = await serial(async () => {
      if (!canReadPrimary() || scan || restore) {
        return false
      }
      const index = await db.vaultSessionIndex()
      if (index.length !== useChatStore.getState().sessions.length) {
        return false
      }
      for (const row of index) {
        if (!canReadPrimary() || (await db.vaultSession(row.id, false))?.revision !== row.revision) {
          return false
        }
      }
      if (!canReadPrimary()) {
        return false
      }
      applyStatus(await NativeVault.rebuild({ confirmed: true }))
      return true
    })
    return rebuilt && await protectAllHistory()
  } catch (error) {
    failed(error, 'rebuild-index')
    return false
  }
}

export const canDiscardDamagedHistoryVaultCopies = (state: VaultState) =>
  state.phase === 'idle' && state.totalSessions !== null &&
  state.protectedSessions === state.totalSessions && state.missingOriginals === 0

export const discardDamagedHistoryVaultCopies = async () => {
  try {
    const result = await serial(async () => canDiscardDamagedHistoryVaultCopies(useHistoryVault.getState())
      ? NativeVault.discardDamaged({ confirmed: true }) : undefined)
    if (!result) {
      return false
    }
    set({ retainedCopies: result.retainedCopies })
    return result.retainedCopies === 0
  } catch {
    return false
  }
}

const protectMutation = <T>(
  mode: 'merge' | 'replace',
  stage: (batch: Batch) => Promise<void>,
  apply: (receipt: db.VaultReceipt) => Promise<T>
): Promise<T> =>
  serial(async () => {
    const protectionError = (error: unknown) =>
      new BackupError(
        (error as { code?: string } | null)?.code === 'NO_SPACE'
          ? 'backupProtectionNoSpace'
          : 'backupProtectionFailed'
      )
    const batch = await newBatch(mode, true).catch((error) => {
      failed(error, 'open-change')
      throw protectionError(error)
    })
    let primaryCommitted = false
    let prepared = false
    try {
      await stage(batch)
      await NativeVault.prepare({ id: batch.id })
      prepared = true
      const result = await apply({ id: batch.id, revisions: batch.revisions, knownSessions: batch.knownSessions })
      primaryCommitted = true
      try {
        applyStatus(await NativeVault.commit({ id: batch.id }))
        if (mode === 'replace') {
          unsynchronized.clear()
        } else {
          for (const id of batch.revisions.keys()) {
            unsynchronized.delete(id)
          }
        }
        set({
          phase: unsynchronized.size ? 'error' : 'idle',
          issue: unsynchronized.size
            ? (useHistoryVault.getState().issue ?? 'unreadable')
            : undefined,
        })
      } catch (error) {
        // Preserve the prepared transaction for reconciliation after a crash or failed final write.
        failed(error, 'commit-after-primary')
      }
      return result
    } catch (error) {
      if (!primaryCommitted) {
        await abort(batch.id)
      }
      failed(error, 'prepare-change')
      throw prepared ? error : protectionError(error)
    }
  })
export const protectDeletion = async <T>(
  sessionId: string,
  apply: (receipt: db.VaultReceipt) => Promise<T>
) => {
  const result = await protectMutation(
    'merge',
    (batch) => NativeVault.deleteSession({ id: batch.id, sessionId }),
    apply
  )
  unsynchronized.delete(sessionId)
  queuedProtection.delete(sessionId)
  return result
}
export const protectStagedChange = <T>(
  mode: 'merge' | 'replace',
  keep: ReadonlySet<string> | undefined,
  apply: (receipt: db.VaultReceipt) => Promise<T>
) =>
  protectMutation(
    mode,
    async (batch) => {
      const rows = (await db.vaultSessionIndex(true)).filter((row) => !keep?.has(row.id))
      set({ phase: 'protecting', processed: 0, total: rows.length })
      for (let i = 0; i < rows.length; i++) {
        await storeSession(batch, rows[i].id)
        set({ processed: i + 1 })
      }
    },
    apply
  )

type RestoreResult = {
  sessions: number; originals: number; kept: number; missing: number; skipped?: number
  deferred?: number; lowSpace?: boolean
}
async function* readBody(generation: number, sessionId: string, bytes: number) {
  let offset = 0
  while (offset < bytes) {
    const part = await NativeVault.readSession({ generation, sessionId, offset, limit: chunkSize })
    const binary = atob(part.data)
    if (
      !binary.length ||
      binary.length > chunkSize ||
      part.nextOffset !== offset + binary.length ||
      part.nextOffset > bytes ||
      part.eof !== (part.nextOffset === bytes)
    ) {
      throw new Error('Incomplete recovery record')
    }
    yield Uint8Array.from(binary, (ch) => ch.charCodeAt(0))
    offset = part.nextOffset
  }
}

const readVaultSession = async (generation: number, { id, size }: { id: string; size: number }) => {
  const session = (await readJsonEntry(
    { path: 'session.json', size, stream: readBody(generation, id, size) },
    undefined, 'local'
  )) as Session
  if (!session || session.id !== id || !Array.isArray(session.messages)) {
    throw new Error('Invalid recovery conversation')
  }
  return session
}

// Old versions used the same staging marker for ZIP and native recovery.
// Check the body against the committed native copy, not just its id or title.
const matchesStagedChat = async (session: Session) => {
  const previous = await db.vaultSnapshot(session.id, true)
  if (!previous) { return false }
  const body = jsonBlob(session)
  if (body.size !== previous.body.size) { return false }
  for (let start = 0; start < body.size; start += chunkSize) {
    const [a, b] = await Promise.all([body, previous.body].map(async (file) =>
      new Uint8Array(await file.slice(start, start + chunkSize).arrayBuffer())
    ))
    if (a.length !== b.length || a.some((byte, i) => byte !== b[i])) { return false }
  }
  return true
}

// Android checks the size and SHA-256 of an existing file before reusing it.
// If that target is corrupt, restore to a new key without writing over it.
const stageVaultOriginal = async (
  generation: number, row: VaultOriginalEntry, id: string, created: string[], previous?: DiskOriginal
) => {
  const recover = (key: string) => NativeVault.restoreOriginal({ generation, fileId: row.id, key })
  let key = previous?.key ?? createId()
  let disk
  try {
    disk = await recover(key)
  } catch (error) {
    if (!previous || (error as { code?: string } | null)?.code !== 'UNREADABLE') {
      throw error
    }
    key = createId()
    disk = await recover(key)
  }
  if (key !== previous?.key) { created.push(key) }
  if (disk.key !== key || disk.size !== row.size || disk.sha256 !== row.sha256) {
    throw new Error('Incomplete recovered original')
  }
  if (key !== previous?.key || previous.size !== disk.size || previous.type !== disk.type) {
    await db.saveStagingDiskFile(id, { key, size: disk.size, type: disk.type })
  }
}

/** Export the committed native copy even if the WebView database cannot be opened. */
export const saveHistoryVaultCopy = () => db.withHistoryReplacement(() => serial(async () => {
  if (!canSaveHistoryArchive()) {
    throw new BackupError('historyVaultExportFailed')
  }
  const state = await NativeVault.status()
  if (state.pendingId) {
    // Without the primary database's receipt it is unsafe to choose either version.
    throw new BackupError('historyVaultExportPending')
  }
  if (!state.sessionCount) {
    throw new BackupError('historyVaultEmpty')
  }
  const created: string[] = []
  const originals = new Map<string, VaultOriginalEntry>()
  const missing = new Set<string>()
  let seen = 0
  async function* sessions() {
    for await (const row of pages(state.generation, (args) => NativeVault.listSessions(args))) {
      const session = await readVaultSession(state.generation, row)
      seen++
      yield session
    }
    if (seen !== state.sessionCount) {
      throw new Error('Incomplete recovery index')
    }
  }
  const original = async (id: string): Promise<DiskOriginal | undefined> => {
    const row = originals.get(id)
    if (!row) {
      missing.add(id)
      return undefined
    }
    const key = createId()
    created.push(key)
    const file = await NativeVault.restoreOriginal({ generation: state.generation, fileId: id, key })
    if (file.key !== key || file.size !== row.size || file.sha256 !== row.sha256) {
      throw new Error('Incomplete recovered original')
    }
    return { key, size: file.size, type: file.type }
  }
  try {
    for await (const item of pages(state.generation, (args) => NativeVault.listOriginals(args))) {
      originals.set(item.id, item)
    }
    if (originals.size !== state.originalCount) {
      throw new Error('Incomplete original index')
    }
    const entries = await planNativeArchive(
      sessions(), original,
      () => missing.size ? { kind: 'unreadable', skippedSessions: 0, missingOriginals: missing.size } : { kind: 'recovery' },
      undefined, { includeWorkspaces: false }
    )
    const saved = await saveHistoryArchive('freeseek-recovery-' + formatDate(new Date()) + '.zip', entries)
    logEvent('backup', 'export.vault-copy', {
      sessionCount: seen, missingOriginals: missing.size, saved,
    })
    return saved ? { missing: missing.size } : undefined
  } finally {
    await removeDiskOriginals(created).catch(db.reportStorageError('clear exported recovery originals'))
  }
}))
export const restoreHistoryVault = ({ automatic = false }: { automatic?: boolean | 'missing' } = {}): Promise<RestoreResult | null> => {
  if (!historyVaultAvailable()) {
    return Promise.resolve(null)
  }
  if (restore) {
    return restore
  }
  let recovered = false
  restore = (async () => {
    const created: string[] = []
    try {
      const state = await serial(settledStatus)
      if (!state.sessionCount) {
        if (automatic) {
          logEvent('storage', 'history.auto-restore-unavailable', { reason: 'no-backup' })
        }
        return null
      }
      set({
        phase: 'restoring',
        restoreStage: undefined,
        resumeAt: undefined,
        processed: 0,
        total: state.sessionCount + state.originalCount,
        issue: undefined,
      })
      const { mergeHistory } = await import('./store.js')
      let savedCount = 0, kept = 0, skipped = 0, originals = 0, recoveredOpen = 0
      let deferred = 0, lowSpace = false
      const required = new Map<string, string>()
      const keptMissing = new Map<string, string | null>()
      const repairs = new Map<string, string | null>()
      const verifiedRevisions = new Map<string, string>()
      const supplied = new Set<string>()
      const restored = await mergeHistory(
        (reserved, openChats, interrupted) =>
          serial(async () => {
            // A queued write can advance the vault while mergeHistory waits for local writes.
            // Read one generation and keep it stable until all originals are staged.
            const state = await settledStatus()
            set({
              restoreStage: 'sessions',
              total: state.sessionCount + state.originalCount,
              resumeAt: interrupted ? {
                sessions: Math.min(interrupted.sessions.size, state.sessionCount),
                originals: Math.min(interrupted.files.size, state.originalCount),
              } : undefined,
            })
            if (interrupted) {
              logEvent('storage', 'history.vault-resume-started', {
                alternateCount: interrupted.sessions.size, fileCount: interrupted.files.size,
                generation: state.generation, sessionCount: state.sessionCount,
              })
            }
            const existing = new Set((await db.vaultSessionIndex()).map((row) => row.id))
            const staged = new Set<string>()
            const stage = async (session: Session, pending: db.StoredFile[] = [], revision?: string) => {
              const mapped = new Map<string, string>()
              const localOriginals: db.StoredFile[] = []
              const byId = new Map(pending.map((file) => [file.id, file.blob]))
              for (const id of sessionOriginalIds(session)) {
                const blob = byId.get(id)
                if (blob) {
                  const storedId = createId()
                  localOriginals.push({ id: storedId, blob })
                  mapped.set(id, storedId)
                  continue
                }
                const storedId = required.get(id) ?? (reserved.has(id) ? createId() : id)
                required.set(id, storedId)
                mapped.set(id, storedId)
              }
              if (localOriginals.length) {
                await db.saveStagingFiles(localOriginals)
                originals += localOriginals.length
              }
              const candidate = remapArchivedAttachments(session, (id) => mapped.get(id) ?? id)
              if (revision && candidate === session && !localOriginals.length) {
                verifiedRevisions.set(session.id, revision)
              }
              if (interrupted?.sessions.has(session.id)) {
                if (!await matchesStagedChat(candidate)) {
                  throw new BackupError('backupUnresolvedHistory')
                }
                interrupted.sessions.delete(session.id)
              } else {
                await db.addStagingSession(candidate)
              }
              staged.add(session.id)
            }
            for await (const row of pages(state.generation, (args) =>
              NativeVault.listSessions(args)
            )) {
              const keep = existing.has(row.id)
              const open = openChats.get(row.id)
              if (keep && automatic === 'missing') {
                kept++
                set({ processed: savedCount + kept + skipped })
                continue
              }
              let session: Session
              try {
                if (keep) {
                  const current = await db.vaultSession(row.id, false)
                  if (!current) {
                    throw new Error('Existing chat changed during recovery')
                  }
                  session = current.session
                } else {
                  session = open?.revision === row.revision ? open.session : await readVaultSession(state.generation, row)
                }
              } catch (error) {
                skipped++
                set({ processed: savedCount + kept + skipped })
                logEvent('storage', 'history.vault-chat-unreadable', {
                  ...diagnosticError(error), source: keep ? 'primary' : 'backup',
                }, 'warn')
                continue
              }
              if (keep) {
                for (const id of sessionOriginalIds(session)) {
                  if (keptMissing.has(id)) {
                    continue
                  }
                  const file = await db.vaultOriginal(id, false)
                  if (!file) {
                    keptMissing.set(id, null)
                  } else if ('disk' in file) {
                    try {
                      await checkDiskOriginal(file.disk)
                    } catch {
                      keptMissing.set(id, file.disk.key)
                    }
                  }
                }
                kept++
              } else {
                const fromOpen = open?.session === session
                await stage(session, fromOpen ? open.files : undefined, fromOpen ? undefined : row.revision)
                if (fromOpen) {
                  open.restoredId = session.id
                  recoveredOpen++
                }
                savedCount++
              }
              set({ processed: savedCount + kept + skipped })
            }
            if (savedCount + kept + skipped !== state.sessionCount) {
              throw new Error('Incomplete recovery index')
            }
            if (interrupted?.sessions.size) {
              throw new BackupError('backupUnresolvedHistory')
            }
            for (const open of openChats.values()) {
              if (open.restoredId) {
                continue
              }
              const { session } = open
              const copy = staged.has(session.id) || existing.has(session.id)
                ? {
                    ...session, id: createId(),
                    title: translate('historyRecoveredChatCopy', { title: session.title || translate('untitledChat') }),
                  }
                : session
              await stage(copy, open.files)
              open.restoredId = copy.id
              recoveredOpen++
            }
            if (skipped && !savedCount && !kept && !recoveredOpen) {
              throw Object.assign(new Error('No readable chats in the recovery copy'), { code: 'UNREADABLE' })
            }
            let listed = 0
            set({ restoreStage: 'originals' })
            logEvent('storage', 'history.vault-restore-bodies-checked', {
              sessionCount: savedCount, keptCount: kept, skippedCount: skipped,
              fileCount: state.originalCount, automatic: Boolean(automatic),
            })
            for await (const row of pages(state.generation, (args) =>
              NativeVault.listOriginals(args)
            )) {
              listed++
              const mapped = required.get(row.id)
              const destinations = new Set<string>()
              if (mapped) {
                destinations.add(mapped)
              }
              if (keptMissing.has(row.id)) {
                destinations.add(row.id)
                repairs.set(row.id, keptMissing.get(row.id) ?? null)
              }
              let copied = false
              for (const id of destinations) {
                const previous = interrupted?.files.get(id)
                // Don't repeatedly allocate more files after running out of space.
                if (lowSpace && !previous) {
                  deferred++
                  continue
                }
                try {
                  await stageVaultOriginal(state.generation, row, id, created, previous)
                } catch (error) {
                  const code = (error as { code?: string } | null)?.code
                  if (previous || existing.size || !savedCount || destinations.size !== 1 ||
                      (code !== 'NO_SPACE' && code !== 'UNREADABLE')) {
                    throw error
                  }
                  // Never block all readable chats on a missing original. Preserve
                  // the reference and independent copy so the file can be retried.
                  deferred++
                  lowSpace = code === 'NO_SPACE'
                  continue
                }
                interrupted?.files.delete(id)
                copied = true
              }
              if (copied) {
                originals++
                supplied.add(row.id)
              }
              if (listed % 100 === 0) {
                logEvent('storage', 'history.vault-restore-progress', {
                  processed: listed, total: state.originalCount, fileCount: originals, skippedCount: deferred,
                })
              }
              set({ processed: state.sessionCount + listed })
            }
            if (listed !== state.originalCount) {
              throw new Error('Incomplete original index')
            }
            if (interrupted?.files.size) {
              throw new BackupError('backupUnresolvedHistory')
            }
            if ((interrupted || deferred) && (await NativeVault.status()).generation !== state.generation) {
              throw Object.assign(new Error('Recovery copy changed'), { code: 'CHANGED' })
            }
            set({ restoreStage: 'commit' })
          }),
        async () => (savedCount || kept || recoveredOpen ? new Set<string>() : null),
        () => removeDiskOriginals(created),
        { originals: repairs, verifiedRevisions },
        { onlyAfterLoss: automatic }
      )
      if (!restored) {
        set({ phase: 'idle' })
        return null
      }
      const wanted = new Set([...required.keys(), ...keptMissing.keys()])
      const result = {
        sessions: restored.added,
        originals,
        kept: kept + restored.kept,
        missing: wanted.size - supplied.size - deferred,
        ...(deferred && { deferred, lowSpace }),
        ...(skipped > 0 && { skipped }),
      }
      recovered = true
      set({ phase: 'idle', totalSessions: restored.summaries.length, issue: undefined })
      logEvent('storage', 'history.vault-restored', {
        restoredCount: result.sessions, keptCount: result.kept, skippedCount: result.skipped ?? 0,
        fileCount: result.originals, missingOriginalCount: result.missing,
        automatic: Boolean(automatic), partial: automatic === 'missing',
      })
      if (deferred) {
        logEvent('storage', 'history.vault-originals-deferred', {
          fileCount: deferred, reason: lowSpace ? 'space' : 'unreadable',
        }, 'warn')
      }
      if (automatic && (result.sessions || result.skipped)) {
        // A first-run notice can still be open after the WebView lost its settings.
        // Let the chat screen deliver this result when the user can see it.
        set({ recoveredNotice: {
          key: result.skipped ? 'historyVaultAutoRestoredSkipped'
            : deferred ? (lowSpace ? 'historyVaultAutoLowSpace' : 'historyVaultAutoUnreadableFiles')
            : 'historyVaultAutoRestored',
          params: { count: result.sessions, skipped: result.skipped ?? 0, deferred },
        } })
      }
      return result
    } catch (error) {
      failed(error, automatic ? 'restore-automatic' : 'restore')
      return null
    }
  })().finally(() => {
    restore = undefined
    if (recovered) {
      void protectAllHistory(false)
    }
    scheduleProtection()
  })
  return restore
}
