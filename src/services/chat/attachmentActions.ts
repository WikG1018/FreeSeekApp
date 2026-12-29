import { ApiError } from '../api/client.js'
import { type MessageParam } from '../api/types.js'
import { extractFileIds, getFileErrorCode, getUploadErrorInfo } from '../api/errors.js'
import {
  cancelUpload,
  uploadAttachment,
  useUploads,
  localPdfRef,
  markAttachmentInvalid,
} from '../attachments.js'
import { isOversizedUpload, UnsupportedImageError } from '../image.js'
import { diagnosticError, logEvent } from '../diagnostics/log.js'
import * as db from './db.js'
import { allSessionMessages, mapSessionMessages } from './sessionData.js'
import { abortReason } from '../../utils/abort.js'
import {
  contextRounds,
  contextSummaryNote,
  estimatedFileTokens,
  estimatedTokens,
  type ContextRound,
} from './contextCompression.js'
import { positionedNotes } from './contextSummaryDetails.js'
import { isTaskReadable } from '../tasks/attachments.js'
import { documentTextFallback } from '../api/providerContent.js'
import { type InterruptedTurn } from './interruptedContext.js'
import {
  type AssistantMessage,
  type ContextSummary,
  type FileAttachment,
  type InheritedContext,
  type Message,
  type UserMessage,
} from './types.js'
import type { AttachmentActionsContext } from './store.js'

export type Request = {
  history: Message[]
  question: UserMessage
  /** Original files explicitly referenced across a summary boundary. Never persist on the new question. */
  recall?: FileAttachment[]
  excludedHistoryFiles?: ReadonlySet<string>
  searchMetadataOnly?: boolean
  withoutPictures?: boolean
  interrupted?: InterruptedTurn[]
  skipCompressionPreflight?: boolean
  prefix?: AssistantMessage
  /** 对话接续：置于请求上下文最前的继承轮次 */
  inherited?: InheritedContext | null
  /** 人设快照：prompt 覆盖默认 system 提示词 */
  persona?: { name: string; prompt: string } | null
  agentAttachments?: boolean
  taskLocalFiles?: boolean
}

