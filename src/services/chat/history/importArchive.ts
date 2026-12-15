import * as db from '../db.js'
import type { Session } from '../types.js'
import { mapSessionFileIds } from '../sessionData.js'
import { logEvent } from '../../diagnostics/log.js'
import { readJsonEntry as readJson, type ImportProgress } from './readJson.js'
import { BackupError, fail } from './errors.js'
import type { SessionIndexEntry } from './format.js'
import { INDEX_PATH, MANIFEST_PATH, USER_PATH, parseSessionPath } from './paths.js'
import { checkManifest, readSessionFile, readSessionIndex } from './schema.js'
import { BranchImportError, toLocalSession } from './toLocal.js'
import {
  isNativeManifest,
  readNativeManifest,
  importNativeEntries,
  type NativeBackupSettings,
} from './nativeArchive.js'
import {
  ArchiveError,
  archiveSize,
  isZipFile,
  readArchive,
  skipEntry,
  type ArchiveEntry,
} from './zipReader.js'
import { createArchiveStaging, stageArchiveFile, useDiskForArchive } from './stageArchiveFile.js'

const fileOwner = (path: string) => /^chat_sessions\/([^/]+)_files\//.exec(path)?.[1]

// 只重新排列读取顺序。底层仍按原始偏移和边界检查每个条目及 CRC。
// FreeSeek 的工程、分片会话和原件保持原有物理顺序。
const historyOrder = () => {
  const groups = new Map<string, number>()
  let total = 0
  const rank = (path: string) => {
    if (path === MANIFEST_PATH) {
      return 0
    }
    if (path === USER_PATH) {
      return 1
    }
    if (path === INDEX_PATH) {
      return Number.MAX_SAFE_INTEGER
    }
    const session = parseSessionPath(path)
    const id = session ?? fileOwner(path)
    if (!id) {
      return Number.MAX_SAFE_INTEGER - 1
    }
    if (session) {
      total++
    }
    const index = groups.get(id) ?? groups.size
    groups.set(id, index)
    return 2 + index * 2 + (session ? 0 : 1)
  }
  return { rank, total: () => total }
}

const readBackup = async <T>(read: () => Promise<T>): Promise<T> => {
  try {
    return await read()
  } catch (error) {
    if (!(error instanceof ArchiveError)) {
      throw error
    }
    const key = error.reason === 'unreadable' ? 'backupSourceUnreadable'
      : error.reason === 'unsupported' ? 'backupUnsupportedZip' : 'backupIncomplete'
    throw new BackupError(key, { cause: error.cause ?? error })
  }
}

export type ArchivePartial = { skippedSessions: number; missingOriginals: number }

/** 从原件字节补充图片 MIME；无法识别时为空字符串，图片身份仍由归档的 is_image 决定。 */
const imageType = (bytes: Uint8Array): string => {
  const startsWith = (...prefix: number[]) => prefix.every((byte, index) => bytes[index] === byte)
  const header = new TextDecoder('ascii').decode(bytes.subarray(0, 12))
  if (startsWith(0xff, 0xd8, 0xff)) {
    return 'image/jpeg'
  }
  if (startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) {
    return 'image/png'
  }
  if (header.startsWith('GIF87a') || header.startsWith('GIF89a')) {
    return 'image/gif'
  }
  if (header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP') {
    return 'image/webp'
  }
  if (startsWith(0x42, 0x4d)) {
    return 'image/bmp'
  }
  if (startsWith(0x49, 0x49, 0x2a, 0) || startsWith(0x4d, 0x4d, 0, 0x2a)) {
    return 'image/tiff'
  }
  if (header.slice(4, 8) === 'ftyp' && ['avif', 'avis'].includes(header.slice(8, 12))) {
    return 'image/avif'
  }
  return ''
}

/**
 * 检查 ZIP 格式及根目录清单，无需依赖清单在 ZIP 中的物理位置。
 * 校验失败时保留正在生成的回答和现有暂存数据。
 */
export const checkArchiveFormat = (file: File) => readBackup(async () => {
  if (!(await isZipFile(file))) {
    fail('backupUnrecognized')
  }
  for await (const entry of readArchive(file, (path) => path === MANIFEST_PATH ? 0 : 1)) {
    if (entry.path !== MANIFEST_PATH) {
      fail('backupUnrecognized')
    }
    const data = await readJson(entry)
    if (isNativeManifest(data)) {
      const native = readNativeManifest(data)
      if (!native.sessions.length) {
        fail('backupEmptyHistory')
      }
      return 'freeseek' as const
    }
    checkManifest(data)
    return 'deepseek' as const
  }
  return fail('backupUnrecognized')
})

/**
 * 每次解析一段会话及其原件，识别图片类型后再批量暂存。
 * 其他会话稍后才提供相同原件时，只回填之前缺少类型的会话。
 * 只写入暂存；调用方在检查重复项后合并，失败时清理暂存。
 */
