import { showToast } from '../../components/base/toastState.js'
import { createId } from '../../utils/id.js'
import { useSettings } from '../settings.js'
import { diagnosticError, logEvent } from '../diagnostics/log.js'
import { getVisibleMessages } from './branches.js'
import * as db from './db.js'
import { allSessionMessages, mapSessionMessages } from './sessionData.js'
import { usageEntries } from './usage.js'
import { type TaskProgress } from '../tasks/tools.js'
import { runtimeInstalls, trackRuntimeInstall } from '../tasks/runtimeInstalls.js'
import { runtimeInfo } from '../tasks/deviceRuntime.js'
import { isAgentDesktop } from '../tasks/agentPlatform.js'
import {
  canResumeAgentRun,
  fileOutputRequired,
  needsConfirmedRetry,
  isPlanWaitingForUser,
  recordTaskAnswer,
  resumesInForeground,
  resumeLimit,
  isAgentBudgetMinutes,
  type AgentBudgetMinutes,
  type AgentRunMode,
  type AgentResumeOptions,
  type AgentTaskRun,
} from '../tasks/runState.js'
import {
  agentGoalBridge,
  readGoalArtifact,
  readGoalSnapshot,
  watchGoal,
  type GoalSnapshot,
} from '../tasks/goalBridge.js'
import { type AssistantMessage, type Session } from './types.js'
import type { AgentActionsContext } from './store.js'