export const createAttachmentActions = (context: AttachmentActionsContext) => {
  const { pendingFiles, updateSession, persist, loadBackupFile, getSession, getHistoryEpoch } =
    context

  /** 退避基数，第 n 次重试等待 2^n 倍；连续失败达到上限就放弃，把原始报错展示出来 */
  const FILE_RETRY_BASE_DELAY = 1000

  const agentFileScope = (
    request: Request,
    attachments: boolean,
    taskLocalFiles = false
  ): Request => {
    const withoutHistoricalFiles = (message: Message): Message =>
      message.role === 'user' && message.files.length ? { ...message, files: [] } : message
    const files = !attachments
      ? []
      : taskLocalFiles
        ? request.question.files.filter((file) => !isTaskReadable(file))
        : request.question.files
    return {
      ...request,
      agentAttachments: attachments,
      taskLocalFiles,
      history: request.history.map(withoutHistoricalFiles),
      question: { ...request.question, files },
      inherited: request.inherited && {
        ...request.inherited,
        messages: request.inherited.messages.map(withoutHistoricalFiles),
      },
    }
  }

  const localDocumentRetry = async (
    sessionId: string,
    request: Request,
    messages: MessageParam[],
    signal: AbortSignal,
    remainingTokens: number,
    required: number
  ) => {
    const referenced = new Set(
      messages.flatMap((message) =>
        message.role === 'user' && Array.isArray(message.content)
          ? message.content.flatMap((part) =>
              part.type === 'document' ? [part.source.file_id] : []
            )
          : []
      )
    )
    const texts = new Map<string, string>()
    const considered = new Set<string>()
    let bytes = 0
    const questions = [
      request.question,
      ...contextRounds(request.history, request.inherited).map(([user]) => user),
    ]
    for (const question of questions) {
      for (const file of question.files) {
        const id = file.serverId
        if (!id || !referenced.has(id) || considered.has(id)) {
          continue
        }
        considered.add(id)
        signal.throwIfAborted()
        try {
          const blob =
            pendingFiles.get(sessionId)?.find((item) => item.id === file.id)?.blob ??
            (await db.loadFile(file.id))
          const text = blob ? await documentTextFallback(file, blob, signal) : undefined
          if (!text) {
            continue
          }
          const added = new Blob([text]).size
          const increase = estimatedTokens(text) - estimatedFileTokens(file.size, false)
          if (bytes + added <= 4 * 1024 * 1024 && remainingTokens - increase >= 0) {
            texts.set(id, text)
            remainingTokens -= increase
            bytes += added
            if (texts.size >= required) {
              return texts
            }
          }
        } catch {
          signal.throwIfAborted()
        }
      }
    }
    return texts
  }

  const withSummaryText = (request: Request, summary?: ContextSummary): Request => {
    if (summary?.positioned && !summary.recentOnly) {
      const history = [...request.history]
      let question = request.question
      // Prepending in reverse keeps adjacent notes chronological at the same insertion point.
      for (const note of positionedNotes(summary).reverse()) {
        const index = note.index * 2
        const user = history[index]
        if (user?.role === 'user') {
          history[index] = { ...user, content: note.text + user.content }
        } else {
          question = { ...question, content: note.text + question.content }
        }
      }
      return { ...request, history, question }
    }
    const note = contextSummaryNote(summary)
    if (!note) {
      return request
    }
    // Keep the summary at user priority. The active persona remains the only system prompt.
    const withNote = (q: UserMessage) => ({ ...q, content: note + q.content })
    const first = request.history[0]
    return first?.role === 'user'
      ? { ...request, history: [withNote(first), ...request.history.slice(1)] }
      : { ...request, question: withNote(request.question) }
  }

  /** 把补传得到的 serverId 写回会话里所有引用同一附件的消息（编辑、重新生成会共用附件） */
  const saveServerIds = (sessionId: string, serverIds: Map<string, string>) => {
    if (serverIds.size === 0) {
      return
    }
    updateSession(sessionId, (session) =>
      mapSessionMessages(session, (message) =>
        message.role === 'user' && message.files.some((file) => serverIds.has(file.id))
          ? {
              ...message,
              files: message.files.map((file) => {
                const serverId = serverIds.get(file.id)
                return serverId === undefined
                  ? file
                  : { ...file, serverId, ...(file.isImage && { imageSizeChecked: true }) }
              }),
            }
          : message
      )
    )
    persist(sessionId)
  }

  const hasRemoteId = (file: FileAttachment) =>
    !!file.serverId && !file.serverId.startsWith('local:')

  const needsFilePreparation = (file: FileAttachment) =>
    hasRemoteId(file)
      ? file.isImage && !file.imageSizeChecked
      : file.serverId !== localPdfRef(file.id)

  /** undefined 保留已上传的副本，null 表示本机和服务端均无可用文件。 */
  const ensureServerId = async (
    apiKey: string,
    file: FileAttachment,
    signal: AbortSignal
  ): Promise<string | null | undefined> => {
    if (!needsFilePreparation(file)) {
      return undefined
    }
    if (hasRemoteId(file)) {
      // 旧版可能把超长原图直接上传。先保留现有 ID，直到新副本上传成功再替换。
      let original: Blob | undefined
      try {
        original = await loadBackupFile(file.id)
        if (!original) {
          return undefined
        }
        if (!(await isOversizedUpload(original, signal))) {
          return file.serverId
        }
      } catch (error) {
        signal.throwIfAborted()
        logEvent('upload', 'image.check-unavailable', diagnosticError(error), 'warn')
        return undefined
      }
      signal.throwIfAborted()
      logEvent('upload', 'image.legacy-resize', { bytes: original.size })
      return uploadAttachment(apiKey, file.id, original, file.name, true)
    }
    const task = useUploads.getState().tasks[file.id]
    if (
      task?.status === 'done' &&
      (!task.serverId.startsWith('local:') || task.serverId === localPdfRef(file.id))
    ) {
      return task.serverId
    }
    if (
      task?.status === 'error' &&
      ['uploadImageUnsupported', 'uploadParseFailed'].includes(task.error.key)
    ) {
      throw new ApiError('http', 'Failed to recognize the file', 400, task.error)
    }
    let blob: Blob | undefined
    try {
      blob = await loadBackupFile(file.id)
    } catch (error) {
      signal.throwIfAborted()
      logEvent('upload', 'original.read-failed', { fileId: file.id, ...diagnosticError(error) }, 'warn')
      throw new ApiError('protocol', { key: 'uploadLocalReadFailed' })
    }
    signal.throwIfAborted()
    if (!blob || (!blob.size && (file.isImage || file.size > 0))) {
      logEvent('upload', 'original.unavailable', { fileId: file.id, empty: !!blob }, 'warn')
      return null
    }
    return uploadAttachment(apiKey, file.id, blob, file.name, file.isImage)
  }

  /** 用会话里的最新消息替换请求快照：重传前会重置附件的 serverId，快照必须跟着更新 */
  const refreshRequest = (sessionId: string, request: Request): Request => {
    const session = getSession(sessionId)
    if (!session) {
      return request
    }
    const byId = new Map(allSessionMessages(session).map((message) => [message.id, message]))
    const pick = <T extends Message>(message: T): T =>
      (byId.get(message.id) as T | undefined) ?? message
    let question = pick(request.question)
    if (request.recall?.length && request.agentAttachments === undefined) {
      // A refresh after upload must retain the projected files and their new server IDs.
      const wanted = new Set(request.recall.map((file) => file.id))
      const files = new Map<string, FileAttachment>()
      for (const message of byId.values()) {
        if (message.role === 'user') {
          for (const file of message.files) {
            if (wanted.has(file.id)) {
              files.set(file.id, file)
            }
          }
        }
      }
      const recalled = request.recall.map((file) => {
        const source = files.get(file.id)
        if (!source) {
          throw new ApiError('protocol', { key: 'historyFileMissing', params: { file: file.name } })
        }
        return source
      })
      question = { ...question, files: [...question.files, ...recalled] }
    }
    // Searching a private photo does not give the model permission to see it.
    // Apply this after every refresh, including stale-file upload retries.
    if (request.withoutPictures) {
      question = { ...question, files: question.files.filter((f) => !f.isImage) }
    }
    if (request.searchMetadataOnly) {
      question = { ...question, files: [] }
    }
    // Apply exclusions after fetching the newest attachment IDs, including upload retries.
    const pickHistory = <T extends Message>(message: T): T => {
      const latest = pick(message)
      const excluded = request.excludedHistoryFiles
      if (
        latest.role !== 'user' ||
        !latest.files.length ||
        (!excluded?.size && !request.withoutPictures)
      ) {
        return latest
      }
      const files = latest.files.filter(
        (file) => !excluded?.has(file.id) && !(request.withoutPictures && file.isImage)
      )
      if (files.length === latest.files.length) {
        return latest
      }
      // A file-only turn must remain a valid user message even if all files were excluded.
      return {
        ...latest,
        files,
        content:
          latest.content.trim() || files.length
            ? latest.content
            : '[Earlier attachments excluded by the user.]',
      }
    }
    const refreshed: Request = {
      ...request,
      history: request.history.map(pickHistory),
      question,
      interrupted: request.interrupted?.map(([question, reply]) => [pickHistory(question), reply]),
      prefix: request.prefix,
      inherited: request.inherited
        ? { ...request.inherited, messages: request.inherited.messages.map(pickHistory) }
        : undefined,
      persona: request.persona,
    }
    return request.agentAttachments === undefined
      ? refreshed
      : agentFileScope(refreshed, request.agentAttachments, request.taskLocalFiles)
  }

  /**
   * 发送前补齐附件的 serverId。
   * - 本轮提问的附件并行补齐，任一失败则整体失败，已成功的照常写回，重试时复用成功结果；
   * - 只检查实际进入上下文的附件，从最近的消息往前补传缺失或超限的副本，
   *   网络、鉴权等失败阻止发送并允许重试；不可读文件仅从本次请求省略并明确提示。
   */
  const prepareFiles = async (
    sessionId: string,
    request: Request,
    context: ContextRound[],
    signal: AbortSignal,
    omitted: Map<string, FileAttachment>,
    apiKey: string
  ) => {
    signal.throwIfAborted()
    const epoch = getHistoryEpoch()
    const serverIds = new Map<string, string>()
    const historical = new Map<string, string>()
    const flushHistory = () => {
      if (historical.size && epoch === getHistoryEpoch()) {
        saveServerIds(sessionId, historical)
        historical.clear()
      }
    }
    // 停止生成立即生效；上传本身不取消（输入框与其他消息可能共用同一任务），完成后照常写回 serverId
    let onAbort: () => void = () => {}
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(abortReason(signal))
      signal.addEventListener('abort', onAbort, { once: true })
    })
    try {
      const uploads = Promise.allSettled(
        request.question.files.map(async (file) => {
          if (omitted.has(file.id)) {
            return
          }
          const serverId = await ensureServerId(apiKey, file, signal)
          if (serverId === undefined) {
            return
          }
          if (serverId) {
            serverIds.set(file.id, serverId)
          } else if (request.recall?.some((item) => item.id === file.id)) {
            // The caller reports an explicitly requested historical file by its local name.
            omitted.set(file.id, file)
          } else {
            // Never forward the edited caption alone when the user still sees an attached photo.
            throw new ApiError('protocol', { key: 'uploadLocalReadFailed' })
          }
        })
      )
      void uploads.then(() => {
        if (epoch === getHistoryEpoch()) {
          saveServerIds(sessionId, serverIds)
        }
      })
      const results = await Promise.race([uploads, aborted])
      const failed = results.find((result) => result.status === 'rejected')
      if (failed) {
        throw failed.reason
      }

      const pending = new Map<string, FileAttachment>()
      for (const [user] of [...context].reverse()) {
        for (const file of user.files) {
          if (
            needsFilePreparation(file) &&
            !serverIds.has(file.id) &&
            !pending.has(file.id) &&
            !omitted.has(file.id)
          ) {
            pending.set(file.id, file)
          }
        }
      }
      for (const file of pending.values()) {
        signal.throwIfAborted()
        try {
          const serverId = await Promise.race([ensureServerId(apiKey, file, signal), aborted])
          if (serverId === undefined) {
            continue
          }
          if (serverId) {
            historical.set(file.id, serverId)
          } else {
            omitted.set(file.id, file)
          }
        } catch (error) {
          signal.throwIfAborted()
          if (
            error instanceof UnsupportedImageError ||
            getUploadErrorInfo(error)?.code === 'parseFailed'
          ) {
            omitted.set(file.id, file)
            logEvent(
              'chat',
              'attachment.omitted',
              { fileId: file.id, reason: 'invalid-file', ...diagnosticError(error) },
              'warn'
            )
          } else {
            // 鉴权、余额、限流与网络故障必须可恢复，不能悄悄把附件从上下文里省掉。
            throw error
          }
        }
      }

      // 一轮只写回一次，避免检查大量旧图片时重复遍历和保存整段历史。
      flushHistory()
      // 用补齐后的会话重新取历史与提问，保证请求里都是 serverId
      const fresh = refreshRequest(sessionId, request)
      const filter = <T extends Message>(message: T): T => {
        if (message.role !== 'user') {
          return message
        }
        const files = message.files.filter((file) => !omitted.has(file.id))
        const partial = message.id !== fresh.question.id && files.length < message.files.length
        return {
          ...message,
          files,
          content: partial
            ? '[Earlier attachment unavailable. Use the previous answer only as context.]\n' +
              message.content
            : message.content,
        }
      }
      return {
        ...fresh,
        history: fresh.history.map(filter),
        question: filter(fresh.question),
        interrupted: fresh.interrupted?.map(
          ([question, reply]): InterruptedTurn => [filter(question), reply]
        ),
        inherited: fresh.inherited
          ? { ...fresh.inherited, messages: fresh.inherited.messages.map(filter) }
          : undefined,
      }
    } finally {
      signal.removeEventListener('abort', onAbort)
      flushHistory()
    }
  }

  /** 把命中的附件 serverId 清空（下次发送前会重新上传），返回受影响的本地附件 id */
  const resetAttachmentServerIds = (sessionId: string, serverIds: Set<string>): string[] => {
    const session = getSession(sessionId)
    if (!session || serverIds.size === 0) {
      return []
    }
    const localIds: string[] = []
    const updated = mapSessionMessages(session, (message) => {
      if (message.role !== 'user') {
        return message
      }
      let changed = false
      const files = message.files.map((file) => {
        if (!file.serverId || !serverIds.has(file.serverId)) {
          return file
        }
        localIds.push(file.id)
        changed = true
        return { ...file, serverId: null, imageSizeChecked: undefined }
      })
      return changed ? { ...message, files } : message
    })
    if (localIds.length === 0) {
      return []
    }
    updateSession(sessionId, () => updated)
    // 上传任务里可能还留着同一个失效的 serverId，清掉后 ensureServerId 才会重新上传
    localIds.forEach(cancelUpload)
    persist(sessionId)
    return localIds
  }

  const rejectedBlock = (message: string, sent: MessageParam[]) => {
    const position = /messages\.(\d+)\.content\.(\d+)/i.exec(message)
    if (!position) {
      return undefined
    }
    const at = (row?: MessageParam) =>
      row?.role === 'user' && Array.isArray(row.content) ? row.content[Number(position[2])] : undefined
    const index = Number(position[1])
    // Some responses number only user/assistant rows, ignoring latest_reminder.
    return at(sent[index]) ?? at(sent.filter((row) => row.role !== 'latest_reminder')[index])
  }

  /** Use the actual transmitted block order, including inserted text, interrupted turns and
   * tool replies. A position-only error must not invalidate every other attachment. */
  const reuploadInvalidatedFiles = (
    sessionId: string,
    sentMessages: MessageParam[] | null,
    error: unknown,
    imagesOnly = false
  ): boolean => {
    if (!sentMessages || !(error instanceof ApiError) || (!imagesOnly && !getFileErrorCode(error))) {
      return false
    }
    const sent = new Set<string>()
    for (const message of sentMessages) {
      if (message.role !== 'user' || !Array.isArray(message.content)) {
        continue
      }
      for (const part of message.content) {
        if ((part.type === 'image' || (!imagesOnly && part.type === 'document')) && part.source.type === 'file') {
          sent.add(part.source.file_id)
        }
      }
    }
    const mentioned = extractFileIds(error.message)
    const position = rejectedBlock(error.message, sentMessages)
    let targets = sent
    if (mentioned.length) {
      targets = new Set(mentioned.filter((id) => sent.has(id)))
    } else if (position?.type === 'document' || position?.type === 'image') {
      const source = position.source
      targets = new Set(source.type === 'file' && sent.has(source.file_id) ? [source.file_id] : [])
    } else if (/messages\.\d+\.content\.\d+/i.test(error.message) && sent.size > 1) {
      // The server provided a location, but this payload cannot be matched unambiguously.
      return false
    }
    const changed = resetAttachmentServerIds(sessionId, targets).length
    logEvent('upload', 'reference.expired', {
      count: sent.size, targetCount: targets.size, changed,
      scope: mentioned.length ? 'named' : position ? 'position' : 'sent',
    }, 'warn')
    return changed > 0
  }

  /** Locate the exact image named by the server, including a locally rendered PDF page. */
  const blamedImage = (error: unknown, sentMessages: MessageParam[] | null) => {
    if (!(error instanceof Error) || !sentMessages) {
      return null
    }
    const block = rejectedBlock(error.message, sentMessages)
    return block?.type === 'image' ? block.source : null
  }

  /**
   * 「图片不被接受」自愈：先按报错定位到具体哪张，只重置它；
   * 同一张第二次被点名时，仅允许省略历史附件。本轮附件未读成功时不要只发文字。
   * 定位失败时退一次「全部重置」。返回是否需要重试。
   */
  const healUnsupportedImage = (
    sessionId: string,
    request: Request,
    error: unknown,
    sentMessages: MessageParam[] | null,
    heal: { ids: Set<string>; fallback: boolean; omitted: Map<string, FileAttachment> }
  ): boolean => {
    const blamed = blamedImage(error, sentMessages)
    if (blamed?.type === 'base64') {
      return false
    }
    const id = blamed?.file_id
    if (id) {
      const session = getSession(sessionId)
      const hit = (session ? allSessionMessages(session) : [])
        .filter((message): message is UserMessage => message.role === 'user')
        .flatMap((message) => message.files)
        .find((file) => file.serverId === id)
      if (!hit) {
        return false
      }
      if (heal.ids.has(hit.id)) {
        resetAttachmentServerIds(sessionId, new Set([id]))
        markAttachmentInvalid(hit.id)
        if (request.question.files.some((file) => file.id === hit.id)) {
          return false
        }
        heal.omitted.set(hit.id, hit)
        logEvent(
          'chat',
          'attachment.omitted',
          { fileId: hit.id, reason: 'server-rejected-image' },
          'warn'
        )
      } else {
        heal.ids.add(hit.id)
        resetAttachmentServerIds(sessionId, new Set([id]))
      }
      return true
    }
    if (heal.fallback) {
      return false
    }
    heal.fallback = true
    return reuploadInvalidatedFiles(sessionId, sentMessages, error, true)
  }

  /** 重传前的退避等待；停止生成时立即返回，由调用方按已停止收尾 */
  const waitForRetry = (attempt: number, signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      function onAbort() {
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(
        () => {
          signal.removeEventListener('abort', onAbort)
          resolve()
        },
        FILE_RETRY_BASE_DELAY * 2 ** attempt
      )
      signal.addEventListener('abort', onAbort, { once: true })
    })

  return {
    agentFileScope,
    refreshRequest,
    prepareFiles,
    withSummaryText,
    localDocumentRetry,
    reuploadInvalidatedFiles,
    waitForRetry,
    healUnsupportedImage,
  }
}
