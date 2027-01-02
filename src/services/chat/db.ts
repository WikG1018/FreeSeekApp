import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { Capacitor, registerPlugin } from '@capacitor/core'
import { committedForSync } from '../sync/signals.js'
import {
  toSessionSummary,
  type ChatMode,
  type CompressionCharge,
  type CompressionCheckpoint,
  type Session,
  type SessionSummary,
} from './types.js'
import { sessionOriginalIds, settleStoredHistory } from './sessionData.js'
import type { PendingSend, PendingSendMove, PendingSendRecord } from './pendingSend.js'
import { diagnosticError, logEvent } from '../diagnostics/log.js'
import { useStorageHeadroom } from '../storageHeadroom.js'
import { type BrowserOriginal, readableOriginal, writeWithOriginals } from './history/browserOriginal.js'
import { blobChunks, jsonBlob } from './history/jsonBlob.js'
import {
  browserHistoryLocks,
  checkDiskOriginal,
  historyFilesAvailable,
  pruneDiskOriginals,
  readDiskOriginal,
  removeDiskOriginals,
  type DiskOriginal,
} from './historyFiles.js'
import { BackupError } from './history/errors.js'
import { readLocalCheckpoint, readPreviousHistory, recordHistoryCheckpoint } from './historyCheckpoint.js'
import { createId } from '../../utils/id.js'
import type { StartupPagePreference } from '../settings.js'
import { historyVaultAvailable } from './historyVaultNative.js'
import { sessionUsageEntries, type UsageEntry } from './usage.js'

/** IndexedDB 存储结构版本；新增或调整存储、索引时递增。 */
const DB_VERSION = 15
const BLOB_SESSION_THRESHOLD = 32 * 1024 * 1024
const UPGRADE_BLOCKED_TIMEOUT_MS = 2_000

/** 文件原件按附件的本地 id 存储，所有引用同一 id 的消息共用一份；用于缩略图、打开查看，以及没有 serverId 时补传。 */
export type StoredFile = {
  id: string
  blob: Blob
}
type ArchivedFile = ({ id: string; blob: BrowserOriginal } | { id: string; disk: DiskOriginal }) & { revision?: string }
const readableFile = (file?: ArchivedFile) =>
  file && 'blob' in file ? { ...file, blob: readableOriginal(file.blob) } : file
type FileHeader = { id: string; bytes: number; disk?: DiskOriginal; revision?: string }
const fileHeaders = (files: object): Promise<FileHeader[]> | undefined =>
  'fileHeaders' in files && typeof files.fileHeaders === 'function' ? files.fileHeaders() : undefined
const originalRevision = (file?: ArchivedFile | FileHeader): string | null => {
  if (!file) {
    return null
  }
  return file.revision ?? ('disk' in file && file.disk ? 'disk:' + file.disk.key : 'original-inline')
}

/** 文件引用留在摘要中，删除会话时通过索引判断原件是否仍被引用。 */
type StoredSessionSummary = SessionSummary & {
  fileIds: string[]
  goalRunIds?: string[]
  revision?: string
  vaultRevision?: string
  compressionIdentity?: string
}

// Large conversations can exceed WebView's single IndexedDB value limit. Store their text in a
// Blob with the list metadata alongside it, so copying and renaming don't deserialize the text.
type PackedSession = { id: string; payload: Blob; summary: StoredSessionSummary }
type StoredSession = Session | PackedSession
// This token follows an in-memory edit only. It is never included in an archive or API request.
type EditVersion = {
  exists: boolean
  revision?: string
  compressionIdentity?: string
  compressionRevision?: string
  tail?: Promise<unknown>
  writing?: {
    session: Session
    files?: StoredFile[]
    commitCompression: boolean
    originalVersions?: ReadonlyMap<string, string | null>
    pendingMove?: PendingSendMove
    promise: Promise<CompressionCharge[] | undefined>
  }
}
const editVersions = new WeakMap<Session, EditVersion>()
export const savedSessionRevision = (session: Session) => editVersions.get(session)?.revision
export const continueSessionEdit = (previous: Session, next: Session) => {
  const version = editVersions.get(previous)
  if (version) {
    editVersions.set(next, version)
  }
}
export class ChangedSessionError extends Error {
  constructor() {
    super('Saved conversation changed in another window')
    this.name = 'ChangedSessionError'
  }
}
const isPacked = (session: StoredSession): session is PackedSession => 'payload' in session
type CompressionRecord = {
  compression: {
    revision?: string
    checkpoint?: CompressionCheckpoint
    retainedCheckpoint?: CompressionCheckpoint
    charges?: CompressionCharge[]
  }
}
type WorkspaceImportReceipt = { id: string; keep: string[] }
type HistoryState = boolean | StartupPagePreference |
  { usageIndex: UsageIndexRow } |
  { activeChat: string | null } | { vaultCommit: string } | { workspaceImport: WorkspaceImportReceipt } | CompressionRecord |
  { pendingSend: PendingSendRecord } | { pendingOriginal: BrowserOriginal }

export interface ChatDB extends DBSchema {
  /** Each pair can be active or staging. IndexedDB commits the selection with the chat list. */
  sessions: { key: string; value: StoredSession }
  files: { key: string; value: ArchivedFile }
  sessionsStaging: { key: string; value: StoredSession }
  filesStaging: { key: string; value: ArchivedFile }
  historyState: { key: string; value: HistoryState }
  sessionSummaries: {
    key: string
    value: StoredSessionSummary
    indexes: { fileIds: string }
  }
}
const HISTORY_STORES = [
  'historyState',
  'sessions',
  'files',
  'sessionsStaging',
  'filesStaging',
  'sessionSummaries',
] as const
const ACTIVE_HISTORY_KEY = 'useStagingStores'
const COMMITTED_HISTORY_KEY = 'committedUseStagingStores'
const CONFIRMED_EMPTY_KEY = 'confirmedEmpty'
const INCOMPLETE_STAGING_KEY = 'incompleteStaging'
const WORKSPACE_IMPORT_KEY = 'historyWorkspaceImport'
const INCOMPLETE_FILE_REFERENCES_KEY = 'incompleteFileReferences'
const compressionKey = (id: string) => 'compression:' + id
const compressionKeys = () => IDBKeyRange.bound('compression:', 'compression;', false, true)
const usageKey = (id: string) => 'usage-v1:' + id
const usageKeys = () => IDBKeyRange.bound('usage-v1:', 'usage-v1;', false, true)
const compressionRecord = (state?: HistoryState) =>
  state && typeof state === 'object' && 'compression' in state ? state.compression : undefined
const pendingSendKey = (id: string) => 'pendingSend:' + id
const pendingSendKeys = () => IDBKeyRange.bound('pendingSend:', 'pendingSend;', false, true)
const pendingOriginalPrefix = (id: string, item?: string) =>
  'pendingOriginal:' + JSON.stringify(id) + ':' + (item === undefined ? '' : JSON.stringify(item) + ':')
const pendingOriginalKeys = (id: string, item?: string) => {
  const prefix = pendingOriginalPrefix(id, item)
  return IDBKeyRange.bound(prefix, prefix.slice(0, -1) + ';', false, true)
}
const allPendingOriginalKeys = () => IDBKeyRange.bound('pendingOriginal:', 'pendingOriginal;', false, true)
const pendingRecord = (value?: HistoryState) =>
  value && typeof value === 'object' && 'pendingSend' in value ? value.pendingSend : undefined
const compressionIdentity = (summary: StoredSessionSummary) =>
  summary.compressionIdentity ?? summary.revision ?? 'legacy-' + summary.createdAt

export const mergeCompressionCharges = (
  existing?: CompressionCharge[],
  incoming?: CompressionCharge[],
) => {
  if (!incoming?.length) {
    return existing
  }
  const requests = new Set(existing?.map(({ requestId }) => requestId))
  const added = incoming.filter(({ requestId }) => {
    if (!requestId) {
      return true
    }
    if (requests.has(requestId)) {
      return false
    }
    requests.add(requestId)
    return true
  })
  return added.length ? [...existing ?? [], ...added] : existing
}

const withCompressionRecord = (session: Session, record?: CompressionRecord['compression']): Session =>
  record
    ? {
        ...session,
        compressionCheckpoint: record.revision ? record.checkpoint : session.compressionCheckpoint,
        retainedCompressionCheckpoint: record.revision ? record.retainedCheckpoint : session.retainedCompressionCheckpoint,
        compressionUsage: mergeCompressionCharges(session.compressionUsage, record.charges),
      }
    : session

export type HistoryRecoveryReason =
  | 'empty-after-known-history'
  | 'partial-loss'
  | 'unreadable'
  | 'read-timeout'
  | 'checkpoint-timeout'
  | 'selection-uncertain'

export class HistoryMissingError extends Error {
  constructor(
    readonly reason: HistoryRecoveryReason,
    readonly canStartFresh = false,
    readonly previousHistoryKnown = true
  ) {
    super('Previously saved conversations could not be read')
    this.name = 'HistoryMissingError'
  }
}

export class HistoryUpgradeBlockedError extends Error {
  constructor() {
    super('An older window is blocking the history upgrade')
    this.name = 'HistoryUpgradeBlockedError'
  }
}

let dbPromise: Promise<IDBPDatabase<ChatDB>> | null = null

const storedSummary = (session: Session): StoredSessionSummary => ({
  ...toSessionSummary(session),
  mode: session.mode ?? 'chat',
  fileIds: sessionOriginalIds(session),
  goalRunIds: session.messages.flatMap((message) =>
    message.role === 'assistant' && message.task?.run?.mode === 'goal' ? [message.task.run.id] : []
  ),
})

const exceedsInlineSize = (value: unknown) => {
  let bytes = 0
  const visit = (value: unknown): boolean => {
    bytes += typeof value === 'string' ? value.length * 2 + 16 : 16
    if (bytes > BLOB_SESSION_THRESHOLD) {
      return true
    }
    if (Array.isArray(value)) {
      return value.some(visit)
    }
    if (value !== null && typeof value === 'object') {
      return Object.entries(value).some(([key, item]) => visit(key) || visit(item))
    }
    return false
  }
  return visit(value)
}

const sessionRecord = (session: Session, summary?: StoredSessionSummary): StoredSession =>
  exceedsInlineSize(session)
    ? { id: session.id, payload: jsonBlob(session), summary: summary ?? storedSummary(session) }
    : session

const recordSummary = (value: StoredSession) =>
  isPacked(value) ? value.summary : storedSummary(value)

const validSummary = (value: StoredSessionSummary | undefined) =>
  value &&
  typeof value.id === 'string' &&
  typeof value.title === 'string' &&
  Number.isFinite(value.createdAt) &&
  Number.isFinite(value.updatedAt) &&
  Array.isArray(value.fileIds) &&
  value.fileIds.every((id) => typeof id === 'string')

const recoverSummary = (
  id: string,
  value: StoredSession,
  previous: StoredSessionSummary | undefined
): { summary: StoredSessionSummary; incomplete: boolean } => {
  try {
    const summary = recordSummary(value)
    if (validSummary(summary) && summary.id === id) {
      return {
        summary: previous
          ? {
              ...summary,
              revision: previous.revision ?? summary.revision,
              vaultRevision: previous.vaultRevision ?? summary.vaultRevision,
              compressionIdentity: previous.compressionIdentity ?? summary.compressionIdentity,
            }
          : summary,
        incomplete: false,
      }
    }
  } catch {
    // Retain a partial row so a malformed conversation cannot block other chats.
  }
  const header = isPacked(value) ? value.summary : value
  const prior = validSummary(previous) ? previous : undefined
  const title = typeof header?.title === 'string' ? header.title : (prior?.title ?? '')
  const createdAt = Number.isFinite(header?.createdAt) ? header.createdAt : (prior?.createdAt ?? 0)
  return {
    summary: {
      id,
      title,
      createdAt,
      updatedAt: Number.isFinite(header?.updatedAt) ? header.updatedAt : (prior?.updatedAt ?? createdAt),
      pinned: header?.pinned === true,
      mode: header?.mode === 'agent' ? 'agent' : 'chat',
      fileIds: Array.isArray(previous?.fileIds)
        ? previous.fileIds.filter((id) => typeof id === 'string')
        : [],
      revision: previous?.revision,
      vaultRevision: previous?.vaultRevision,
      compressionIdentity: previous?.compressionIdentity,
    },
    incomplete: true,
  }
}

const unpackSession = async (value: StoredSession): Promise<Session> => {
  if (!isPacked(value)) {
    if (!Array.isArray(value.messages)) {
      throw new Error('Invalid stored conversation')
    }
    return value
  }
  const { readJsonEntry } = await import('./history/readJson.js')
  const payload = value.payload
  const session = (await readJsonEntry(
    {
      path: 'session.json',
      size: payload.size,
      stream: blobChunks(payload),
    },
    undefined,
    'local'
  )) as Session
  if (!session || session.id !== value.id || !Array.isArray(session.messages)) {
    throw new Error('Invalid stored conversation')
  }
  return {
    ...session,
    title: typeof value.summary?.title === 'string' ? value.summary.title : session.title,
  }
}

const abortTransaction = (tx: { abort(): void }) => {
  try {
    tx.abort()
  } catch {
    // 事务已因请求失败中止。
  }
}

