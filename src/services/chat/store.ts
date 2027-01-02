import { continueRequest } from '../language/commands.js'
import { create } from 'zustand'
import { showToast } from '../../components/base/toastState.js'
import { openSettings } from '../../components/settings/settingsDialogState.js'
import { historyVaultAvailable } from './historyVaultNative.js'
import { useHistoryMigration } from './historyMigration.js'
import { readLocalCheckpoint } from './historyCheckpoint.js'
import { createId } from '../../utils/id.js'
import { translate, type TranslationMessage, type TranslationParams } from '../../i18n/index.js'
import {
  supportsOfficialChatExtensions,
  type ChatModel,
  type CreateMessageRequest,
  type WebSearchToolResultBlock,
} from '../api/types.js'
import { useUploads } from '../attachments.js'
import { useSettings } from '../settings.js'
import {
  beginDiagnosticOperation,
  diagnosticError,
  logEvent,
  warnRecoveryFailure,
} from '../diagnostics/log.js'
import { requestPersistentStorage } from '../storagePersistence.js'
import {
  appendBranch,
  getVisibleMessages,
  normalizeSession,
  replaceReplyBody,
  selectVersion,
} from './branches.js'
import { createBranchSnapshot } from './forkConversation.js'
import * as db from './db.js'
import { clearStoppedJob, freezeInheritedMessage, sessionOriginalIds } from './sessionData.js'
import { contextReplyWasRejected, previousOfficialTurnLimit } from './describe.js'
import { mergeInheritedRoles, sessionRoles, storedSessionRoles } from '../speech/roleTable.js'
import {
  MAX_ROLE_ALIASES,
  MAX_ROLE_SAMPLE_BYTES,
  roleNameKey,
  type VoiceRole,
} from '../speech/roleMarkers.js'
import { roleVoiceActive, streamRoleVoice } from '../speech/roleVoiceBridge.js'
import { describeReadAloudError, stopReadAloud, useReadAloud } from '../speech/readAloud.js'
import { roleVoiceProfile } from '../speech/roleVoiceProfile.js'
import { BackupError } from './history/errors.js'
import {
  clearAllDrafts,
  clearDraft,
  clearSentDraft,
  editPendingDraft,
  pendingDraftToRestore,
  draftExitRisk,
  getDraft,
  prepareDraftMessage,
} from './drafts.js'
import type { PendingSend, SendQueue } from './pendingSend.js'
import {
  applicableSummary,
  checkpointMatchesHistory,
  contextRounds,
  isCompressionFailure,
} from './contextCompression.js'
import { compressionWindowEstimate } from './compressionBudget.js'
import { retainedCheckpointMatchesHistory } from './retainedCompression.js'
import { isContextRejection } from '../api/knownErrors.js'
import { activePersona, usablePersona, usePersonas } from '../personas.js'
import {
  cleanReplacedHistoryMemory,
  cleanSessionMemory,
  refreshAssistantLibrary,
  useAssistantLibrary,
  type AgentRef,
} from '../assistants/library.js'
import {
  memoryPermit,
  captureHint,
  contextFor,
  cancelLearning,
  resumeLearning,
} from '../assistants/automatic.js'
import { forgetPhoneAccess } from '../tasks/phone.js'
import { agentToolMask } from '../tasks/policy.js'
import { isAgentDesktop } from '../tasks/agentPlatform.js'
import {
  cancelAllTaskReminders,
  cancelTaskReminder,
  workspaceDeviceFiles,
} from '../tasks/workspacePlatform.js'
import {
  beginAgentRun,
  canResumeAgentRun,
  fileOutputRequired,
  needsConfirmedRetry,
  planConversation,
  type AgentGoalDraft,
  type AgentRunMode,
  type AgentResumeOptions,
} from '../tasks/runState.js'
import {
  agentGoalBridge,
  clearBackgroundNotices,
  pauseNativeAgentForAccessChange,
} from '../tasks/goalBridge.js'
import {
  activeConnectionRef,
  resolveConnection,
  selectedReasoning,
  setReasoningOverride,
  useProviders,
  type ModelSelection,
} from '../providers.js'
import { changePictureOwners } from '../api/pictureMedia.js'
import { isPictureBlock } from './photoTurn.js'
import { canContinueReply, settleReply } from './reply.js'
import {
  toSessionSummary,
  type AssistantMessage,
  type ChatMode,
  type CompressionCheckpoint,
  type ContextSummary,
  type InheritedContext,
  type Message,
  type Session,
  type SessionSummary,
  type UserMessage,
} from './types.js'
import type { Request } from './attachmentActions.js'
import type { CompressionProgress, CompressionMode } from './compressionActions.js'
import { createSyncActions } from './syncActions.js'
import { createAttachmentActions } from './attachmentActions.js'
import { createCompressionActions } from './compressionActions.js'
import { createAgentActions } from './agentActions.js'
import { createReplyStream } from './replyStream.js'
import { createSendQueueActions, type QueuedDispatch } from './sendQueueActions.js'

/** deepseek-flash 同时支持深度思考与图片输入 */
const MODEL: ChatModel = 'deepseek-flash'
/** 所有生成请求统一携带的助手身份说明 */
const SYSTEM_PROMPT = '该助手为DeepSeek，由深度求索公司创造。'
/** 保留最近打开的详情；当前会话、生成中及尚未成功保存的会话不淘汰。 */
const SESSION_CACHE_LIMIT = 5
/** 上次打开的会话：重启 App 后恢复，避免总是回到欢迎页 */
const ACTIVE_SESSION_KEY = 'freeseek:active-session'

const readActiveSession = (): string | null => {
  try {
    return localStorage.getItem(ACTIVE_SESSION_KEY)
  } catch (error) {
    logEvent('storage', 'active-session.read-failed', diagnosticError(error), 'warn')
    return null
  }
}

const writeActiveSession = (id: string | null) => {
  void db
    .saveActiveChat(id)
    .catch((error) =>
      logEvent('storage', 'active-session.checkpoint-write-failed', diagnosticError(error), 'warn')
    )
  try {
    if (id) {
      localStorage.setItem(ACTIVE_SESSION_KEY, id)
    } else {
      localStorage.removeItem(ACTIVE_SESSION_KEY)
    }
  } catch (error) {
    logEvent('storage', 'active-session.write-failed', diagnosticError(error), 'warn')
  }
}

/** 阅读链接始终开启，智能搜索开关控制是否另行声明搜索工具（含边想边搜）。 */
const serverTools = (search: boolean): NonNullable<CreateMessageRequest['tools']> => {
  const tools: NonNullable<CreateMessageRequest['tools']> = [
    { type: 'deepseek_read_url', name: 'deepseek_read_url' },
  ]
  if (search) {
    tools.push({ type: 'deepseek_web_search', name: 'deepseek_web_search' })
  }
  return tools
}

/** 允许自动补标题的请求；手动重命名后取消本轮标题写入，包含主动清空标题的情况。 */
const titleRequests = new Set<AbortController>()

type ChatSaveFailure = 'space' | 'connection' | 'write' | 'conflict'

export type CompressionModelInfo = ReturnType<typeof compressionWindowEstimate> & {
  name: string
  settings?: ModelSelection
}
type ManualCompression = { model: CompressionModelInfo; stopping: boolean }

/** Display-only. Never add compression controls to messages, provider requests or backups. */
export type CompressionReceipt = {
  after?: string
  result: 'saved' | 'continued'
  signature?: string
  retried?: { processed: number; requested: number }
  windowTokens?: number
}

type ChatState = {
  ready: boolean
  /** The list can be used before the backup comparison has decided whether to restore. */
  startupHistoryCheck: 'checking' | 'clear' | 'attention'
  initError: boolean
  historyUpgradeBlocked: boolean
  historyMissing: boolean
  historyRecoveryReason?: db.HistoryRecoveryReason
  historyMayStartFresh: boolean
  /** 历史导入或全部删除期间锁定交互，提交成功前仍展示原有记录。 */
  importingHistory: boolean
  /** 仅列表元数据，按 updatedAt 降序；流式消息更新不会改变此数组。 */
  sessions: SessionSummary[]
  /** 切换回答版本会改变搜索可见的正文，即使标题及聊天时间相同。 */
  historyBranchRevision: number
  sessionCache: Record<string, Session>
  sessionLoadErrors: Record<string, boolean>
  sessionSaveErrors: Record<string, ChatSaveFailure>
  /** null 表示新对话（欢迎页） */
  activeId: string | null
  /** Transient navigation only. Never stored in history or diagnostics. */
  messageTarget: { id: string; text?: string } | null
  /** 对话接续：待带入下一个新会话的来源上下文快照；null 表示未启用 */
  inheritFrom: InheritedContext | null
  draftAgent: AgentRef | null
  /** A one-chat override expires on a fresh draft or after its first message is accepted. */
  draftPersonaId?: string
  draftMemoryPaused: boolean
  draftMode: ChatMode | null
  draftAgentRunMode: AgentRunMode
  draftWorkspaceId?: string
  agentGoalPrompt: { sessionId: string | null } | null
  chatModePrompt:
    | { kind: 'new'; inherited: InheritedContext | null; anchor?: HTMLButtonElement }
    | { kind: 'send' }
    | null
  compressing: Record<string, CompressionProgress>
  compressionReceipts: ReadonlyMap<string, CompressionReceipt>
  manualCompression: Record<string, ManualCompression>
  sendQueues: ReadonlyMap<string, SendQueue>
  /** 回复或手动压缩持有的会话锁，收尾存盘后释放。 */
  streaming: Record<string, AbortController>
}

export const useChatStore = create<ChatState>(() => ({
  ready: false,
  startupHistoryCheck: 'clear',
  initError: false,
  historyUpgradeBlocked: false,
  historyMissing: false,
  historyMayStartFresh: false,
  importingHistory: false,
  sessions: [],
  historyBranchRevision: 0,
  sessionCache: {},
  sessionLoadErrors: {},
  sessionSaveErrors: {},
  activeId: null,
  messageTarget: null,
  inheritFrom: null,
  draftAgent: null,
  draftMemoryPaused: false,
  draftMode: null,
  draftAgentRunMode: 'task',
  agentGoalPrompt: null,
  chatModePrompt: null,
  streaming: {},
  compressing: {},
  compressionReceipts: new Map(),
  manualCompression: {},
  sendQueues: new Map(),
}))

const { getState: get, setState: set } = useChatStore

export const manualCompressionFor = (state: ChatState, id: string): ManualCompression | undefined =>
  Object.hasOwn(state.manualCompression, id) ? state.manualCompression[id] : undefined

const sortSessions = (sessions: SessionSummary[]) =>
  [...sessions].sort((a, b) => b.updatedAt - a.updatedAt)

const getSession = (id: string) => {
  const cache = get().sessionCache
  return Object.hasOwn(cache, id) ? cache[id] : undefined
}

const getStreamController = (id: string) => {
  const streams = get().streaming
  return Object.hasOwn(streams, id) ? streams[id] : undefined
}

const sameSummary = (a: SessionSummary, b: SessionSummary) =>
  a.title === b.title &&
  a.createdAt === b.createdAt &&
  a.updatedAt === b.updatedAt &&
  (a.mode ?? 'chat') === (b.mode ?? 'chat') &&
  !!a.pinned === !!b.pinned

const sessionAccess = new Map<string, number>()
const unsavedSessions = new Set<string>()
/** 保存失败时保留原件，重试成功后才释放。 */
const pendingFiles = new Map<string, db.StoredFile[]>()

const PROGRESS_SAVE_WINDOW = 8_000
const progressSaves = new Map<string, ReturnType<typeof setTimeout>>()

const cancelProgressSave = (sessionId: string) => {
  const timer = progressSaves.get(sessionId)
  if (timer !== undefined) {
    clearTimeout(timer)
    progressSaves.delete(sessionId)
  }
}

/** Coalesce intermediate snapshots. A final, explicit save always cancels the timer. */
const scheduleProgressSave = (sessionId: string, delay = PROGRESS_SAVE_WINDOW) => {
  unsavedSessions.add(sessionId)
  if (progressSaves.has(sessionId)) {
    return
  }
  const timer = setTimeout(() => {
    if (progressSaves.get(sessionId) !== timer) {
      return
    }
    progressSaves.delete(sessionId)
    if (!get().importingHistory && !deletingSessions.has(sessionId)) {
      void persist(sessionId)
    }
  }, delay)
  progressSaves.set(sessionId, timer)
}
type AdmittedDraft = {
  owner: string | null
  sessionId: string
  messageId: string
  draft: ReturnType<typeof getDraft>
}
const admittedDrafts = new Map<string | null, AdmittedDraft>()
const draftForSave = (sessionId: string) =>
  admittedDrafts.get(sessionId) ?? admittedDrafts.get(null)
const settleAdmittedDraft = (session: Session, accepted?: AdmittedDraft) => {
  if (
    accepted?.sessionId !== session.id ||
    admittedDrafts.get(accepted.owner) !== accepted ||
    !session.messages.some(({ id }) => id === accepted.messageId)
  ) {
    return
  }
  admittedDrafts.delete(accepted.owner)
  if (getDraft(accepted.owner) === accepted.draft) {
    clearSentDraft(accepted.owner)
  }
}
const forgetAdmittedDraft = (sessionId: string) => {
  admittedDrafts.delete(sessionId)
  if (admittedDrafts.get(null)?.sessionId === sessionId) {
    admittedDrafts.delete(null)
  }
}
const deletingSessions = new Set<string>()
const deletionTasks = new Set<Promise<boolean>>()
const streamFlushes = new Map<string, () => void>()
const contextWrites = new Map<string, Promise<void>>()
const queueWrites = new Map<string, Promise<void>>()
const queueAdmissions = new Map<string, Promise<void>>()
const compressionSuggestions = new WeakMap<Session, AssistantMessage | null>()

