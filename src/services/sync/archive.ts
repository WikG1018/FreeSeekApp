import { createId } from '../../utils/id.js'
import * as db from '../chat/db.js'
import { BackupError } from '../chat/history/errors.js'
import { blobChunks, jsonBlob } from '../chat/history/jsonBlob.js'
import { readDiskOriginal } from '../chat/historyFiles.js'
import {
  importNativeEntries,
  planNativeArchive,
  portableSession,
  readNativeManifest,
  remapArchivedAttachments,
} from '../chat/history/nativeArchive.js'
import { MANIFEST_PATH } from '../chat/history/paths.js'
import { readJsonEntry } from '../chat/history/readJson.js'
import { useDiskForArchive } from '../chat/history/stageArchiveFile.js'
import { ArchiveError, archiveSize, isZipFile, readArchive } from '../chat/history/zipReader.js'
import { ArchiveLimitError, writeArchive } from '../chat/history/zipWriter.js'
import { allSessionMessages, mapSessionFileIds, mapSessionMessages, messageFiles } from '../chat/sessionData.js'
import { conversationBusyForSync, mergeHistory, useChatStore } from '../chat/store.js'
import type { Message, Session } from '../chat/types.js'
import { useNativeGoalActivity } from '../tasks/goalBridge.js'
import { ConversationBusy, hash, hex, isObject, maxBytes } from './common.js'

type Failure = 'SYNC_BUSY' | 'SYNC_CHANGED' | 'SYNC_INVALID' | 'SYNC_INCOMPLETE' | 'SYNC_STORAGE' | 'SYNC_TOO_LARGE'
class SyncFailure extends Error {}
const fail = (code: Failure): never => { throw new SyncFailure(code) }

const checked = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    const state = useChatStore.getState()
    if (!state.ready || state.importingHistory) {
      fail('SYNC_BUSY')
    }
    if (state.initError || state.historyMissing) {
      fail('SYNC_STORAGE')
    }
    return await work()
  } catch (error) {
    if (error instanceof SyncFailure || error instanceof ConversationBusy) {
      throw error
    }
    if (error instanceof ArchiveLimitError) {
      return fail('SYNC_TOO_LARGE')
    }
    if (error instanceof ArchiveError) {
      return fail('SYNC_INCOMPLETE')
    }
    if (error instanceof BackupError) {
      switch (error.key) {
        case 'backupOtherTabBusy':
        case 'backupHistoryBusy': return fail('SYNC_BUSY')
        case 'backupConversationBusy': throw new ConversationBusy()
        case 'backupMergeChanged': return fail('SYNC_CHANGED')
        case 'backupJsonTooLarge':
        case 'backupSessionJsonTooLarge': return fail('SYNC_TOO_LARGE')
        case 'backupInvalidVersion':
        case 'backupNewerVersion': return fail('SYNC_INVALID')
        case 'backupIncomplete': return fail('SYNC_INCOMPLETE')
      }
    }
    return fail('SYNC_STORAGE')
  }
}

const assertId = (id: string) => {
  if (typeof id !== 'string' || !id || id.length > 512 || id.includes('\0') ||
    id === '.' || id === '..' || Object.hasOwn(Object.prototype, id)) {
    fail('SYNC_INVALID')
  }
}

const assertIdle = (id: string) => {
  if (conversationBusyForSync(id) || useNativeGoalActivity.getState().sessionId === id) {
    throw new ConversationBusy()
  }
}

const assertRevision = async (id: string, revision: string | null) => {
  if (await db.syncConversationRevision(id) !== revision) {
    fail('SYNC_CHANGED')
  }
  assertIdle(id)
}

// 另一个窗口或后台任务可能已经把进行中的回复写进数据库，本窗口的状态表未必包含它。
const loadIdleConversation = async (id: string) => {
  const saved = await db.loadSession(id)
  if (!saved || saved.id !== id) {
    return fail('SYNC_CHANGED')
  }
  // Planning uses prior drafts to reconstruct the revision chain. A draft
  // followed by a user turn is historical, even in chats saved by old clients.
  for (const [index, message] of saved.messages.entries()) {
    if (message.role !== 'assistant') {
      continue
    }
    const task = message.task
    const next = saved.rootMessageId === undefined ? saved.messages[index + 1]?.id : message.selectedChildId
    const run = task?.run
    if (message.status === 'pending' || message.status === 'streaming' ||
      task?.pendingMcp || task?.pendingRuntime || run?.requestInFlight ||
      run?.status === 'running' || run?.status === 'planning' ||
      (!next && (run?.status === 'awaiting-review' || run?.status === 'awaiting-input'))) {
      throw new ConversationBusy()
    }
    if (task?.artifactSyncPending) {
      fail('SYNC_INCOMPLETE')
    }
  }
  return saved
}