// 每个操作拿到连接后立即创建事务；IndexedDB 按创建顺序执行范围重叠的事务，读取总能看到之前发起的写入。
const openHistory = () => {
  const openedAt = performance.now()
  let previousVersion: number | undefined
  let blockedTimer: ReturnType<typeof setTimeout> | undefined
  let abandoned = false
  let rejectBlocked: (error: HistoryUpgradeBlockedError) => void = () => {}
  const blocked = new Promise<never>((_, reject) => {
    rejectBlocked = reject
  })
  logEvent('storage', 'history.db-open-started', { requestedVersion: DB_VERSION })
  const request = openDB<ChatDB>('freeseek', DB_VERSION, {
    blocked(currentVersion, blockedVersion) {
      logEvent(
        'storage',
        'history.db-open-blocked',
        {
          previousVersion: currentVersion,
          requestedVersion: blockedVersion,
        },
        'warn'
      )
      blockedTimer ??= setTimeout(() => {
        abandoned = true
        rejectBlocked(new HistoryUpgradeBlockedError())
      }, UPGRADE_BLOCKED_TIMEOUT_MS)
    },
    blocking(_current, _blocked, event) {
      const database = event.target as IDBDatabase
      database.close()
      if (dbPromise === opening) {
        dbPromise = null
      }
    },
    terminated() {
      if (dbPromise === opening) {
        dbPromise = null
      }
      logEvent('storage', 'history.connection-terminated', {
        elapsedMs: Math.round(performance.now() - openedAt),
      }, 'warn')
      // 连接被系统中断后，内存里的会话列表可能已经与库对不上（库被清空时会只剩幽灵条目）。
      // 通知上层重新读一次列表，别让用户对着已经不存在的会话点来点去。
      try {
        window.dispatchEvent(new Event('freeseek:history-terminated'))
      } catch {
        /* 非浏览器环境忽略。 */
      }
    },
    upgrade(db, oldVersion, _newVersion, tx) {
      clearTimeout(blockedTimer)
      previousVersion = oldVersion
      logEvent('storage', 'history.db-upgrade-started', {
        previousVersion,
        requestedVersion: DB_VERSION,
      })
      for (const name of ['sessions', 'files', 'sessionsStaging', 'filesStaging'] as const) {
        if (!db.objectStoreNames.contains(name)) {
          db.createObjectStore(name, { keyPath: 'id' })
        }
      }
      if (!db.objectStoreNames.contains('historyState')) {
        db.createObjectStore('historyState')
      }
      const summaries = db.objectStoreNames.contains('sessionSummaries')
        ? tx.objectStore('sessionSummaries')
        : db.createObjectStore('sessionSummaries', { keyPath: 'id' })
      if (!summaries.indexNames.contains('fileIds')) {
        summaries.createIndex('fileIds', 'fileIds', { multiEntry: true })
      }
      // v13 重建旧 WebView 可能未遍历完整的摘要/引用索引，正文与原件保持原样。
      if (oldVersion < 13) {
        void (async () => {
          try {
            const state = tx.objectStore('historyState')
            const [selector, committed, empty, interrupted, stored] = await Promise.all([
              state.get(ACTIVE_HISTORY_KEY), state.get(COMMITTED_HISTORY_KEY),
              state.get(CONFIRMED_EMPTY_KEY), state.get(INCOMPLETE_STAGING_KEY), summaries.getAll(),
            ])
            const committedKnown = typeof committed === 'boolean'
            const staged = (committedKnown ? committed : selector) === true
            let sessions = tx.objectStore(staged ? 'sessionsStaging' : 'sessions')
            const alternate = tx.objectStore(staged ? 'sessions' : 'sessionsStaging')
            let expected = await sessions.count()
            const alternateCount = await alternate.count()
            const previous = new Map(stored.map((summary) => [summary.id, summary]))
            if (!committedKnown && expected > 0 && alternateCount > 0 && !interrupted) {
              logEvent('storage', 'history.upgrade-index-preserved', {
                activeCount: expected, alternateCount, indexCount: stored.length,
              }, 'warn')
              return
            }
            if (!expected && stored.length && alternateCount && !empty && !interrupted &&
              (!committedKnown || selector === committed)) {
              const keys = await alternate.getAllKeys()
              if (keys.length === alternateCount && previous.size === alternateCount &&
                keys.every(id => validSummary(previous.get(id)))) {
                sessions = alternate
                expected = alternateCount
                await Promise.all([state.put(!staged, ACTIVE_HISTORY_KEY), state.put(!staged, COMMITTED_HISTORY_KEY)])
                logEvent('storage', 'history.upgrade-recovered-selection', { sessionCount: expected })
              }
            }
            // Keep evidence for the ordinary startup checks when an upgrade cannot prove which bank committed.
            if (!expected && stored.length && !empty) {
              logEvent('storage', 'history.upgrade-index-preserved', { activeCount: expected, alternateCount, indexCount: stored.length }, 'warn')
              return
            }
            let incomplete = 0
            await summaries.clear()
            for (
              let cursor = await sessions.openCursor();
              cursor;
              cursor = await cursor.continue()
            ) {
              const { summary, incomplete: partial } = recoverSummary(
                cursor.primaryKey,
                cursor.value,
                previous.get(cursor.primaryKey)
              )
              await summaries.put(summary)
              incomplete += Number(partial)
            }
            if ((await summaries.count()) !== expected) {
              throw new Error('Incomplete session index migration')
            }
            await state.put(incomplete > 0, INCOMPLETE_FILE_REFERENCES_KEY)
            if (incomplete) {
              logEvent(
                'storage',
                'history.index-recovery-records-unreadable',
                { count: incomplete },
                'warn'
              )
            }
          } catch (error) {
            logEvent(
              'storage',
              'history.db-upgrade-failed',
              { previousVersion, ...diagnosticError(error) },
              'error'
            )
            abortTransaction(tx)
          }
        })()
      }
    },
  })
  // IndexedDB cannot cancel a blocked open request. Close its handle if it opens after the timeout.
  void request.then((database) => {
    if (abandoned) {
      database.close()
    }
  }, () => {})
  const opening = Promise.race([request, blocked])
    .then((database) => {
      logEvent('storage', 'history.db-opened', {
        databaseVersion: database.version,
        previousVersion,
        createdDatabase: previousVersion === 0,
      })
      return database
    })
    .finally(() => clearTimeout(blockedTimer))
    .catch((error: unknown) => {
      // 打开失败后允许界面重试，避免一直复用已拒绝的 Promise。
      if (dbPromise === opening) {
        dbPromise = null
      }
      logEvent(
        'storage',
        'history.db-open-failed',
        { requestedVersion: DB_VERSION, ...diagnosticError(error) },
        'error'
      )
      throw error
    })
  return opening
}
const getDB = () => {
  if (dbPromise) {
    return dbPromise
  }
  if (Capacitor.getPlatform() !== 'android' || !Capacitor.isPluginAvailable('ChatDatabase')) {
    return (dbPromise = openHistory())
  }
  let old: ReturnType<typeof openHistory> | undefined
  const opening = import('./androidHistory.js')
    .then(({ openAndroidHistory }) =>
      openAndroidHistory(() => (old = openHistory()), HISTORY_STORES, DB_VERSION)
    )
    .then(async (database) => {
      // The legacy connection's close handler compares its own opening promise.
      if (old && database === (await old) && dbPromise === opening) {
        dbPromise = old
      }
      return database
    })
    .catch((error: unknown) => {
      if (dbPromise === opening) {
        dbPromise = null
      }
      throw error
    })
  return (dbPromise = opening)
}

// The WebView can be killed after a chat is committed but before localStorage flushes.
// A stored null preserves an explicitly opened home screen across the same interruption.
const ACTIVE_CHAT_KEY = 'activeChat'
type StartupRoute = { activeChat?: string | null; startupPage?: StartupPagePreference }
const nativeRoute = registerPlugin<{
  read(): Promise<StartupRoute>
  save(value: StartupRoute): Promise<void>
}>('StartupRoute')
const hasNativeRoute = () =>
  Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('StartupRoute')
export const saveActiveChat = async (id: string | null) => {
  if (hasNativeRoute()) {
    await nativeRoute.save({ activeChat: id })
    return
  }
  const db = await getDB()
  await db.put('historyState', { activeChat: id }, ACTIVE_CHAT_KEY)
}

export const saveStartupPreference = async (startupPage: StartupPagePreference) => {
  if (hasNativeRoute()) {
    await nativeRoute.save({ startupPage })
    return
  }
  await (await getDB()).put('historyState', startupPage, 'startupPage')
}

export const loadStartupRoute = async () => {
  const native = hasNativeRoute() ? await nativeRoute.read().catch((error: unknown) => {
    logEvent('storage', 'active-session.native-route-unavailable', diagnosticError(error), 'warn')
    return undefined
  }) : undefined
  if (native && native.startupPage !== undefined && native.activeChat !== undefined) {
    return { ...native, pageSource: 'native', chatSource: 'native' }
  }
  const tx = (await getDB()).transaction('historyState', 'readonly')
  const [value, choice] = await Promise.all([tx.store.get(ACTIVE_CHAT_KEY), tx.store.get('startupPage'), tx.done])
  const activeChat = value && typeof value === 'object' && 'activeChat' in value &&
    (value.activeChat === null || typeof value.activeChat === 'string') ? value.activeChat : undefined
  const startupPage = choice === 'last-chat' || choice === 'new-chat' ? choice : undefined
  return {
    activeChat, startupPage, ...native,
    pageSource: native?.startupPage !== undefined ? 'native' : 'database',
    chatSource: native?.activeChat !== undefined ? 'native' : 'database',
  }
}

const historyTransaction = async <Mode extends 'readonly' | 'readwrite'>(mode: Mode, durable = false) => {
  const opening = getDB()
  let database = await opening
  const begin = () => {
    if (durable) {
      try {
        return database.transaction(HISTORY_STORES, mode, { durability: 'strict' })
      } catch (error) {
        // Older WebViews may reject the optional transaction dictionary.
        if (!(error instanceof TypeError)) {
          throw error
        }
      }
    }
    return database.transaction(HISTORY_STORES, mode)
  }
  let tx: ReturnType<typeof begin>
  try {
    tx = begin()
  } catch (error) {
    // Some WebViews invalidate the connection before delivering the close event.
    if (!(error instanceof DOMException) || error.name !== 'InvalidStateError') {
      throw error
    }
    if (dbPromise === opening) {
      dbPromise = null
      database.close()
    }
    logEvent('storage', 'history.connection-reopening', { mode }, 'warn')
    database = await getDB()
    tx = begin()
  }
  void tx.done.catch(() => {})
  const state = tx.objectStore('historyState')
  const [selector, committed] = await Promise.all([
    state.get(ACTIVE_HISTORY_KEY),
    state.get(COMMITTED_HISTORY_KEY),
  ])
  const selectorPresent = typeof selector === 'boolean'
  const committedSelectorPresent = typeof committed === 'boolean'
  // The commit marker changes atomically with the chat index and stored records.
  const useStagingStores = (committedSelectorPresent ? committed : selector) === true
  return {
    tx,
    state,
    useStagingStores,
    selectorPresent,
    committedSelectorPresent,
    selectionConfirmed: selector === useStagingStores && committed === useStagingStores,
    selectionConflict: selectorPresent && committedSelectorPresent && selector !== committed,
    databaseVersion: database.version,
    summaries: tx.objectStore('sessionSummaries'),
    sessions: tx.objectStore(useStagingStores ? 'sessionsStaging' : 'sessions'),
    files: tx.objectStore(useStagingStores ? 'filesStaging' : 'files'),
    stagingSessions: tx.objectStore(useStagingStores ? 'sessions' : 'sessionsStaging'),
    stagingFiles: tx.objectStore(useStagingStores ? 'files' : 'filesStaging'),
  }
}

export const loadPendingSends = async () => {
  const { state, tx } = await historyTransaction('readonly')
  const [records] = await Promise.all([state.getAll(pendingSendKeys()), tx.done])
  return records.flatMap((value) => pendingRecord(value) ?? [])
}

export const readPendingOriginals = async (id: string, item: PendingSend): Promise<StoredFile[]> => {
  if (!item.files.length) {
    return []
  }
  const { state, tx } = await historyTransaction('readonly')
  const reads = item.files.map(async ({ id: fileId }) => {
    const value = await state.get(pendingOriginalPrefix(id, item.id) + fileId)
    if (!value || typeof value !== 'object' || !('pendingOriginal' in value)) {
      throw new Error('A pending attachment could not be read')
    }
    return { id: fileId, blob: readableOriginal(value.pendingOriginal) }
  })
  const [files] = await Promise.all([Promise.all(reads), tx.done])
  return files
}

type HistoryStateWriter = Awaited<ReturnType<typeof historyTransaction<'readwrite'>>>['state']

const writePendingRecord = (state: HistoryStateWriter, id: string, record?: PendingSendRecord) =>
  record ? state.put({ pendingSend: record }, pendingSendKey(id)) : state.delete(pendingSendKey(id))

export const savePendingSends = async (
  id: string,
  before: PendingSendRecord | undefined,
  after: PendingSendRecord | undefined,
  changed: { id: string; files?: StoredFile[] }
) => writeWithOriginals(changed.files ?? [], async (files, bytes) => {
  const { state, sessions, tx } = await historyTransaction('readwrite', true)
  try {
    const [found, active] = await Promise.all([sessions.getKey(id), state.get(pendingSendKey(id))])
    if (found === undefined || pendingRecord(active)?.revision !== before?.revision) {
      throw new ChangedSessionError()
    }
    await state.delete(pendingOriginalKeys(id, changed.id))
    for (const file of files) {
      await state.put({ pendingOriginal: bytes?.get(file.id) ?? file.blob }, pendingOriginalPrefix(id, changed.id) + file.id)
    }
    await Promise.all([writePendingRecord(state, id, after), tx.done])
  } catch (error) {
    abortTransaction(tx)
    throw error
  }
})