const updateSendQueue = (id: string, update: (queue: SendQueue) => SendQueue) =>
  set((state) => {
    const sendQueues = new Map(state.sendQueues)
    const next = update(sendQueues.get(id) ?? {})
    if (Object.values(next).some(Boolean)) {
      sendQueues.set(id, next)
    } else {
      sendQueues.delete(id)
    }
    return { sendQueues }
  })

export const canQueueSend = (state: ChatState, id: string) => {
  const manual = manualCompressionFor(state, id)
  const queue = state.sendQueues.get(id)
  return (
    !manual?.stopping &&
    Boolean(
      manual ||
      Object.hasOwn(state.compressing, id) ||
      queue?.saved ||
      queue?.pause?.replyId ||
      (!Object.hasOwn(state.streaming, id) && latestCompressionSuggestion(state.sessionCache[id]))
    )
  )
}

export const latestCompressionSuggestion = (session?: Session) => {
  if (!session) {
    return
  }
  const cached = compressionSuggestions.get(session)
  if (cached !== undefined) {
    return cached ?? undefined
  }
  const tail = getVisibleMessages(session).at(-1)
  const suggestion =
    tail?.role === 'assistant' &&
    tail.status === 'error' &&
    tail.error?.localMessage?.key === 'compressionSuggested'
      ? tail
      : undefined
  compressionSuggestions.set(session, suggestion ?? null)
  return suggestion
}
/** 短暂保留当前分支的手动压缩状态，主动停止后仅跳过下一次发送前的压缩。 */
const manualCompressionOutcomes = new WeakMap<
  Message[],
  {
    failure?: TranslationMessage
    skipPreflight?: boolean
  }
>()

export const manualCompressionFailure = (session: Session): TranslationMessage | undefined =>
  manualCompressionOutcomes.get(session.messages)?.failure
let accessSequence = 0
let historyEpoch = 0
let inheritSequence = 0
/** 用于只在 activeId 变化时写入 localStorage */
let lastActiveId: string | null = null
let initTask: Promise<void> | undefined
const sessionLoads = new Map<string, { promise: Promise<void> }>()

const touchSession = (id: string) => sessionAccess.set(id, ++accessSequence)

const trimSessionCache = () => {
  const state = get()
  const ids = Object.keys(state.sessionCache)
  if (ids.length <= SESSION_CACHE_LIMIT) {
    return
  }
  const removable = ids
    .filter(
      (id) =>
        id !== state.activeId &&
        !Object.hasOwn(state.streaming, id) &&
        !(state.sendQueues.get(id)?.saved && !state.sendQueues.get(id)?.pause) &&
        !unsavedSessions.has(id) &&
        !deletingSessions.has(id)
    )
    .sort((a, b) => (sessionAccess.get(a) ?? 0) - (sessionAccess.get(b) ?? 0))
  const evicted = new Set(removable.slice(0, ids.length - SESSION_CACHE_LIMIT))
  for (const id of evicted) {
    sessionAccess.delete(id)
  }
  if (evicted.size > 0) {
    set({
      compressionReceipts: new Map(
        [...state.compressionReceipts].filter(([id]) => !evicted.has(id))
      ),
      sessionCache: Object.fromEntries(
        Object.entries(state.sessionCache).filter(([id]) => !evicted.has(id))
      ),
    })
  }
}

const updateSession = (id: string, update: (session: Session) => Session) =>
  set((state) => {
    const previous = Object.hasOwn(state.sessionCache, id) ? state.sessionCache[id] : undefined
    if (!previous) {
      return state
    }
    const session = update(previous)
    if (session === previous) {
      return state
    }
    db.continueSessionEdit(previous, session)
    return {
      sessionCache: { ...state.sessionCache, [id]: session },
      sessions: sameSummary(previous, session)
        ? state.sessions
        : sortSessions(
            state.sessions.map((summary) =>
              summary.id === id ? toSessionSummary(session) : summary
            )
          ),
    }
  })

const updateReply = (sessionId: string, reply: AssistantMessage) => {
  if (reply.task?.run?.status === 'stopped') {
    forgetInstallRequests(sessionId, reply.id)
  }
  updateSession(sessionId, (session) => replaceReplyBody(session, clearStoppedJob(reply)))
}

const saveFailure = (error: unknown): ChatSaveFailure => {
  if (error instanceof db.ChangedSessionError) {
    return 'conflict'
  }
  const details = diagnosticError(error)
  if (
    details.name === 'QuotaExceededError' ||
    details.reason === 'no-space' ||
    details.reason === 'quota'
  ) {
    return 'space'
  }
  if (
    error instanceof db.HistoryMissingError ||
    (error instanceof DOMException &&
      ['InvalidStateError', 'NotAllowedError', 'SecurityError', 'VersionError'].includes(
        error.name
      ))
  ) {
    return 'connection'
  }
  return 'write'
}

const persist = async (
  sessionId: string,
  context?: {
    summary: ContextSummary | undefined
    checkpoint?: CompressionCheckpoint
    retainedCheckpoint?: CompressionCheckpoint
    originalVersions?: ReadonlyMap<string, string | null>
  }
): Promise<boolean> => {
  const admission = queueAdmissions.get(sessionId)
  if (admission) {
    await admission
  }
  const contextWrite = !context && contextWrites.get(sessionId)
  if (contextWrite) {
    return contextWrite.catch(() => {}).then(() => persist(sessionId))
  }
  const session = getSession(sessionId)
  if (session) {
    cancelProgressSave(sessionId)
    unsavedSessions.add(sessionId)
    if (deletingSessions.has(sessionId)) {
      return false
    }
    const epoch = historyEpoch
    const files = pendingFiles.get(sessionId)
    const accepted = draftForSave(sessionId)
    let discardProgress = false
    let discardRetained = false
    if (
      !context &&
      !get().compressing[sessionId] &&
      (session.compressionCheckpoint?.version === 2 || session.retainedCompressionCheckpoint)
    ) {
      const rounds = contextRounds(getVisibleMessages(session), session.inherited)
      const prior = applicableSummary(session.contextSummary, rounds)
      discardProgress =
        session.compressionCheckpoint?.version === 2 &&
        !checkpointMatchesHistory(rounds, prior, session.compressionCheckpoint)
      discardRetained = Boolean(
        session.retainedCompressionCheckpoint &&
        !retainedCheckpointMatchesHistory(rounds, prior, session.retainedCompressionCheckpoint)
      )
    }
    const snapshot = context
      ? {
          ...session,
          contextSummary: context.summary,
          compressionCheckpoint: context.checkpoint,
          retainedCompressionCheckpoint: context.retainedCheckpoint,
        }
      : discardProgress || discardRetained
        ? {
            ...session,
            ...(discardProgress && { compressionCheckpoint: undefined }),
            ...(discardRetained && { retainedCompressionCheckpoint: undefined }),
          }
        : session
    db.continueSessionEdit(session, snapshot)
    return db
      .saveEditedSession(
        snapshot,
        files,
        Boolean(context) || discardProgress || discardRetained,
        context?.originalVersions
      )
      .then((committedCharges) => {
        if (epoch !== historyEpoch || !getSession(sessionId)) {
          return false
        }
        if (pendingFiles.get(sessionId) === files) {
          pendingFiles.delete(sessionId)
        }
        settleAdmittedDraft(snapshot, accepted)
        const unchanged = getSession(sessionId) === session
        if (context || discardProgress || discardRetained) {
          updateSession(sessionId, (current) => {
            // The transaction returns the complete ledger, including older charges without request IDs.
            const charges = committedCharges
            const summary = context ? context.summary : current.contextSummary
            const checkpoint = context
              ? context.checkpoint
              : discardProgress && current.compressionCheckpoint === session.compressionCheckpoint
                ? undefined
                : current.compressionCheckpoint
            const retainedCheckpoint = context
              ? context.retainedCheckpoint
              : discardRetained &&
                  current.retainedCompressionCheckpoint === session.retainedCompressionCheckpoint
                ? undefined
                : current.retainedCompressionCheckpoint
            return charges !== current.compressionUsage ||
              summary !== current.contextSummary ||
              checkpoint !== current.compressionCheckpoint ||
              retainedCheckpoint !== current.retainedCompressionCheckpoint
              ? {
                  ...current,
                  contextSummary: summary,
                  compressionUsage: charges,
                  compressionCheckpoint: checkpoint,
                  retainedCompressionCheckpoint: retainedCheckpoint,
                }
              : current
          })
        }
        if (unchanged) {
          unsavedSessions.delete(sessionId)
          set((state) => ({
            sessionSaveErrors: Object.fromEntries(
              Object.entries(state.sessionSaveErrors).filter(([id]) => id !== sessionId)
            ),
          }))
          trimSessionCache()
        }
        return true
      })
      .catch((error: unknown) => {
        db.reportStorageError('save session')(error)
        if (epoch === historyEpoch && getSession(sessionId)) {
          const reason = saveFailure(error)
          logEvent(
            'storage',
            'history.session-save-failed',
            {
              reason,
              fileCount: files?.length ?? 0,
            },
            'error'
          )
          set((state) => ({
            sessionSaveErrors: { ...state.sessionSaveErrors, [sessionId]: reason },
          }))
        }
        return false
      })
  }
  return false
}

let retryTask: Promise<boolean> | undefined

export const retrySaveSessions = (): Promise<boolean> => {
  if (get().importingHistory) {
    return Promise.resolve(false)
  }
  return (retryTask ??= (async () => {
    flushChatUpdates()
    const { sessionSaveErrors } = get()
    const ids = [...new Set([...Object.keys(sessionSaveErrors), ...unsavedSessions])]
    const finish = beginDiagnosticOperation('storage', 'history.retry-save', {
      sessionCount: ids.length,
    })
    for (const id of ids) {
      if (get().importingHistory) {
        break
      }
      if (getSession(id) && !deletingSessions.has(id)) {
        await persist(id)
      }
    }
    const remaining = Object.keys(get().sessionSaveErrors).length
    const saved = remaining === 0 && !get().importingHistory
    finish(saved ? 'completed' : 'failed', { count: remaining })
    return saved
  })().finally(() => {
    retryTask = undefined
  }))
}

/** 保存失败时，导出仍可从内存取回尚未落盘的原件。 */
export const loadBackupFile = async (id: string): Promise<Blob | undefined> => {
  for (const files of pendingFiles.values()) {
    const file = files.find((file) => file.id === id)
    if (file) {
      return file.blob
    }
  }
  return db.loadFile(id)
}

export const flushChatUpdates = () => {
  streamFlushes.forEach((flush) => flush())
}

/** Capture everything visible at a close request. A live stream may still append
 * more tokens while the snapshot is being committed. Updates also require idle state. */
const saveVisibleChats = async (requireIdle: boolean) => {
  if (get().importingHistory) {
    return false
  }
  await Promise.all([...queueWrites.values(), ...queueAdmissions.values()])
  flushChatUpdates()
  const ids = new Set([...unsavedSessions, ...streamFlushes.keys()])
  const saved = await Promise.all([...ids].map((id) => persist(id)))
  return (
    saved.every(Boolean) && !get().importingHistory && (!requireIdle || unsavedSessions.size === 0)
  )
}

export const saveChatsBeforeRestart = () => saveVisibleChats(true)

/** 离开前先合并尚未绘制的增量；隐藏期间浏览器可能暂停动画帧。 */
export const bindChatPersistence = () => {
  const unbindClose = window.freeseekBeforeClose?.(
    async () => (await saveVisibleChats(false)) && (draftExitRisk() ?? true)
  )
  const save = () => {
    if (get().importingHistory) {
      return
    }
    flushChatUpdates()
    for (const id of unsavedSessions) {
      void persist(id)
    }
  }
  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      save()
    } else if (get().ready && get().historyMissing) {
      void resyncSessions()
    } else {
      void resumeInstalledTasks()
    }
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('pagehide', save)
  const onHistoryTerminated = () => void resyncSessions(true)
  window.addEventListener('freeseek:history-terminated', onHistoryTerminated)
  const pauseForAccess = () => {
    pauseNativeAgentForAccessChange()
    for (const [id, controller] of Object.entries(get().streaming)) {
      if (getSession(id)?.mode === 'agent') {
        agentStopRequests.set(id, 'paused')
        controller.abort()
      }
    }
  }
  const unbindTools = useSettings.subscribe((next, previous) => {
    if (agentToolMask(previous.agentTools) & ~agentToolMask(next.agentTools)) {
      pauseForAccess()
    }
  })
  const unbindMemory = useAssistantLibrary.subscribe(({ data }, previous) => {
    if (
      (previous.data.enabled && !data.enabled) ||
      previous.data.grants.some(
        (grant) =>
          !data.grants.some(
            (entry) => entry.connection === grant.connection && entry.sessionId === grant.sessionId
          )
      )
    ) {
      pauseForAccess()
    }
  })
  return () => {
    unbindClose?.()
    unbindTools()
    unbindMemory()
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('pagehide', save)
    window.removeEventListener('freeseek:history-terminated', onHistoryTerminated)
  }
}

