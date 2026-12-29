import { formatDate } from '../../utils/format.js'
import { createId } from '../../utils/id.js'
import * as db from './db.js'
import {
  mergeHistory,
  replaceHistory,
  useChatStore,
  loadBackupFile,
  unsavedChatSnapshot,
  snapshotAgentHistory,
} from './store.js'
import type { Session } from './types.js'
import {
  planNativeArchive,
  restoreNativeSettings,
  type NativeBackupSettings,
} from './history/nativeArchive.js'
import { beginDiagnosticOperation, diagnosticError, logEvent, warnRecoveryFailure } from '../diagnostics/log.js'
import type { ImportProgress } from './history/readJson.js'
import type { ArchivePartial } from './history/importArchive.js'
import { BackupError } from './history/errors.js'
import { checkDiskOriginal } from './historyFiles.js'
import { canSaveHistoryArchive, saveBackup, saveHistoryArchive } from '../saveBackup.js'

export { BackupError } from './history/errors.js'
export type HistoryImportPreview = db.HistoryImportPreview & {
  skipped: number
  archivePartial?: ArchivePartial
}

export type HistoryImportResult = {
  added: number
  replaced: number
  kept: number
  skipped: number
  archivePartial?: ArchivePartial
  firstImportedId?: string
}

// 导入、导出与全部删除串行处理，避免读取归档时数据被清空或两个替换事务交错。
let backupQueue: Promise<unknown> = Promise.resolve()

const importFailure = (error: unknown, phase: unknown) => {
  if (error instanceof BackupError) {
    return error
  }
  if (error instanceof db.HistoryUpgradeBlockedError) {
    return new BackupError('historyUpgradeBlocked')
  }
  if (error instanceof DOMException && error.name === 'QuotaExceededError') {
    return new BackupError('backupStorageFull')
  }
  if (phase === 'load-reader') {
    return new BackupError('backupReaderUnavailable')
  }
  if (phase === 'prepare-local' || phase === 'check-conflicts' || phase === 'commit-local' ||
    (error instanceof DOMException && [
      'AbortError', 'ConstraintError', 'DataCloneError', 'InvalidStateError', 'NotFoundError',
      'ReadOnlyError', 'SecurityError', 'TransactionInactiveError', 'UnknownError', 'VersionError',
    ].includes(error.name))) {
    return new BackupError('backupLocalStorageFailed')
  }
  return error
}

const enqueueBackup = <T>(
  operation: string,
  run: () => Promise<T>,
  details: Record<string, unknown> = {}
): Promise<T> => {
  const task = backupQueue.then(async () => {
    const finish = beginDiagnosticOperation('backup', operation, details)
    try {
      const result = await run()
      const cancelled = (operation === 'export' && result === undefined) || (operation === 'import' && result === null)
      finish(cancelled ? 'cancelled' : 'completed')
      return result
    } catch (error) {
      const failure = operation === 'import' ? importFailure(error, details.phase) : error
      finish('failed', {
        ...diagnosticError(error instanceof BackupError ? error.cause ?? error : error),
        ...(failure instanceof BackupError ? { failureKey: failure.key }
          : operation === 'import' ? { failureKey: 'historyImportFailed' } : {}),
      })
      throw failure
    }
  })
  backupQueue = task.catch(() => {})
  return task
}