const deletePendingSends = (state: HistoryStateWriter, id: string) => Promise.all([
  state.delete(pendingSendKey(id)), state.delete(pendingOriginalKeys(id)),
])

type HistoryView = Awaited<ReturnType<typeof historyTransaction>>
type WritableHistoryView = Awaited<ReturnType<typeof historyTransaction<'readwrite'>>>

const confirmHistorySelection = (view: WritableHistoryView, usingStaging = view.useStagingStores) =>
  Promise.all([
    view.state.put(usingStaging, ACTIVE_HISTORY_KEY),
    view.state.put(usingStaging, COMMITTED_HISTORY_KEY),
  ])

const inspectHistoryIndex = async (view: HistoryView, { tolerant = false } = {}) => {
  const [stored, indexCount, ids, activeCount, alternateCount, confirmedEmpty, interruptedImport] =
    await Promise.all([
      view.summaries.getAll(),
      view.summaries.count(),
      view.sessions.getAllKeys(),
      view.sessions.count(),
      view.stagingSessions.count(),
      view.state.get(CONFIRMED_EMPTY_KEY),
      view.state.get(INCOMPLETE_STAGING_KEY),
    ])
  if (stored.length !== indexCount || ids.length !== activeCount) {
    logEvent(
      'storage',
      'history.index-read-incomplete',
      {
        indexCount,
        indexEntryCount: stored.length,
        activeCount,
        actualKeyCount: ids.length,
        alternateCount,
        usingStagingStores: view.useStagingStores,
      },
      'error'
    )
    // 容错模式：把计数不一致交给上层重建，而不是把整个历史列表挡在报错页。
    if (!tolerant) {
      throw new Error('Incomplete conversation list read')
    }
  }
  const matches = (keys: string[], count: number) => {
    if (count !== indexCount || keys.length !== count || stored.length !== indexCount) {
      return false
    }
    const known = new Set(keys)
    return stored.every((summary) => validSummary(summary) && known.has(summary.id))
  }
  const current = matches(ids, activeCount)
  const alternate =
    !current &&
    indexCount > 0 &&
    indexCount === alternateCount &&
    matches(await view.stagingSessions.getAllKeys(), alternateCount)
  return {
    stored,
    ids,
    indexCount,
    activeCount,
    alternateCount,
    confirmedEmpty: confirmedEmpty === true,
    interruptedImport: interruptedImport === true,
    current,
    alternate,
  }
}

const canRestoreOtherBank = (
  view: HistoryView,
  index: Awaited<ReturnType<typeof inspectHistoryIndex>>
) =>
  !index.interruptedImport &&
  !index.confirmedEmpty &&
  index.alternate &&
  index.activeCount === 0 &&
  (!view.committedSelectorPresent || view.selectionConfirmed)

const historySelectionUnresolved = (
  view: HistoryView,
  index: Awaited<ReturnType<typeof inspectHistoryIndex>>
) =>
  !view.committedSelectorPresent &&
  index.alternateCount > 0 &&
  (index.activeCount > 0 || !index.interruptedImport)

// An already open window can still try to save or delete after storage metadata is lost.
const requireWritableHistorySelection = async (view: WritableHistoryView) => {
  if (!view.committedSelectorPresent &&
    historySelectionUnresolved(view, await inspectHistoryIndex(view))) {
    throw new HistoryMissingError('selection-uncertain')
  }
}

type HistoryLoadOptions = {
  previousSelection?: boolean
  allowEmpty?: boolean
  forReplacement?: boolean
}

const checkEmptyHistory = async (
  view: HistoryView,
  index: Awaited<ReturnType<typeof inspectHistoryIndex>>,
  { previousSelection = false, allowEmpty = false, forReplacement = false }: HistoryLoadOptions
) => {
  if (index.confirmedEmpty || (forReplacement && index.alternateCount === 0)) {
    return
  }
  if (allowEmpty && index.current && index.alternateCount === 0) {
    logEvent('storage', 'history.started-without-restore')
    return
  }
  if (index.alternateCount > 0 && (!index.interruptedImport || view.selectionConflict)) {
    const historyReason = 'selection-uncertain'
    logEvent(
      'storage',
      'history.selection-uncertain',
      {
        historyReason,
        activeCount: index.activeCount,
        indexCount: index.indexCount,
        alternateCount: index.alternateCount,
        selectorPresent: view.selectorPresent,
        committedSelectorPresent: view.committedSelectorPresent,
        selectionConflict: view.selectionConflict,
      },
      'warn'
    )
    throw new HistoryMissingError(historyReason)
  }
  const previous = await readPreviousHistory()
  const expected = previous.present || (previousSelection && !previous.confirmedEmpty)
  // A killed Android restore can leave all of the bodies in the inactive bank.
  // Only try recovery for a known history. A cancelled first-time ZIP import
  // on a new installation must not block an otherwise empty home page.
  if (expected && index.interruptedImport && historyVaultAvailable() &&
      (await vaultCommitProof()).canResumeRestore) {
    logEvent('storage', 'history.recovery-interrupted', {
      activeCount: index.activeCount, alternateCount: index.alternateCount,
      indexCount: index.indexCount, previousSessionCount: previous.sessionCount,
    }, 'warn')
    if (forReplacement) {
      throw new BackupError('backupUnresolvedHistory')
    }
    throw new HistoryMissingError('empty-after-known-history', false)
  }
  const canStartFresh = index.indexCount === 0 && index.alternateCount === 0
  if (!expected && previous.timedOut && !allowEmpty) {
    logEvent('storage', 'history.checkpoint-read-timed-out', {
      historyReason: 'checkpoint-timeout',
      canStartFresh,
    }, 'warn')
  }
  if (index.indexCount > 0 || (expected && (!allowEmpty || index.alternateCount > 0))) {
    const knownEmpty =
      expected && index.activeCount === 0 && index.current && canStartFresh && !index.interruptedImport
    const historyReason = view.selectionConflict
      ? 'selection-uncertain'
      : previous.timedOut
        ? 'checkpoint-timeout'
        : knownEmpty
          ? 'empty-after-known-history'
          : 'unreadable'
    logEvent(
      'storage',
      'history.unexpected-empty',
      {
        historyReason,
        activeCount: index.activeCount,
        indexCount: index.indexCount,
        alternateCount: index.alternateCount,
        previousSelection,
        expected,
        previousSessionCount: previous.sessionCount,
        verifiedAt: previous.verifiedAt,
        checkpointPresent: previous.present,
        canStartFresh,
      },
      'warn'
    )
    throw new HistoryMissingError(historyReason, canStartFresh)
  }
}

export const loadSessionSummaries = async (
  options: HistoryLoadOptions = {}
): Promise<SessionSummary[]> => {
  const view = await historyTransaction('readonly')
  let index: Awaited<ReturnType<typeof inspectHistoryIndex>> | undefined
  try {
    index = await inspectHistoryIndex(view)
  } catch (error) {
    // 摘要表与主表的计数在同一只读事务里对不上：索引坏了，不阻断启动，直接走重建。
    logEvent('storage', 'history.index-repair-needed', diagnosticError(error), 'warn')
  }
  await view.tx.done
  if (!index) {
    return reconstructHistoryIndex(options)
  }
  logEvent('storage', 'history.index-checked', {
    sessionCount: index.activeCount,
    indexCount: index.indexCount,
    alternateCount: index.alternateCount,
    confirmedEmpty: index.confirmedEmpty,
    usingStagingStores: view.useStagingStores,
    selectorPresent: view.selectorPresent,
    committedSelectorPresent: view.committedSelectorPresent,
    selectionConflict: view.selectionConflict,
    interruptedImport: index.interruptedImport,
  })
  const previousLocal = readLocalCheckpoint()
  const restoreOtherBank = canRestoreOtherBank(view, index)
  const committedCount = restoreOtherBank ? index.alternateCount : index.activeCount
  if (
    previousLocal.sessionCount !== undefined &&
    previousLocal.sessionCount > committedCount
  ) {
    const dropped = previousLocal.sessionCount - committedCount
    logEvent(
      'storage',
      'history.shrank',
      {
        previousCount: previousLocal.sessionCount,
        sessionCount: committedCount,
        alternateCount: index.alternateCount,
        dropped,
      },
      dropped >= 10 ? 'error' : 'warn'
    )
  }
  if (!index.activeCount && !restoreOtherBank) {
    try {
      await checkEmptyHistory(view, index, options)
    } catch (error) {
      if (!(error instanceof HistoryMissingError) || error.reason !== 'empty-after-known-history') {
        throw error
      }
      // Re-read both primary banks in a fresh transaction before asking for a recovery copy.
      const proof = await vaultCommitProof()
      if (proof.canRestoreAutomatically) {
        throw error
      }
      const reread = await reconstructHistoryIndex(options)
      if (reread.length) {
        logEvent('storage', 'history.primary-read-recovered', { sessionCount: reread.length })
      }
      return reread
    }
    return []
  }
  if (!restoreOtherBank && index.current && (view.selectionConfirmed || index.activeCount === 0)) {
    if (index.activeCount > 0) {
      recordHistoryCheckpoint(true, index.activeCount)
    }
    return index.stored.map(toSessionSummary)
  }

  return reconstructHistoryIndex(options, index.indexCount)
}

/** Keep indexed but unreadable ids in the export plan so the archive reports them explicitly. */
export const historyExportIds = async () => {
  const view = await historyTransaction('readonly')
  try {
    const index = await inspectHistoryIndex(view)
    await view.tx.done
    if (historySelectionUnresolved(view, index) || canRestoreOtherBank(view, index)) {
      throw new BackupError('sessionListLoadFailed')
    }
    if (!index.activeCount && !index.indexCount) {
      await checkEmptyHistory(view, index, {})
    }
    return new Set([...index.ids, ...index.stored.filter(validSummary).map(({ id }) => id)])
  } catch {
    throw new BackupError('sessionListLoadFailed')
  }
}

/** Rebuild the list from conversation records and keep metadata for unreadable rows. */
const rebuildHistorySummaries = async (
  view: WritableHistoryView,
  source: WritableHistoryView['sessions'],
  expected: number,
  previous: StoredSessionSummary[]
) => {
  const known = new Map(previous.map((summary) => [summary.id, summary]))
  const rebuilt: SessionSummary[] = []
  let incomplete = 0
  await view.summaries.clear()
  for (let cursor = await source.openCursor(); cursor; cursor = await cursor.continue()) {
    const { summary, incomplete: partial } = recoverSummary(
      cursor.primaryKey,
      cursor.value,
      known.get(cursor.primaryKey)
    )
    await view.summaries.put(summary)
    rebuilt.push(toSessionSummary(summary))
    incomplete += Number(partial)
  }
  if (rebuilt.length !== expected || (await view.summaries.count()) !== expected) {
    throw new Error('Incomplete history index repair')
  }
  await view.state.put(incomplete > 0, INCOMPLETE_FILE_REFERENCES_KEY)
  if (incomplete) {
    logEvent('storage', 'history.index-recovery-records-unreadable', { count: incomplete }, 'warn')
  }
  return rebuilt
}

const reconstructHistoryIndex = async (
  options: HistoryLoadOptions,
  previousCount = 0
): Promise<SessionSummary[]> => {
  const history = await historyTransaction('readwrite')
  let rebuilt: SessionSummary[]
  try {
    const latest = await inspectHistoryIndex(history, { tolerant: true })
    const switched = canRestoreOtherBank(history, latest)
    if (!switched && latest.activeCount === 0) {
      await history.tx.done
      await checkEmptyHistory(history, latest, options)
      return []
    }
    if (!switched && historySelectionUnresolved(history, latest)) {
      throw new HistoryMissingError('selection-uncertain')
    }
    if (!switched && latest.current && !history.selectionConflict) {
      if (latest.activeCount > 0 && !history.selectionConfirmed) {
        await confirmHistorySelection(history)
      }
      await history.tx.done
      if (latest.activeCount > 0) {
        recordHistoryCheckpoint(true, latest.activeCount)
      }
      return latest.stored.map(toSessionSummary)
    }
    if (switched && latest.alternate) {
      await confirmHistorySelection(history, !history.useStagingStores)
      await history.state.delete(CONFIRMED_EMPTY_KEY)
      await history.state.delete(INCOMPLETE_STAGING_KEY)
      await history.tx.done
      recordHistoryCheckpoint(true, latest.indexCount)
      logEvent(
        'storage',
        'history.store-selection-recovered',
        { sessionCount: latest.indexCount },
        'warn'
      )
      return latest.stored.map(toSessionSummary)
    }
    const source = switched ? history.stagingSessions : history.sessions
    const count = switched ? latest.alternateCount : latest.activeCount
    rebuilt = await rebuildHistorySummaries(history, source, count, latest.stored)
    if (switched || !history.selectionConfirmed) {
      await confirmHistorySelection(
        history,
        switched ? !history.useStagingStores : history.useStagingStores
      )
    }
    if (switched) {
      await history.state.delete(CONFIRMED_EMPTY_KEY)
    }
    await history.tx.done
  } catch (error) {
    abortTransaction(history.tx)
    throw error
  }
  recordHistoryCheckpoint(true, rebuilt.length)
  bumpUsageDataVersion('reset')
  logEvent(
    'storage',
    'history.index-rebuilt',
    {
      previousCount,
      restoredCount: rebuilt.length,
    },
    'warn'
  )
  return rebuilt
}