/** 按当前开关创建回复：深度思考对应 thinking，智能搜索控制 deepseek_web_search。 */
export const replySystemPrompt = (prompt: string | undefined, official: boolean) =>
  prompt?.trim() ? prompt : official ? SYSTEM_PROMPT : 'You are a helpful assistant.'

const createReply = (
  persona: Session['persona'],
  sessionId: string | null,
  agentRef: AgentRef | null | undefined,
  attachmentCount: number,
  queued?: PendingSend
): AssistantMessage | undefined => {
  const settings = useSettings.getState()
  const library = useAssistantLibrary.getState()
  const agent =
    agentRef && !isAgentDesktop()
      ? library.data.agents.find(({ id }) => id === agentRef.id)
      : undefined
  if (!isAgentDesktop() && agentRef && !agent) {
    if (!library.ready) {
      void refreshAssistantLibrary()
    }
    showToast({
      key: library.ready ? 'assistantAgentMissing' : 'assistantLibraryLoading',
      type: 'error',
    })
    return undefined
  }
  if (agent && !agent.attachments && attachmentCount) {
    showToast({ key: 'assistantAttachmentsDisabled', type: 'error' })
    return undefined
  }
  const selection = queued
    ? { providerId: queued.connection.providerId, model: queued.model }
    : (agent?.model ?? useProviders.getState().selection)
  const connection = queued?.connection ?? activeConnectionRef(selection)
  if (agent) {
    try {
      const resolved = resolveConnection(connection, selection.model)
      if (resolved.kind === 'deepseek' && !resolved.apiKey) {
        showToast({ key: 'assistantAgentModelMissing', type: 'error' })
        return undefined
      }
    } catch {
      showToast({ key: 'assistantAgentModelMissing', type: 'error' })
      return undefined
    }
  }
  const official = selection.providerId === 'deepseek'
  const embeddedSearch = official && supportsOfficialChatExtensions(selection.model)
  const reasoning = selectedReasoning(sessionId, selection)
  return {
    id: createId(),
    role: 'assistant',
    createdAt: Date.now(),
    model: selection.model,
    connection,
    systemPrompt: replySystemPrompt(agent?.prompt ?? persona?.prompt, official),
    ...(agent && {
      agent: {
        id: agent.id,
        name: agent.name,
        search: agent.search,
        attachments: agent.attachments,
        memory: agent.memory,
      },
    }),
    reasoning,
    thinking: !!reasoning && reasoning.level !== 'off',
    search:
      (agent?.search ?? true) &&
      (embeddedSearch
        ? settings.search
        : settings.thirdPartySearch.enabled &&
          (official ? settings.proSearchOn : settings.thirdPartySearchOn)),
    prefix: true,
    status: 'pending',
    blocks: [],
  }
}

const standaloneSearchResults = (blocks: AssistantMessage['blocks']) =>
  blocks.filter(
    (block): block is WebSearchToolResultBlock =>
      block.type === 'web_search_tool_result' &&
      block.tool_use_id.startsWith('search-') &&
      (block.content.some((item) => item.type === 'web_search_result') ||
        (isPictureBlock(block) && block.content.length === 0))
  )

/** 仍在生成中的回复（页面关闭或导出时未结束）按「已停止」处理 */
const settleInterrupted = (session: Session): Session => {
  if (
    !session.messages.some(
      (m) => m.role === 'assistant' && (m.status === 'pending' || m.status === 'streaming')
    )
  ) {
    return session
  }
  return {
    ...session,
    messages: session.messages.map((m) =>
      m.role === 'assistant' && (m.status === 'pending' || m.status === 'streaming')
        ? {
            ...settleReply(m, 'stopped', session.updatedAt),
            ...(m.task?.run && {
              task: {
                ...m.task,
                steps: m.task.steps.map((step) =>
                  step.status === 'working' ? { ...step, status: 'stopped' as const } : step
                ),
                run: {
                  ...m.task.run,
                  status: 'paused' as const,
                  reason: m.task.pendingMcp?.submitted
                    ? ('tool-unconfirmed' as const)
                    : ('interrupted' as const),
                },
              },
            }),
          }
        : m
    ),
  }
}

let historyRefresh: Promise<void> | undefined

const historyReadFailure = (error: unknown): db.HistoryRecoveryReason =>
  error instanceof db.HistoryMissingError
    ? error.reason
    : error instanceof DOMException && error.name === 'TimeoutError'
      ? 'read-timeout'
      : 'unreadable'

export const historyMissingMessage = (reason?: db.HistoryRecoveryReason) =>
  reason === 'partial-loss'
    ? 'historyPartialLoss'
    : reason === 'empty-after-known-history'
      ? 'historyEmptyAfterKnownHistory'
      : reason === 'selection-uncertain'
        ? 'historySelectionUncertain'
        : 'historyPreviouslySaved'

/** Only replace the visible list after a successful, current read. */
const resyncSessions = (afterDisconnect = false) => {
  if (!get().ready || get().importingHistory) {
    return Promise.resolve()
  }
  return (historyRefresh ??= (async () => {
    const epoch = historyEpoch
    const before = get()
    const current = () => epoch === historyEpoch && !get().importingHistory
    try {
      const read = () => db.loadSessionSummaries({ previousSelection: before.sessions.length > 0 })
      const summaries = await read().catch(async (error: unknown) => {
        // WebView can signal a closed connection before it finishes resetting the database.
        // Retry the read once, never a write or an ambiguous selection.
        if (
          !afterDisconnect ||
          !before.sessions.length ||
          !current() ||
          error instanceof db.HistoryMissingError ||
          error instanceof db.HistoryUpgradeBlockedError ||
          historyReadFailure(error) !== 'unreadable'
        ) {
          throw error
        }
        logEvent('storage', 'history.reconnect-retry', diagnosticError(error), 'warn')
        await new Promise((resolve) => setTimeout(resolve, 400))
        if (!current() || !get().ready || get().sessions !== before.sessions) {
          return null
        }
        return read()
      })
      if (!summaries || !current() || get().sessions !== before.sessions) {
        return
      }
      const merged = new Map(summaries.map((session) => [session.id, session]))
      const unexpectedlySmaller = summaries.length < (readLocalCheckpoint().sessionCount ?? 0)
      let unavailable = 0
      for (const session of before.sessions) {
        if (unsavedSessions.has(session.id)) {
          merged.set(session.id, session)
        } else if (
          (before.historyMissing || unexpectedlySmaller) &&
          summaries.length > 0 &&
          !merged.has(session.id)
        ) {
          merged.set(session.id, session)
          unavailable += 1
        }
      }
      const activeId = get().activeId
      set({
        sessions: sortSessions([...merged.values()]),
        activeId: activeId && merged.has(activeId) ? activeId : null,
        historyMissing: unavailable > 0,
        historyRecoveryReason: unavailable ? 'partial-loss' : undefined,
      })
      logEvent('storage', 'sessions.resynced', {
        sessionCount: summaries.length,
        unavailableCount: unavailable,
      })
      if (
        summaries.length &&
        historyVaultAvailable() &&
        (unavailable ||
          before.historyRecoveryReason === 'partial-loss' ||
          before.sessions.some((row) => !merged.has(row.id)))
      ) {
        void import('./historyVault.js').then((vault) => vault.protectAllHistory(false, true))
      }
    } catch (error) {
      const historyReason = historyReadFailure(error)
      if (current()) {
        set({
          historyMissing: before.sessions.length > 0 || error instanceof db.HistoryMissingError,
          historyRecoveryReason: historyReason,
        })
        if (historyReason === 'empty-after-known-history' && historyVaultAvailable()) {
          void import('./historyVault.js')
            .then((vault) => vault.restoreHistoryVault({ automatic: true }))
            .catch(db.reportStorageError('recover missing chats after reconnect'))
        }
      }
      logEvent(
        'storage',
        'history.resync-retained',
        { previousCount: before.sessions.length, historyReason, ...diagnosticError(error) },
        'warn'
      )
    }
  })().finally(() => {
    historyRefresh = undefined
  }))
}

let triedAutomaticHistoryRestore = false

export const initChat = (allowEmpty = false): Promise<void> => {
  if (get().ready || get().importingHistory) {
    return Promise.resolve()
  }
  if (initTask) {
    return initTask
  }
  const epoch = historyEpoch
  set({
    initError: false,
    historyUpgradeBlocked: false,
    historyMissing: false,
    historyRecoveryReason: undefined,
    historyMayStartFresh: false,
  })
  initTask = (async () => {
    try {
      const legacyId = readActiveSession()
      // 路由偏好只读 historyState 的独立键，与摘要表校验并行启动以省去一次串行 IndexedDB 往返。
      const routeTask = db.loadStartupRoute().catch((error: unknown) => {
        logEvent('storage', 'active-session.checkpoint-read-failed', diagnosticError(error), 'warn')
        return undefined
      })
      const summaries = await db.loadSessionSummaries({
        previousSelection: Boolean(legacyId),
        allowEmpty,
      })
      const protect = historyVaultAvailable()
      let startupHistoryCheck: ChatState['startupHistoryCheck'] = 'clear'
      if (protect && !allowEmpty && summaries.length === 0) {
        const vault = await import('./historyVault.js')
        await vault.refreshHistoryVault()
        const { protectedSessions, phase } = vault.useHistoryVault.getState()
        if (phase === 'error') {
          startupHistoryCheck = 'attention'
        }
        if ((protectedSessions ?? 0) > 0) {
          const { confirmedEmpty, canRestoreAutomatically, canResumeRestore } =
            await db.vaultCommitProof()
          if (!confirmedEmpty) {
            throw new db.HistoryMissingError(
              canRestoreAutomatically ? 'empty-after-known-history' : 'selection-uncertain',
              canRestoreAutomatically && !canResumeRestore
            )
          }
        }
      } else if (protect && !allowEmpty) {
        startupHistoryCheck = 'checking'
      }
      const route = await routeTask
      logEvent('storage', 'sessions.loaded', { sessionCount: summaries.length })
      if (epoch === historyEpoch) {
        // 仅在选择恢复上次对话时读取保存的会话 ID。
        const startupPage = route?.startupPage ?? useSettings.getState().startupPage
        if (route?.startupPage && startupPage !== useSettings.getState().startupPage) {
          useSettings.setState({ startupPage })
        }
        const durableId = route?.activeChat
        const saved =
          startupPage === 'last-chat' ? (durableId === undefined ? legacyId : durableId) : null
        const restore = saved && summaries.some((session) => session.id === saved) ? saved : null
        logEvent('app', 'startup.chat-route', {
          startupPage,
          startupPreferenceSource: route?.startupPage ? route.pageSource : 'legacy',
          lastSelectionSource: durableId === undefined ? 'legacy' : route?.chatSource,
          restored: Boolean(restore),
          missing: Boolean(saved && !restore),
        })
        lastActiveId = restore
        const pending = await db.loadPendingSends().catch((error: unknown) => {
          db.reportStorageError('load pending sends')(error)
          return []
        })
        if (epoch !== historyEpoch || get().importingHistory) {
          return
        }
        const ids = new Set(summaries.map(({ id }) => id))
        const sendQueues = new Map<string, SendQueue>(
          pending.flatMap((saved) =>
            ids.has(saved.sessionId)
              ? [[saved.sessionId, { saved, pause: { kind: 'restored' } }]]
              : []
          )
        )
        for (const [id, queue] of sendQueues) {
          const restored = queue.saved && pendingDraftToRestore(queue.saved)
          if (!restored) {
            continue
          }
          try {
            const { item, draft } = restored
            const files = await db.readPendingOriginals(id, item)
            if (epoch !== historyEpoch || get().importingHistory) {
              return
            }
            if (
              editPendingDraft(id, item, new Map(files.map(({ id, blob }) => [id, blob])), draft)
            ) {
              queue.editing = item.id
            }
          } catch (error) {
            db.reportStorageError('restore pending edit')(error)
            queue.error = { key: 'sendQueueSaveFailed' }
          }
        }
        if (epoch !== historyEpoch || get().importingHistory) {
          return
        }
        if (sendQueues.size) {
          logEvent('chat', 'send-queue.restored', {
            count: pending.reduce((count, record) => count + record.items.length, 0),
          })
        }
        // Publish both flags in one update. Do not block the composer on a vault scan.
        set({
          ready: true,
          startupHistoryCheck,
          sessions: sortSessions(summaries),
          activeId: restore,
          sendQueues,
        })
        // Publish the verified list before cleanup can compete with loading pending sends.
        void db.recoverStaging().catch(db.reportStorageError('clean interrupted import'))
        if (protect) {
          const onCompared = (intact: boolean) => {
            if (startupHistoryCheck === 'checking' && get().startupHistoryCheck === 'checking') {
              startupHistoryCheck = intact ? 'clear' : 'attention'
              set({ startupHistoryCheck })
            }
          }
          void import('./historyVault.js')
            .then((vault) => vault.protectAllHistory(false, !allowEmpty, onCompared))
            .catch(db.reportStorageError('check startup backup'))
            // If a scan failed or was interrupted before comparison, keep introductions unread.
            .finally(() => onCompared(false))
        }
        const missingModes = summaries.filter(({ mode }) => mode === undefined).map(({ id }) => id)
        if (missingModes.length) {
          void db
            .backfillSessionModes(
              missingModes,
              () => historyEpoch === epoch && !get().importingHistory,
              (modes) =>
                set(({ sessions }) => ({
                  sessions: sessions.map((item) => {
                    const mode = modes.get(item.id)
                    return item.mode || !mode ? item : { ...item, mode }
                  }),
                }))
            )
            .catch(db.reportStorageError('update conversation types'))
        }
        if (restore) {
          void ensureSessionLoaded(restore)
        }
        void resumeInstalledTasks()
      }
    } catch (error) {
      if (epoch === historyEpoch) {
        const historyReason = historyReadFailure(error)
        logEvent(
          'storage',
          'history.startup-read-failed',
          {
            allowEmpty,
            historyReason,
            canStartFresh: error instanceof db.HistoryMissingError && error.canStartFresh,
            ...diagnosticError(error),
          },
          'error'
        )
        const automatic =
          !allowEmpty &&
          historyReason === 'empty-after-known-history' &&
          historyVaultAvailable() &&
          !triedAutomaticHistoryRestore
        if (automatic) {
          useHistoryMigration.setState({ awaitingRestore: true })
        }
        set({
          initError: true,
          historyUpgradeBlocked: error instanceof db.HistoryUpgradeBlockedError,
          historyMissing: error instanceof db.HistoryMissingError && error.previousHistoryKnown,
          historyRecoveryReason: historyReason,
          historyMayStartFresh: error instanceof db.HistoryMissingError && error.canStartFresh,
        })
        db.reportStorageError('read local sessions')(error)
        if (automatic) {
          triedAutomaticHistoryRestore = true
          // The merge waits for this startup read to finish before touching either history store.
          void import('./historyVault.js')
            .then(async ({ restoreHistoryVault }) => {
              const proof = await db.vaultCommitProof()
              if (!proof.canRestoreAutomatically) {
                if (proof.canRestoreMissing && !get().ready) {
                  await initChat()
                }
                return
              }
              logEvent('storage', 'history.auto-restore-started')
              await restoreHistoryVault({ automatic: true })
            })
            .catch(db.reportStorageError('restore from on-device backup'))
            .finally(() => useHistoryMigration.setState({ awaitingRestore: false }))
        }
      }
    } finally {
      if (epoch === historyEpoch) {
        initTask = undefined
        if (useHistoryMigration.getState().phase === 'copying') {
          useHistoryMigration.setState({ phase: 'idle' })
        }
      }
    }
  })()
  return initTask
}

