import { createId } from '../../utils/id.js'
import { logEvent } from '../diagnostics/log.js'
import { appendBranch, getVisibleMessages } from './branches.js'
import * as db from './db.js'
import {
  clearDraft,
  clearQueuedDraft,
  editPendingDraft,
  getDraft,
  prepareDraftMessage,
} from './drafts.js'
import type {
  PendingSend,
  PendingSendMove,
  PendingSendRecord,
  SendQueue,
  SendQueuePause,
} from './pendingSend.js'
import {
  applicableSummary,
  contextInputBudget,
  contextRounds,
  describeCompressionFailure,
  estimateContextHistory,
  estimatedSystemTokens,
  estimatedUserTokens,
} from './contextCompression.js'
import { useAssistantLibrary } from '../assistants/library.js'
import { memoryPermit } from '../assistants/automatic.js'
import { type AgentGoalDraft } from '../tasks/runState.js'
import {
  activeConnectionRef,
  resolveConnection,
  useProviders,
  ProviderConfigError,
  type ModelSelection,
} from '../providers.js'
import { type AssistantMessage, type Message, type Session, type UserMessage } from './types.js'
import type { SendQueueContext } from './store.js'

export type QueuedDispatch = {
  item: PendingSend
  originals: db.StoredFile[]
  move: PendingSendMove
  mode: 'ask' | 'send'
}

