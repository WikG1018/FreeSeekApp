import { createId } from '../../../utils/id.js'
import { addStagingSessions, saveStagingDiskFile, saveStagingFiles, type StoredFile } from '../db.js'
import type { Session } from '../types.js'
import { prepareDiskOriginals, writeDiskOriginal } from '../historyFiles.js'
import { readEntry, type ArchiveEntry } from './zipReader.js'

export const useDiskForArchive = async (expandedBytes: number) =>
  expandedBytes >= 512 * 1024 * 1024 && (await prepareDiskOriginals())

// 按数量与未压缩字节双重限制。大记录单独提交，不把整个备份留在内存。
const createBatch = <T>(count: number, limit: number, write: (items: T[]) => Promise<void>) => {
  let items: T[] = []
  let bytes = 0
  const flush = async () => {
    if (items.length) {
      await write(items)
      items = []
      bytes = 0
    }
  }
  const reserve = async (size: number) => {
    if (bytes + size > limit) {
      await flush()
    }
  }
  return {
    flush,
    reserve,
    add: async (item: T, size: number) => {
      await reserve(size)
      items.push(item)
      bytes += size
      if (items.length >= count || bytes >= limit) {
        await flush()
      }
    },
  }
}

export const createArchiveStaging = () => {
  const sessions = createBatch<Session>(32, 2 * 1024 * 1024, addStagingSessions)
  const files = createBatch<StoredFile>(16, 4 * 1024 * 1024, saveStagingFiles)
  return {
    sessions,
    files,
    flush: async () => {
      await files.flush()
      await sessions.flush()
    },
  }
}

type MimeType = string | ((prefix: Uint8Array) => string)

export const stageArchiveFile = async (
  entry: ArchiveEntry,
  id: string,
  mimeType: MimeType,
  onRead: (bytes: number, total: number) => void,
  useDisk: boolean,
  batch?: ReturnType<typeof createArchiveStaging>['files']
): Promise<string> => {
  if (!useDisk) {
    await batch?.reserve(entry.size)
    const blob = await readEntry(entry, onRead, mimeType)
    const type = blob.type
    const file = { id, blob }
    if (batch) {
      await batch.add(file, blob.size)
    } else {
      await saveStagingFiles([file])
    }
    return type
  }

  const stream = entry.stream[Symbol.asyncIterator]()
  const buffered: Uint8Array[] = []
  let type = typeof mimeType === 'string' ? mimeType : ''
  try {
    if (typeof mimeType === 'function') {
      const prefix = new Uint8Array(16)
      let length = 0
      while (length < prefix.length) {
        const next = await stream.next()
        if (next.done) {
          break
        }
        buffered.push(next.value)
        const fragment = next.value.subarray(0, prefix.length - length)
        prefix.set(fragment, length)
        length += fragment.length
      }
      type = mimeType(prefix.subarray(0, length))
    }
    const contents = async function* () {
      yield* buffered
      for (;;) {
        const next = await stream.next()
        if (next.done) {
          return
        }
        yield next.value
      }
    }
    const original = { key: createId(), size: entry.size, type }
    // Record it before writing so a later import can clean up after interruption.
    await saveStagingDiskFile(id, original)
    await writeDiskOriginal(original, contents(), onRead)
    return type
  } finally {
    await stream.return?.()
  }
}