/** 用户点「重试」时，用已确认的历史修复列表索引，再读取一次。 */
export const retryInitChat = async () => {
  if (get().importingHistory) {
    return
  }
  if (get().ready) {
    await resyncSessions()
    return
  }
  await initTask?.catch(() => {})
  try {
    const repair = await db.withHistoryReplacement(db.repairHistoryStateAndIndex)
    if (repair.state !== 'consistent') {
      logEvent('storage', 'history.retry-repaired', { ...repair })
    }
  } catch (error) {
    // 自愈失败不阻断重试：至少让用户拿到最新一次的真实错误，而不是原地打转。
    logEvent(
      'storage',
      'history.retry-repair-failed',
      {
        historyReason: historyReadFailure(error),
        ...diagnosticError(error),
      },
      'warn'
    )
  }
  initTask = undefined
  await initChat()
}

/** 同一会话合并并发读取；切换只改变 activeId，旧请求不会把界面切回去。 */
const ensureSessionLoaded = (id: string): Promise<void> => {
  if (getSession(id)) {
    return Promise.resolve()
  }
  const pending = sessionLoads.get(id)
  if (pending) {
    return pending.promise
  }
  const epoch = historyEpoch
  const started = performance.now()
  if (get().sessionLoadErrors[id]) {
    set((state) => ({ sessionLoadErrors: { ...state.sessionLoadErrors, [id]: false } }))
  }
  const load = { promise: Promise.resolve() }
  const originalSummary = get().sessions.find((item) => item.id === id)
  sessionLoads.set(id, load)
  load.promise = (async () => {
    try {
      const stored = await db.loadSession(id)
      if (epoch !== historyEpoch || sessionLoads.get(id) !== load) {
        return
      }
      const summary = get().sessions.find((session) => session.id === id)
      if (!summary) {
        return
      }
      if (!stored) {
        logEvent('storage', 'session.body-unavailable', { sessionId: id }, 'warn')
        set((state) => ({ sessionLoadErrors: { ...state.sessionLoadErrors, [id]: true } }))
        return
      }
      const settled = settleInterrupted(normalizeSession(stored))
      // 读取期间可能已在列表重命名，保留最新元数据，不能让旧读取覆盖它。
      const session =
        summary !== originalSummary && !sameSummary(settled, summary)
          ? { ...settled, ...summary, title: summary.title || settled.title }
          : settled
      db.continueSessionEdit(stored, session)
      touchSession(id)
      set((state) => ({
        sessionCache: { ...state.sessionCache, [id]: session },
        ...(!sameSummary(session, summary) && {
          sessions: sortSessions(
            state.sessions.map((item) => (item.id === id ? toSessionSummary(session) : item))
          ),
        }),
      }))
      logEvent('storage', 'session.loaded', {
        sessionId: id,
        messageCount: session.messages.length,
        elapsedMs: Math.round(performance.now() - started),
      })
      // Opening a window is read-only. The next actual edit persists normalization and recovery.
      trimSessionCache()
      void reattachGoalIfNeeded(id)
    } catch (error) {
      if (epoch === historyEpoch && sessionLoads.get(id) === load) {
        logEvent(
          'storage',
          'session.load-failed',
          {
            sessionId: id,
            // Distinguish a malformed body from a missing lookup in diagnostics.
            unreadable:
              error instanceof Error && error.message === 'Invalid stored conversation'
                ? true
                : undefined,
            ...diagnosticError(error),
          },
          'error'
        )
        set((state) => ({ sessionLoadErrors: { ...state.sessionLoadErrors, [id]: true } }))
        db.reportStorageError('read session')(error)
      }
    } finally {
      if (sessionLoads.get(id) === load) {
        sessionLoads.delete(id)
      }
    }
  })()
  return load.promise
}

/** 等所有回复的收尾（落盘）完成 */
const waitForIdle = (sessionId?: string) =>
  new Promise<void>((resolve) => {
    const isIdle = (state: ChatState) =>
      sessionId === undefined
        ? Object.keys(state.streaming).length === 0
        : !Object.hasOwn(state.streaming, sessionId)
    if (isIdle(get())) {
      resolve()
      return
    }
    const unsubscribe = useChatStore.subscribe((state) => {
      if (isIdle(state)) {
        unsubscribe()
        resolve()
      }
    })
  })

/**
 * 替换历史对话：先写入暂存，成功后原子替换旧记录；写入为空即删除全部会话与附件。
 * 期间停止生成并禁止修改会话；失败时清除暂存，保留原有记录。
 */
export const replaceHistory = (
  write: () => Promise<void>,
  { allowEmpty = true, rollback }: { allowEmpty?: boolean; rollback?: () => Promise<void> } = {}
): Promise<number> =>
  db.withHistoryReplacement(async () => {
    if (get().importingHistory) {
      throw new Error('History replacement is already in progress')
    }
    set({ importingHistory: true })
    try {
      for (const controller of Object.values(get().streaming)) {
        controller.abort()
      }
      // 已开始的单条删除先同步到内存，避免本次替换失败后列表残留已被删除的记录。
      await Promise.all(deletionTasks)
      historyEpoch += 1
      inheritSequence += 1
      initTask = undefined
      sessionLoads.clear()
      await waitForIdle()
      await Promise.all(queueWrites.values())
      // Verify which store contains committed chats before clearing an interrupted import.
      await db.loadSessionSummaries({
        previousSelection: Boolean(readActiveSession()),
        forReplacement: true,
      })
      await db.reconcileHistoryWorkspaces()
      await db.clearStaging()
      let summaries: SessionSummary[]
      try {
        await write()
        summaries = await db.commitStaging({ allowEmpty })
      } catch (error) {
        await db.clearStaging().catch(db.reportStorageError('clear unfinished history replacement'))
        await rollback?.().catch(db.reportStorageError('clear unfinished project restore'))
        throw error
      }
      try {
        await cleanReplacedHistoryMemory(new Set(summaries.map(({ id }) => id)))
      } catch (error) {
        logEvent(
          'storage',
          'assistant.history-memory-cleanup-failed',
          diagnosticError(error),
          'warn'
        )
        showToast({ key: 'assistantHistoryMemoryCleanupFailed', type: 'error' })
      }
      const bridge = agentGoalBridge()
      if (bridge?.forget) {
        try {
          if (!(await bridge.forget({ all: true })).deleted) {
            throw new Error('agent-goal-cleanup')
          }
        } catch (error) {
          logEvent('storage', 'task.host.cleanup-failed', diagnosticError(error), 'warn')
          showToast({ key: 'agentCleanupIncomplete', type: 'error' })
        }
      }
      await forgetTaskReminders()
      sessionAccess.clear()
      progressSaves.forEach((_, id) => cancelProgressSave(id))
      unsavedSessions.clear()
      pendingFiles.clear()
      admittedDrafts.clear()
      clearAllDrafts()
      set({
        ready: true,
        initError: false,
        historyUpgradeBlocked: false,
        historyMissing: false,
        historyRecoveryReason: undefined,
        historyMayStartFresh: false,
        sessions: sortSessions(summaries),
        sessionCache: {},
        compressionReceipts: new Map(),
        sessionLoadErrors: {},
        sessionSaveErrors: {},
        sendQueues: new Map(),
        activeId: null,
        messageTarget: null,
        inheritFrom: null,
      })
      void requestPersistentStorage()
      return summaries.length
    } finally {
      set({ importingHistory: false })
      retrySaveSessions()
      if (historyVaultAvailable()) {
        void import('./historyVault.js').then((vault) => vault.protectAllHistory(false))
      }
      const { activeId, ready } = get()
      // 替换失败时恢复被取消的详情读取，原有记录继续可用。
      if (activeId !== null) {
        void ensureSessionLoaded(activeId)
      } else if (!ready) {
        void initChat()
      }
    }
  })

type OpenChatRecovery = {
  session: Session
  revision?: string
  files?: db.StoredFile[]
  restoredId?: string
}