export const importArchive = (
  file: File,
  mapFileId: (id: string) => string,
  onProgress?: ImportProgress
): Promise<{ settings?: NativeBackupSettings; skipped: number; archivePartial?: ArchivePartial }> => readBackup(async () => {
  if (!(await isZipFile(file))) {
    fail('backupUnrecognized')
  }
  const seenSessions = new Set<string>()
  const branchErrors: Partial<Record<BranchImportError['reason'], number>> = {}
  let skipped = 0
  let recoveredSelections = 0
  const staging = createArchiveStaging()
  const order = historyOrder()
  const unresolved = new Map<string, Set<string>>()
  let current: { session: Session; images: Map<string, string>; size: number } | undefined
  let processedSessions = 0
  /** 已保存的原件：文件 ID → MIME。同一图片出现在多个会话目录时只保存一次。 */
  const stored = new Map<string, string>()
  let manifest = false
  let index: SessionIndexEntry[] | undefined
  let processed = 0
  const { total, expandedBytes } = await archiveSize(file)
  const useDisk = await useDiskForArchive(expandedBytes)
  logEvent('backup', 'import.directory-read', {
    entryCount: total,
    expandedBytes,
    diskStaging: useDisk,
  })
  const report = (reading?: { bytes: number; total: number }) =>
    onProgress?.(processed, total, reading, order.total() > 0
      ? { processed: processedSessions, total: order.total() }
      : undefined)
  const onRead = (bytes: number, size: number) => report({ bytes, total: size })

  const finishSession = async () => {
    if (!current) {
      return
    }
    const { session, size } = current
    for (const message of session.messages) {
      if (message.role !== 'user') {
        continue
      }
      for (const file of message.files) {
        if (!file.isImage) {
          continue
        }
        const type = stored.get(file.id)
        if (type === undefined) {
          const sessions = unresolved.get(file.id) ?? new Set<string>()
          sessions.add(session.id)
          unresolved.set(file.id, sessions)
        } else {
          file.mimeType = type
        }
      }
    }
    await staging.sessions.add(session, size)
    processedSessions++
    current = undefined
  }

  const saveImage = async (entry: ArchiveEntry, id: string) => {
    if (stored.has(id)) {
      await skipEntry(entry)
      return
    }
    const type = await stageArchiveFile(entry, id, imageType, onRead, useDisk, staging.files)
    stored.set(id, type)
  }

  onProgress?.(processed, total)
  const read = (entry: ArchiveEntry, kind?: 'session') => readJson(entry, onRead, kind)

  const entries = readArchive(file, order.rank)
  for await (const entry of entries) {
    const { path } = entry
    const sessionId = parseSessionPath(path)
    if (!manifest) {
      if (path !== MANIFEST_PATH) {
        fail('backupUnrecognized')
      }
      const data = await read(entry)
      if (isNativeManifest(data)) {
        const native = readNativeManifest(data)
        logEvent('backup', 'import.format-detected', {
          format: 'freeseek',
          sessionCount: native.sessions.length,
          partial: native.partial?.kind,
        })
        if (!native.sessions.length) {
          fail('backupEmptyHistory')
        }
        const settings = await importNativeEntries(
          entries, native, total, useDisk, mapFileId, onProgress
        )
        const archivePartial = native.partial?.kind === 'unreadable'
          ? {
              skippedSessions: native.partial.skippedSessions,
              missingOriginals: native.partial.missingOriginals ?? 0,
            }
          : undefined
        return { settings, skipped: 0, archivePartial }
      }
      checkManifest(data)
      logEvent('backup', 'import.format-detected', { format: 'deepseek' })
      manifest = true
    } else if (path === USER_PATH && !index && seenSessions.size === 0) {
      // 账号信息（已脱敏）不导入；文件可能缺失。
      await skipEntry(entry)
    } else if (sessionId !== null && !index) {
      await finishSession()
      await staging.sessions.reserve(entry.size)
      const session = readSessionFile(await read(entry, 'session'))
      if (session.id !== sessionId || seenSessions.has(sessionId)) {
        fail('backupIncomplete')
      }
      seenSessions.add(sessionId)
      try {
        const local = toLocalSession(session)
        current = {
          session: mapSessionFileIds(local.session, mapFileId),
          images: local.images,
          size: entry.size,
        }
        recoveredSelections += Number(local.recoveredSelection)
      } catch (error) {
        if (!(error instanceof BranchImportError)) {
          throw error
        }
        skipped += 1
        processedSessions++
        branchErrors[error.reason] = (branchErrors[error.reason] ?? 0) + 1
      }
    } else if (path === INDEX_PATH && !index) {
      await finishSession()
      index = readSessionIndex(await read(entry))
    } else if (seenSessions.has(fileOwner(path) ?? '')) {
      // 跳过损坏分支或未被引用的原件时仍消费并校验全部字节。
      const id = current?.images.get(path)
      await (id === undefined ? skipEntry(entry) : saveImage(entry, mapFileId(id)))
    } else {
      fail('backupIncomplete')
    }
    processed += 1
    if (processed < total) {
      report()
    }
  }
  if (!manifest) {
    fail('backupUnrecognized')
  }
  // index 只列出成功写出的会话，与会话文件一一对应。
  const listed = new Set(index?.map((entry) => entry.id))
  if (
    !index ||
    listed.size !== index.length ||
    listed.size !== seenSessions.size ||
    [...seenSessions].some((id) => !listed.has(id))
  ) {
    fail('backupIncomplete')
  }
  if (!seenSessions.size) {
    fail('backupEmptyHistory')
  }
  if (skipped || recoveredSelections) {
    logEvent(
      'backup',
      'import.branches-checked',
      { recoveredSelections, skippedSessions: skipped, ...branchErrors },
      skipped ? 'warn' : 'info'
    )
  }
  if (skipped === seenSessions.size) {
    fail('backupInvalidBranches')
  }
  await staging.flush()
  const backfill = new Set<string>()
  for (const [id, sessions] of unresolved) {
    if (stored.get(id)) {
      for (const sessionId of sessions) {
        backfill.add(sessionId)
      }
    }
  }
  await db.updateStagingFileTypes(stored, backfill)
  report()
  return { skipped }
})