export type HistoryRepair = {
  activeCount: number
  alternateCount: number
  indexCount: number
  /** 修复后激活库里的记录数 */
  sessionCount: number
  switched: boolean
  /** one-store：只有一个库有记录；conflict：两个都有；both-empty：都没有；consistent：本来不需要修 */
  state: 'one-store' | 'conflict' | 'both-empty' | 'consistent'
}

/** Preserve the committed bank and rebuild its list. A staged import is never a recovery source. */
export const repairHistoryStateAndIndex = async (): Promise<HistoryRepair> => {
  const view = await historyTransaction('readwrite')
  try {
    const index = await inspectHistoryIndex(view, { tolerant: true })
    const bothEmpty = index.activeCount === 0 && index.alternateCount === 0
    const switched =
      canRestoreOtherBank(view, index) ||
      (!index.activeCount &&
        index.alternateCount > 0 &&
        !view.selectionConfirmed &&
        !view.selectionConflict &&
        !index.interruptedImport &&
        !index.confirmedEmpty)
    const target = switched ? !view.useStagingStores : view.useStagingStores
    const source = switched ? view.stagingSessions : view.sessions
    const sessionCount = switched ? index.alternateCount : index.activeCount
    const consistent =
      !switched &&
      index.current &&
      index.indexCount === index.activeCount &&
      view.selectionConfirmed
    if (consistent || bothEmpty || (!sessionCount && index.confirmedEmpty)) {
      await view.tx.done
      return {
        activeCount: index.activeCount,
        alternateCount: index.alternateCount,
        indexCount: index.indexCount,
        sessionCount,
        switched: false,
        state: bothEmpty ? 'both-empty' : 'consistent',
      }
    }
    if (
      !switched &&
      (!sessionCount || historySelectionUnresolved(view, index))
    ) {
      throw new HistoryMissingError(
        historySelectionUnresolved(view, index) ? 'selection-uncertain' : 'unreadable'
      )
    }
    await confirmHistorySelection(view, target)
    await view.state.delete(CONFIRMED_EMPTY_KEY)
    const rebuilt = await rebuildHistorySummaries(view, source, sessionCount, index.stored)
    await view.tx.done
    const state: HistoryRepair['state'] =
      index.activeCount > 0 && index.alternateCount > 0 ? 'conflict' : 'one-store'
    recordHistoryCheckpoint(true, rebuilt.length)
    bumpUsageDataVersion('reset')
    logEvent(
      'storage',
      'history.repaired',
      {
        state,
        sessionCount: rebuilt.length,
        activeCount: index.activeCount,
        alternateCount: index.alternateCount,
        indexCount: index.indexCount,
        switched,
      },
      'info'
    )
    return {
      activeCount: index.activeCount,
      alternateCount: index.alternateCount,
      indexCount: index.indexCount,
      sessionCount: rebuilt.length,
      switched,
      state,
    }
  } catch (error) {
    abortTransaction(view.tx)
    throw error
  }
}