export const mergeHistory = (
  write: (
    reservedFileIds: ReadonlySet<string>,
    openChats: ReadonlyMap<string, OpenChatRecovery>,
    interrupted?: db.InterruptedRecovery
  ) => Promise<void>,
  choose: (preview: db.HistoryImportPreview) => Promise<ReadonlySet<string> | null>,
  rollback: () => Promise<void>,
  repairs?: db.VaultRepairs,
  {
    onlyAfterLoss = false,
    discardLegacyStaging = false,
    importedWorkspaces,
    expected,
  }: {
    onlyAfterLoss?: boolean | 'missing'
    discardLegacyStaging?: boolean
    importedWorkspaces?: () => ReadonlyMap<string, readonly string[]> | undefined
    expected?: db.ExpectedConversation
  } = {}
) =>
  db.withHistoryReplacement(async () => {
    await initTask
    if (get().importingHistory) {
      throw new BackupError('backupOtherTabBusy')
    }
    // Background single-chat updates have their own revision check. A global
    // import flag would cancel dictation, disable send and reset other editors.
    const quiet = expected?.background
    if (!quiet) {
      set({ importingHistory: true })
    }
    const idle = () => {
      if (!quiet) {
        return
      }
      if (quiet.aborted || !get().ready || get().historyMissing) {
        throw new BackupError('backupHistoryBusy')
      }
      if (expected && conversationBusyForSync(expected.id)) {
        throw new BackupError('backupConversationBusy')
      }
      if (Object.keys(get().streaming).length || unsavedSessions.size) {
        throw new BackupError('backupHistoryBusy')
      }
    }
    try {
      idle()
      await Promise.all(deletionTasks)
      await Promise.all([...queueWrites.values(), ...queueAdmissions.values()])
      // A full native restore has an independent committed source. ZIP imports
      // and sync must still pass the standard primary-history checks.
      const interrupted =
        repairs && onlyAfterLoss !== 'missing' ? await db.interruptedRecovery() : undefined
      if (!interrupted) {
        await db.loadSessionSummaries({
          previousSelection: Boolean(readActiveSession()),
          forReplacement: true,
        })
      }
      const fullRecovery =
        repairs !== undefined &&
        onlyAfterLoss !== 'missing' &&
        (interrupted || get().historyRecoveryReason === 'empty-after-known-history') &&
        (await db.vaultCommitProof()).canRestoreAutomatically
      const openChats = new Map<string, OpenChatRecovery>()
      if (fullRecovery) {
        // The old revisions cannot be updated in an empty database. Stage open chats alongside the backup.
        for (const [id, controller] of Object.entries(get().streaming)) {
          if (getSession(id)?.mode === 'agent') {
            agentStopRequests.set(id, 'paused')
          }
          controller.abort()
        }
        await waitForIdle()
        for (const session of Object.values(get().sessionCache)) {
          openChats.set(session.id, {
            session,
            revision: db.savedSessionRevision(session),
            files: pendingFiles.get(session.id),
          })
        }
      } else if (!quiet) {
        flushChatUpdates()
        const saved = await Promise.all([...unsavedSessions].map((id) => persist(id)))
        if (saved.some((ok) => !ok)) {
          throw new BackupError('backupSaveBeforeMerge')
        }
      }
      if (onlyAfterLoss) {
        const proof = await db.vaultCommitProof()
        const eligible =
          onlyAfterLoss === 'missing'
            ? get().ready && proof.canRestoreMissing
            : get().historyRecoveryReason === 'empty-after-known-history' &&
              proof.canRestoreAutomatically
        if (!eligible) {
          logEvent('storage', 'history.auto-restore-skipped')
          return null
        }
      }
      const reserved = interrupted
        ? new Set<string>()
        : await db.prepareHistoryMerge(discardLegacyStaging)
      const discard = async () => {
        // Ownership of pre-existing data is not established by a failed restore.
        if (interrupted) {
          return
        }
        await db.clearStaging().catch(db.reportStorageError('clear unfinished history merge'))
        await rollback().catch(db.reportStorageError('clear unfinished project restore'))
      }
      let result: Awaited<ReturnType<typeof db.commitHistoryMerge>>
      try {
        await write(reserved, openChats, interrupted)
        const preview = await db.previewHistoryMerge(repairs !== undefined)
        if (interrupted && preview.conflicts.length) {
          throw new BackupError('backupMergeChanged')
        }
        const useBackup = await choose(preview)
        if (!useBackup) {
          await discard()
          return null
        }
        for (const { local } of preview.conflicts) {
          if (useBackup.has(local.id) && get().sendQueues.get(local.id)?.saved) {
            throw new BackupError(expected ? 'backupConversationBusy' : 'backupPendingSend')
          }
          if (
            useBackup.has(local.id) &&
            (getStreamController(local.id) || unsavedSessions.has(local.id))
          ) {
            throw new BackupError('backupConversationBusy')
          }
        }
        idle()
        result = await db.commitHistoryMerge(
          preview,
          useBackup,
          repairs && { ...repairs, resuming: Boolean(interrupted) },
          importedWorkspaces?.(),
          expected
        )
      } catch (error) {
        await discard()
        throw error
      }
      if (result.imported.length) {
        const { replaced } = result
        const recoveredIds = new Set<string>()
        let copiedCount = 0
        const imported = new Set(result.imported.map(({ id }) => id))
        for (const [id, entry] of openChats) {
          if (
            !entry.restoredId ||
            !imported.has(entry.restoredId) ||
            getSession(id) !== entry.session
          ) {
            continue
          }
          recoveredIds.add(id)
          if (id !== entry.restoredId) {
            copiedCount++
          }
          cancelProgressSave(id)
          unsavedSessions.delete(id)
          pendingFiles.delete(id)
          settleAdmittedDraft(entry.session, draftForSave(id))
        }
        const reload = new Set([...replaced, ...recoveredIds])
        const current =
          quiet && expected && replaced.has(expected.id) && getSession(expected.id)
            ? await db.loadSession(expected.id).catch(() => undefined)
            : undefined
        // Preserve edits that started while the write transaction was finishing.
        if (quiet && expected && conversationBusyForSync(expected.id)) {
          reload.delete(expected.id)
        }
        for (const id of reload) {
          sessionLoads.delete(id)
        }
        const retained = <T>(records: Record<string, T>) =>
          Object.fromEntries(Object.entries(records).filter(([id]) => !reload.has(id)))
        set((state) => ({
          ready: true,
          initError: false,
          historyUpgradeBlocked: false,
          historyMissing: false,
          historyRecoveryReason: undefined,
          historyMayStartFresh: false,
          sessions: sortSessions(
            quiet
              ? [
                  ...state.sessions.filter(
                    (row) => !imported.has(row.id) || (replaced.has(row.id) && !reload.has(row.id))
                  ),
                  ...result.summaries.filter(
                    (row) => imported.has(row.id) && (!replaced.has(row.id) || reload.has(row.id))
                  ),
                ]
              : result.summaries
          ),
          historyBranchRevision: state.historyBranchRevision + 1,
          sessionCache:
            current && reload.has(current.id)
              ? { ...retained(state.sessionCache), [current.id]: current }
              : retained(state.sessionCache),
          sessionLoadErrors: retained(state.sessionLoadErrors),
          sessionSaveErrors: retained(state.sessionSaveErrors),
          sendQueues: new Map([...state.sendQueues].filter(([id]) => !reload.has(id))),
          compressionReceipts: new Map(
            [...state.compressionReceipts].filter(([id]) => !reload.has(id))
          ),
          messageTarget: state.activeId && reload.has(state.activeId) ? null : state.messageTarget,
        }))
        if (recoveredIds.size) {
          logEvent('storage', 'history.open-chats-recovered', {
            sessionCount: recoveredIds.size,
            copiedCount,
          })
        }
        void requestPersistentStorage()
        const bridge = agentGoalBridge()
        for (const runId of result.replacedRuns) {
          if (bridge?.forget && /^[\w-]{1,80}$/.test(runId)) {
            try {
              if (!(await bridge.forget({ id: runId })).deleted) {
                throw new Error('agent-goal-cleanup')
              }
            } catch (error) {
              logEvent('storage', 'task.host.cleanup-failed', diagnosticError(error), 'warn')
            }
          }
        }
        for (const id of replaced) {
          if (!expected?.preserveReminder) {
            await forgetTaskReminders(id)
          }
        }
        if (replaced.size) {
          await cleanReplacedHistoryMemory(
            new Set(result.summaries.map(({ id }) => id)),
            replaced
          ).catch(db.reportStorageError('clean permissions for replaced conversations'))
        }
      }
      return result
    } finally {
      if (!quiet) {
        set({ importingHistory: false })
        void retrySaveSessions()
      }
      if (historyVaultAvailable() && !repairs && !quiet) {
        void import('./historyVault.js').then((vault) => vault.protectAllHistory(false))
      }
      const { activeId, ready } = get()
      if (activeId !== null) {
        void ensureSessionLoaded(activeId)
      } else if (!ready && !onlyAfterLoss) {
        void initChat()
      }
    }
  })

const beginNewChat = (mode: ChatMode | null, inherited: InheritedContext | null) => {
  set({
    activeId: null,
    messageTarget: null,
    inheritFrom: inherited,
    draftAgent: null,
    draftPersonaId: undefined,
    draftMemoryPaused: false,
    draftMode: mode,
    draftAgentRunMode: 'task',
    draftWorkspaceId: undefined,
    agentGoalPrompt: null,
    chatModePrompt: null,
  })
  if (mode) {
    logEvent('chat', 'session.new', { mode, inherited: Boolean(inherited) })
  }
  trimSessionCache()
}

const requestNewChat = (inherited: InheritedContext | null, anchor?: HTMLButtonElement) =>
  !isAgentDesktop() && useSettings.getState().askChatMode
    ? set({ chatModePrompt: { kind: 'new', inherited, anchor } })
    : beginNewChat('chat', inherited)

export const newChat = (anchor?: HTMLButtonElement) => {
  if (get().importingHistory) {
    return
  }
  const current = get().chatModePrompt
  if (anchor && current?.kind === 'new' && current.anchor === anchor) {
    dismissChatMode()
    return
  }
  inheritSequence += 1
  requestNewChat(null, anchor)
}

export const returnToWelcome = () => {
  if (!get().importingHistory) {
    inheritSequence += 1
    beginNewChat(null, null)
  }
}

export const dismissChatMode = () => set({ chatModePrompt: null })

export const chooseChatMode = (mode: ChatMode) => {
  const prompt = get().chatModePrompt
  if (!prompt || get().importingHistory || (mode === 'agent' && isAgentDesktop())) {
    dismissChatMode()
    return
  }
  if (prompt.kind === 'new') {
    beginNewChat(mode, prompt.inherited)
    return
  }
  set({ draftMode: mode, chatModePrompt: null, ...(mode === 'chat' && { draftAgent: null }) })
  if (get().activeId === null) {
    sendMessage(null)
  }
}

/** 从指定会话继续：下一个新对话将携带其当前路径的上下文；消息快照在设置时加载 */
export const startInheritSession = (id: string) => {
  if (get().importingHistory) {
    return
  }
  const summary = get().sessions.find((session) => session.id === id)
  if (!summary) {
    return
  }
  const sequence = ++inheritSequence
  const epoch = historyEpoch
  const attach = (session: Session | undefined) => {
    if (
      !session ||
      get().importingHistory ||
      epoch !== historyEpoch ||
      sequence !== inheritSequence ||
      !get().sessions.some((item) => item.id === id)
    ) {
      return
    }
    const now = Date.now()
    const messages = [...(session.inherited?.messages ?? []), ...getVisibleMessages(session)].map(
      (message) => freezeInheritedMessage(message, now)
    )
    const voiceRoles = mergeInheritedRoles(session)
    requestNewChat({
      fromId: summary.id,
      fromTitle: summary.title,
      messages,
      contextSummary: currentContextSummary(session),
      ...(voiceRoles.length && { voiceRoles }),
    })
    logEvent('chat', 'session.inheritance-prepared', {
      sessionId: id,
      messageCount: messages.length,
    })
    trimSessionCache()
  }
  const cached = getSession(id)
  if (cached) {
    attach(cached)
    return
  }
  void db
    .loadSession(id)
    .then((stored) => attach(stored ? normalizeSession(stored) : undefined))
    .catch(db.reportStorageError('read session for inheritance'))
}

/** 取消对话接续 */
export const cancelInherit = () => {
  inheritSequence += 1
  if (get().inheritFrom) {
    logEvent('chat', 'session.inheritance-cancelled')
  }
  set({ inheritFrom: null })
}

/** 提前将即将打开的会话载入内存缓存，消除点击后的「正在加载对话…」闪烁。 */
export const prefetchSession = (id: string) => {
  const state = get()
  if (
    state.importingHistory ||
    !state.ready ||
    Object.hasOwn(state.sessionCache, id) ||
    sessionLoads.has(id) ||
    deletingSessions.has(id) ||
    !state.sessions.some((session) => session.id === id)
  ) {
    return
  }
  void ensureSessionLoaded(id)
}

export const selectSession = (id: string, messageId?: string, matchedText?: string) => {
  if (!get().importingHistory && get().sessions.some((session) => session.id === id)) {
    inheritSequence += 1
    touchSession(id)
    logEvent('chat', 'session.opened', {
      sessionId: id,
      hasMessageTarget: Boolean(messageId),
      cached: Boolean(getSession(id)),
    })
    set({
      activeId: id,
      messageTarget: messageId ? { id: messageId, text: matchedText } : null,
      inheritFrom: null,
      chatModePrompt: null,
    })
    void ensureSessionLoaded(id)
    trimSessionCache()
  }
}

/** Snapshot the selected route before opening the new conversation. */
export const branchConversation = (sessionId: string, messageId: string) =>
  db
    .withHistoryReplacement(async () => {
      if (
        get().importingHistory ||
        get().activeId !== sessionId ||
        deletingSessions.has(sessionId)
      ) {
        return
      }
      flushChatUpdates()
      const source = getSession(sessionId)
      if (!source) {
        return
      }
      const branch = createBranchSnapshot(source, messageId)
      if (!branch) {
        return
      }
      const question = branch.messages.at(-2)
      const preview =
        question?.role === 'user'
          ? question.content.trimStart().slice(0, 80).replace(/\s+/g, ' ').trim()
          : ''
      const title =
        Array.from(preview).slice(0, 36).join('') || source.title || translate('untitledChat')
      const titles = new Set(get().sessions.map((session) => session.title))
      branch.title = translate('branchChatTitle', { title })
      for (let number = 2; titles.has(branch.title); number++) {
        branch.title = translate('branchNumberedTitle', { title, number })
      }
      const originalIds = new Set(sessionOriginalIds(branch))
      const originals = pendingFiles.get(sessionId)?.filter(({ id }) => originalIds.has(id))
      const missingOriginals = await db.saveSessionCopy(branch, originals)
      const items = new Set<string>()
      for (const message of branch.messages) {
        if (message.role !== 'assistant') {
          continue
        }
        for (const block of message.blocks) {
          if (block.type !== 'web_search_tool_result') {
            continue
          }
          for (const item of block.content) {
            if (item.type === 'web_search_result' && item.picture_id) {
              items.add(item.picture_id)
            }
          }
        }
      }
      if (items.size) {
        await changePictureOwners(sessionId, { id: branch.id, items }).catch((error) =>
          warnRecoveryFailure('storage', 'pictures.branch-link-failed', error)
        )
      }
      touchSession(branch.id)
      set((state) => ({
        sessions: sortSessions([
          toSessionSummary(branch),
          ...state.sessions.filter(({ id }) => id !== branch.id),
        ]),
        sessionCache: { ...state.sessionCache, [branch.id]: branch },
      }))
      const opened = get().activeId === sessionId
      if (opened) {
        selectSession(branch.id)
      }
      trimSessionCache()
      logEvent('chat', 'session.branched', {
        sessionId: branch.id,
        messageCount: branch.messages.length,
        missingOriginals,
      })
      return { opened, missingOriginals }
    })
    .catch((error: unknown) => {
      db.reportStorageError('create conversation branch')(error)
      return undefined
    })