export const createAgentActions = (context: AgentActionsContext) => {
  const {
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
    getHistoryEpoch,
    ensureSessionLoaded,
  } = context

  const collectGoalArtifacts = async (
    bridge: NonNullable<ReturnType<typeof agentGoalBridge>>,
    task: TaskProgress,
    snapshot: GoalSnapshot
  ) => {
    const artifacts = new Map(task.artifacts.map((file) => [file.id, file]))
    let artifactSyncPending = 0
    for (const file of snapshot.artifacts) {
      if (artifacts.has(file.id)) {
        continue
      }
      try {
        const blob = await readGoalArtifact(bridge, snapshot.run.id, file)
        await db.saveFiles([{ id: file.id, blob }])
        artifacts.set(file.id, file)
      } catch (error) {
        artifactSyncPending++
        logEvent(
          'chat',
          'task.host.artifact-sync-failed',
          {
            runId: snapshot.run.id,
            bytes: file.size,
            ...diagnosticError(error),
          },
          'warn'
        )
      }
    }
    return {
      artifacts: [...artifacts.values()],
      artifactSyncPending: artifactSyncPending || undefined,
    }
  }

  const retryAgentArtifactSync = async (sessionId: string, replyId: string) => {
    const bridge = agentGoalBridge()
    const message = getSession(sessionId)?.messages.find(
      (item): item is AssistantMessage => item.id === replyId && item.role === 'assistant'
    )
    const task = message?.task
    if (
      !bridge ||
      !message ||
      !task?.run ||
      !task.artifactSyncPending ||
      getStreamController(sessionId) ||
      get().importingHistory ||
      deletingSessions.has(sessionId)
    ) {
      return false
    }
    try {
      const { snapshot } = await readGoalSnapshot(bridge, task.run.id)
      if (!snapshot || snapshot.run.id !== task.run.id) {
        return false
      }
      const result = await collectGoalArtifacts(bridge, task, snapshot)
      if (
        getStreamController(sessionId) ||
        get().importingHistory ||
        !getSession(sessionId)?.messages.includes(message)
      ) {
        return false
      }
      updateReply(sessionId, { ...message, task: { ...task, ...result } })
      return (await persist(sessionId)) && !result.artifactSyncPending
    } catch (error) {
      logEvent(
        'chat',
        'task.host.artifact-sync-failed',
        {
          runId: task.run.id,
          ...diagnosticError(error),
        },
        'warn'
      )
      return false
    }
  }

  const applyGoalSnapshot = async (
    current: AssistantMessage,
    snapshot: GoalSnapshot
  ): Promise<AssistantMessage> => {
    const bridge = agentGoalBridge()
    if (!bridge || snapshot.run.id !== current.task?.run?.id) {
      return current
    }
    const { run } = snapshot
    const previousRun = current.task.run
    if (
      run.status !== 'running' &&
      (run.status !== previousRun.status || run.reason !== previousRun.reason)
    ) {
      logEvent(
        'chat',
        'task.host.settled',
        {
          requestId: run.id,
          status: run.status,
          reason: run.reason,
          elapsedMs: run.elapsedMs,
          requestCount: run.totalRequests,
          segmentRequests: run.segmentRequests,
          budgetRequests: run.budgetRequests,
          requestInFlight: run.requestInFlight,
          fileCount: snapshot.artifacts.length,
        },
        run.status === 'blocked' || run.status === 'failed' ? 'warn' : 'info'
      )
    }
    const finished = new Set(
      current.task.steps.filter(({ status }) => status !== 'working').map(({ id }) => id)
    )
    for (const step of snapshot.steps) {
      if (step.status !== 'working' && !finished.has(step.id)) {
        const evidence = step.evidence?.[0]
        logEvent(
          'chat',
          'task.host.step.finished',
          {
            requestId: run.id,
            toolKind: step.kind,
            status: step.status,
            reason: step.failure,
            elapsedMs: step.elapsedMs,
            bytes: evidence?.downloadedBytes,
            rangeStart: evidence?.range?.start,
            rangeEnd: evidence?.range?.end,
            partial: evidence?.partial,
            retryAt: step.retryAt,
          },
          step.status === 'failed' ? 'warn' : 'info'
        )
      }
    }
    const artifactState = await collectGoalArtifacts(bridge, current.task, snapshot)
    const blocks =
      snapshot.blockOffset !== undefined && snapshot.blockCount !== undefined
        ? [
            ...current.blocks.slice(0, snapshot.blockOffset),
            ...(snapshot.blocks ?? []),
            ...current.blocks.slice(
              snapshot.blockOffset + (snapshot.blocks?.length ?? 0),
              snapshot.blockCount
            ),
          ]
        : snapshot.blocks?.length
          ? snapshot.blocks
          : snapshot.answer
            ? [{ type: 'text' as const, text: snapshot.answer }]
            : current.blocks
    const status =
      snapshot.run.status === 'running'
        ? 'streaming'
        : snapshot.run.status === 'completed' || snapshot.run.status === 'partial'
          ? 'done'
          : 'stopped'
    return {
      ...current,
      status,
      blocks,
      nativeActivity: snapshot.run.status === 'running' ? snapshot.activity : undefined,
      timing: {
        elapsedMs: (snapshot.run.elapsedBeforeResume ?? 0) + snapshot.run.elapsedMs,
        generation: snapshot.generation ?? current.timing?.generation,
      },
      task: {
        ...current.task,
        run: snapshot.run,
        plan: snapshot.plan,
        steps: snapshot.steps,
        readBatch: snapshot.readBatch,
        ...artifactState,
      },
      ...(snapshot.usage && {
        usage: {
          input_tokens: snapshot.usage.input,
          output_tokens: snapshot.usage.output,
          cache_read_input_tokens: snapshot.usage.cacheRead,
          cache_creation_input_tokens: snapshot.usage.cacheWrite,
          cache_counts: snapshot.usage.cacheCounts,
        },
      }),
      ...(snapshot.usageEntries?.length && {
        usageHistory: snapshot.usageEntries.map((entry) => ({
          ...entry,
          providerId: entry.providerId ?? current.connection?.providerId,
          requestedModel: entry.requestedModel ?? current.model ?? undefined,
        })),
        responseModel: snapshot.usageEntries.at(-1)?.model ?? current.responseModel,
      }),
    }
  }

  const reattachGoalIfNeeded = async (sessionId: string) => {
    const bridge = agentGoalBridge()
    const session = getSession(sessionId)
    const candidate = session && getVisibleMessages(session).at(-1)
    if (
      !bridge ||
      isAgentDesktop() ||
      getStreamController(sessionId) ||
      candidate?.role !== 'assistant' ||
      !candidate.task?.run?.background ||
      candidate.task.run.status !== 'paused' ||
      candidate.task.run.reason !== 'interrupted'
    ) {
      return
    }
    const controller = new AbortController()
    set((state) => ({ streaming: { ...state.streaming, [sessionId]: controller } }))
    let cancellation: ReturnType<typeof bridge.control> | undefined
    const abort = () => {
      cancellation ??= bridge
        .control({
          id: candidate.task?.run?.id ?? '',
          action: agentStopRequests.get(sessionId) === 'stopped' ? 'end' : 'pause',
        })
        .catch(() => ({ changed: false }))
    }
    controller.signal.addEventListener('abort', abort, { once: true })
    try {
      let current = candidate
      await watchGoal(bridge, candidate.task.run.id, controller.signal, async (snapshot) => {
        current = await applyGoalSnapshot(current, snapshot)
        updateReply(sessionId, current)
        if (snapshot.run.status === 'running') {
          scheduleProgressSave(sessionId)
        } else {
          await persist(sessionId)
        }
      })
    } catch {
      logEvent('chat', 'task.host.reattach-failed', { runId: candidate.task.run.id }, 'warn')
    } finally {
      controller.signal.removeEventListener('abort', abort)
      agentStopRequests.delete(sessionId)
      if (cancellation) {
        const stopped = await cancellation
        if (stopped.changed) {
          try {
            const { snapshot } = await readGoalSnapshot(bridge, candidate.task.run.id)
            if (snapshot && getSession(sessionId)) {
              updateReply(sessionId, await applyGoalSnapshot(candidate, snapshot))
              await persist(sessionId)
            }
          } catch {
            logEvent(
              'chat',
              'task.host.stop-not-observed',
              { runId: candidate.task.run.id },
              'warn'
            )
          }
        }
      }
      if (getStreamController(sessionId) === controller) {
        set((state) => ({
          streaming: Object.fromEntries(
            Object.entries(state.streaming).filter(([id]) => id !== sessionId)
          ),
        }))
      }
    }
  }

  const snapshotAgentHistory = async (session: Session): Promise<Session> => {
    const bridge = agentGoalBridge()
    if (!bridge) {
      return session
    }
    const snapshots = new Map<string, AssistantMessage>()
    for (const message of allSessionMessages(session)) {
      if (
        message.role !== 'assistant' ||
        !message.task?.run?.background ||
        snapshots.has(message.id)
      ) {
        continue
      }
      const { snapshot } = await readGoalSnapshot(bridge, message.task.run.id)
      if (snapshot?.run.id === message.task.run.id) {
        const synced = await applyGoalSnapshot(message, snapshot)
        if (synced.task?.artifactSyncPending) {
          throw new Error('Agent backup artifact unavailable')
        }
        snapshots.set(message.id, synced)
      }
    }
    return snapshots.size
      ? mapSessionMessages(session, (message) => snapshots.get(message.id) ?? message)
      : session
  }

  const setAgentRunMode = (sessionId: string | null, mode: AgentRunMode): boolean => {
    if (isAgentDesktop()) {
      return false
    }
    if (sessionId === null) {
      if (get().draftMode !== 'agent') {
        return false
      }
      set({ draftAgentRunMode: mode })
      return true
    }
    if (
      get().importingHistory ||
      getStreamController(sessionId) ||
      getSession(sessionId)?.mode !== 'agent'
    ) {
      return false
    }
    updateSession(sessionId, (session) => ({ ...session, agentRunMode: mode }))
    void persist(sessionId)
    return true
  }

  const bindWorkspace = async (sessionId: string | null, workspaceId: string | undefined) => {
    if (isAgentDesktop() || get().importingHistory) {
      return false
    }
    if (sessionId === null) {
      if (get().draftMode !== 'agent') {
        return false
      }
      set({ draftWorkspaceId: workspaceId })
      return true
    }
    const session = getSession(sessionId)
    if (session?.mode !== 'agent' || getStreamController(sessionId)) {
      return false
    }
    updateSession(sessionId, (current) => ({ ...current, workspaceId }))
    if (await persist(sessionId)) {
      return true
    }
    updateSession(sessionId, (current) =>
      current.workspaceId === workspaceId
        ? { ...current, workspaceId: session.workspaceId }
        : current
    )
    return false
  }

  const dismissAgentGoal = () => set({ agentGoalPrompt: null })

  const chooseAgentGoal = (criteria: string[], minutes: AgentBudgetMinutes): boolean => {
    const pending = get().agentGoalPrompt
    const checks = [...new Set(criteria.map((item) => item.trim()).filter(Boolean))]
    if (
      !pending ||
      !isAgentBudgetMinutes(minutes) ||
      !checks.length ||
      checks.length > 8 ||
      checks.some((item) => item.length > 240)
    ) {
      return false
    }
    const started = sendMessage(pending.sessionId, { criteria: checks, minutes })
    if (started) {
      dismissAgentGoal()
    }
    return started
  }

  const agentReplyAtTail = (sessionId: string, replyId: string) => {
    const current = getSession(sessionId)
    if (
      !current ||
      isAgentDesktop() ||
      current.mode !== 'agent' ||
      deletingSessions.has(sessionId) ||
      get().importingHistory
    ) {
      return undefined
    }
    const path = getVisibleMessages(current)
    const question = path.at(-2)
    const reply = path.at(-1)
    if (
      question?.role !== 'user' ||
      reply?.role !== 'assistant' ||
      reply.id !== replyId ||
      !reply.task?.run
    ) {
      return undefined
    }
    return {
      current,
      question,
      reply: reply as AssistantMessage & { task: TaskProgress & { run: AgentTaskRun } },
      history: path.slice(0, -2),
    }
  }

  const proceedAgentRun = (
    sessionId: string,
    replyId: string,
    revision?: number,
    options?: AgentResumeOptions,
    decision?: { id: string; value: string; typed: boolean }
  ) => {
    const entry = agentReplyAtTail(sessionId, replyId)
    if (!entry || getStreamController(sessionId)) {
      return false
    }
    const { reply, question, history, current } = entry
    const run = reply.task.run
    if (fileOutputRequired(run, useSettings.getState().agentTools.output)) {
      return false
    }
    const approval = revision !== undefined
    const answers = decision && recordTaskAnswer(run, decision.id, decision.value, decision.typed)
    if (
      approval
        ? run.mode !== 'plan' ||
          run.status !== 'awaiting-review' ||
          run.revision !== revision ||
          !reply.task.plan.length
        : decision
          ? !answers
          : !canResumeAgentRun(run)
    ) {
      return false
    }
    const limit = resumeLimit(run, options)
    const plan = approval
      ? reply.task.plan.map((step, index) => ({
          ...step,
          status: index === 0 ? ('working' as const) : ('todo' as const),
        }))
      : reply.task.plan
    const decisionFields = {
      ...(answers && { answers, pendingQuestion: undefined, question: undefined }),
      ...(approval && { approvedRevision: run.revision }),
    }
    if ((answers || approval || run.reason === 'waiting-runtime') && run.totalRequests >= limit) {
      // Consume this decision once, including an installation callback. Only the explicit
      // add-budget action may start another billable round.
      updateReply(sessionId, {
        ...reply,
        task: {
          ...reply.task,
          plan,
          run: {
            ...run,
            ...decisionFields,
            status: 'blocked',
            reason: 'budget-requests',
          },
        },
      })
      void persist(sessionId)
      return true
    }
    if (
      ((needsConfirmedRetry(run) || reply.task.pendingMcp?.submitted) &&
        !options?.retryUnconfirmed) ||
      run.totalRequests >= limit ||
      (run.retryAt ?? 0) > Date.now()
    ) {
      return false
    }
    const replacement = options?.useCurrentConnection
      ? createReply(current.persona, sessionId, undefined, question.files.length)
      : undefined
    if (options?.useCurrentConnection && !replacement) {
      return false
    }
    const planning = run.mode === 'plan' && !approval && run.approvedRevision === undefined
    const updated: AssistantMessage = {
      ...reply,
      ...(replacement && {
        model: replacement.model,
        connection: replacement.connection,
        responseModel: undefined,
        usageHistory: usageEntries(reply).map((entry) => ({
          ...entry,
          providerId: entry.providerId ?? null,
        })),
        reasoning: replacement.reasoning,
        thinking: replacement.thinking,
        search: replacement.search,
        memoryUse: undefined,
      }),
      status: 'pending',
      stopReason: undefined,
      stopDetails: undefined,
      error: undefined,
      task: {
        ...reply.task,
        warning: undefined,
        ...(run.reason === 'runtime-interrupted' &&
          reply.task.pendingRuntime &&
          options?.retryUnconfirmed && {
            pendingRuntime: {
              ...reply.task.pendingRuntime,
              id: createId(),
              submitted: false,
              installRequested: false,
            },
          }),
        plan,
        run: {
          ...run,
          ...decisionFields,
          status: planning ? 'planning' : 'running',
          reason: undefined,
          requestLimit: limit,
          retryAt: undefined,
          segmentRequests: 0,
          startedAt: Date.now(),
          elapsedMs: 0,
          elapsedBeforeResume: (run.elapsedBeforeResume ?? 0) + run.elapsedMs,
          requestInFlight: false,
          background: replacement || resumesInForeground(run.reason) ? false : run.background,
        },
      },
    }
    updateReply(sessionId, updated)
    void streamReply(
      sessionId,
      updated,
      {
        history,
        question,
        inherited: current.inherited,
        persona: current.persona,
      },
      'ask',
      undefined,
      persist(sessionId).then((saved) => {
        if (!saved) {
          throw new Error('Agent checkpoint could not be saved')
        }
      }),
      options
    )
    return true
  }

  const approveAgentPlan = (sessionId: string, replyId: string, revision: number) =>
    proceedAgentRun(sessionId, replyId, revision)

  const answerAgentQuestion = (
    sessionId: string,
    replyId: string,
    id: string,
    value: string,
    typed = false
  ) => proceedAgentRun(sessionId, replyId, undefined, undefined, { id, value, typed })

  const requestAgentRuntime = async (sessionId: string, replyId: string, wanted: boolean) => {
    const entry = agentReplyAtTail(sessionId, replyId)
    const job = entry?.reply.task.pendingRuntime
    if (!entry || !job || entry.reply.task.run.reason !== 'waiting-runtime') {
      return false
    }
    updateReply(sessionId, {
      ...entry.reply,
      task: { ...entry.reply.task, pendingRuntime: { ...job, installRequested: wanted } },
    })
    const saved = await persist(sessionId)
    const currentJob = agentReplyAtTail(sessionId, replyId)?.reply.task.pendingRuntime
    if (saved && currentJob?.id === job.id && currentJob.installRequested === wanted) {
      trackRuntimeInstall(
        { sessionId, replyId, runId: entry.reply.task.run.id, jobId: job.id },
        wanted
      )
      if (wanted) {
        void resumeInstalledTasks()
      }
    }
    return saved
  }

  let scanningInstalls = false
  let installCheck: ReturnType<typeof setTimeout> | undefined
  function forgetInstallRequests(sessionId?: string, replyId?: string) {
    for (const pointer of runtimeInstalls()) {
      if (
        (!sessionId || pointer.sessionId === sessionId) &&
        (!replyId || pointer.replyId === replyId)
      ) {
        trackRuntimeInstall(pointer, false)
      }
    }
    if (!runtimeInstalls().length) {
      clearTimeout(installCheck)
    }
  }

  async function resumeInstalledTasks() {
    if (
      scanningInstalls ||
      !runtimeInstalls().length ||
      document.hidden ||
      !get().ready ||
      get().historyMissing ||
      get().importingHistory
    ) {
      return
    }
    clearTimeout(installCheck)
    scanningInstalls = true
    const epoch = getHistoryEpoch()
    try {
      let installed: boolean | undefined
      for (const pointer of [...runtimeInstalls()]) {
        if (!get().sessions.some((s) => s.id === pointer.sessionId)) {
          trackRuntimeInstall(pointer, false)
          continue
        }
        await ensureSessionLoaded(pointer.sessionId)
        if (get().importingHistory || document.hidden || getHistoryEpoch() !== epoch) {
          return
        }
        // A failed read leaves the summary available. Retry before discarding its saved install request.
        if (!getSession(pointer.sessionId)) {
          continue
        }
        const entry = agentReplyAtTail(pointer.sessionId, pointer.replyId)
        if (
          entry?.reply.task.run.id !== pointer.runId ||
          entry.reply.task.pendingRuntime?.id !== pointer.jobId ||
          !entry.reply.task.pendingRuntime.installRequested ||
          entry.reply.task.run.reason !== 'waiting-runtime'
        ) {
          trackRuntimeInstall(pointer, false)
          continue
        }
        installed ??= (await runtimeInfo()).installed
        if (
          installed &&
          !document.hidden &&
          getHistoryEpoch() === epoch &&
          agentReplyAtTail(pointer.sessionId, pointer.replyId)?.reply === entry.reply &&
          resumeAgentRun(pointer.sessionId, pointer.replyId)
        ) {
          trackRuntimeInstall(pointer, false)
        }
      }
    } catch {
      /* Recheck after the installer releases the package. */
    } finally {
      scanningInstalls = false
      if (!document.hidden && runtimeInstalls().length) {
        installCheck = setTimeout(() => void resumeInstalledTasks(), 2000)
      }
    }
  }

  const resumeAgentRun = (sessionId: string, replyId: string, options?: AgentResumeOptions) =>
    proceedAgentRun(sessionId, replyId, undefined, options)

  const agentStopRequests = new Map<string, 'paused' | 'stopped'>()

  const pauseAgentRun = (sessionId: string, replyId: string) => {
    const entry = agentReplyAtTail(sessionId, replyId)
    const controller = getStreamController(sessionId)
    if (!entry || !controller) {
      return false
    }
    agentStopRequests.set(sessionId, 'paused')
    controller.abort()
    return true
  }

  const endAgentRun = (sessionId: string, replyId: string) => {
    const entry = agentReplyAtTail(sessionId, replyId)
    if (!entry) {
      return false
    }
    const controller = getStreamController(sessionId)
    if (controller) {
      agentStopRequests.set(sessionId, 'stopped')
      controller.abort()
    } else if (
      canResumeAgentRun(entry.reply.task.run) ||
      entry.reply.task.run.status === 'awaiting-input' ||
      isPlanWaitingForUser(entry.reply.task.run)
    ) {
      const { reply } = entry
      const bridge = reply.task.run.background ? agentGoalBridge() : undefined
      const finalize = () => {
        if (agentReplyAtTail(sessionId, replyId)?.reply !== reply) {
          return
        }
        updateReply(sessionId, {
          ...reply,
          task: {
            ...reply.task,
            warning: undefined,
            run: {
              ...reply.task.run,
              status: 'stopped',
              reason: 'user',
              pendingQuestion: undefined,
            },
          },
        })
        void persist(sessionId)
      }
      if (bridge) {
        void bridge
          .control({ id: reply.task.run.id, action: 'end' })
          .then(({ changed }) => {
            if (changed) {
              finalize()
            } else {
              showToast({ key: 'agentReasonHostUnavailable', type: 'error' })
            }
          })
          .catch(() => showToast({ key: 'agentReasonHostUnavailable', type: 'error' }))
      } else {
        finalize()
      }
    } else {
      return false
    }
    return true
  }

  return {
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
  }
}