/** Repair old list metadata in small batches after history has opened. */
export const backfillSessionModes = async (
  ids: readonly string[],
  shouldContinue: () => boolean,
  publish: (modes: ReadonlyMap<string, ChatMode>) => void
) => {
  const report = reportStorageError('read legacy conversation type')
  for (let start = 0; start < ids.length && shouldContinue(); start += 16) {
    const batch = ids.slice(start, start + 16)
    const view = await historyTransaction('readonly')
    if (!view.selectionConfirmed || !shouldContinue()) {
      return
    }
    const packed: PackedSession[] = []
    const candidates: { id: string; mode: ChatMode; createdAt: number }[] = []
    for (const id of batch) {
      const entry = await view.sessions.get(id)
      if (!entry) {
        continue
      }
      if (isPacked(entry) && entry.summary.mode === undefined) {
        packed.push(entry)
      } else {
        const { createdAt, mode } = isPacked(entry) ? entry.summary : entry
        candidates.push({ id, mode: mode ?? 'chat', createdAt })
      }
    }
    await view.tx.done

    for (const entry of packed) {
      if (!shouldContinue()) {
        return
      }
      try {
        const mode = (await unpackSession(entry)).mode ?? 'chat'
        candidates.push({ id: entry.id, mode, createdAt: entry.summary.createdAt })
      } catch (error) {
        report(error)
      }
    }
    if (!shouldContinue() || !candidates.length) {
      continue
    }
    const current = await historyTransaction('readwrite')
    if (
      !shouldContinue() ||
      !current.selectionConfirmed ||
      current.useStagingStores !== view.useStagingStores
    ) {
      return
    }
    const modes = new Map<string, ChatMode>()
    for (const { id, mode, createdAt } of candidates) {
      const saved = await current.summaries.get(id)
      if (saved && saved.createdAt === createdAt) {
        if (saved.mode === undefined) {
          await current.summaries.put({ ...saved, mode })
        }
        modes.set(id, saved.mode ?? mode)
      }
    }
    await current.tx.done
    if (modes.size && shouldContinue()) {
      publish(modes)
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  }
}

// Search only needs the message tree. Share the active-store lookup across a
// small batch, release the transaction before unpacking, and never hydrate
// the editable session cache. Android serializes these reads with chat saves.
export const readSearchBatch = async (ids: string[], signal: AbortSignal) => {
  const { sessions, tx } = await historyTransaction('readonly')
  const records = new Map<string, () => Promise<Session>>()
  const until = performance.now() + 16
  for (const id of ids) {
    if (signal.aborted) {
      break
    }
    const record = await sessions.get(id)
    if (record) {
      records.set(id, () => unpackSession(record))
    }
    if (performance.now() >= until || (record && isPacked(record))) {
      break
    }
  }
  await tx.done
  return records
}

export const loadSession = async (id: string): Promise<Session | undefined> => {
  const { sessions, summaries, state, tx } = await historyTransaction('readonly')
  let [record, summary, progress] = await Promise.all([
    sessions.get(id), summaries.get(id), state.get(compressionKey(id)),
  ])
  if (record === undefined) {
    record = (await sessions.openCursor(id))?.value
    if (record !== undefined) {
      logEvent('storage', 'history.session-read-recovered', { lookup: 'cursor' }, 'warn')
    }
  }
  await tx.done
  if (record === undefined) {
    return undefined
  }
  const compression = compressionRecord(progress)
  const session = settleStoredHistory(withCompressionRecord(await unpackSession(record), compression))
  editVersions.set(session, {
    exists: true,
    revision: summary?.revision,
    compressionIdentity: summary && compressionIdentity(summary),
    compressionRevision: compression?.revision,
  })
  return session
}

export type VaultReceipt = { id: string; revisions: Map<string, string>; knownSessions?: number }
const VAULT_COMMIT_KEY = 'lastCommittedRecoveryBatch'
const inspectVaultCommit = async (view: HistoryView) => {
  const [marker, active, alternate, index, empty, interrupted, files, project] = await Promise.all([
    view.state.get(VAULT_COMMIT_KEY), view.sessions.count(), view.stagingSessions.count(),
    view.summaries.count(), view.state.get(CONFIRMED_EMPTY_KEY),
    view.state.get(INCOMPLETE_STAGING_KEY), view.files.count(), view.state.get(WORKSPACE_IMPORT_KEY),
  ])
  const allEmpty = active === 0 && alternate === 0 && index === 0
  const emptyAfterLoss = allEmpty && empty !== true
  // Only the native recovery reader can reconcile this state. Never treat it
  // as permission to switch banks, export staging, or start an empty history.
  const canResumeRestore = historyVaultAvailable() && interrupted === true && view.selectionConfirmed &&
    active === 0 && index === 0 && files === 0 && empty !== true && project === undefined
  return {
    id: marker && typeof marker === 'object' && 'vaultCommit' in marker ? marker.vaultCommit : undefined,
    confirmedEmpty: allEmpty && empty === true,
    emptyAfterLoss,
    canResumeRestore,
    canRestoreAutomatically: canResumeRestore || (emptyAfterLoss && !view.selectionConflict && interrupted !== true),
    canRestoreMissing: active > 0 && index === active && alternate === 0 && empty !== true &&
      view.selectionConfirmed && interrupted !== true,
  }
}

export const vaultCommitProof = async () => {
  const view = await historyTransaction('readonly')
  const proof = await inspectVaultCommit(view)
  await view.tx.done
  return proof
}

export type InterruptedRecovery = { sessions: Set<string>; files: Map<string, DiskOriginal> }

/** Called under the history replacement lock. Keep unverified work intact. */
export const interruptedRecovery = async (): Promise<InterruptedRecovery | undefined> => {
  const view = await historyTransaction('readonly')
  if (!(await inspectVaultCommit(view)).canResumeRestore) {
    await view.tx.done
    return
  }
  const [keys, count, originals, fileCount] = await Promise.all([
    view.stagingSessions.getAllKeys(), view.stagingSessions.count(),
    view.stagingFiles.getAll(), view.stagingFiles.count(), view.tx.done,
  ])
  const files = new Map<string, DiskOriginal>()
  for (const original of originals) {
    if (!('disk' in original) || !original.disk?.key) {
      throw new BackupError('backupUnresolvedHistory')
    }
    files.set(original.id, original.disk)
  }
  if (keys.length !== count || files.size !== fileCount) {
    throw new BackupError('backupIncomplete')
  }
  return { sessions: new Set(keys), files }
}
const vaultRevision = (summary: StoredSessionSummary) =>
  summary.vaultRevision ?? summary.revision ?? 'legacy-' + summary.createdAt + '-' + summary.updatedAt

// 附件可在正文不变时重新选取，另一个窗口也可能在同步途中更新原件。
const syncRevision = async (
  files: HistoryView['files'], row: StoredSessionSummary, headers?: Map<string, FileHeader>
) => {
  const originals = headers
    ? row.fileIds.map(id => originalRevision(headers.get(id)))
    : await Promise.all(row.fileIds.map(async (id) => originalRevision(await files.get(id))))
  return JSON.stringify([row.revision, vaultRevision(row), row.updatedAt, row.pinned, originals])
}

/** 仅读取已提交的一套会话。避免把损坏的索引当成首次同步的空历史。 */
export const syncHistoryIndex = async () => {
  const view = await historyTransaction('readonly')
  const index = await inspectHistoryIndex(view)
  if (!index.current || view.selectionConflict || historySelectionUnresolved(view, index)) {
    throw new BackupError('sessionListLoadFailed')
  }
  const metadata = await fileHeaders(view.files)
  const headers = metadata && new Map(metadata.map(file => [file.id, file]))
  const rows = await Promise.all(index.stored.map(async (row) => ({
    id: row.id,
    title: row.title,
    updatedAt: row.updatedAt,
    revision: await syncRevision(view.files, row, headers),
  })))
  await view.tx.done
  if (!rows.length) {
    await checkEmptyHistory(view, index, {})
  }
  return rows
}

export const syncConversationRevision = async (id: string) => {
  const { tx, summaries, sessions, files, state, selectionConflict } = await historyTransaction('readonly')
  const [summary, key, pending] = await Promise.all([
    summaries.get(id), sessions.getKey(id), state.get(pendingSendKey(id)),
  ])
  if (selectionConflict || !!summary !== (key !== undefined)) {
    throw new BackupError('sessionListLoadFailed')
  }
  if (pendingRecord(pending)) {
    throw new BackupError('backupConversationBusy')
  }
  const revision = summary ? await syncRevision(files, summary) : null
  await tx.done
  return revision
}

export const vaultSessionIndex = async (staging = false) => {
  const view = await historyTransaction('readonly')
  if (staging) {
    const [keys, count] = await Promise.all([view.stagingSessions.getAllKeys(), view.stagingSessions.count(), view.tx.done])
    if (keys.length !== count) {
      throw new BackupError('backupIncomplete')
    }
    return keys.map((id) => ({ id, revision: '' }))
  }
  const [rows, count] = await Promise.all([view.summaries.getAll(), view.sessions.count(), view.tx.done])
  if (rows.length !== count) {
    throw new BackupError('sessionListLoadFailed')
  }
  return rows.map((summary) => ({ id: summary.id, revision: vaultRevision(summary) }))
}

const readVaultRecord = async (id: string, staging: boolean) => {
  const view = await historyTransaction('readonly')
  const [record, summary, progress] = await Promise.all([
    (staging ? view.stagingSessions : view.sessions).get(id),
    staging ? undefined : view.summaries.get(id),
    staging ? undefined : view.state.get(compressionKey(id)),
    view.tx.done,
  ])
  if (!record) {
    return undefined
  }
  return { record, compression: compressionRecord(progress), revision: summary ? vaultRevision(summary) : createId() }
}

export const vaultSession = async (id: string, staging: boolean) => {
  const saved = await readVaultRecord(id, staging)
  return saved && {
    session: withCompressionRecord(await unpackSession(saved.record), saved.compression),
    revision: saved.revision,
  }
}

export const vaultSnapshot = async (
  id: string,
  staging: boolean,
  savedRevision?: string,
  includeSession = false
) => {
  const saved = await readVaultRecord(id, staging)
  if (!saved) {
    return undefined
  }
  const { record, revision, compression } = saved
  // Only reuse JSON encoded and committed by this running client at the exact revision.
  // Existing or restored records still go through the usual parse and validation path.
  if (!compression && isPacked(record) && revision === savedRevision && record.summary.revision === savedRevision) {
    return {
      body: record.payload, fileIds: record.summary.fileIds, revision,
      // A manual check only needs to decode the chat if a referenced file is missing.
      describe: includeSession ? () => unpackSession(record) : undefined,
    }
  }
  const session = withCompressionRecord(await unpackSession(record), compression)
  return {
    body: jsonBlob(session), fileIds: sessionOriginalIds(session), revision,
    describe: includeSession ? () => session : undefined,
  }
}

export const vaultOriginal = async (id: string, staging: boolean) => {
  const view = await historyTransaction('readonly')
  const [file] = await Promise.all([(staging ? view.stagingFiles : view.files).get(id), view.tx.done])
  if (!file || 'disk' in file || file.revision) {
    return readableFile(file)
  }
  // Legacy Blob records have no version. Stamp the current bytes in the same transaction that reads them.
  const write = await historyTransaction('readwrite')
  const store = staging ? write.stagingFiles : write.files
  let current = await store.get(id)
  if (current && 'blob' in current && !current.revision) {
    current = { ...current, revision: createId() }
    await store.put(current)
  }
  await write.tx.done
  return readableFile(current)
}

/** Read a group of originals together and stamp legacy records before copying them. */
export const vaultOriginals = async (ids: readonly string[], staging: boolean) => {
  const result = new Map<string, Awaited<ReturnType<typeof vaultOriginal>>>()
  if (!ids.length) {
    return result
  }
  const view = await historyTransaction('readonly')
  const store = staging ? view.stagingFiles : view.files
  const [files] = await Promise.all([Promise.all(ids.map((id) => store.get(id))), view.tx.done])
  // 旧版 Blob 记录没有 revision，需要在同一个写事务里补盖版本。
  const legacy = ids.filter((_, index) => {
    const file = files[index]
    return file && !('disk' in file) && !file.revision
  })
  if (legacy.length) {
    const write = await historyTransaction('readwrite')
    const writeStore = staging ? write.stagingFiles : write.files
    const [stamped] = await Promise.all([
      Promise.all(legacy.map(async (id) => {
        let current = await writeStore.get(id)
        if (current && 'blob' in current && !current.revision) {
          current = { ...current, revision: createId() }
          await writeStore.put(current)
        }
        return [id, current] as const
      })),
      write.tx.done,
    ])
    for (const [id, file] of stamped) {
      result.set(id, readableFile(file))
    }
  }
  ids.forEach((id, index) => {
    if (!result.has(id)) {
      result.set(id, readableFile(files[index]))
    }
  })
  return result
}

/** 读取全部会话详情；用于本地用量统计等一次性遍历 */
export const loadAllSessions = async (): Promise<Session[]> => {
  const { sessions, state, tx } = await historyTransaction('readonly')
  const range = compressionKeys()
  const [records, keys, values] = await Promise.all([
    sessions.getAll(), state.getAllKeys(range), state.getAll(range), tx.done,
  ])
  const progress = new Map(keys.map((key, index) => [key, compressionRecord(values[index])]))
  const all: Session[] = []
  for (const record of records) {
    all.push(withCompressionRecord(await unpackSession(record), progress.get(compressionKey(record.id))))
  }
  return all
}

type UsageIndexRow = {
  // Older Android projections did not include the standalone image search counter.
  schema: 2
  id: string
  usageOriginId?: string
  revision: string
  vaultRevision?: string
  entries: UsageEntry[]
}

type UsageRow = Pick<UsageIndexRow, 'id' | 'usageOriginId' | 'entries'> & { title: string; createdAt: number }
type UsagePage = (ids: string[]) => Promise<{ count: number; records: Session[] }>
const usageRows = new Map<string, UsageIndexRow>()
let usageDataVersion = 0
let usageResetVersion = 0
const usageObservers = new Set<() => void>()
export const getUsageDataVersion = () => usageDataVersion
export const getUsageResetVersion = () => usageResetVersion
export const watchUsageData = (update: () => void) => {
  usageObservers.add(update)
  return () => {usageObservers.delete(update)}
}

type UsageChange = 'update' | 'reset'
const invalidateUsage = (change: UsageChange) => {
  usageDataVersion += 1
  if (change === 'reset') {usageResetVersion = usageDataVersion}
  for (const update of usageObservers) {update()}
}

// The presence checkpoint may stay unchanged for edits to an existing chat.
// Announce committed changes without sending a title, identifier or usage data.
const usageSignal = 'freeseek:usage-changed'
let usageChannel: BroadcastChannel | undefined
const multipleWindows = typeof window !== 'undefined' && !Capacitor.isNativePlatform()
if (multipleWindows) {
  if (typeof BroadcastChannel === 'function') {
    try {
      usageChannel = new BroadcastChannel(usageSignal)
      usageChannel.onmessage = ({data}) => {
        if (data === 'update' || data === 'reset') {invalidateUsage(data)}
      }
    } catch {
      // Embedded browsers can disallow opening a channel.
    }
  }
  window.addEventListener('storage', (event) => {
    if (event.key === usageSignal) {
      invalidateUsage(event.newValue?.startsWith('update:') ? 'update' : 'reset')
    } else if (
      event.key === null ||
      event.key === 'freeseek:history-verified' ||
      event.key === 'freeseek:history-had-conversations'
    ) {
      invalidateUsage('reset')
    }
  })
}
const bumpUsageDataVersion = (change: UsageChange = 'update') => {
  invalidateUsage(change)
  if (!multipleWindows) {return}
  try {
    if (usageChannel) {
      usageChannel.postMessage(change)
    } else {
      localStorage.setItem(usageSignal, change + ':' + createId())
    }
  } catch {
    // Notification is best-effort and must never turn a committed save into a failure.
  }
}

const usageMatches = (
  row: UsageIndexRow | undefined,
  summary?: StoredSessionSummary
): row is UsageIndexRow =>
  !!summary?.revision &&
  row?.schema === 2 &&
  row.revision === summary.revision &&
  row.vaultRevision === summary.vaultRevision

// Save a disposable per-session usage projection in historyState across all
// platforms so cold Usage opens avoid scanning full message bodies, while never
// touching the chat-list records or the critical path of a chat save.
const pendingUsage = new Map<string, UsageIndexRow>()
const forgetUsage = (id: string) => {
  pendingUsage.delete(id)
  usageRows.delete(id)
}
let writingUsage = false
const flushUsage = async () => {
  if (writingUsage) {
    return
  }
  writingUsage = true
  try {
    while (pendingUsage.size) {
      // Yield between short batches so interactive saves can get the database.
      await new Promise((resolve) => setTimeout(resolve, 20))
      const disk = useStorageHeadroom.getState().sample
      if (disk && disk.storageFreeBytes < disk.reserveBytes) {
        pendingUsage.clear()
        return
      }
      const batch: UsageIndexRow[] = []
      for (const [id, row] of pendingUsage) {
        pendingUsage.delete(id)
        batch.push(row)
        if (batch.length === 12) {
          break
        }
      }
      const view = await historyTransaction('readwrite')
      try {
        for (const row of batch) {
          // A delete, replacement or background sync may have won the race.
          if (usageMatches(row, await view.summaries.get(row.id))) {
            await view.state.put({ usageIndex: row }, usageKey(row.id))
          }
        }
        await view.tx.done
      } catch (error) {
        abortTransaction(view.tx)
        throw error
      }
    }
  } catch (error) {
    pendingUsage.clear()
    logEvent('usage', 'index.write-failed', diagnosticError(error), 'warn')
  } finally {
    writingUsage = false
  }
}

// On every visit check the small committed list against the actual active
// keys. A compression or memory charge can change vaultRevision alone.
export const readUsageRows = (signal?: AbortSignal) => readUsageSnapshot(signal, true)

const readUsageSnapshot = async (
  signal: AbortSignal | undefined,
  accelerated: boolean
): Promise<UsageRow[]> => {
  signal?.throwIfAborted()
  const started = performance.now()
  const view = await historyTransaction('readonly')
  const { state, summaries, sessions, tx } = view
  const stop = () => abortTransaction(tx)
  signal?.addEventListener('abort', stop, { once: true })
  const native = sessions as typeof sessions & { usagePage?: UsagePage }
  const result = new Map<string, UsageRow>()
  const packed: { value: PackedSession; compression?: CompressionRecord['compression'] }[] = []
  const fresh: UsageIndexRow[] = []
  let readingIndex = false
  let fullReads = 0
  try {
    const [list, ids] = await Promise.all([summaries.getAll(), sessions.getAllKeys()])
    signal?.throwIfAborted()
    const index = new Map(list.map((summary) => [summary.id, summary]))
    const active = new Set(ids)
    for (const id of usageRows.keys()) {
      if (!active.has(id)) {
        usageRows.delete(id)
      }
    }
    const reuse = (row: UsageIndexRow | undefined, summary: StoredSessionSummary | undefined) => {
      if (summary && usageMatches(row, summary)) {
        result.set(summary.id, {
          id: summary.id, title: summary.title, createdAt: summary.createdAt,
          entries: row.entries, usageOriginId: row.usageOriginId,
        })
        return true
      }
      return false
    }
    for (const id of ids) {
      reuse(usageRows.get(id), index.get(id))
    }
    if (accelerated && !usageRows.size && result.size < ids.length) {
      readingIndex = true
      for (const stored of await state.getAll(usageKeys())) {
        if (!stored || typeof stored !== 'object' || !('usageIndex' in stored)) {
          continue
        }
        const row = stored.usageIndex
        if (
          row &&
          active.has(row.id) &&
          Array.isArray(row.entries) &&
          row.entries.every((e) => e?.usage && typeof e.usageId === 'string' && Number.isFinite(e.createdAt)) &&
          reuse(row, index.get(row.id))
        ) {
          usageRows.set(row.id, row)
        }
      }
      readingIndex = false
    }
    const missing = ids.filter((id) => !result.has(id))
    const collect = (session: Session) => {
      const { id, title } = session
      const entries = sessionUsageEntries(session)
      const summary = index.get(id)
      const usageOriginId = session.usageOriginId
      result.set(id, { id, title: summary?.title ?? title, createdAt: summary?.createdAt ?? session.createdAt, entries, usageOriginId })
      if (summary?.revision) {
        const row: UsageIndexRow = {
          schema: 2,
          id,
          revision: summary.revision,
          vaultRevision: summary.vaultRevision,
          entries, usageOriginId,
        }
        fresh.push(row)
      }
    }
    if (missing.length) {
      const progressKeys = new Set(await state.getAllKeys(compressionKeys()))
      const read = async (value: StoredSession) => {
        const key = compressionKey(value.id)
        const compression = progressKeys.has(key)
          ? compressionRecord(await state.get(key))
          : undefined
        if (isPacked(value)) {
          packed.push({ value, compression })
        } else {
          collect(withCompressionRecord(value, compression))
        }
      }
      if (accelerated && native.usagePage) {
        for (let start = 0; start < missing.length; ) {
          signal?.throwIfAborted()
          const keys = missing.slice(start, start + 32)
          readingIndex = true
          const { count, records } = await native.usagePage(keys)
          readingIndex = false
          const projected = new Map(records.map((record) => [record.id, record]))
          for (const id of keys.slice(0, count)) {
            if (!projected.has(id)) {
              fullReads++
            }
            const value = projected.get(id) ?? (await sessions.get(id))
            if (!value) {
              throw new Error('Missing usage source')
            }
            await read(value)
          }
          start += count
        }
      } else if (missing.length === ids.length) {
        for (let cursor = await sessions.openCursor(); cursor; cursor = await cursor.continue()) {
          signal?.throwIfAborted()
          await read(cursor.value)
        }
      } else {
        for (let start = 0; start < missing.length; start += 16) {
          signal?.throwIfAborted()
          const batchIds = missing.slice(start, start + 16)
          const values = await Promise.all(batchIds.map((id) => sessions.get(id)))
          for (const value of values) {
            signal?.throwIfAborted()
            if (!value) {
              throw new Error('Missing usage source')
            }
            await read(value)
          }
        }
      }
    }
    await tx.done
    for (const { value, compression } of packed) {
      signal?.throwIfAborted()
      collect(withCompressionRecord(await unpackSession(value), compression))
    }
    signal?.throwIfAborted()
    const rows = ids.map((id) => {
      const row = result.get(id)
      if (!row) {
        throw new Error('Incomplete usage list')
      }
      return row
    })
    for (const row of fresh) {
      usageRows.set(row.id, row)
      if (row.entries.length <= 256 && JSON.stringify(row).length <= 65536) {
        pendingUsage.set(row.id, row)
      }
    }
    if (pendingUsage.size) {
      void flushUsage()
    }
    logEvent('usage', 'index.read', {
      sessionCount: ids.length,
      reusedCount: result.size - missing.length,
      fullReads: native.usagePage && accelerated ? fullReads : missing.length,
      elapsedMs: Math.round(performance.now() - started),
    })
    return rows
  } catch (error) {
    stop()
    if (readingIndex && !signal?.aborted) {
      // A damaged optional cache or an older native reader must not hide usage.
      logEvent('usage', 'index.read-failed', diagnosticError(error), 'warn')
      return readUsageSnapshot(signal, false)
    }
    throw error
  } finally {
    signal?.removeEventListener('abort', stop)
  }
}

type CopyOriginals = { missing: number; disk: DiskOriginal[] }
export const saveSession = async (
  session: Session,
  files: StoredFile[] = [],
  edit?: EditVersion,
  { originals, queueProtection = false, commitCompression = false, originalVersions, pendingMove }: {
    originals?: CopyOriginals
    queueProtection?: boolean
    commitCompression?: boolean
    originalVersions?: ReadonlyMap<string, string | null>
    pendingMove?: PendingSendMove
  } = {}
): Promise<CompressionCharge[] | undefined> => writeWithOriginals(files, async (originalsToWrite, bytes) => {
  const started = performance.now()
  const summary = { ...storedSummary(session), revision: createId() }
  const snapshot = !commitCompression && edit?.compressionRevision
    ? { ...session, compressionCheckpoint: undefined, retainedCompressionCheckpoint: undefined }
    : session
  let record = commitCompression ? undefined : sessionRecord(snapshot, summary)
  let committedCharges: CompressionCharge[] | undefined
  const preparedAt = performance.now()
  const history = await historyTransaction('readwrite', true)
  const transactionReadyAt = performance.now()
  let newSessionCount: number | undefined
  await Promise.all([
    (async () => {
      try {
        await requireWritableHistorySelection(history)
        const [existing, saved] = await Promise.all([
          history.sessions.getKey(session.id),
          history.summaries.get(session.id),
        ])
        if (edit && (
          edit.exists !== (existing !== undefined) ||
          (edit.exists && saved?.revision !== edit.revision)
        )) {
          throw new ChangedSessionError()
        }
        if (pendingMove) {
          const queued = pendingRecord(await history.state.get(pendingSendKey(session.id)))
          if (queued?.revision !== pendingMove.before.revision || queued.items[0]?.id !== pendingMove.id) {
            throw new ChangedSessionError()
          }
          await writePendingRecord(history.state, session.id, pendingMove.after)
          await history.state.delete(pendingOriginalKeys(session.id, pendingMove.id))
        }
        summary.compressionIdentity = saved ? compressionIdentity(saved) : summary.revision
        if (originalVersions?.size) {
          const sameOriginals = await Promise.all([...originalVersions].map(async ([id, version]) =>
            originalRevision(await history.files.get(id)) === version
          ))
          if (sameOriginals.some((same) => !same) || files.some(({ id }) => originalVersions.has(id))) {
            throw new ChangedSessionError()
          }
        }
        if (commitCompression) {
          const progress = compressionRecord(await history.state.get(compressionKey(session.id)))
          // Two windows may both have started with the same conversation revision.
          if (progress?.revision !== edit?.compressionRevision) {
            throw new ChangedSessionError()
          }
          committedCharges = mergeCompressionCharges(session.compressionUsage, progress?.charges)
          await history.state.delete(compressionKey(session.id))
        }
        for (const file of originalsToWrite) {
          await history.files.put({ ...file, blob: bytes?.get(file.id) ?? file.blob, revision: createId() })
        }
        if (originals) {
          for (const id of summary.fileIds) {
            const record = await history.files.get(id)
            if (!record) {
              originals.missing++
            } else if ('disk' in record) {
              originals.disk.push(record.disk)
            }
          }
        }
        record ??= sessionRecord({ ...session, compressionUsage: committedCharges }, summary)
        await history.sessions.put(record)
        await history.summaries.put(summary)
        await history.state.delete(CONFIRMED_EMPTY_KEY)
        if (!history.selectionConfirmed) {
          await confirmHistorySelection(history)
        }
        if (existing === undefined) {
          newSessionCount = await history.sessions.count()
        }
      } catch (error) {
        abortTransaction(history.tx)
        throw error
      }
    })(),
    history.tx.done,
  ])
  const committedAt = performance.now()
  const committed = edit ?? { exists: true }
  committed.exists = true
  committed.revision = summary.revision
  committed.compressionIdentity = summary.compressionIdentity
  if (commitCompression) {
    delete committed.compressionRevision
  }
  editVersions.set(session, committed)
  bumpUsageDataVersion()
  recordHistoryCheckpoint(true, newSessionCount)
  committedForSync()
  if (newSessionCount !== undefined) {
    logEvent('storage', 'history.session-created', {
      sessionCount: newSessionCount,
      fileCount: files.length,
    })
  }
  if (historyVaultAvailable()) {
    if (queueProtection) {
      const elapsedMs = Math.round(committedAt - started)
      const packed = record && isPacked(record) ? record : undefined
      if (packed || elapsedMs >= 500) {
        logEvent('storage', 'history.chat-committed', {
          elapsedMs,
          snapshotMs: Math.round(preparedAt - started),
          transactionWaitMs: Math.round(transactionReadyAt - preparedAt),
          commitMs: Math.round(committedAt - transactionReadyAt),
          messageCount: session.messages.length,
          bytes: packed?.payload.size,
        })
      }
      void import('./historyVault.js')
        .then((vault) => vault.queueChangedSession(session.id, summary.revision))
        .catch(reportStorageError('schedule history protection'))
    } else {
      await (await import('./historyVault.js')).protectChangedSession(session.id)
    }
  }
  return committedCharges
})

/** Serialize this window’s snapshots and compare the revision again inside each write transaction. */
const serializeSessionEdit = <T>(edit: EditVersion, write: () => Promise<T>) => {
  const pending = edit.tail
  const promise = (pending ? pending.then(write, write) : write()).finally(() => {
    if (edit.tail === promise) {
      delete edit.tail
    }
  })
  edit.tail = promise
  return promise
}
export const saveEditedSession = (
  session: Session,
  files?: StoredFile[],
  commitCompression = false,
  originalVersions?: ReadonlyMap<string, string | null>,
  pendingMove?: PendingSendMove,
) => {
  const edit: EditVersion = editVersions.get(session) ?? { exists: false }
  editVersions.set(session, edit)
  const current = edit.writing
  if (current?.session === session && current.files === files && current.originalVersions === originalVersions &&
    current.pendingMove === pendingMove && (!commitCompression || current.commitCompression)) {
    return current.promise
  }
  const promise = serializeSessionEdit(
    edit,
    () => saveSession(session, files, edit, { queueProtection: true, commitCompression, originalVersions, pendingMove })
  ).finally(() => {
    if (edit.writing?.promise === promise) {
      delete edit.writing
    }
  })
  edit.writing = { session, files, commitCompression, originalVersions, pendingMove, promise }
  return promise
}

export const recordCompressionProgress = (
  session: Session,
  charge?: CompressionCharge,
  checkpoint?: CompressionCheckpoint,
  slot: 'compressionCheckpoint' | 'retainedCompressionCheckpoint' = 'compressionCheckpoint',
) => {
  const edit = editVersions.get(session)
  if (!edit) {
    throw new ChangedSessionError()
  }
  return serializeSessionEdit(edit, async () => {
    const history = await historyTransaction('readwrite', true)
    const key = compressionKey(session.id)
    let revision: string | undefined
    let conflict = false
    try {
      const [saved, exists, value] = await Promise.all([
        history.summaries.get(session.id), history.sessions.getKey(session.id), history.state.get(key),
      ])
      if (!edit.exists || exists === undefined || !saved ||
        compressionIdentity(saved) !== edit.compressionIdentity) {
        throw new ChangedSessionError()
      }
      const previous = compressionRecord(value)
      conflict = saved.revision !== edit.revision || previous?.revision !== edit.compressionRevision
      const charges = !charge || (charge.requestId && session.compressionUsage?.some(
        (entry) => entry.requestId === charge.requestId
      )) ? previous?.charges : mergeCompressionCharges(previous?.charges, [charge])
      const progress = !conflict && checkpoint
      if (progress || charges !== previous?.charges) {
        revision = progress ? createId() : previous?.revision
        await history.state.put({
          compression: {
            revision,
            checkpoint: progress && slot === 'compressionCheckpoint'
              ? progress : previous?.revision ? previous.checkpoint : session.compressionCheckpoint,
            retainedCheckpoint: progress && slot === 'retainedCompressionCheckpoint'
              ? progress : previous?.revision ? previous.retainedCheckpoint : session.retainedCompressionCheckpoint,
            charges,
          },
        }, key)
        await history.summaries.put({ ...saved, vaultRevision: createId() })
      }
      await history.tx.done
    } catch (error) {
      abortTransaction(history.tx)
      throw error
    }
    bumpUsageDataVersion()
    if (conflict) {
      throw new ChangedSessionError()
    }
    if (checkpoint) {
      edit.compressionRevision = revision
    }
  })
}

export const protectCompressionProgress = async (id: string) => {
  if (!historyVaultAvailable()) {
    return
  }
  const { summaries, state, tx } = await historyTransaction('readonly')
  const [saved, progress] = await Promise.all([summaries.get(id), state.get(compressionKey(id)), tx.done])
  if (saved && compressionRecord(progress)) {
    const vault = await import('./historyVault.js')
    vault.queueChangedSession(id, vaultRevision(saved))
  }
}

/** 未打开的会话也可重命名，只读取该会话，原子更新详情和列表。 */
export const renameSession = async (id: string, title: string): Promise<void> => {
  const { sessions, summaries, tx } = await historyTransaction('readwrite')
  await Promise.all([
    (async () => {
      try {
        const value = await sessions.get(id)
        if (value) {
          const saved = await summaries.get(id)
          const mode =
            isPacked(value) && value.summary.mode === undefined
              ? saved?.mode
              : undefined
          const updated = isPacked(value)
            ? { ...value, summary: { ...value.summary, title, ...(mode && { mode }) } }
            : { ...value, title }
          await sessions.put(updated)
          await summaries.put({
            ...recordSummary(updated),
            revision: createId(),
            compressionIdentity: saved && compressionIdentity(saved),
          })
        }
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])
  bumpUsageDataVersion()
  committedForSync()
  if (historyVaultAvailable()) {
    await (await import('./historyVault.js')).protectChangedSession(id)
  }
}

export const loadSessionGoalRuns = async (sessionId: string): Promise<string[]> => {
  const { summaries, tx } = await historyTransaction('readonly')
  const [summary] = await Promise.all([summaries.get(sessionId), tx.done])
  return summary?.goalRunIds?.filter((id) => /^[\w-]{1,80}$/.test(id)) ?? []
}

/** 删除会话，仅清理已无会话引用的本地原件；远端文件不删。 */
export const deleteSession = async (sessionId: string): Promise<void> => {
  if (historyVaultAvailable()) {
    const vault = await import('./historyVault.js')
    return vault.protectDeletion(sessionId, (receipt) => deleteSessionRecord(sessionId, receipt))
  }
  return deleteSessionRecord(sessionId)
}
const deleteSessionRecord = async (sessionId: string, receipt?: VaultReceipt): Promise<void> => {
  const history = await historyTransaction('readwrite', true)
  const { sessions, files, summaries, state, tx } = history
  const removed: string[] = []
  let sessionCount: number | undefined
  let remainingKnown: number | undefined
  await Promise.all([
    (async () => {
      try {
        await requireWritableHistorySelection(history)
        const summary = await summaries.get(sessionId)
        const incomplete = await state.get(INCOMPLETE_FILE_REFERENCES_KEY)
        await sessions.delete(sessionId)
        await summaries.delete(sessionId)
        await state.delete(usageKey(sessionId))
        await state.delete(compressionKey(sessionId))
        await deletePendingSends(state, sessionId)
        if (receipt) {
          await state.put({ vaultCommit: receipt.id }, VAULT_COMMIT_KEY)
        }
        for (const id of incomplete ? [] : summary?.fileIds ?? []) {
          if ((await summaries.index('fileIds').count(id)) === 0) {
            const file = await files.get(id)
            if (file && 'disk' in file) {
              removed.push(file.disk.key)
            }
            await files.delete(id)
          }
        }
        if (summary) {
          sessionCount = await sessions.count()
          // A delete applies to this chat, including when some other rows have gone missing.
          remainingKnown = Math.max(sessionCount, (readLocalCheckpoint().sessionCount ?? 0) - 1,
            (receipt?.knownSessions ?? 0) - 1)
          if (remainingKnown === 0) {
            await state.put(true, CONFIRMED_EMPTY_KEY)
          }
        }
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])
  forgetUsage(sessionId)
  bumpUsageDataVersion('reset')
  if (sessionCount !== undefined) {
    recordHistoryCheckpoint(Boolean(remainingKnown), remainingKnown, 'delete')
    logEvent('storage', 'history.delete-committed', { sessionCount })
  }
  if (removed.length) {
    await removeDiskOriginals(removed).catch(reportStorageError('remove imported originals'))
  }
}

const putFiles = async (staging: boolean, originals: ArchivedFile[]) => writeWithOriginals(originals, async (files, bytes) => {
  const history = await historyTransaction('readwrite')
  const store = staging ? history.stagingFiles : history.files
  try {
    // Capture synchronous quota/clone errors as well as asynchronous aborts of earlier requests.
    await Promise.all(files.map(async (file) =>
      store.put('disk' in file ? file : { ...file, blob: bytes?.get(file.id) ?? file.blob, revision: createId() })
    ))
    if (staging && files.length) {
      await history.state.put(true, INCOMPLETE_STAGING_KEY)
    } else if (historyVaultAvailable()) {
      for (const file of files) {
        const rows = await history.summaries.index('fileIds').getAll(file.id)
        for (const row of rows) {
          await history.summaries.put({ ...row, vaultRevision: createId() })
        }
      }
    }
    await history.tx.done
  } catch (error) {
    abortTransaction(history.tx)
    throw error
  }
})

export const saveFiles = async (files: StoredFile[]): Promise<void> => {
  await putFiles(false, files)
  if (files.length) { committedForSync() }
  if (historyVaultAvailable() && files.length) {
    const view = await historyTransaction('readonly')
    const rows = await Promise.all(files.map(({ id }) => view.summaries.index('fileIds').getAllKeys(id)))
    await view.tx.done
    const vault = await import('./historyVault.js')
    for (const sessionId of new Set(rows.flat())) {
      await vault.protectChangedSession(sessionId)
    }
  }
}

/** Compare persistent attachment identities without reading their contents. */
export const loadCompressionOriginalVersions = async (ids: string[]) => {
  if (!ids.length) {
    return new Map<string, string | null>()
  }
  const { files, tx } = await historyTransaction('readonly')
  const records = await Promise.all(ids.map((id) => files.get(id)))
  await tx.done
  return new Map(ids.map((id, index) => [id, originalRevision(records[index])]))
}

const loadFileRecord = async (id: string): Promise<ArchivedFile | undefined> => {
  const { files, tx } = await historyTransaction('readonly')
  const [record] = await Promise.all([files.get(id), tx.done])
  return record
}

export const loadDiskOriginalRef = async (id: string): Promise<DiskOriginal | undefined> => {
  const record = await loadFileRecord(id)
  return record && 'disk' in record ? record.disk : undefined
}

export const saveSessionCopy = async (session: Session, files?: StoredFile[]): Promise<number> => {
  const originals: CopyOriginals = { missing: 0, disk: [] }
  await saveSession(session, files, { exists: false }, { originals })
  for (const disk of originals.disk) {
    try {
      await checkDiskOriginal(disk)
    } catch {
      originals.missing++
    }
  }
  return originals.missing
}

export const loadFile = async (id: string): Promise<Blob | undefined> => {
  const record = await loadFileRecord(id)
  return record && ('disk' in record ? readDiskOriginal(record.disk) : readableOriginal(record.blob))
}

const diskKeys = async (files: {
  getAll(): Promise<ArchivedFile[]>
  count(): Promise<number>
}): Promise<string[] | undefined> => {
  if (!historyFilesAvailable()) {
    return undefined
  }
  const [records, count] = await Promise.all([fileHeaders(files) ?? files.getAll(), files.count()])
  if (records.length !== count) {
    throw new Error('Incomplete list of saved attachments')
  }
  return records.flatMap((file) => ('disk' in file && file.disk ? [file.disk.key] : []))
}

/** 清空导入暂存：开始导入前清除上次中断（如关闭页面）遗留的数据，导入失败后清除本次写入。 */
export const clearStaging = async ({
  onlyInterrupted = false,
  discardLegacyStaging = false,
}: { onlyInterrupted?: boolean; discardLegacyStaging?: boolean } = {}): Promise<void> => {
  const view = await historyTransaction('readwrite')
  const { files, stagingSessions, stagingFiles, state, tx } = view
  if (view.selectionConflict) {
    await tx.done
    return
  }
  if (onlyInterrupted) {
    const interrupted = await state.get(INCOMPLETE_STAGING_KEY)
    if (!interrupted && !discardLegacyStaging) {
      await tx.done
      return
    }
    const index = await inspectHistoryIndex(view)
    if (!view.selectionConfirmed || !index.current ||
      (!interrupted && !index.activeCount && !index.confirmedEmpty)) {
      await tx.done
      return
    }
  }
  const [sessions, originals] = await Promise.all([stagingSessions.count(), stagingFiles.count()])
  const keep = await diskKeys(files)
  await state.delete(INCOMPLETE_STAGING_KEY)
  if (sessions || originals) {
    await Promise.all([stagingSessions.clear(), stagingFiles.clear(), tx.done])
    logEvent('storage', 'history.staging-cleared', { sessions, originals })
  } else {
    await tx.done
  }
  if (keep) {
    await pruneDiskOriginals(keep).catch(reportStorageError('clean unfinished import originals'))
  }
}

/** 同一批会话和中断标记一起提交。序列化可能很慢，必须在打开事务之前完成。 */
export const addStagingSessions = async (sessions: Session[]): Promise<void> => {
  if (!sessions.length) {
    return
  }
  const records = sessions.map((session) => sessionRecord(session))
  const { stagingSessions, state, tx } = await historyTransaction('readwrite')
  try {
    await Promise.all([
      state.put(true, INCOMPLETE_STAGING_KEY),
      // 申请写入也可能同步失败。确保此前已入队的请求回滚时都有接收错误的处理器。
      ...records.map(async (record) => stagingSessions.add(record)),
      tx.done,
    ])
  } catch (error) {
    abortTransaction(tx)
    throw error
  }
}

export const addStagingSession = (session: Session) => addStagingSessions([session])

export const saveStagingFiles = (files: StoredFile[]): Promise<void> => putFiles(true, files)

export const saveStagingDiskFile = (id: string, disk: DiskOriginal): Promise<void> =>
  putFiles(true, [{ id, disk }])

const HISTORY_REPLACEMENT_LOCK = 'freeseek:history-replacement'
let localReplacementRunning = false

export const withHistoryReplacement = async <T>(work: () => Promise<T>): Promise<T> => {
  const locks = browserHistoryLocks()
  if (locks) {
    return locks.request(HISTORY_REPLACEMENT_LOCK, { ifAvailable: true }, (lock) => {
      if (!lock) {
        throw new BackupError('backupOtherTabBusy')
      }
      return work()
    })
  }
  if (localReplacementRunning) {
    throw new BackupError('backupHistoryBusy')
  }
  localReplacementRunning = true
  try {
    return await work()
  } finally {
    localReplacementRunning = false
  }
}

const workspaceImportReceipt = (value?: HistoryState) =>
  value && typeof value === 'object' && 'workspaceImport' in value ? value.workspaceImport : undefined

export const beginHistoryWorkspaceImport = async () => {
  const id = createId()
  const { state, tx } = await historyTransaction('readwrite', true)
  await Promise.all([state.add({ workspaceImport: { id, keep: [] } }, WORKSPACE_IMPORT_KEY), tx.done])
  return id
}

export const reconcileHistoryWorkspaces = async () => {
  const read = await historyTransaction('readonly')
  const [value] = await Promise.all([read.state.get(WORKSPACE_IMPORT_KEY), read.tx.done])
  const receipt = workspaceImportReceipt(value)
  if (!receipt) {
    return
  }
  const { finishHistoryWorkspaceImport } = await import('../tasks/workspaces.js')
  await finishHistoryWorkspaceImport(receipt.id, new Set(receipt.keep))
  const { state, tx } = await historyTransaction('readwrite')
  if (workspaceImportReceipt(await state.get(WORKSPACE_IMPORT_KEY))?.id === receipt.id) {
    await state.delete(WORKSPACE_IMPORT_KEY)
  }
  await tx.done
}

/** Only reclaim interrupted work under the same lock that creates it. */
export const recoverStaging = async () => {
  const { state, tx } = await historyTransaction('readonly')
  const [interrupted, projects] = await Promise.all([
    state.get(INCOMPLETE_STAGING_KEY), state.get(WORKSPACE_IMPORT_KEY), tx.done,
  ])
  if (!interrupted && !projects) {
    return
  }
  try {
    await withHistoryReplacement(async () => {
      await reconcileHistoryWorkspaces()
      await clearStaging({ onlyInterrupted: true })
    })
  } catch (error) {
    if (
      !(error instanceof BackupError) ||
      (error.key !== 'backupOtherTabBusy' && error.key !== 'backupHistoryBusy')
    ) {
      throw error
    }
  }
}

/** 图片位于会话 JSON 之后；全部读完后回填具体 MIME，保留归档给出的 isImage 标识。 */
export const updateStagingFileTypes = async (
  types: ReadonlyMap<string, string>,
  sessionIds: ReadonlySet<string>
): Promise<void> => {
  // 无图片或未保存原件时所有 MIME 已是空值；不要为了空操作重新读取巨型会话。
  if (types.size === 0 || sessionIds.size === 0) {
    return
  }
  for (const id of sessionIds) {
    const read = await historyTransaction('readonly')
    const [value] = await Promise.all([read.stagingSessions.get(id), read.tx.done])
    if (!value) {
      continue
    }
    const session = await unpackSession(value)
    let changed = false
    for (const message of session.messages) {
      if (message.role !== 'user') {
        continue
      }
      for (const file of message.files) {
        const type = types.get(file.id) ?? ''
        if (file.mimeType !== type) {
          file.mimeType = type
          changed = true
        }
      }
    }
    if (changed) {
      const record = sessionRecord(session)
      const { stagingSessions, tx } = await historyTransaction('readwrite')
      await Promise.all([stagingSessions.put(record), tx.done])
    }
  }
}

/**
 * Both sets of records already live in this database. Rebuild the small chat list, make
 * the staged set active, and clear the old set in one transaction. The payload stays put.
 */
export const commitStaging = async ({
  allowEmpty = true,
}: { allowEmpty?: boolean } = {}): Promise<SessionSummary[]> => {
  if (historyVaultAvailable()) {
    const vault = await import('./historyVault.js')
    return vault.protectStagedChange('replace', undefined, (receipt) => commitStagedRecords(allowEmpty, receipt))
  }
  return commitStagedRecords(allowEmpty)
}
const commitStagedRecords = async (allowEmpty: boolean, receipt?: VaultReceipt): Promise<SessionSummary[]> => {
  const history = await historyTransaction('readwrite', true)
  const imported: SessionSummary[] = []
  let keep: string[] | undefined
  let previousSessionCount: number
  try {
    previousSessionCount = await history.sessions.count()
    const expected = await history.stagingSessions.count()
    if (!allowEmpty && expected === 0) {
      throw new BackupError('backupEmptyHistory')
    }
    await history.summaries.clear()
    for (
      let cursor = await history.stagingSessions.openCursor();
      cursor;
      cursor = await cursor.continue()
    ) {
      const summary = { ...recordSummary(cursor.value), revision: receipt?.revisions.get(cursor.primaryKey) ?? createId() }
      await history.summaries.put(summary)
      imported.push(toSessionSummary(summary))
    }
    if (imported.length !== expected || (await history.summaries.count()) !== expected) {
      throw new Error('Incomplete history replacement')
    }
    keep = await diskKeys(history.stagingFiles)
    if (receipt) {
      await history.state.put({ vaultCommit: receipt.id }, VAULT_COMMIT_KEY)
    }
    await Promise.all([
      confirmHistorySelection(history, !history.useStagingStores),
      history.state.put(expected === 0, CONFIRMED_EMPTY_KEY),
      history.state.delete(INCOMPLETE_STAGING_KEY),
      history.state.delete(INCOMPLETE_FILE_REFERENCES_KEY),
      history.state.delete(compressionKeys()),
      history.state.delete(usageKeys()),
      history.state.delete(pendingSendKeys()),
      history.state.delete(allPendingOriginalKeys()),
      history.sessions.clear(),
      history.files.clear(),
      history.tx.done,
    ])
  } catch (error) {
    abortTransaction(history.tx)
    throw error
  }
  usageRows.clear()
  pendingUsage.clear()
  bumpUsageDataVersion('reset')
  recordHistoryCheckpoint(imported.length > 0, imported.length, 'replace')
  if (imported.length) { committedForSync() }
  logEvent('storage', 'history.replacement-committed', {
    previousSessionCount,
    sessionCount: imported.length,
    usingStagingStores: !history.useStagingStores,
  })
  if (keep) {
    await pruneDiskOriginals(keep).catch(reportStorageError('clean replaced originals'))
  }
  return imported
}

export type HistoryImportPreview = {
  added: number
  conflicts: { local: SessionSummary; backup: SessionSummary; revision?: string }[]
  usingStagingStores: boolean
}

export type ExpectedConversation = {
  id: string
  revision: string | null
  background?: AbortSignal
  preserveReminder?: boolean
}
export type VaultRepairs = {
  originals: ReadonlyMap<string, string | null>
  verifiedRevisions: ReadonlyMap<string, string>
  resuming?: boolean
}

export const prepareHistoryMerge = async (discardLegacyStaging = false) => {
  await reconcileHistoryWorkspaces()
  await clearStaging({ onlyInterrupted: true, discardLegacyStaging })
  const history = await historyTransaction('readwrite')
  const { files, sessions, summaries, stagingSessions, stagingFiles, tx } = history
  const [staged, stagedFiles, keys, fileCount, current, count] = await Promise.all([
    stagingSessions.count(),
    stagingFiles.count(),
    files.getAllKeys(),
    files.count(),
    summaries.getAll(),
    sessions.count(),
  ])
  if (staged || stagedFiles) {
    const index = await inspectHistoryIndex(history)
    throw new BackupError(
      history.selectionConfirmed && index.current && (index.activeCount || index.confirmedEmpty)
        ? 'backupLegacyStaging'
        : 'backupUnresolvedHistory'
    )
  }
  if (keys.length !== fileCount || (count > 0 && current.length !== count)) {
    throw new BackupError('backupMergeChanged')
  }
  await confirmHistorySelection(history)
  await tx.done
  return new Set([...keys, ...current.flatMap(({ fileIds }) => fileIds)])
}

export const previewHistoryMerge = async (allowOriginalsOnly = false): Promise<HistoryImportPreview> => {
  const { tx, stagingSessions, summaries, sessions, useStagingStores } =
    await historyTransaction('readonly')
  const [expected, count, current] = await Promise.all([
    stagingSessions.count(),
    sessions.count(),
    summaries.getAll(),
  ])
  const locals = new Map(count ? current.map((summary) => [summary.id, summary]) : [])
  const conflicts: HistoryImportPreview['conflicts'] = []
  let scanned = 0
  for (let cursor = await stagingSessions.openCursor(); cursor; cursor = await cursor.continue()) {
    scanned += 1
    const local = locals.get(cursor.primaryKey)
    if (local) {
      conflicts.push({
        local: toSessionSummary(local),
        backup: toSessionSummary(recordSummary(cursor.value)),
        revision: local.revision,
      })
    }
  }
  await tx.done
  if (scanned !== expected || (!scanned && !allowOriginalsOnly)) {
    throw new BackupError(scanned === expected ? 'backupEmptyHistory' : 'backupIncomplete')
  }
  return {
    added: scanned - conflicts.length,
    conflicts: conflicts.sort((a, b) => b.backup.updatedAt - a.backup.updatedAt),
    usingStagingStores: useStagingStores,
  }
}

const sameConversationVersion = (
  current: StoredSessionSummary,
  { local, revision }: HistoryImportPreview['conflicts'][number]
) =>
  current.revision === revision &&
  current.updatedAt === local.updatedAt &&
  current.title === local.title &&
  current.pinned === local.pinned

/** Keep the archive payload in staging and copy existing records into that same bank before switching. */
export const commitHistoryMerge = async (
  preview: HistoryImportPreview,
  useBackup: ReadonlySet<string>,
  repairs?: VaultRepairs,
  workspacesBySession?: ReadonlyMap<string, readonly string[]>,
  expected?: ExpectedConversation
) => {
  let result
  if (historyVaultAvailable() && !repairs) {
    const vault = await import('./historyVault.js')
    const keep = new Set(preview.conflicts.filter(({ local }) => !useBackup.has(local.id)).map(({ local }) => local.id))
    result = await vault.protectStagedChange('merge', keep, (receipt) =>
      commitMergedRecords(preview, useBackup, receipt, repairs, workspacesBySession, expected))
  } else {
    result = await commitMergedRecords(preview, useBackup, undefined, repairs, workspacesBySession, expected)
  }
  if (workspacesBySession) {
    await reconcileHistoryWorkspaces().catch(reportStorageError('finish imported projects'))
  }
  return result
}
const commitMergedRecords = async (
  preview: HistoryImportPreview,
  useBackup: ReadonlySet<string>,
  receipt?: VaultReceipt,
  repairs?: VaultRepairs,
  workspacesBySession?: ReadonlyMap<string, readonly string[]>,
  expected?: ExpectedConversation
) => {
  const history = await historyTransaction('readwrite', true)
  const { tx, sessions, files, summaries, stagingSessions, stagingFiles, state } = history
  const imported: StoredSessionSummary[] = []
  const replaced = new Set<string>()
  const replacedFiles = new Set<string>()
  const replacedRuns = new Set<string>()
  const importedFiles = new Set<string>()
  let kept = 0
  let originalCount: number
  let repairedOriginals = 0
  let merged: SessionSummary[]
  let keep: string[] | undefined
  let appliedRevision: string | undefined
  try {
    if (!history.selectionConfirmed || history.useStagingStores !== preview.usingStagingStores) {
      throw new BackupError('backupMergeChanged')
    }
    if (repairs?.resuming && !(await inspectVaultCommit(history)).canResumeRestore) {
      throw new BackupError('backupMergeChanged')
    }
    originalCount = await sessions.count()
    const current = originalCount ? await summaries.getAll() : []
    if (current.length !== originalCount) {
      throw new BackupError('backupMergeChanged')
    }
    const locals = new Map(current.map((summary) => [summary.id, summary]))
    for (const [id, expectedKey] of repairs?.originals ?? []) {
      const prior = await files.get(id)
      const staged = await stagingFiles.get(id)
      if (!staged) {
        throw new BackupError('backupIncomplete')
      }
      if (!prior || ('disk' in prior && prior.disk.key === expectedKey)) {
        await files.put(staged)
        repairedOriginals++
      }
      await stagingFiles.delete(id)
    }
    const choices = new Map(preview.conflicts.map((conflict) => [conflict.local.id, conflict]))
    // Native recovery owns only the missing rows. Never copy, clear or swap a healthy primary bank.
    const appendMissing = repairs !== undefined && originalCount > 0 && useBackup.size === 0
    let scanned = 0
    for (let cursor = await stagingSessions.openCursor(); cursor; cursor = await cursor.continue()) {
      scanned += 1
      const id = cursor.primaryKey
      const current = locals.get(id)
      const choice = choices.get(id)
      if (expected) {
        if (expected.background?.aborted) { throw new BackupError('backupConversationBusy') }
        // 在最终写事务里核对单条同步的前置条件，包括预览之后出现的同 ID 会话及待发送队列。
        if (id !== expected.id || !!current !== !!choice || !!current !== (await sessions.getKey(id) !== undefined) ||
          (current ? await syncRevision(files, current) : null) !== expected.revision) {
          throw new BackupError('backupMergeChanged')
        }
      }
      if (current && (!choice || !useBackup.has(id))) {
        kept += 1
        await cursor.delete()
        continue
      }
      // A pending draft and its originals belong to the local chat, outside the ZIP.
      // Recheck in this transaction even when another window queued it after preview.
      if (pendingRecord(await state.get(pendingSendKey(id)))) {
        throw new BackupError(expected ? 'backupConversationBusy' : 'backupPendingSend')
      }
      if (choice && (!current || !sameConversationVersion(current, choice))) {
        throw new BackupError('backupMergeChanged')
      }
      if (current) {
        replaced.add(id)
        current.fileIds.forEach((file) => replacedFiles.add(file))
        current.goalRunIds?.forEach((run) => replacedRuns.add(run))
      }
      const summary = { ...recordSummary(cursor.value), revision: receipt?.revisions.get(id) ?? createId() }
      // Retain the native version separately from the new local write token.
      // Otherwise a successful restore immediately rewrites the entire backup.
      const verified = repairs?.verifiedRevisions.get(id)
      if (verified) { summary.vaultRevision = verified }
      if (expected) {
        // 远端只更新标题等信息时，已核对并保留的本机任务无需清理。
        summary.goalRunIds?.forEach((run) => replacedRuns.delete(run))
      }
      summary.fileIds.forEach((file) => importedFiles.add(file))
      locals.set(id, summary)
      imported.push(summary)
      if (expected) {
        await sessions.put(cursor.value)
      } else if (appendMissing) {
        await sessions.add(cursor.value)
      }
    }
    if (scanned !== preview.added + preview.conflicts.length) {
      throw new BackupError('backupIncomplete')
    }
    merged = [...locals.values()].map(toSessionSummary)
    if (expected && imported.length !== 1) {
      throw new BackupError('backupMergeChanged')
    }
    // 单会话同步只改动目标记录，避免为每个新会话拷贝一遍全部历史。
    if ((appendMissing || expected) && imported.length) {
      const localFiles = new Set(current.flatMap(row => row.fileIds))
      if ([...importedFiles].some(id => localFiles.has(id))) {
        throw new BackupError('backupMergeChanged')
      }
      const stagedCount = await stagingFiles.count()
      let listed = 0
      for (let cursor = await stagingFiles.openCursor(); cursor; cursor = await cursor.continue()) {
        listed++
        if (importedFiles.has(cursor.primaryKey)) {
          await files.add(cursor.value)
        } else if (expected) {
          throw new BackupError('backupIncomplete')
        }
      }
      if (listed !== stagedCount || (expected && stagedCount !== importedFiles.size) ||
        await sessions.count() !== originalCount + imported.length - replaced.size) {
        throw new BackupError('backupIncomplete')
      }
      for (const summary of imported) {
        if (expected) {
          appliedRevision = await syncRevision(files, summary)
          await summaries.put(summary)
        } else {
          await summaries.add(summary)
        }
        await state.delete(compressionKey(summary.id))
        await state.delete(usageKey(summary.id))
        await deletePendingSends(state, summary.id)
      }
      if (expected && replacedFiles.size && !await state.get(INCOMPLETE_FILE_REFERENCES_KEY)) {
        for (const id of replacedFiles) {
          if (await summaries.index('fileIds').count(id) === 0) {
            await files.delete(id)
          }
        }
      }
      // Concurrent edits can make a staged original unnecessary.
      if (kept || repairs?.originals.size || replacedFiles.size) {
        keep = await diskKeys(files)
      }
      await Promise.all([state.delete(CONFIRMED_EMPTY_KEY), stagingSessions.clear(), stagingFiles.clear()])
    } else if (imported.length) {
      const localFiles = new Set(current.flatMap(({ fileIds }) => fileIds))
      if ([...importedFiles].some((id) => localFiles.has(id))) {
        throw new BackupError('backupMergeChanged')
      }
      const usedFiles = new Set([...locals.values()].flatMap(({ fileIds }) => fileIds))
      const incomplete = await state.get(INCOMPLETE_FILE_REFERENCES_KEY)
      const stagedFileCount = await stagingFiles.count()
      let scannedFiles = 0
      for (let cursor = await stagingFiles.openCursor(); cursor; cursor = await cursor.continue()) {
        scannedFiles += 1
        if (!importedFiles.has(cursor.primaryKey)) {
          await cursor.delete()
        }
      }
      if (scannedFiles !== stagedFileCount) {
        throw new BackupError('backupIncomplete')
      }
      let scannedSessions = 0
      for (let cursor = await sessions.openCursor(); cursor; cursor = await cursor.continue()) {
        scannedSessions += 1
        if (!replaced.has(cursor.primaryKey)) {
          await stagingSessions.add(cursor.value)
        }
      }
      const originalFileCount = await files.count()
      scannedFiles = 0
      for (let cursor = await files.openCursor(); cursor; cursor = await cursor.continue()) {
        scannedFiles += 1
        const id = cursor.primaryKey
        if (importedFiles.has(id)) {
          throw new BackupError('backupMergeChanged')
        }
        if (incomplete || !replacedFiles.has(id) || usedFiles.has(id)) {
          await stagingFiles.add(cursor.value)
        }
      }
      if (
        scannedSessions !== originalCount ||
        scannedFiles !== originalFileCount ||
        (await stagingSessions.count()) !== originalCount + imported.length - replaced.size
      ) {
        throw new BackupError('backupIncomplete')
      }
      if (originalCount === 0) {
        await summaries.clear()
      }
      for (const summary of imported) {
        await summaries.put(summary)
        await state.delete(compressionKey(summary.id))
        await state.delete(usageKey(summary.id))
        await deletePendingSends(state, summary.id)
      }
      keep = await diskKeys(stagingFiles)
      await Promise.all([
        confirmHistorySelection(history, !history.useStagingStores),
        state.delete(CONFIRMED_EMPTY_KEY),
        sessions.clear(),
        files.clear(),
      ])
    } else {
      keep = await diskKeys(files)
      await Promise.all([stagingSessions.clear(), stagingFiles.clear()])
    }
    if (receipt) {
      await state.put({ vaultCommit: receipt.id }, VAULT_COMMIT_KEY)
    }
    if (workspacesBySession) {
      const projects = workspaceImportReceipt(await state.get(WORKSPACE_IMPORT_KEY))
      if (!projects) {
        throw new BackupError('backupIncomplete')
      }
      const keep = [...new Set(imported.flatMap(({ id }) => workspacesBySession.get(id) ?? []))]
      await state.put({ workspaceImport: { id: projects.id, keep } }, WORKSPACE_IMPORT_KEY)
    }
    await Promise.all([state.delete(INCOMPLETE_STAGING_KEY), tx.done])
  } catch (error) {
    abortTransaction(tx)
    throw error
  }
  if (imported.length) {
    for (const summary of imported) {forgetUsage(summary.id)}
    bumpUsageDataVersion('reset')
    recordHistoryCheckpoint(true, merged.length)
    if (!expected && imported.length) { committedForSync() }
  }
  if (keep) {
    await pruneDiskOriginals(keep).catch(reportStorageError('clean merged history originals'))
  }
  return {
    summaries: merged,
    appliedRevision,
    repairedOriginals,
    imported: imported.map(toSessionSummary),
    replaced,
    replacedRuns,
    added: imported.length - replaced.size,
    kept,
    previousSessionCount: originalCount,
  }
}

/** 本地存储失败不打断对话，只在控制台留痕 */
export const reportStorageError = (action: string) => (error: unknown) => {
  logEvent('storage', 'operation.failed', { operation: action, ...diagnosticError(error) }, 'error')
  // eslint-disable-next-line no-console
  console.error(`[storage] ${action} failed`, error)
}

/** 诊断仅取数量和体积，不读取会话正文或附件字节。 */
export const getStorageSummary = async () => {
  const view = await historyTransaction('readonly')
  const { sessions, files, summaries, stagingSessions, state, tx } = view
  const [
    sessionCount,
    fileCount,
    indexCount,
    alternateSessionCount,
    alternateFileCount,
    confirmedEmpty,
    interruptedImport,
    incompleteFileReferences,
  ] = await Promise.all([
    sessions.count(),
    files.count(),
    summaries.count(),
    stagingSessions.count(),
    view.stagingFiles.count(),
    state.get(CONFIRMED_EMPTY_KEY),
    state.get(INCOMPLETE_STAGING_KEY),
    state.get(INCOMPLETE_FILE_REFERENCES_KEY),
  ])
  let originalBytes = 0
  const metadata = await fileHeaders(files)
  if (metadata) {
    originalBytes = metadata.reduce((total, item) => total + item.bytes, 0)
  } else {
    for (let cursor = await files.openCursor(); cursor; cursor = await cursor.continue()) {
      const value = cursor.value
      originalBytes += 'disk' in value ? value.disk.size : value.blob.size
    }
  }
  await tx.done
  return {
    databaseVersion: view.databaseVersion,
    sessionCount,
    fileCount,
    originalBytes,
    indexCount,
    alternateSessionCount,
    alternateFileCount,
    useStagingStores: view.useStagingStores,
    selectionConfirmed: view.selectionConfirmed,
    selectionConflict: view.selectionConflict,
    confirmedEmpty: confirmedEmpty === true,
    interruptedImport: interruptedImport === true,
    incompleteFileReferences: incompleteFileReferences === true,
  }
}