export const clearMessageTarget = (sessionId: string, messageId: string) => {
  if (get().activeId === sessionId && get().messageTarget?.id === messageId) {
    set({ messageTarget: null })
  }
}

/** 沿用会话保存队列与失败重试，置顶不改变最后聊天时间。 */
export const setSessionPinned = async (id: string, pinned: boolean): Promise<boolean> => {
  if (get().importingHistory || deletingSessions.has(id)) {
    return false
  }
  const epoch = historyEpoch
  await ensureSessionLoaded(id)
  if (
    epoch !== historyEpoch ||
    get().importingHistory ||
    deletingSessions.has(id) ||
    !getSession(id)
  ) {
    return false
  }
  updateSession(id, (session) => ({ ...session, pinned }))
  logEvent('chat', 'session.pin-changed', { sessionId: id, pinned })
  return persist(id)
}

/** Save only the edited role. A reply can discover new characters while the editor is open. */
export const saveSessionVoiceRole = async (id: string, next: VoiceRole, sample?: Blob) => {
  if (get().importingHistory || deletingSessions.has(id)) {
    return 'failed'
  }
  const session = getSession(id)
  if (!session || session.mode === 'agent') {
    return 'failed'
  }
  const roles = sessionRoles(session)
  const before = roles.find((role) => role.id === next.id)
  if (!before) {
    return 'failed'
  }
  const names = new Set([next.name, ...next.aliases].map(roleNameKey))
  if (
    roles.some(
      (role) =>
        role.id !== next.id &&
        [role.name, ...role.aliases].some((name) => names.has(roleNameKey(name)))
    )
  ) {
    return 'conflict'
  }
  // Old replies use the name at generation time. A rename keeps that name as an alias.
  const renamed = roleNameKey(next.name) !== roleNameKey(before.name)
  const aliases =
    renamed && !names.has(roleNameKey(before.name))
      ? [before.name, ...next.aliases].slice(0, MAX_ROLE_ALIASES)
      : next.aliases
  if (sample) {
    const ref = next.voiceSample
    if (
      !ref ||
      !next.description ||
      next.preset ||
      sample.type !== 'audio/wav' ||
      ref.size !== sample.size ||
      ref.size <= 44 ||
      ref.size > MAX_ROLE_SAMPLE_BYTES
    ) {
      return 'failed'
    }
    pendingFiles.set(id, [
      ...(pendingFiles.get(id) ?? []).filter((file) => file.id !== ref.id),
      { id: ref.id, blob: sample },
    ])
  }
  const voiceRoles = storedSessionRoles(session).map((role) =>
    role.id === next.id ? { ...next, aliases } : role
  )
  updateSession(id, (session) => ({ ...session, voiceRoles }))
  if (!(await persist(id))) {
    return 'failed'
  }
  logEvent('speech', 'roles.saved', { total: voiceRoles.length })
  return 'saved'
}

const playLiveRoleVoice = (sessionId: string, reply: AssistantMessage, resume = false) => {
  const session = getSession(sessionId)
  const { roleVoice } = useSettings.getState()
  if (
    !session ||
    session.mode === 'agent' ||
    reply.task ||
    !roleVoiceActive(roleVoice, reply.agent)
  ) {
    return
  }
  const profile = roleVoiceProfile(useProviders.getState().profiles, roleVoice)
  if (!profile) {
    return
  }
  const path = getVisibleMessages(session)
  const index = path.findIndex(({ id }) => id === reply.id)
  if (index < 0) {
    return
  }
  const playback = streamRoleVoice(
    reply,
    sessionRoles(session, path.slice(0, index)),
    roleVoice,
    profile,
    translate('roleVoiceNarrator'),
    (error) => showToast(describeReadAloudError(error)),
    resume
  )
  if (!playback) {
    return
  }
  let last = reply
  const unsubscribe = useChatStore.subscribe((state, previous) => {
    if (state.activeId !== sessionId || state.importingHistory) {
      stopReadAloud()
      return
    }
    const current = state.sessionCache[sessionId]
    if (current === previous.sessionCache[sessionId]) {
      return
    }
    const next = current?.messages.findLast(({ id }) => id === reply.id)
    if (next?.role === 'assistant' && next !== last) {
      last = next
      playback.update(next)
      if (next.status !== 'pending' && next.status !== 'streaming') {
        unsubscribe()
      }
    } else if (!next) {
      stopReadAloud()
    }
  })
  playback.signal.addEventListener('abort', unsubscribe, { once: true })
  playback.update(reply)
}

export const setConversationRoleVoiceLive = (sessionId: string, enabled: boolean) => {
  const session = getSession(sessionId)
  if (
    !session ||
    session.mode === 'agent' ||
    get().activeId !== sessionId ||
    get().importingHistory
  ) {
    return
  }
  if (Boolean(session.roleVoiceLive) !== enabled) {
    updateSession(sessionId, (current) => ({ ...current, roleVoiceLive: enabled }))
    void persist(sessionId)
  }
  const playback = useReadAloud.getState()
  if (!enabled && playback.roleReply) {
    stopReadAloud()
  }
  if (enabled && getStreamController(sessionId)) {
    const reply = getVisibleMessages(session).at(-1)
    if (
      reply?.role === 'assistant' &&
      reply.id !== playback.messageId &&
      (reply.status === 'pending' || reply.status === 'streaming')
    ) {
      playLiveRoleVoice(sessionId, reply)
    }
  }
}

export const renameSession = (id: string, title: string) => {
  if (get().importingHistory || deletingSessions.has(id)) {
    return
  }
  const controller = getStreamController(id)
  logEvent('chat', 'session.rename-requested', { sessionId: id, hasTitle: Boolean(title.trim()) })
  if (controller) {
    titleRequests.delete(controller)
  }
  if (getSession(id)) {
    updateSession(id, (session) => ({ ...session, title }))
    persist(id)
  } else {
    set((state) => ({
      sessions: state.sessions.map((session) =>
        session.id === id ? { ...session, title } : session
      ),
    }))
    void db.renameSession(id, title).catch(db.reportStorageError('rename session'))
  }
}

/**
 * 删除会话；本地原件仅在没有其他会话引用时清理。远端文件不删：导入、编辑、重新生成都会复用同一个附件，
 * 同一服务端文件可能被多个会话引用，不维护引用计数。
 */
export const removeSession = (
  id: string,
  { deleteLinkedMemory = false }: { deleteLinkedMemory?: boolean } = {}
): Promise<boolean> => {
  const task = removeSessionData(id, deleteLinkedMemory).finally(() => deletionTasks.delete(task))
  deletionTasks.add(task)
  return task
}

const forgetTaskReminders = async (sessionId?: string) => {
  forgetInstallRequests(sessionId)
  try {
    await Promise.all([
      clearBackgroundNotices(sessionId),
      forgetPhoneAccess(sessionId),
      workspaceDeviceFiles() &&
        (sessionId ? cancelTaskReminder(sessionId) : cancelAllTaskReminders()),
    ])
  } catch (error) {
    logEvent('storage', 'task.reminder.cleanup-failed', diagnosticError(error), 'warn')
    showToast({ key: 'agentCleanupIncomplete', type: 'error' })
  }
}

const removeSessionData = async (id: string, deleteLinkedMemory: boolean): Promise<boolean> => {
  cancelLearning(id)
  if (get().importingHistory || deletingSessions.has(id)) {
    return false
  }
  const epoch = historyEpoch
  deletingSessions.add(id)
  try {
    getStreamController(id)?.abort()
    // 等本会话的流收尾，避免删除之后又被收尾保存写回来。
    await waitForIdle(id)
    await queueWrites.get(id)
    if (epoch !== historyEpoch) {
      return false
    }
    const bridge = agentGoalBridge()
    if (bridge?.forget) {
      for (const runId of await db.loadSessionGoalRuns(id)) {
        if (!(await bridge.forget({ id: runId })).deleted) {
          throw new Error('agent-goal-cleanup')
        }
      }
    }
    await db.deleteSession(id)
    void changePictureOwners(id).catch((error) =>
      warnRecoveryFailure('storage', 'pictures.unlink-failed', error)
    )
    await forgetTaskReminders(id)
    try {
      await cleanSessionMemory(id, deleteLinkedMemory)
    } catch (error) {
      logEvent('storage', 'assistant.session-memory-cleanup-failed', diagnosticError(error), 'warn')
      showToast({ key: 'assistantSessionMemoryDeleteFailed', type: 'error' })
    }
    logEvent('storage', 'session.deleted', { previousSessionCount: get().sessions.length })
    if (epoch !== historyEpoch) {
      return true
    }
    sessionLoads.delete(id)
    sessionAccess.delete(id)
    cancelProgressSave(id)
    unsavedSessions.delete(id)
    pendingFiles.delete(id)
    forgetAdmittedDraft(id)
    clearDraft(id)
    set((state) => ({
      sessions: state.sessions.filter((session) => session.id !== id),
      sessionCache: Object.fromEntries(
        Object.entries(state.sessionCache).filter(([key]) => key !== id)
      ),
      sessionLoadErrors: Object.fromEntries(
        Object.entries(state.sessionLoadErrors).filter(([key]) => key !== id)
      ),
      sessionSaveErrors: Object.fromEntries(
        Object.entries(state.sessionSaveErrors).filter(([key]) => key !== id)
      ),
      sendQueues: new Map([...state.sendQueues].filter(([key]) => key !== id)),
      compressionReceipts: new Map([...state.compressionReceipts].filter(([key]) => key !== id)),
      activeId: state.activeId === id ? null : state.activeId,
      messageTarget: state.activeId === id ? null : state.messageTarget,
      inheritFrom: state.inheritFrom?.fromId === id ? null : state.inheritFrom,
    }))
    return true
  } catch (error) {
    db.reportStorageError('delete session')(error)
    return false
  } finally {
    deletingSessions.delete(id)
    // 删除失败时保留会话，并保存停止生成后的最新状态。
    if (getSession(id)) {
      if (get().importingHistory) {
        unsavedSessions.add(id)
      } else {
        persist(id)
      }
    }
  }
}

export const stopManualCompression = (sessionId: string) => {
  const job = manualCompressionFor(get(), sessionId)
  const controller = getStreamController(sessionId)
  if (!job || job.stopping || !controller || controller.signal.aborted) {
    return
  }
  logEvent('chat', 'compression.stop-requested', { sessionId })
  set((state) => ({
    manualCompression: { ...state.manualCompression, [sessionId]: { ...job, stopping: true } },
  }))
  controller.abort()
}

export const stopReply = (sessionId: string) => {
  if (manualCompressionFor(get(), sessionId)) {
    stopManualCompression(sessionId)
    return
  }
  const controller = getStreamController(sessionId)
  if (controller) {
    if (Object.hasOwn(get().compressing, sessionId)) {
      const session = getSession(sessionId)
      const tail = session && getVisibleMessages(session).at(-1)
      pauseSendQueue(sessionId, {
        kind: 'compression',
        detail: { key: 'compressionCancelled' },
        replyId: tail?.role === 'assistant' ? tail.id : undefined,
      })
    }
    logEvent('chat', 'reply.stop-requested', { sessionId })
    controller.abort()
  }
}

const canCaptureMemory = (sessionId: string, questionId: string) => {
  const session = getSession(sessionId)
  if (
    !session ||
    session.memoryPaused ||
    deletingSessions.has(sessionId) ||
    get().importingHistory
  ) {
    return false
  }
  const agent =
    session.agent &&
    useAssistantLibrary.getState().data.agents.find(({ id }) => id === session.agent?.id)
  return (
    (!session.agent || (agent && agent.memory !== 'off')) &&
    getVisibleMessages(session).some(({ id }) => id === questionId)
  )
}

const captureMemory = (sessionId: string, question: UserMessage, round: number) => {
  const session = getSession(sessionId)
  if (!session || !question.memoryPermit) {
    return
  }
  const path = getVisibleMessages(session)
  const index = path.findIndex((m) => m.id === question.id)
  const reply = path[index + 1]
  if (index < 0 || reply?.role !== 'assistant') {
    return
  }
  const allowed = () =>
    Boolean(
      canCaptureMemory(sessionId, question.id) &&
      memoryPermit(getSession(sessionId), reply.connection, reply.model) === question.memoryPermit
    )
  const prior = path[index - 2]
  void captureHint(
    sessionId,
    question,
    round,
    session.agent?.id,
    reply.connection,
    reply.model,
    allowed,
    contextFor(session),
    prior?.role === 'user' ? prior : undefined
  ).catch(() => {
    useAssistantLibrary.setState({ failed: true })
    logEvent('storage', 'assistant.memory-enqueue-failed', {}, 'warn')
  })
}

/**
 * 提交指定会话的最新草稿；null 表示新建会话。
 * 保存成功才清空原草稿，期间新输入的内容留在输入框。
 */
export const sendMessage = (targetSessionId: string | null, goal?: AgentGoalDraft) =>
  submitMessage(targetSessionId, goal)