// 只迁移历史内容。远端上传编号、共享工程、工具授权、运行检查点和待执行操作均属于原设备。
const detached = (session: Session, targetId: string): Session => {
  const contents = mapSessionMessages(session, (message) => {
    if (message.role === 'user') {
      return {
        ...message,
        memoryPermit: undefined,
        files: message.files.map((file) => {
          const copy = { ...file, serverId: null }
          delete copy.imageSizeChecked
          return copy
        }),
      }
    }
    if (message.status === 'pending' || message.status === 'streaming') {
      return fail('SYNC_INCOMPLETE')
    }
    const reply = {
      ...message,
      agent: undefined,
      systemPrompt: message.agent ? undefined : message.systemPrompt,
      latestReminder: undefined,
      memoryUse: undefined,
    }
    const task = message.task
    if (!task) {
      return reply
    }
    return {
      ...reply,
      task: {
        plan: task.plan,
        steps: task.steps,
        artifacts: task.artifacts,
        warning: task.warning,
      },
    }
  })
  return {
    ...contents,
    id: targetId,
    ...(targetId !== session.id && { usageOriginId: session.usageOriginId ?? session.id }),
    title: targetId === session.id ? session.title : session.title + '（副本）',
    workspaceId: undefined,
    agent: undefined,
    agentRunMode: undefined,
  }
}

const originalSizes = (session: Session) => {
  const sizes = new Map<string, number>()
  const add = ({ id, size }: { id: string; size: number }) => {
    if (!Number.isSafeInteger(size) || size < 0 || (sizes.has(id) && sizes.get(id) !== size)) {
      fail('SYNC_INCOMPLETE')
    }
    sizes.set(id, size)
  }
  for (const message of allSessionMessages(session)) {
    messageFiles(message).forEach(add)
  }
  for (const role of [...session.voiceRoles ?? [], ...session.inherited?.voiceRoles ?? []]) {
    if (role.voiceSample) {
      add(role.voiceSample)
    }
  }
  return sizes
}

export async function inventory() {
  return checked(db.syncHistoryIndex)
}

export async function exportOne(id: string, revision: string): Promise<Blob> {
  return checked(async () => {
    assertId(id)
    await assertRevision(id, revision)
    const saved = await loadIdleConversation(id)
    const session = portableSession(detached(saved, id))
    const sizes = originalSizes(session)
    const entries = await planNativeArchive([session], async (fileId) => {
      const original = await db.loadFile(fileId).catch(() => undefined)
      if (!original || sizes.get(fileId) !== original.size) {
        return fail('SYNC_INCOMPLETE')
      }
      return original
    }, undefined, undefined, { conversationOnly: true, includeWorkspaces: false })
    if (entries.reduce((sum, { source }) => sum + source.size, 0) > maxBytes) {
      fail('SYNC_TOO_LARGE')
    }
    const blob = await writeArchive(entries.map(({ name, source }) => ({ name, blob: source })))
    if (blob.size > maxBytes) {
      fail('SYNC_TOO_LARGE')
    }
    await assertRevision(id, revision)
    return blob
  })
}

const openSingle = async (blob: Blob, sourceId?: string) => {
  if (!(blob instanceof Blob)) {
    fail('SYNC_INVALID')
  }
  if (blob.size > maxBytes) {
    fail('SYNC_TOO_LARGE')
  }
  const file = new File([blob], 'conversation.zip')
  if (!await isZipFile(file)) {
    fail('SYNC_INVALID')
  }
  const { total, expandedBytes } = await archiveSize(file)
  if (expandedBytes > maxBytes) {
    fail('SYNC_TOO_LARGE')
  }
  const entries = readArchive(file, (path) => path === MANIFEST_PATH ? 0 : 1)
  const head = await entries.next()
  if (head.done || head.value.path !== MANIFEST_PATH) {
    return fail('SYNC_INVALID')
  }
  const raw = await readJsonEntry(head.value)
  const manifest = readNativeManifest(raw)
  if (manifest.partial) {
    fail('SYNC_INCOMPLETE')
  }
  if (!manifest.conversationOnly || manifest.sessions.length !== 1 ||
    (sourceId !== undefined && manifest.sessions[0] !== sourceId) ||
    manifest.workspaces?.length || !isObject(raw) || Object.keys(raw).some((key) =>
      !['freeseek_backup_version', 'sessions', 'splitSessions', 'files', 'conversationOnly'].includes(key)
    )) {
    fail('SYNC_INVALID')
  }
  assertId(manifest.sessions[0])
  return { manifest, entries, total, expandedBytes }
}