const planHistory = async <Original extends { size: number; type: string }>(
  loadFile: (id: string) => Promise<Original | undefined>,
  sessionId?: string
) => {
  const { sessions: unsaved, originals } = unsavedChatSnapshot()
  const pending = new Map(unsaved.map((session) => [session.id, session]))
  const { ready, sessionCache, streaming } = useChatStore.getState()
  if (!ready) {
    throw new BackupError('sessionListLoadFailed')
  }
  for (const id of Object.keys(streaming)) {
    if (Object.hasOwn(sessionCache, id)) {
      pending.set(id, sessionCache[id])
    }
  }
  // Read membership from the committed store, including chats saved in another window.
  const ids = await db.historyExportIds()
  for (const id of pending.keys()) {
    ids.add(id)
  }
  const sessions = sessionId ? (ids.has(sessionId) ? [sessionId] : []) : [...ids]
  if (sessionId && sessions.length === 0) {
    throw new BackupError('sessionBackupUnavailable')
  }
  // 索引里有、正文读不到的会话（数据库被系统清空后内存列表还留着旧条目）跳过而不是整次失败：
  // 备份剩下的会话远比「一条读不到就什么都导不出」有用。
  let skipped = 0
  const missing = new Set<string>()
  const skipSession = (error: unknown) => {
    skipped += 1
    logEvent('backup', 'export.session-skipped', diagnosticError(error), 'warn')
  }
  const loadOriginal = async (id: string) => {
    if (missing.has(id)) {
      return undefined
    }
    try {
      const original = originals.get(id) ?? await loadFile(id)
      if (original) {
        return original
      }
    } catch (error) {
      logEvent('backup', 'export.original-unavailable', diagnosticError(error), 'warn')
    }
    missing.add(id)
    return undefined
  }
  async function* readSessions(): AsyncGenerator<Session> {
    for (const id of sessions) {
      try {
        // An idle tab may still show an older revision saved by another window.
        const session = pending.get(id) ?? (await db.loadSession(id))
        if (!session) {
          skipped += 1
          continue
        }
        yield await snapshotAgentHistory(session)
      } catch (error) {
        skipSession(error)
      }
    }
  }
  const now = new Date()
  const entries = await planNativeArchive(
    readSessions(),
    loadOriginal,
    () =>
      skipped || missing.size
        ? {
            kind: 'unreadable',
            skippedSessions: skipped,
            ...(missing.size > 0 && { missingOriginals: missing.size }),
          }
        : undefined,
    skipSession,
    { conversationOnly: sessionId !== undefined }
  )
  if (skipped && skipped === sessions.length) {
    // 一条都没读到：与其给用户一个空备份，不如明确报错。
    throw new BackupError(sessionId ? 'sessionBackupUnavailable' : 'sessionListLoadFailed')
  }
  logEvent('backup', 'export.archive', {
    sessionCount: sessions.length - skipped,
    skipped,
    missingOriginals: missing.size,
    sourceBytes: entries.reduce((bytes, { source }) => bytes + source.size, 0),
  })
  const name = [
    'freeseek',
    ...(sessionId ? ['conversation'] : []),
    skipped || missing.size ? 'partial-backup' : 'backup',
    formatDate(now),
  ].join('-')
  return { name: name + '.zip', entries, skipped, missingOriginals: missing.size }
}

const packHistory = async (sessionId?: string) => {
  const { entries, ...report } = await planHistory(loadBackupFile, sessionId)
  const { writeArchive } = await import('./history/zipWriter.js')
  const blob = await writeArchive(entries.map(({ name, source }) => ({ name, blob: source })))
  return { ...report, blob }
}

/** 导出 FreeSeek 会话备份。跳过记录时，生成明确标记的部分备份。 */
export const exportHistory = () => enqueueBackup('export', packHistory)

export const saveHistoryBackup = (sessionId?: string) =>
  enqueueBackup(
    'export',
    async () => {
      if (!canSaveHistoryArchive()) {
        const { blob, ...report } = await packHistory(sessionId)
        return (await saveBackup(report.name, blob))
          ? { ...report, destination: 'download' as const }
          : undefined
      }
      const { entries, ...report } = await planHistory(async (id) => {
        const disk = await db.loadDiskOriginalRef(id)
        if (disk) {
          await checkDiskOriginal(disk)
          return disk
        }
        return loadBackupFile(id)
      }, sessionId)
      return (await saveHistoryArchive(report.name, entries))
        ? { ...report, destination: 'document' as const }
        : undefined
    },
    { scope: sessionId ? 'conversation' : 'history' }
  )