const submitMessage = (
  targetSessionId: string | null,
  goal?: AgentGoalDraft,
  queued?: QueuedDispatch
) => {
  if (get().importingHistory || !get().ready) {
    return false
  }
  const draft = getDraft(targetSessionId)
  const accepted = admittedDrafts.get(targetSessionId)
  if (!queued && accepted?.draft === draft) {
    if (getSession(accepted.sessionId)?.messages.some(({ id }) => id === accepted.messageId)) {
      void retrySaveSessions()
      return false
    }
    admittedDrafts.delete(targetSessionId)
  }
  const currentSession = targetSessionId === null ? undefined : getSession(targetSessionId)
  const selectedAgent = isAgentDesktop()
    ? undefined
    : targetSessionId === null
      ? get().draftAgent
      : currentSession?.agent
  const taskMode =
    !isAgentDesktop() &&
    (targetSessionId === null ? get().draftMode : currentSession?.mode) === 'agent'
  const choosingMode =
    !isAgentDesktop() &&
    targetSessionId === null &&
    get().draftMode === null &&
    useSettings.getState().askChatMode
  const agentProfile =
    selectedAgent &&
    useAssistantLibrary.getState().data.agents.find(({ id }) => id === selectedAgent.id)
  const queueing = !queued && targetSessionId !== null && canQueueSend(get(), targetSessionId)
  const selection = agentProfile?.model ?? useProviders.getState().selection
  const route =
    agentProfile || taskMode || choosingMode || queueing
      ? { selection, deferUpload: true }
      : undefined
  const prepared = queued
    ? {
        text: queued.item.text,
        files: queued.item.files.map((file, index) => ({
          ...file,
          blob: queued.originals[index].blob,
        })),
      }
    : prepareDraftMessage(draft, useUploads.getState().tasks, route)
  if (!prepared) {
    return false
  }
  if (choosingMode) {
    set({ chatModePrompt: { kind: 'send' } })
    return false
  }
  if (taskMode && prepared.files.length && !useSettings.getState().agentTools.attachment) {
    showToast({ key: 'agentAttachmentToolDisabled' })
    return false
  }
  if (
    taskMode &&
    currentSession &&
    !queued &&
    !queueing &&
    !goal &&
    !prepared.files.length &&
    (continueRequest(prepared.text) || /^(?:请\s*)?(?:(?:继续(?:执行|任务)?|接着做)(?:一下)?(?:吧)?|(?:continue|resume|carry on)(?:,?\s+please)?)[。.!！\s]*$/i.test(
      prepared.text.trim()
    ))
  ) {
    const last = getVisibleMessages(currentSession).at(-1)
    const run = last?.role === 'assistant' ? last.task?.run : undefined
    if (
      last?.role === 'assistant' &&
      run &&
      canResumeAgentRun(run) &&
      (currentSession.agentRunMode ?? 'task') === run.mode
    ) {
      if (fileOutputRequired(run, useSettings.getState().agentTools.output)) {
        clearDraft(targetSessionId)
        openSettings('agentTools', { backToConversation: true })
        return true
      }
      if (
        needsConfirmedRetry(run) ||
        last.task?.pendingMcp?.submitted ||
        run.reason === 'connection-changed' ||
        run.reason === 'tools-unavailable' ||
        !resumeAgentRun(currentSession.id, last.id)
      ) {
        showToast({ key: 'agentContinueFromReply' })
        return false
      }
      clearDraft(targetSessionId)
      return true
    }
  }
  const plan =
    taskMode && currentSession ? planConversation(getVisibleMessages(currentSession)) : undefined
  const agentRunMode = plan
    ? 'plan'
    : ((targetSessionId === null ? get().draftAgentRunMode : currentSession?.agentRunMode) ??
      'task')
  if (
    taskMode &&
    agentRunMode === 'goal' &&
    !goal &&
    !(targetSessionId !== null && get().sendQueues.get(targetSessionId)?.editing)
  ) {
    if (queued) {
      return false
    }
    set({ agentGoalPrompt: { sessionId: targetSessionId } })
    return false
  }
  if (queueing && targetSessionId !== null && currentSession) {
    return savePendingDraft(targetSessionId, draft, prepared, selection, goal)
  }
  const { text, files } = prepared
  const now = Date.now()
  let sessionId = targetSessionId
  if (
    sessionId !== null &&
    (deletingSessions.has(sessionId) ||
      getStreamController(sessionId) ||
      contextWrites.has(sessionId) ||
      !getSession(sessionId))
  ) {
    return false
  }
  const persona = currentSession
    ? currentSession.persona
    : taskMode
      ? null
      : activePersona(useSettings.getState().locale, get().draftPersonaId)
  let reply = createReply(persona, targetSessionId, selectedAgent, files.length, queued?.item)
  if (!reply) {
    return false
  }
  if (taskMode) {
    reply = {
      ...reply,
      task: {
        plan: [],
        steps: [],
        artifacts: [],
        run: {
          ...beginAgentRun(reply.id, agentRunMode, goal),
          ...(plan && { revision: plan.revision }),
        },
      },
    }
  }
  if (sessionId === null) {
    const inherit = get().inheritFrom
    const session: Session = {
      id: createId(),
      title: '',
      createdAt: now,
      updatedAt: now,
      messages: [],
      rootMessageId: null,
      ...(taskMode && { mode: 'agent', agentRunMode }),
      ...(taskMode && get().draftWorkspaceId && { workspaceId: get().draftWorkspaceId }),
      ...(inherit && inherit.messages.length > 0
        ? { inherited: inherit, contextSummary: inherit.contextSummary }
        : null),
      ...(persona ? { persona } : null),
      // 接续来的角色表直接成为新会话自己的：不依赖 inherited 是否保留，源会话删了也不受影响
      ...(inherit?.voiceRoles?.length && {
        voiceRoles: inherit.voiceRoles.map((role) => ({ ...role, aliases: [...role.aliases] })),
      }),
      ...(reply.agent ? { agent: { id: reply.agent.id, name: reply.agent.name } } : {}),
      ...(get().draftMemoryPaused ? { memoryPaused: true } : {}),
    }
    sessionId = session.id
    touchSession(session.id)
    set((state) => ({
      sessions: [toSessionSummary(session), ...state.sessions],
      sessionCache: { ...state.sessionCache, [session.id]: session },
      activeId: session.id,
      inheritFrom: null,
      draftAgent: null,
      draftPersonaId: undefined,
      draftMemoryPaused: false,
      draftMode: null,
      draftAgentRunMode: 'task',
      draftWorkspaceId: undefined,
      agentGoalPrompt: null,
    }))
  }
  const current = getSession(sessionId)
  if (!current) {
    return false
  }
  const history = getVisibleMessages(current)
  const skipCompressionPreflight = manualCompressionOutcomes.get(current.messages)?.skipPreflight
  manualCompressionOutcomes.delete(current.messages)
  if (!queued && get().sendQueues.has(sessionId)) {
    updateSendQueue(sessionId, (queue) => ({ ...queue, pause: undefined, error: undefined }))
  }
  const question: UserMessage = {
    id: queued?.item.id ?? createId(),
    memoryPermit: queued
      ? queued.item.memoryPermit
      : memoryPermit(current, reply.connection, reply.model),
    role: 'user',
    content: text,
    files: files.map(({ id, serverId, name, size, isImage, mimeType }) => ({
      id,
      serverId,
      ...(isImage && serverId ? { imageSizeChecked: true } : {}),
      name,
      size,
      isImage,
      mimeType,
    })),
    createdAt: now,
  }
  const override = useProviders.getState().reasoningOverride
  if (targetSessionId === null && override?.sessionId === null) {
    setReasoningOverride(sessionId, override.level, override.selection)
  }
  if (queued) {
    beginPendingAdmission(current, history, question, reply, queued)
    return true
  }
  admittedDrafts.set(targetSessionId, {
    owner: targetSessionId,
    sessionId,
    messageId: question.id,
    draft,
  })
  updateSession(sessionId, (session) => ({
    ...appendBranch(session, history.at(-1)?.id ?? null, [question, reply]),
    updatedAt: now,
  }))
  if (files.length > 0) {
    pendingFiles.set(sessionId, [
      ...(pendingFiles.get(sessionId) ?? []),
      ...files.map(({ id, blob }) => ({ id, blob })),
    ])
  }
  const beforeRequest = persist(sessionId).then((saved) => {
    if (!saved && taskMode) {
      throw new Error('Agent checkpoint could not be saved')
    }
    if (saved) {
      captureMemory(current.id, question, history.filter(({ role }) => role === 'user').length + 1)
    }
  })
  void streamReply(
    sessionId,
    reply,
    {
      history,
      question,
      inherited: current.inherited ?? null,
      persona: current.persona ?? null,
      skipCompressionPreflight,
    },
    'ask',
    undefined,
    beforeRequest
  )
  return true
}

/** 重新生成当前路径上的回答：在原问题下新增版本，不覆盖旧回答和后续对话。 */
export const regenerateReply = (sessionId: string, messageId?: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const index =
    messageId === undefined ? path.length - 1 : path.findIndex((m) => m.id === messageId)
  const question = path[index - 1]
  const previous = path[index]
  if (question?.role !== 'user' || previous?.role !== 'assistant') {
    return
  }
  const history = path.slice(0, index - 1)
  const reply = createReply(session.persona, sessionId, session.agent, question.files.length)
  if (!reply) {
    return
  }
  const playback = useReadAloud.getState()
  const followVoice =
    get().activeId === sessionId && playback.roleReply && playback.messageId === previous.id
  if (get().activeId === sessionId) {
    stopReadAloud()
  }
  if (!isAgentDesktop() && session.mode === 'agent' && previous.task?.run?.mode === 'plan') {
    reply.task = {
      plan: [],
      steps: [],
      artifacts: [],
      run: {
        ...beginAgentRun(reply.id, 'plan'),
        revision: planConversation(history)?.revision ?? previous.task.run.revision,
      },
    }
  }
  logEvent('chat', 'reply.regenerated', {
    sessionId,
    replyId: reply.id,
    previousReplyId: previous.id,
  })
  if (
    (!previous.blocks.some(isPictureBlock) ||
      (previous.connection?.providerId === reply.connection?.providerId &&
        previous.connection?.revision === reply.connection?.revision)) &&
    (previous.status === 'error' || previous.blocks.some(isPictureBlock)) &&
    reply.search &&
    (previous.blocks.some(isPictureBlock) ||
      reply.connection?.providerId !== 'deepseek' ||
      !supportsOfficialChatExtensions(reply.model ?? MODEL))
  ) {
    const resultIds = new Set(
      standaloneSearchResults(previous.blocks).map(({ tool_use_id }) => tool_use_id)
    )
    if (resultIds.size) {
      // Carry the sources into the new reply version. The old version already records the search cost.
      reply.blocks = previous.blocks.filter((block) =>
        block.type === 'server_tool_use'
          ? resultIds.has(block.id)
          : block.type === 'web_search_tool_result' && resultIds.has(block.tool_use_id)
      )
    }
  }
  updateSession(sessionId, (s) => ({
    ...appendBranch(s, question.id, [reply]),
    updatedAt: Date.now(),
  }))
  persist(sessionId)
  if (followVoice) {
    playLiveRoleVoice(sessionId, reply)
  }
  return streamReply(sessionId, reply, {
    history,
    question,
    inherited: session.inherited ?? null,
    persona: session.persona ?? null,
  }).then(() => {
    const regenerated = getSession(sessionId)?.messages.find((message) => message.id === reply.id)
    return regenerated?.role === 'assistant' ? regenerated : undefined
  })
}

/** 编辑提问后新增同父版本，保留原文件；旧问题的所有回答与后续对话仍可切回。 */
export const editMessage = (sessionId: string, messageId: string, content: string): boolean => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return false
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return false
  }
  const path = getVisibleMessages(session)
  const index = path.findIndex((message) => message.id === messageId)
  const previous = path[index]
  const text = content.trim()
  if (previous?.role !== 'user' || (!text && previous.files.length === 0)) {
    return false
  }
  const question: UserMessage = {
    id: createId(),
    role: 'user',
    content: text,
    files: previous.files,
    createdAt: Date.now(),
  }
  const reply = createReply(session.persona, sessionId, session.agent, question.files.length)
  if (!reply) {
    return false
  }
  question.memoryPermit = memoryPermit(session, reply.connection, reply.model)
  logEvent('chat', 'question.edited', {
    sessionId,
    replyId: reply.id,
    attachmentCount: question.files.length,
  })
  updateSession(sessionId, (s) => ({
    ...appendBranch(s, path[index - 1]?.id ?? null, [question, reply]),
    updatedAt: Date.now(),
  }))
  const history = path.slice(0, index)
  const saved = persist(sessionId).then((ok) => {
    if (ok) {
      captureMemory(sessionId, question, history.filter(({ role }) => role === 'user').length + 1)
    }
  })
  void streamReply(
    sessionId,
    reply,
    {
      history,
      question,
      inherited: session.inherited ?? null,
      persona: session.persona ?? null,
    },
    'ask',
    undefined,
    saved
  )
  return true
}

export const selectMessageVersion = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  if (getStreamController(sessionId)) {
    return
  }
  const previous = getSession(sessionId)
  if (!previous) {
    return
  }
  const next = selectVersion(previous, messageId)
  if (next === previous) {
    return
  }
  updateSession(sessionId, () => next)
  set((state) => ({ historyBranchRevision: state.historyBranchRevision + 1 }))
  logEvent('chat', 'reply.version-selected', { sessionId, messageId })
  persist(sessionId)
}