export const createSendQueueActions = (context: SendQueueContext) => {
  const {
    get,
    deletingSessions,
    getSession,
    updateSendQueue,
    queueWrites,
    queueAdmissions,
    set,
    updateSession,
    getStreamController,
    contextWrites,
    latestCompressionSuggestion,
    captureMemory,
    streamReply,
    submitMessage,
    replySystemPrompt,
    retryContextReply,
    compressSession,
  } = context
  const pendingRecordFor = (
    sessionId: string,
    items: PendingSend[]
  ): PendingSendRecord | undefined =>
    items.length ? { sessionId, revision: createId(), items } : undefined

  const pendingQueueBlocked = (id: string) =>
    !get().ready || get().importingHistory || deletingSessions.has(id) || !getSession(id)

  const pauseSendQueue = (id: string, pause: SendQueuePause) => {
    if (pendingQueueBlocked(id)) {
      return
    }
    updateSendQueue(id, (queue) => ({ ...queue, pause }))
    logEvent('chat', 'send-queue.paused', {
      sessionId: id,
      reason: pause.kind,
      localKey: pause.detail?.key,
      count: get().sendQueues.get(id)?.saved?.items.length ?? 0,
    })
  }

  const runQueueWrite = (id: string, write: () => Promise<void>) => {
    if (pendingQueueBlocked(id) || queueWrites.has(id) || queueAdmissions.has(id)) {
      return
    }
    updateSendQueue(id, (queue) => ({ ...queue, working: true, error: undefined }))
    let saved = false
    const task = Promise.resolve()
      .then(write)
      .then(() => {
        saved = true
      })
      .catch(async (error: unknown) => {
        db.reportStorageError('save pending send')(error)
        if (!pendingQueueBlocked(id) && error instanceof db.ChangedSessionError) {
          try {
            const saved = (await db.loadPendingSends()).find((item) => item.sessionId === id)
            updateSendQueue(id, (queue) => ({
              ...queue,
              saved,
              pause: saved ? { kind: 'restored' } : undefined,
              editing: saved?.items.some((item) => item.id === queue.editing)
                ? queue.editing
                : undefined,
            }))
          } catch (readError) {
            db.reportStorageError('refresh pending sends')(readError)
          }
        }
        updateSendQueue(id, (queue) => ({ ...queue, error: { key: 'sendQueueSaveFailed' } }))
      })
      .finally(() => {
        queueWrites.delete(id)
        updateSendQueue(id, (queue) => ({ ...queue, working: undefined }))
        if (saved) {
          schedulePendingSend(id)
        }
      })
    queueWrites.set(id, task)
    return task
  }

  const beginPendingAdmission = (
    current: Session,
    history: Message[],
    question: UserMessage,
    reply: AssistantMessage,
    queued: QueuedDispatch
  ) => {
    const id = current.id
    const controller = new AbortController()
    const updatedAt = question.createdAt
    const next = {
      ...appendBranch(current, history.at(-1)?.id ?? null, [question, reply]),
      updatedAt,
    }
    db.continueSessionEdit(current, next)
    set((state) => ({ streaming: { ...state.streaming, [id]: controller } }))
    const admission = Promise.resolve().then(async () => {
      let admitted = false
      try {
        if (controller.signal.aborted || pendingQueueBlocked(id)) {
          pauseSendQueue(id, { kind: 'reply', detail: { key: 'sendQueueReplyStopped' } })
          return
        }
        // The destination message, its originals and removal of the pending item share one commit.
        await db.saveEditedSession(next, queued.originals, false, undefined, queued.move)
        admitted = true
        updateSession(id, (session) => ({
          ...session,
          messages: next.messages,
          rootMessageId: next.rootMessageId,
          updatedAt,
        }))
        updateSendQueue(id, (queue) => ({ ...queue, saved: queued.move.after, error: undefined }))
        logEvent('chat', 'send-queue.admitted', {
          sessionId: id,
          messageId: question.id,
          replyId: reply.id,
          fileCount: queued.originals.length,
        })
      } catch (error) {
        db.reportStorageError('send queued message')(error)
        pauseSendQueue(id, {
          kind: 'storage',
          detail: {
            key:
              error instanceof db.ChangedSessionError ? 'sendQueueChanged' : 'sendQueueSaveFailed',
          },
        })
      } finally {
        queueAdmissions.delete(id)
        if (!admitted && getStreamController(id) === controller) {
          set((state) => ({
            streaming: Object.fromEntries(
              Object.entries(state.streaming).filter(([key]) => key !== id)
            ),
          }))
        }
      }
      if (!admitted) {
        return
      }
      if (pendingQueueBlocked(id)) {
        controller.abort()
      } else if (!controller.signal.aborted) {
        captureMemory(id, question, history.filter(({ role }) => role === 'user').length + 1)
      }
      void streamReply(
        id,
        reply,
        {
          history,
          question,
          inherited: current.inherited,
          persona: current.persona,
        },
        queued.mode,
        undefined,
        Promise.resolve(),
        undefined,
        controller
      )
    })
    queueAdmissions.set(id, admission)
  }

  const resolvePendingConnection = (item: PendingSend) => {
    const connection = resolveConnection(item.connection, item.model)
    if (connection.kind === 'deepseek' && !connection.apiKey) {
      throw new ProviderConfigError('missing')
    }
    return connection
  }

  const schedulePendingSend = (id: string, mode: 'ask' | 'send' = 'ask') => {
    const queue = get().sendQueues.get(id)
    const before = queue?.saved
    const item = before?.items[0]
    if (
      !before ||
      !item ||
      queue.pause ||
      queue.editing === item.id ||
      getStreamController(id) ||
      contextWrites.has(id) ||
      pendingQueueBlocked(id) ||
      queueWrites.has(id) ||
      queueAdmissions.has(id)
    ) {
      return
    }
    const suggested = latestCompressionSuggestion(getSession(id))
    if (suggested) {
      pauseSendQueue(id, { kind: 'compression', replyId: suggested.id })
      return
    }
    runQueueWrite(id, async () => {
      try {
        resolvePendingConnection(item)
      } catch {
        pauseSendQueue(id, { kind: 'connection', detail: { key: 'sendQueueConnectionChanged' } })
        return
      }
      let originals: db.StoredFile[]
      try {
        originals = await db.readPendingOriginals(id, item)
      } catch (error) {
        db.reportStorageError('read pending attachments')(error)
        pauseSendQueue(id, { kind: 'storage', detail: { key: 'sendQueueReadFailed' } })
        return
      }
      const session = getSession(id)
      if (!session || pendingQueueBlocked(id) || getStreamController(id) || contextWrites.has(id)) {
        return
      }
      if (item.anchorId && !getVisibleMessages(session).some(({ id }) => id === item.anchorId)) {
        pauseSendQueue(id, { kind: 'reply', detail: { key: 'sendQueueBranchChanged' } })
        return
      }
      if (
        !submitMessage(id, item.goal, {
          item,
          originals,
          mode,
          move: { id: item.id, before, after: pendingRecordFor(id, before.items.slice(1)) },
        })
      ) {
        pauseSendQueue(id, { kind: 'reply', detail: { key: 'sendQueueUnavailable' } })
      }
    })
  }

  const canSendPendingWithContext = (session: Session, queue?: SendQueue) => {
    const path = getVisibleMessages(session)
    const pendingReplyId = queue?.pause?.replyId
    const index = path.findIndex((msg) => msg.id === pendingReplyId)
    const reply = path[index]
    const previous = path[index - 1]
    const waiting =
      reply?.role === 'assistant' && previous?.role === 'user' ? { reply, previous } : undefined
    const item = queue?.saved?.items[0]
    const target = waiting
      ? { ...waiting.reply, question: waiting.previous }
      : item && {
          connection: item.connection,
          model: item.model,
          systemPrompt: undefined,
          question: { content: item.text, files: item.files },
        }
    if (!target || queue?.pause?.contextRejected || (pendingReplyId && !waiting)) {
      return false
    }
    try {
      const connection = resolveConnection(target.connection, target.model)
      const limit = contextInputBudget(connection, 1)
      if (limit === undefined) {
        return false
      }
      const rounds = contextRounds(waiting ? path.slice(0, index - 1) : path, session.inherited)
      const history = estimateContextHistory(
        rounds,
        applicableSummary(session.contextSummary, rounds)
      ).tokens
      const system =
        target.systemPrompt ??
        replySystemPrompt(session.persona?.prompt, connection.kind === 'deepseek')
      return history + estimatedUserTokens(target.question) + estimatedSystemTokens(system) < limit
    } catch {
      return false
    }
  }

  const resumeSendQueue = (id: string, action: 'compress' | 'send' | 'continue') => {
    const session = getSession(id)
    const queue = get().sendQueues.get(id)
    const pause = queue?.pause
    if (
      !session ||
      pendingQueueBlocked(id) ||
      getStreamController(id) ||
      queue?.working ||
      queue?.editing ||
      contextWrites.has(id)
    ) {
      return
    }
    const suggestion = latestCompressionSuggestion(session)
    const replyId = suggestion?.id ?? pause?.replyId
    if (action === 'send' && !suggestion && !canSendPendingWithContext(session, queue)) {
      return
    }
    logEvent('chat', 'send-queue.resumed', { sessionId: id, action, previousReason: pause?.kind })
    if (replyId && action !== 'continue') {
      retryContextReply(id, replyId, action)
      return
    }
    updateSendQueue(id, (current) => ({ ...current, pause: undefined, error: undefined }))
    if (action === 'compress') {
      void compressSession(id).catch((error: unknown) =>
        pauseSendQueue(id, { kind: 'compression', detail: describeCompressionFailure(error) })
      )
      return
    }
    schedulePendingSend(id, action === 'send' ? 'send' : 'ask')
  }

  const rebindPendingSend = (id: string) => {
    const session = getSession(id)
    const queue = get().sendQueues.get(id)
    const before = queue?.saved
    const item = before?.items[0]
    if (!session || !before || !item || queue?.pause?.kind !== 'connection') {
      return
    }
    const profile =
      session.agent &&
      useAssistantLibrary.getState().data.agents.find(({ id }) => id === session.agent?.id)
    const selection = profile?.model ?? useProviders.getState().selection
    const next = { ...item, connection: activeConnectionRef(selection), model: selection.model }
    const after = pendingRecordFor(id, [next, ...before.items.slice(1)])
    runQueueWrite(id, async () => {
      try {
        resolvePendingConnection(next)
      } catch {
        updateSendQueue(id, (state) => ({ ...state, error: { key: 'sendQueueConnectionChanged' } }))
        return
      }
      const files = await db.readPendingOriginals(id, item)
      await db.savePendingSends(id, before, after, { id: item.id, files })
      updateSendQueue(id, (state) => ({ ...state, saved: after, pause: undefined }))
      logEvent('chat', 'send-queue.model-confirmed', {
        sessionId: id,
        messageId: item.id,
        model: next.model,
      })
    })
  }

  type PreparedSend = NonNullable<ReturnType<typeof prepareDraftMessage>>

  const savePendingDraft = (
    id: string,
    draft: ReturnType<typeof getDraft>,
    prepared: PreparedSend,
    selection: ModelSelection,
    goal?: AgentGoalDraft
  ) => {
    const session = getSession(id)
    if (!session) {
      return false
    }
    const queue = get().sendQueues.get(id)
    const before = queue?.saved
    const items = before?.items ?? []
    const editing = items.find((item) => item.id === queue?.editing)
    const originals = prepared.files.map(({ id, blob }) => ({ id, blob }))
    const item: PendingSend = {
      id: editing?.id ?? createId(),
      text: prepared.text,
      files: prepared.files.map(({ id, name, size, isImage, mimeType }) => ({
        id,
        name,
        size,
        isImage,
        mimeType,
        serverId: null,
      })),
      connection: editing?.connection ?? activeConnectionRef(selection),
      model: editing?.model ?? selection.model,
      memoryPermit: memoryPermit(
        session,
        editing?.connection ?? activeConnectionRef(selection),
        editing?.model ?? selection.model
      ),
      anchorId: editing?.anchorId ?? getVisibleMessages(session).at(-1)?.id,
      goal: editing?.goal ?? goal,
    }
    const after = pendingRecordFor(
      id,
      editing ? items.map((entry) => (entry.id === item.id ? item : entry)) : [...items, item]
    )
    return Boolean(
      runQueueWrite(id, async () => {
        await db.savePendingSends(id, before, after, { id: item.id, files: originals })
        clearQueuedDraft(id, draft)
        updateSendQueue(id, (state) => ({ ...state, saved: after, editing: undefined }))
        logEvent('chat', editing ? 'send-queue.edited' : 'send-queue.enqueued', {
          sessionId: id,
          messageId: item.id,
          count: after?.items.length,
          fileCount: originals.length,
          providerId: item.connection.providerId,
          model: item.model,
        })
      })
    )
  }

  const editPendingSend = (id: string, messageId: string) => {
    const queue = get().sendQueues.get(id)
    const item = queue?.saved?.items.find(({ id }) => id === messageId)
    if (!item || queue?.editing) {
      return Promise.resolve(false)
    }
    let edited = false
    const task = runQueueWrite(id, async () => {
      const draft = getDraft(id)
      if (draft.text.trim() || draft.attachments.length) {
        updateSendQueue(id, (state) => ({ ...state, error: { key: 'sendQueueFinishDraft' } }))
        return
      }
      const originals = await db.readPendingOriginals(id, item)
      if (pendingQueueBlocked(id)) {
        return
      }
      edited = editPendingDraft(id, item, new Map(originals.map(({ id, blob }) => [id, blob])))
      updateSendQueue(id, (state) =>
        edited
          ? { ...state, editing: item.id }
          : { ...state, error: { key: 'sendQueueFinishDraft' } }
      )
    })
    return task ? task.then(() => edited) : Promise.resolve(false)
  }

  const cancelPendingEdit = (id: string) => {
    const queue = get().sendQueues.get(id)
    if (!queue?.editing || queue.working || pendingQueueBlocked(id)) {
      return
    }
    clearDraft(id)
    updateSendQueue(id, (state) => ({ ...state, editing: undefined, error: undefined }))
    schedulePendingSend(id)
  }

  const cancelPendingSend = (id: string, messageId: string) => {
    const before = get().sendQueues.get(id)?.saved
    if (!before?.items.some((item) => item.id === messageId)) {
      return
    }
    const after = pendingRecordFor(
      id,
      before.items.filter((item) => item.id !== messageId)
    )
    runQueueWrite(id, async () => {
      await db.savePendingSends(id, before, after, { id: messageId })
      if (get().sendQueues.get(id)?.editing === messageId) {
        clearDraft(id)
      }
      updateSendQueue(id, (queue) => ({
        ...queue,
        saved: after,
        editing: queue.editing === messageId ? undefined : queue.editing,
        pause: !after && queue.pause?.kind !== 'compression' ? undefined : queue.pause,
      }))
      logEvent('chat', 'send-queue.cancelled', { sessionId: id, messageId })
    })
  }

  return {
    canSendPendingWithContext,
    resumeSendQueue,
    rebindPendingSend,
    editPendingSend,
    cancelPendingEdit,
    cancelPendingSend,
    beginPendingAdmission,
    savePendingDraft,
    pauseSendQueue,
    schedulePendingSend,
  }
}