export const exportRecoveryHistory = () =>
  enqueueBackup('export-recovery', async () => {
    const { sessions, originals } = unsavedChatSnapshot()
    if (!sessions.length) {
      return undefined
    }
    const { exportArchive } = await import('./history/exportArchive.js')
    const missing = new Set<string>()
    const loadRecoveryFile = async (id: string) => {
      const cached = originals.get(id)
      if (cached) {
        return cached
      }
      if (!missing.has(id)) {
        try {
          const stored = await db.loadFile(id)
          if (stored) {
            return stored
          }
        } catch (error) {
          logEvent('backup', 'export.recovery-original-unavailable', diagnosticError(error), 'warn')
        }
        missing.add(id)
      }
      return undefined
    }
    const blob = await exportArchive(sessions, loadRecoveryFile, () => ({ kind: 'recovery' }))
    logEvent('backup', 'export.recovery-archive', {
      sessionCount: sessions.length,
      missingCount: missing.size,
      bytes: blob.size,
    })
    return {
      name: 'freeseek-recovery-' + formatDate(new Date()) + '.zip',
      blob,
      missing: missing.size,
    }
  })

/** Validate and stage the archive before asking which duplicate chats to replace. */
export const importHistory = (
  file: File,
  onProgress?: ImportProgress,
  choose?: (preview: HistoryImportPreview) => Promise<ReadonlySet<string> | null>,
  discardLegacyStaging = false
): Promise<HistoryImportResult | null> => {
  const details: Record<string, unknown> = { bytes: file.size, phase: 'load-reader' }
  return enqueueBackup(
    'import',
    async () => {
      const { checkArchiveFormat, importArchive } = await import('./history/importArchive.js')
      details.phase = 'check-archive'
      details.format = await checkArchiveFormat(file)
      details.phase = 'prepare-local'
      let settings: NativeBackupSettings | undefined
      let skipped = 0
      let archivePartial: ArchivePartial | undefined
      const result = await mergeHistory(
        async (reservedFileIds) => {
          details.phase = 'read-archive'
          const remapped = new Map<string, string>()
          const mapFileId = (id: string) => {
            if (!reservedFileIds.has(id)) {
              return id
            }
            let next = remapped.get(id)
            if (!next) {
              next = createId()
              remapped.set(id, next)
            }
            return next
          }
          const parsed = await importArchive(file, mapFileId, (processed, total, reading, sessions) => {
            details.processedEntries = processed
            details.entryCount = total
            onProgress?.(processed, total, reading, sessions)
          })
          settings = parsed.settings
          skipped = parsed.skipped
          archivePartial = parsed.archivePartial
          details.phase = 'check-conflicts'
        },
        async (preview) => {
          if (choose && (preview.conflicts.length || skipped || archivePartial)) {
            details.phase = 'choose-conflicts'
            const choices = await choose({ ...preview, skipped, ...(archivePartial && { archivePartial }) })
            details.phase = choices ? 'commit-local' : 'cancel'
            return choices
          }
          if (skipped) {
            throw new BackupError('backupInvalidBranches')
          }
          details.phase = 'commit-local'
          return new Set<string>()
        },
        db.reconcileHistoryWorkspaces,
        undefined,
        { discardLegacyStaging, importedWorkspaces: () => settings?.workspacesBySession }
      )
      if (!result) {
        logEvent('backup', 'import.merge-cancelled')
        return null
      }
      details.phase = 'finish'
      if (result.previousSessionCount === 0 && result.added > 0) {
        restoreNativeSettings(settings)
      }
      const { added, kept } = result
      const replaced = result.replaced.size
      logEvent('backup', 'import.archive', {
        previousSessionCount: result.previousSessionCount,
        sessionCount: result.summaries.length,
        added,
        replaced,
        kept,
        skipped,
        ...(archivePartial && { archivePartial }),
        bytes: file.size,
      })
      return {
        added,
        replaced,
        kept,
        skipped,
        ...(archivePartial && { archivePartial }),
        firstImportedId: result.imported.sort((a, b) => b.updatedAt - a.updatedAt)[0]?.id,
      }
    },
    details
  )
}

/** 确认删除后调用：以空历史原子替换全部本地会话与附件，保留 API Key 和其他设置。 */
export const clearHistory = (): Promise<void> =>
  enqueueBackup('clear', async () => {
    const previousSessionCount = useChatStore.getState().sessions.length
    await replaceHistory(async () => {})
    await import('../api/pictureMedia.js')
      .then((m) => m.pictureCacheBytes(true, true))
      .catch((error) => warnRecoveryFailure('storage', 'pictures.clear-failed', error))
    logEvent('backup', 'history.cleared', { previousSessionCount })
  })