/** 继续最后一条未完成的回答：保留原消息与开关，仅将新流的内容追加到原块之后。 */
export const continueReply = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const question = path.at(-2)
  const previous = path.at(-1)
  if (
    question?.role !== 'user' ||
    previous?.role !== 'assistant' ||
    previous.id !== messageId ||
    !canContinueReply(previous)
  ) {
    return
  }
  const { thinking, search } = useSettings.getState()
  const reply: AssistantMessage = {
    ...previous,
    // 未记录请求配置的回复，续写时使用默认模型和当前开关。
    model: previous.model ?? MODEL,
    thinking: previous.thinking ?? thinking,
    search: previous.search ?? search,
    status: 'pending',
    stopReason: undefined,
    stopDetails: undefined,
    error: undefined,
  }
  updateReply(sessionId, reply)
  logEvent('chat', 'reply.continued', { sessionId, replyId: reply.id })
  updateSession(sessionId, (s) => ({ ...s, updatedAt: Date.now() }))
  persist(sessionId)
  void streamReply(sessionId, reply, {
    history: path.slice(0, -2),
    question,
    prefix: previous,
    inherited: session.inherited ?? null,
    persona: session.persona ?? null,
  })
}

/** 附件补传失败后重试：保留原回答位置，重新补传并请求 */
export const retryUpload = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const index = path.findIndex((message) => message.id === messageId)
  const question = path[index - 1]
  const previous = path[index]
  if (
    question?.role !== 'user' ||
    previous?.role !== 'assistant' ||
    previous.error?.kind !== 'upload'
  ) {
    return
  }
  const reply: AssistantMessage = { ...previous, status: 'pending', error: undefined }
  logEvent('upload', 'reply.retry-requested', { sessionId, replyId: reply.id })
  updateReply(sessionId, reply)
  persist(sessionId)
  void streamReply(sessionId, reply, {
    history: path.slice(0, index - 1),
    question,
    inherited: session.inherited ?? null,
    persona: session.persona ?? null,
  })
}

export const retryContextReply = (
  id: string,
  replyId: string,
  mode: 'compress' | 'send' | 'recent'
) => {
  const session = getSession(id)
  if (!session || getStreamController(id) || get().importingHistory || deletingSessions.has(id)) {
    return
  }
  const path = getVisibleMessages(session),
    index = path.findIndex((m) => m.id === replyId)
  const question = path[index - 1],
    previous = path[index]
  const local = previous?.role === 'assistant' ? previous.error?.localMessage : undefined
  const singleTurn = previous?.role === 'assistant' && previousOfficialTurnLimit(previous)
  const rejected = !singleTurn && contextReplyWasRejected(local)
  const refused = !rejected && local?.key === 'compressionFailedRefused'
  const pause = get().sendQueues.get(id)?.pause
  const stoppedCompression =
    pause?.replyId === replyId && pause.detail?.key === 'compressionCancelled'
  if (
    question?.role !== 'user' ||
    previous?.role !== 'assistant' ||
    (previous.status !== 'error' && !(stoppedCompression && previous.status === 'stopped')) ||
    (!stoppedCompression &&
      !singleTurn &&
      !rejected &&
      !['compressionSuggested', 'compressionUnavailable'].includes(local?.key ?? '') &&
      !isCompressionFailure(local?.key)) ||
    (mode === 'send' && rejected) ||
    (mode === 'compress' && local?.key === 'compressionRefusalTooLong') ||
    (refused && mode !== 'send')
  ) {
    return
  }
  if (
    pause?.replyId === replyId ||
    (local?.key === 'compressionSuggested' && pause?.kind === 'restored')
  ) {
    updateSendQueue(id, (queue) => ({ ...queue, pause: undefined, error: undefined }))
  }
  const reply: AssistantMessage = {
    ...previous,
    status: 'pending',
    timing: undefined,
    error: undefined,
    stopReason: undefined,
    stopDetails: undefined,
  }
  const rejection =
    rejected || refused
      ? {
          ...local?.params,
          ...(rejected ? { recoverContext: 1 } : {}),
          ...(refused ? { compressionRefused: 1 } : {}),
          ...(isContextRejection(local?.key) && local ? { rejectionKey: local.key } : {}),
        }
      : undefined
  updateReply(id, reply)
  persist(id)
  void streamReply(
    id,
    reply,
    {
      history: path.slice(0, index - 1),
      question,
      prefix: previous.blocks.length ? previous : undefined,
      inherited: session.inherited,
      persona: session.persona,
    },
    singleTurn ? 'send' : mode === 'compress' && rejected ? 'recover' : mode,
    rejection
  )
}

export const setDraftPersona = (id: string) => {
  const { personas, defaultId } = usePersonas.getState()
  if (
    get().importingHistory ||
    get().draftMode === 'agent' ||
    !personas.some((item) => item.id === id && usablePersona(item))
  ) {
    return false
  }
  set({ draftPersonaId: id === defaultId ? undefined : id, draftAgent: null })
  return true
}

export const personaBusy = (state: ChatState, id: string) =>
  state.importingHistory ||
  Object.hasOwn(state.streaming, id) ||
  Object.hasOwn(state.compressing, id) ||
  !!state.sendQueues.get(id)?.saved?.items.length

/** 应用人设仅影响后续生成，已有回复及续写快照保留。 */
export const setSessionPersona = (
  sessionId: string,
  persona: { name: string; prompt: string } | null
): boolean => {
  const current = getSession(sessionId)
  if (
    !current ||
    current.mode === 'agent' ||
    personaBusy(get(), sessionId) ||
    deletingSessions.has(sessionId) ||
    getStreamController(sessionId) ||
    contextWrites.has(sessionId) ||
    queueAdmissions.has(sessionId) ||
    queueWrites.has(sessionId) ||
    (persona && !persona.prompt.trim())
  ) {
    return false
  }
  updateSession(sessionId, (session) => ({
    ...session,
    messages: session.messages.map((message) =>
      message.role === 'assistant' && message.systemPrompt === undefined
        ? {
            ...message,
            systemPrompt:
              session.persona?.prompt ||
              (!message.connection || message.connection.providerId === 'deepseek'
                ? SYSTEM_PROMPT
                : 'You are a helpful assistant.'),
          }
        : message
    ),
    persona,
    agent: null,
    updatedAt: Date.now(),
  }))
  void persist(sessionId)
  logEvent('persona', 'session.persona-changed', { sessionId, hasPersona: Boolean(persona) })
  return true
}

export const setSessionAgent = (sessionId: string | null, agent: AgentRef | null) => {
  if (get().importingHistory) {
    return
  }
  if (sessionId === null) {
    set({ draftAgent: agent, ...(agent && { draftPersonaId: undefined }) })
    return
  }
  if (!getSession(sessionId) || getStreamController(sessionId)) {
    return
  }
  cancelLearning(sessionId)
  updateSession(sessionId, (session) => ({ ...session, agent }))
  void persist(sessionId)
}

export const setSessionMemoryPaused = (sessionId: string | null, memoryPaused: boolean) => {
  if (get().importingHistory) {
    return
  }
  if (sessionId === null) {
    set({ draftMemoryPaused: memoryPaused })
    return
  }
  if (!getSession(sessionId)) {
    return
  }
  if (memoryPaused) {
    cancelLearning(sessionId)
  }
  updateSession(sessionId, (session) => ({ ...session, memoryPaused }))
  void persist(sessionId)
}

// Stream startup is deferred until the action groups have been wired together.
function streamReply(
  sessionId: string,
  initial: AssistantMessage,
  original: Request,
  mode?: CompressionMode,
  rejection?: TranslationParams,
  beforeRequest?: Promise<void>,
  resumeOptions?: AgentResumeOptions,
  pendingController?: AbortController
): Promise<void> {
  return runStream(
    sessionId,
    initial,
    original,
    mode,
    rejection,
    beforeRequest,
    resumeOptions,
    pendingController
  )
}

const syncActionsContext = {
  get,
  deletingSessions,
  unsavedSessions,
  pendingFiles,
  queueAdmissions,
  queueWrites,
  contextWrites,
  flushChatUpdates,
  getSession,
  getStreamController,
  settleAdmittedDraft,
  draftForSave,
  set,
  sortSessions,
  resyncSessions,
}
export type SyncActionsContext = typeof syncActionsContext
const { conversationBusyForSync, unsavedChatSnapshot, keepConflictingChats } =
  createSyncActions(syncActionsContext)
export { conversationBusyForSync, unsavedChatSnapshot, keepConflictingChats }

const attachmentActionsContext = {
  pendingFiles,
  updateSession,
  persist,
  loadBackupFile,
  getSession,
  getHistoryEpoch: () => historyEpoch,
}
export type AttachmentActionsContext = typeof attachmentActionsContext
const {
  agentFileScope,
  refreshRequest,
  prepareFiles,
  withSummaryText,
  localDocumentRetry,
  reuploadInvalidatedFiles,
  waitForRetry,
  healUnsupportedImage,
} = createAttachmentActions(attachmentActionsContext)

const sendQueueContext = {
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
  compressSession: (id: string): Promise<unknown> => compressSession(id),
}
export type SendQueueContext = typeof sendQueueContext
const {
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
} = createSendQueueActions(sendQueueContext)
export {
  canSendPendingWithContext,
  resumeSendQueue,
  rebindPendingSend,
  editPendingSend,
  cancelPendingEdit,
  cancelPendingSend,
}

const compressionActionsContext = {
  get,
  contextWrites,
  getSession,
  deletingSessions,
  persist,
  schedulePendingSend,
  set,
  getHistoryEpoch: () => historyEpoch,
  manualCompressionFor,
  unsavedSessions,
  updateSession,
  getStreamController,
  updateSendQueue,
  manualCompressionOutcomes,
  pauseSendQueue,
}
export type CompressionActionsContext = typeof compressionActionsContext
const {
  currentContextSummary,
  compressSession,
  resolveCompressionModelConnection,
  keepApprovedCompression,
  unfinishedSplit,
  saveContext,
  compressRounds,
  recordCompressionReceipt,
  compressionProgressMessage,
  compressionPreflight,
  editContextSummary,
  restoreFullContext,
} = createCompressionActions(compressionActionsContext)
export {
  currentContextSummary,
  compressionProgressMessage,
  compressionPreflight,
  compressSession,
  resolveCompressionModelConnection,
  editContextSummary,
  restoreFullContext,
}

const agentActionsContext = {
  getSession,
  getStreamController,
  get,
  deletingSessions,
  updateReply,
  persist,
  set,
  scheduleProgressSave,
  updateSession,
  sendMessage,
  createReply,
  streamReply,
  getHistoryEpoch: () => historyEpoch,
  ensureSessionLoaded,
}
export type AgentActionsContext = typeof agentActionsContext
const {
  forgetInstallRequests,
  resumeInstalledTasks,
  agentStopRequests,
  reattachGoalIfNeeded,
  resumeAgentRun,
  applyGoalSnapshot,
  retryAgentArtifactSync,
  snapshotAgentHistory,
  setAgentRunMode,
  bindWorkspace,
  dismissAgentGoal,
  chooseAgentGoal,
  approveAgentPlan,
  answerAgentQuestion,
  requestAgentRuntime,
  pauseAgentRun,
  endAgentRun,
} = createAgentActions(agentActionsContext)
export {
  retryAgentArtifactSync,
  snapshotAgentHistory,
  setAgentRunMode,
  bindWorkspace,
  dismissAgentGoal,
  chooseAgentGoal,
  approveAgentPlan,
  answerAgentQuestion,
  requestAgentRuntime,
  resumeAgentRun,
  pauseAgentRun,
  endAgentRun,
}

const replyStreamContext = {
  getSession,
  agentFileScope,
  titleRequests,
  set,
  get,
  playLiveRoleVoice,
  unsavedSessions,
  updateReply,
  scheduleProgressSave,
  PROGRESS_SAVE_WINDOW,
  streamFlushes,
  standaloneSearchResults,
  loadBackupFile,
  updateSession,
  persist,
  keepApprovedCompression,
  unfinishedSplit,
  saveContext,
  compressRounds,
  resolveCompressionModelConnection,
  recordCompressionReceipt,
  queueWrites,
  refreshRequest,
  prepareFiles,
  withSummaryText,
  replySystemPrompt,
  agentStopRequests,
  applyGoalSnapshot,
  serverTools,
  localDocumentRetry,
  reuploadInvalidatedFiles,
  waitForRetry,
  healUnsupportedImage,
  pauseSendQueue,
  schedulePendingSend,
  getHistoryEpoch: () => historyEpoch,
  deletingSessions,
  getStreamController,
  canCaptureMemory,
}
export type ReplyStreamContext = typeof replyStreamContext
const runStream = createReplyStream(replyStreamContext)

// 会话选择变化时持久化，App 重启后恢复上次打开的会话
useChatStore.subscribe((state) => {
  if (state.activeId === lastActiveId) {
    return
  }
  lastActiveId = state.activeId
  stopReadAloud()
  writeActiveSession(state.activeId)
})

useSettings.subscribe((state, previous) => {
  if (previous.roleVoice.enabled && !state.roleVoice.enabled && useReadAloud.getState().roleReply) {
    stopReadAloud()
  }
})

resumeLearning(
  (id) =>
    !get().ready ||
    get().importingHistory ||
    deletingSessions.has(id) ||
    Boolean(getStreamController(id)) ||
    Boolean(getSession(id)?.memoryPaused)
)