// 按固定字节数分块。ZIP 的时间戳、压缩方式和解压器吐出的块大小都不参与比较。
const fingerprintBytes = async (source: AsyncIterable<Uint8Array>, size: number) => {
  const block = new Uint8Array(Math.min(size || 1, 1024 * 1024))
  const sums: string[] = []
  let length = 0
  const flush = async () => {
    sums.push(hex(new Uint8Array(await crypto.subtle.digest('SHA-256', block.subarray(0, length)))))
    length = 0
  }
  for await (const chunk of source) {
    for (let offset = 0; offset < chunk.length;) {
      const take = Math.min(block.length - length, chunk.length - offset)
      block.set(chunk.subarray(offset, offset + take), length)
      offset += take
      length += take
      if (length === block.length) {
        await flush()
      }
    }
  }
  if (length) {
    await flush()
  }
  return hash(sums.join(''))
}

/** 只读校验整包。按首次引用顺序重编号原件，保留角色、分支、正文、标题及真实文件内容的差异。 */
export async function archiveFingerprint(blob: Blob, asCopyId?: string): Promise<string> {
  return checked(async () => {
    if (asCopyId !== undefined) {
      assertId(asCopyId)
    }
    const { entries, manifest, total } = await openSingle(blob)
    const files = new Map<string, string>()
    let contents: string | undefined
    let sizes = new Map<string, number>()
    await importNativeEntries(entries, manifest, total, false, (id) => id, undefined, {
      session: async (session) => {
        sizes = originalSizes(session)
        const names = new Map([...sizes.keys()].map((id, index) => [id, 'original-' + index]))
        const canonical = remapArchivedAttachments(
          detached(session, asCopyId ?? session.id), (id) => names.get(id) ?? 'external-' + id
        )
        const body = jsonBlob(canonical)
        contents = await fingerprintBytes(blobChunks(body), body.size)
      },
      file: async (entry, id) => {
        files.set(id, await fingerprintBytes(entry.stream, entry.size))
      },
    })
    const declared = new Map(manifest.files.map((file) => [file.id, file]))
    const originals = [...sizes].map(([id, size]) => {
      const file = declared.get(id)
      if (!file || file.size !== size || !files.has(id)) {
        return fail('SYNC_INCOMPLETE')
      }
      return [size, file.type, files.get(id)]
    })
    return hash(JSON.stringify([contents, originals]))
  })
}

// 比较经过归档校验的 JSON，避免为超长回复再分配两份完整的序列化字符串。
const sameContent = (left: unknown, right: unknown): boolean => {
  if (left === right) {
    return true
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((value, i) => sameContent(value, right[i]))
  }
  if (!isObject(left) || !isObject(right)) {
    return false
  }
  const keys = Object.keys(left).filter((key) => left[key] !== undefined)
  return keys.length === Object.keys(right).filter((key) => right[key] !== undefined).length &&
    keys.every((key) => Object.hasOwn(right, key) && sameContent(left[key], right[key]))
}

// 同一条会话回到原设备时，只从原设备接回私有字段。工程与助手不能跟随复用的消息 ID 转移。
const restoreLocalFields = async (local: Session, incoming: Session): Promise<Session> => {
  const messages = allSessionMessages(local)
  const linked = local.workspaceId || local.agent || messages.some((m) => m.role === 'assistant' &&
    (m.agent || m.task?.project || m.task?.workspaceId || m.task?.run || m.task?.usedPackages))
  if (local.createdAt !== incoming.createdAt || (local.mode ?? 'chat') !== (incoming.mode ?? 'chat') ||
    local.inherited?.fromId !== incoming.inherited?.fromId) {
    return linked ? fail('SYNC_CHANGED') : incoming
  }
  if (!linked && !local.agentRunMode &&
    !messages.some((m) => m.role === 'user'?m.memoryPermit:(m.latestReminder || m.memoryUse))) {
    return incoming
  }
  // 选中的下一条分支和原件的本地编号可以改变，已有消息的正文与原件内容必须仍能对上。
  const comparable = (session: Session) =>
    mapSessionFileIds(portableSession(detached(session, session.id)), () => '')
  const before = comparable(local)
  const after = comparable(incoming)
  const previous = new Map<Message, Message>()
  const originals = new Map<string, string>()
  const match = (old: Message[], next: Message[], left: Message[], right: Message[]) => {
    const indices = new Map(next.map(({ id }, index) => [id, index]))
    if (indices.size !== next.length) {
      fail('SYNC_INVALID')
    }
    for (const [i, prior] of old.entries()) {
      const j = indices.get(prior.id)
      if (j === undefined || !sameContent(
        { ...left[i], selectedChildId: undefined }, { ...right[j], selectedChildId: undefined }
      )) {
        if (linked) {
          fail('SYNC_CHANGED')
        }
        continue
      }
      previous.set(next[j], prior)
      if (linked) {
        const files = messageFiles(next[j])
        messageFiles(prior).forEach(({ id }, index) => {
          const mapped = files[index].id
          if (originals.has(id) && originals.get(id) !== mapped) {
            fail('SYNC_CHANGED')
          }
          originals.set(id, mapped)
        })
      }
    }
  }
  match(local.messages, incoming.messages, before.messages, after.messages)
  match(local.inherited?.messages ?? [], incoming.inherited?.messages ?? [],
    before.inherited?.messages ?? [], after.inherited?.messages ?? [])
  for (const [old, next] of originals) {
    const source = await db.loadFile(old)
    const record = await db.vaultOriginal(next, true)
    if (!source || !record) {
      return fail('SYNC_INCOMPLETE')
    }
    const staged = 'disk' in record ? await readDiskOriginal(record.disk) : record.blob
    if (source.size !== staged.size ||
      await fingerprintBytes(blobChunks(source), source.size) !== await fingerprintBytes(blobChunks(staged), staged.size)) {
      fail('SYNC_CHANGED')
    }
  }
  const restored = mapSessionMessages(incoming, (message) => {
    const prior = previous.get(message)
    if(message.role==='user'&&prior?.role==='user'&&prior.memoryPermit){return {...message,memoryPermit:prior.memoryPermit}}
    if (message.role !== 'assistant' || prior?.role !== 'assistant') {
      return message
    }
    return {
      ...message,
      latestReminder: prior.latestReminder,
      memoryUse: prior.memoryUse,
      agent: prior.agent,
      systemPrompt: prior.systemPrompt,
      task: linked ? prior.task : message.task,
    }
  })
  return mapSessionFileIds({
    ...restored, workspaceId: local.workspaceId, agent: local.agent, agentRunMode: local.agentRunMode,
  }, (id) => originals.get(id) ?? id)
}

export async function importOne(
  blob: Blob,
  sourceId: string,
  targetId: string,
  expectedRevision: string | null,
  background?: AbortSignal
): Promise<string> {
  return checked(async () => {
    assertId(sourceId)
    assertId(targetId)
    if (sourceId !== targetId && expectedRevision !== null) {
      fail('SYNC_INVALID')
    }
    const { manifest, entries, total, expandedBytes } = await openSingle(blob, sourceId)
    await assertRevision(targetId, expectedRevision)
    const local = expectedRevision === null ? undefined : await loadIdleConversation(targetId)
    const expected: db.ExpectedConversation = { id: targetId, revision: expectedRevision, background }
    const result = await mergeHistory(
      async (reserved) => {
        const assigned = new Map<string, string>()
        const mapFileId = (id: string) => {
          if (!reserved.has(id)) {
            return id
          }
          const next = assigned.get(id) ?? createId()
          assigned.set(id, next)
          return next
        }
        const disk = await useDiskForArchive(expandedBytes)
        let incoming: Session | undefined
        await importNativeEntries(entries, manifest, total, disk, mapFileId, undefined, {
          session: async (session) => {
            const sizes = originalSizes(session)
            if (manifest.files.some(({ id, size }) => sizes.get(mapFileId(id)) !== size)) {
              return fail('SYNC_INCOMPLETE')
            }
            incoming = detached(session, targetId)
          },
        })
        if (!incoming) {
          return fail('SYNC_INCOMPLETE')
        }
        const restored = local ? await restoreLocalFields(local, incoming) : incoming
        // restoreLocalFields has verified all linked task messages and originals.
        expected.preserveReminder = !!local && local.createdAt === restored.createdAt &&
          (local.mode ?? 'chat') === (restored.mode ?? 'chat') &&
          local.inherited?.fromId === restored.inherited?.fromId
        await db.addStagingSession(restored)
      },
      async () => {
        if (background?.aborted) { fail('SYNC_BUSY') }
        await assertRevision(targetId, expectedRevision)
        return new Set([targetId])
      },
      db.reconcileHistoryWorkspaces,
      undefined,
      { expected }
    )
    return result?.appliedRevision ?? fail('SYNC_CHANGED')
  })
}
