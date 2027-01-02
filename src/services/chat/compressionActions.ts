import { isChinese } from '../../i18n/locales.js'
import { createId } from '../../utils/id.js'
import { ApiError } from '../api/client.js'
import { type TranslationMessage } from '../../i18n/index.js'
import { useSettings } from '../settings.js'
import {
  sanitizeCompressionInstruction,
  type CompressionModelPref,
  type CustomCompressionRunOptions,
} from './compressionSettings.js'
import { diagnosticError, logEvent } from '../diagnostics/log.js'
import { getVisibleMessages } from './branches.js'
import * as db from './db.js'
import {
  applicableSummary,
  approvedPrefixBeforeRefusal,
  checkpointMatchesHistory,
  compressedRoundCount,
  compressionSourceSignature,
  compressionSourceSignatures,
  compressionWork,
  contextLength,
  contextRounds,
  describeCompressionFailure,
  estimateContextHistory,
  generateContextSummary,
  planCompression,
  type ContextRound,
  type SummaryPlan,
} from './contextCompression.js'
import { compressionWindowEstimate } from './compressionBudget.js'
import { prepareCompressionLimits } from './compressionCapabilities.js'
import {
  applySelection,
  chooseRanges,
  pendingSelection,
  refusalGroups,
  selectedWork,
  skippedForSend,
  turnCount,
  type CompressionChoice,
} from './targetedCompression.js'
import {
  remainingSummaryChars,
  retainedRetryRanges,
  validContextSummaryDetails,
} from './contextSummaryDetails.js'
import {
  applyRetainedRetry,
  retainedCheckpointMatchesHistory,
  retainedRetryWork,
} from './retainedCompression.js'
import { useAssistantLibrary } from '../assistants/library.js'
import { isAgentDesktop } from '../tasks/agentPlatform.js'
import { retainBackgroundReply } from '../tasks/goalBridge.js'
import {
  OFFICIAL_MODELS,
  activeConnectionRef,
  resolveConnection,
  useProviders,
  modelsInProfile,
  providerModelLabel,
  type Connection,
} from '../providers.js'
import { type CompressionCheckpoint, type ContextSummary, type Session } from './types.js'
import type {
  CompressionModelInfo,
  CompressionReceipt,
  CompressionActionsContext,
} from './store.js'

export type CompressionMode = 'ask' | 'compress' | 'recover' | 'send' | 'recent'
type CompressionProgressDetails = {
  phase: 'leaf' | 'merge' | 'split'
  processedRounds: number
  totalRounds: number
  retainedRounds: number
}
export type CompressionProgress = {
  percent: number
  details?: CompressionProgressDetails
  model?: CompressionModelInfo
}

export const createCompressionActions = (context: CompressionActionsContext) => {
  const {
    get,
    contextWrites,
    getSession,
    deletingSessions,
    persist,
    schedulePendingSend,
    set,
    getHistoryEpoch,
    manualCompressionFor,
    unsavedSessions,
    updateSession,
    getStreamController,
    updateSendQueue,
    manualCompressionOutcomes,
    pauseSendQueue,
  } = context

  const currentContextSummary = (session: Session) =>
    applicableSummary(
      session.contextSummary,
      contextRounds(getVisibleMessages(session), session.inherited)
    )

  const compressionProgressMessage = ({
    percent,
    details,
  }: CompressionProgress): TranslationMessage =>
    details
      ? {
          key:
            details.phase === 'split'
              ? 'compressionSplitting'
              : details.phase === 'merge'
                ? 'compressionProgressMerging'
                : 'compressionProgressCollecting',
          params: { ...details, percent },
        }
      : { key: 'compressionProgress', params: { percent } }

  const compressionSaveError = (id: string) =>
    new ApiError('protocol', {
      key:
        get().sessionSaveErrors[id] === 'conflict'
          ? 'compressionFailedConflict'
          : 'compressionFailedSave',
    })

  const saveContext = async (
    id: string,
    summary: ContextSummary | undefined,
    signal?: AbortSignal,
    checkpoint?: CompressionCheckpoint,
    guard?: {
      clearRetained?: true
      originalVersions?: ReadonlyMap<string, string | null>
      verify?: () => void
    }
  ) => {
    if (contextWrites.has(id)) {
      throw new ApiError('protocol', { key: 'compressionFailedConflict' })
    }
    const write = Promise.resolve()
      .then(async () => {
        signal?.throwIfAborted()
        const session = getSession(id)
        if (!session || get().importingHistory || deletingSessions.has(id)) {
          throw new ApiError('protocol', { key: 'compressionFailedConflict' })
        }
        guard?.verify?.()
        const previousRetry = guard?.clearRetained
          ? undefined
          : session.retainedCompressionCheckpoint
        const retainedCheckpoint =
          previousRetry &&
          retainedCheckpointMatchesHistory(
            contextRounds(getVisibleMessages(session), session.inherited),
            summary,
            previousRetry
          )
            ? previousRetry
            : undefined
        if (
          !(await persist(id, {
            summary,
            checkpoint,
            retainedCheckpoint,
            originalVersions: guard?.originalVersions,
          }))
        ) {
          signal?.throwIfAborted()
          throw compressionSaveError(id)
        }
        signal?.throwIfAborted()
      })
      .finally(() => contextWrites.delete(id))
    contextWrites.set(id, write)
    await write
    schedulePendingSend(id)
  }

  const keepApprovedCompression = async (
    id: string,
    connection: Connection,
    rounds: ContextRound[],
    prior: ContextSummary | undefined,
    signal: AbortSignal
  ) => {
    if (prior?.recentOnly || get().importingHistory || deletingSessions.has(id)) {
      return prior
    }
    const approved = approvedPrefixBeforeRefusal(
      connection,
      rounds,
      prior,
      getSession(id)?.compressionCheckpoint
    )
    if (!approved) {
      return prior
    }
    const { summary, checkpoint } = approved
    await saveContext(id, summary, signal, checkpoint)
    logEvent('chat', 'compression.partial.applied', {
      sessionId: id,
      coveredRounds: compressedRoundCount(summary),
      pendingRounds: rounds.length - summary.coveredRounds,
      targetRounds: checkpoint.targetRounds,
      historyTokensBefore: summary.historyEstimate?.before,
      historyTokensAfter: summary.historyEstimate?.after,
    })
    return summary
  }
  const markCompressing = (
    id: string,
    percent?: number,
    details?: CompressionProgressDetails,
    model?: CompressionModelInfo
  ) =>
    set((state) => {
      const previous = state.compressing[id]
      const selectedModel = model ?? previous?.model
      if (
        previous?.percent === percent &&
        previous?.details?.phase === details?.phase &&
        previous?.details?.processedRounds === details?.processedRounds &&
        previous?.details?.totalRounds === details?.totalRounds &&
        previous?.details?.retainedRounds === details?.retainedRounds &&
        previous?.model === selectedModel
      ) {
        return state
      }
      return {
        compressing:
          percent === undefined
            ? Object.fromEntries(Object.entries(state.compressing).filter(([key]) => key !== id))
            : { ...state.compressing, [id]: { percent, details, model: selectedModel } },
      }
    })

  const recordCompressionReceipt = (id: string, receipt: CompressionReceipt) => {
    set((state) => {
      if (!Object.hasOwn(state.sessionCache, id)) {
        return state
      }
      return { compressionReceipts: new Map(state.compressionReceipts).set(id, receipt) }
    })
  }

  const compressRounds = async (
    id: string,
    connection: Connection,
    rounds: ContextRound[],
    prior: ContextSummary | undefined,
    plan: SummaryPlan,
    signal: AbortSignal,
    backgroundProgress?: () => void,
    retryRetained = true,
    retryWork?: ReturnType<typeof retainedRetryWork>,
    runOptions?: CustomCompressionRunOptions
  ) => {
    const prefs = useSettings.getState().compressionPrefs
    const style = runOptions?.style ?? prefs.style
    const density = runOptions?.density ?? prefs.density
    const customInstruction = sanitizeCompressionInstruction(
      runOptions?.customInstruction !== undefined
        ? runOptions.customInstruction
        : prefs.customInstruction
    )
    const keepRecentRounds = runOptions?.keepRecentRounds ?? prefs.keepRecentRounds
    const recompressCovered = Boolean(runOptions?.recompressCovered)
    const effectivePrior = recompressCovered ? undefined : prior
    const operation = {
      sessionId: id,
      operationId: createId(),
      model: connection.model,
      purpose: retryWork ? ('retained' as const) : ('ordinary' as const),
    }
    const slot = retryWork ? 'retainedCompressionCheckpoint' : 'compressionCheckpoint'
    const epoch = getHistoryEpoch()
    const original = getSession(id)
    const currentSession = () => {
      const current = getSession(id)
      if (
        !current ||
        !original ||
        epoch !== getHistoryEpoch() ||
        deletingSessions.has(id) ||
        current.contextSummary !== original.contextSummary
      ) {
        throw new ApiError('protocol', { key: 'compressionFailedConflict' })
      }
      return current
    }
    const allSignatures = compressionSourceSignatures(rounds)
    const workRounds = retryWork?.rounds ?? rounds
    const selection = retryWork?.selection
    const workSignatures = selection
      ? selection.ranges.flatMap((r) => allSignatures.slice(r.start, r.end))
      : retryWork
        ? allSignatures.slice(retryWork.source.start, retryWork.source.end)
        : allSignatures
    const priorDeclines =
      selection && !recompressCovered
        ? refusalGroups(
            rounds,
            effectivePrior,
            original?.compressionCheckpoint,
            original?.retainedCompressionCheckpoint
          )
        : []
    let projectedEnd = 0
    const selectionEnds = selection?.ranges.map((r) => (projectedEnd += r.end - r.start))
    const sections: { start: number; end: number; text: string }[] = []
    const fileIds = (items: ContextRound[]) => [
      ...new Set(items.flatMap(([question]) => question.files.map(({ id }) => id))),
    ]
    let originalVersions = new Map<string, string | null>()
    const coveredOriginals = (items: ContextRound[]) =>
      new Map(fileIds(items).map((id) => [id, originalVersions.get(id) ?? null]))
    const verifyLive = (count: number) => {
      const current = currentSession()
      const live = contextRounds(getVisibleMessages(current), current.inherited)
      if (
        live.length < count ||
        compressionSourceSignature(compressionSourceSignatures(live.slice(0, count)), count) !==
          compressionSourceSignature(allSignatures, count)
      ) {
        throw new ApiError('protocol', { key: 'compressionFailedConflict' })
      }
      return live
    }
    markCompressing(
      id,
      0,
      undefined,
      manualCompressionFor(get(), id)?.model ?? compressionModelInfo(connection)
    )
    logEvent('chat', 'compression.started', {
      ...operation,
      coveredRounds: retryWork?.source.start ?? plan.start,
      targetRounds: retryWork?.source.end ?? plan.end,
      selectedRounds: selection ? workRounds.length : undefined,
      strategy: selection?.kind,
    })
    try {
      if (unsavedSessions.has(id) && !(await persist(id))) {
        throw compressionSaveError(id)
      }
      originalVersions = await db.loadCompressionOriginalVersions(fileIds(rounds))
      signal.throwIfAborted()
      const saved = recompressCovered
        ? undefined
        : retryWork
          ? retryWork.checkpoint
          : currentSession().compressionCheckpoint
      const savedTarget = saved?.targetRounds
      const checkpoint =
        saved &&
        (!saved.sourceMetadataSignature ||
          (savedTarget !== undefined &&
            savedTarget <= workRounds.length &&
            saved.sourceMetadataSignature ===
              compressionSourceSignature(workSignatures, savedTarget) &&
            saved.originalFileVersions?.every(
              ([id, revision]) => (originalVersions.get(id) ?? null) === revision
            )))
          ? saved
          : undefined
      const sourceVersions = new Map<
        number,
        {
          sourceMetadataSignature: string
          originalFileVersions: [string, string | null][]
        }
      >()
      const generated = await generateContextSummary(
        connection,
        workRounds,
        retryWork ? undefined : effectivePrior,
        plan,
        signal,
        {
          ...operation,
          style,
          density,
          customInstruction,
          keepRecentRounds,
          checkpoint,
          knownRefusals: recompressCovered
            ? undefined
            : (retryWork?.knownRefusals ??
              (original?.retainedCompressionCheckpoint?.selection
                ? skippedForSend(
                    connection,
                    rounds,
                    effectivePrior,
                    saved,
                    original.retainedCompressionCheckpoint
                  )
                    .filter((r) => r.start < plan.end)
                    .map((r) => ({ start: r.start, end: Math.min(plan.end, r.end) }))
                : undefined)),
          repairRanges: selection?.declined,
          selectionEnds,
          sections: selection ? sections : undefined,
          retryRetained,
          progress: (percent, details) => {
            markCompressing(id, percent, details)
            backgroundProgress?.()
          },
          record: async (charge, result) => {
            let checkpoint: CompressionCheckpoint | undefined
            if (result) {
              const count = result.targetRounds ?? workRounds.length
              let versions = sourceVersions.get(count)
              if (!versions) {
                versions = {
                  sourceMetadataSignature: compressionSourceSignature(workSignatures, count),
                  originalFileVersions: [...coveredOriginals(workRounds.slice(0, count))],
                }
                sourceVersions.set(count, versions)
              }
              checkpoint = {
                ...result,
                ...versions,
                ...(retryWork && { retainedSource: retryWork.source }),
                ...(selection && { selection }),
              }
            }
            if (!charge && !checkpoint) {
              return
            }
            if (signal.aborted && (epoch !== getHistoryEpoch() || deletingSessions.has(id))) {
              return
            }
            try {
              await db.recordCompressionProgress(currentSession(), charge, checkpoint, slot)
            } catch (error) {
              db.reportStorageError('save compression progress')(error)
              throw new ApiError('protocol', {
                key:
                  error instanceof db.ChangedSessionError
                    ? 'compressionFailedConflict'
                    : 'compressionFailedSave',
              })
            }
            currentSession()
            // Publish the charge to the UI only after the write can survive an app restart.
            updateSession(id, (session) => ({
              ...session,
              ...(charge && {
                compressionUsage: db.mergeCompressionCharges(session.compressionUsage, [charge]),
              }),
              ...(checkpoint ? { [slot]: checkpoint } : {}),
            }))
          },
        }
      )
      signal.throwIfAborted()
      const current = currentSession()
      const candidate = selection
        ? applySelection(rounds, effectivePrior, selection, generated, priorDeclines, sections)
        : retryWork && effectivePrior
          ? applyRetainedRetry(rounds, effectivePrior, retryWork, generated, current[slot])
          : generated
      if (!candidate) {
        throw new ApiError('protocol', { key: 'compressionFailedNoSavings' })
      }
      if (!validContextSummaryDetails(candidate)) {
        throw new ApiError('protocol', { key: 'compressionFailedResponseLimit' })
      }
      const live = verifyLive(candidate.coveredRounds)
      const applicable = applicableSummary(candidate, live)
      if (!applicable) {
        throw new ApiError('protocol', { key: 'compressionFailedConflict' })
      }
      const baseline = recompressCovered ? undefined : applicableSummary(prior, live)
      const historyEstimate = {
        before: estimateContextHistory(live, baseline).tokens,
        after: estimateContextHistory(live, applicable).tokens,
      }
      if (historyEstimate.after >= historyEstimate.before) {
        // 断点是真实的进度：留着它，下次从这里接着压，不要把已经花掉的额度作废。
        throw new ApiError('protocol', { key: 'compressionFailedNoSavings' })
      }
      const summary = { ...applicable, historyEstimate }
      const retainedReasons = retryWork
        ? (summary.retainedReasons ?? [])
        : (current.compressionCheckpoint?.retainedReasons ?? [])
            .filter(({ start }) => start < summary.coveredRounds)
            .map((range) => ({ ...range, end: Math.min(range.end, summary.coveredRounds) }))
      const normal = retryWork && !recompressCovered ? current.compressionCheckpoint : undefined
      await saveContext(
        id,
        summary,
        signal,
        normal && checkpointMatchesHistory(live, summary, normal) ? normal : undefined,
        {
          ...((retryWork || recompressCovered) && { clearRetained: true }),
          verify: () => verifyLive(summary.coveredRounds),
          originalVersions: coveredOriginals(rounds.slice(0, summary.coveredRounds)),
        }
      )
      logEvent('chat', 'compression.completed', {
        ...operation,
        splitCalls: current[slot]?.splitCalls ?? 0,
        compressedRounds: compressedRoundCount(summary) - (prior ? compressedRoundCount(prior) : 0),
        retainedRounds: turnCount(summary.retainedReasons),
        coveredRounds: summary.coveredRounds,
        historyTokensBefore: historyEstimate.before,
        historyTokensAfter: historyEstimate.after,
      })
      return { summary, retainedReasons }
    } catch (error) {
      const failure = describeCompressionFailure(error)
      logEvent(
        'chat',
        'compression.failed',
        {
          ...operation,
          ...diagnosticError(error),
          failureKey: failure.key,
          cancelled: signal.aborted,
        },
        signal.aborted ? 'info' : 'warn'
      )
      if (!recompressCovered && !selection && !signal.aborted && failure.key === 'compressionFailedRefused') {
        if (retryWork && effectivePrior) {
          const current = currentSession()
          const marked = applyRetainedRetry(rounds, effectivePrior, retryWork, undefined, current[slot])
          if (marked && applicableSummary(marked, verifyLive(marked.coveredRounds))) {
            await saveContext(id, marked, signal, current.compressionCheckpoint, {
              clearRetained: true,
              verify: () => verifyLive(marked.coveredRounds),
              originalVersions: coveredOriginals(rounds.slice(0, marked.coveredRounds)),
            })
          }
        } else {
          await keepApprovedCompression(id, connection, rounds, effectivePrior, signal)
        }
      }
      throw error
    } finally {
      markCompressing(id)
      void db
        .protectCompressionProgress(id)
        .catch(db.reportStorageError('protect compression progress'))
    }
  }

  /**
   * 压缩按钮的前置评估：算清楚这次能压几轮、压完是否真的省空间。
   * 对话太短时直接禁用并给提示，别让用户点了、等了、才收到「没省出空间」。
   */
  const sessionCompressionConnection = (
    session: Session,
    providers = useProviders.getState(),
    library = useAssistantLibrary.getState()
  ): Connection => {
    if (!session.agent || isAgentDesktop()) {
      return resolveConnection(activeConnectionRef(providers.selection), providers.selection.model)
    }
    const assistant = library.data.agents.find(({ id }) => id === session.agent?.id)
    if (!assistant) {
      throw new ApiError('protocol', {
        key: library.ready
          ? 'compressionFailedAssistantMissing'
          : 'compressionFailedAssistantLoading',
      })
    }
    const selection = assistant.model ?? providers.selection
    try {
      const connection = resolveConnection(activeConnectionRef(selection), selection.model)
      if (
        connection.kind === 'deepseek'
          ? connection.apiKey.trim()
          : !assistant.model || modelsInProfile(connection.profile).includes(selection.model)
      ) {
        return connection
      }
    } catch {
      // The assistant's selected connection can be removed while this chat is open.
    }
    throw new ApiError('protocol', { key: 'compressionFailedAssistantModel' })
  }

  const resolveCompressionModelConnection = (
    chatConnection: Connection,
    modelPref: CompressionModelPref | undefined = useSettings.getState().compressionPrefs.model,
    providers = useProviders.getState()
  ): Connection => {
    if (!modelPref || modelPref.mode !== 'fixed') {
      return chatConnection
    }
    try {
      if (modelPref.providerId === 'deepseek') {
        const apiKey = useSettings.getState().apiKey?.trim() ?? ''
        const allowed = (OFFICIAL_MODELS as readonly string[]).includes(modelPref.model)
        if (apiKey && allowed) {
          return resolveConnection({ providerId: 'deepseek' }, modelPref.model)
        }
        return chatConnection
      }
      const profile = providers.profiles.find(({ id }) => id === modelPref.providerId)
      if (profile && modelsInProfile(profile).includes(modelPref.model)) {
        return resolveConnection(
          { providerId: profile.id, revision: profile.revision },
          modelPref.model
        )
      }
    } catch {
      // Dedicated compression model was removed or became invalid; safely fall back to active chat model.
    }
    return chatConnection
  }

  const compressionModelInfo = (connection: Connection): CompressionModelInfo => {
    const profile = connection.kind === 'custom' ? connection.profile : undefined
    const label = providerModelLabel(connection.model, profile)
    return {
      ...compressionWindowEstimate(connection),
      name: profile && profile.name !== label ? label + ' · ' + profile.name : label,
      settings: profile && { providerId: profile.id, model: connection.model },
    }
  }

  const unfinishedSplit = (
    rounds: ContextRound[],
    prior: ContextSummary | undefined,
    checkpoint?: CompressionCheckpoint
  ) =>
    !!checkpoint?.splitQueue?.length &&
    checkpoint.phase === 'leaf' &&
    checkpointMatchesHistory(rounds, prior, checkpoint)

  // A custom selection must not replace already billed notes waiting to be merged.
  const uncommittedNotes = (
    rounds: ContextRound[],
    prior: ContextSummary | undefined,
    checkpoint?: CompressionCheckpoint
  ) =>
    !!checkpoint?.nodes?.some((node) => node.end > node.start) &&
    checkpoint.phase === 'leaf' &&
    checkpointMatchesHistory(rounds, prior, checkpoint)

  const unavailableCompression = (failure?: TranslationMessage, model?: CompressionModelInfo) => ({
    available: false,
    pendingRounds: 0,
    retryRounds: 0,
    saves: false,
    refused: false,
    retryGroup: undefined,
    failure,
    model,
    declined: [] as NonNullable<ContextSummary['retainedReasons']>,
    repairRounds: 0,
    resumingSelection: false,
  })

  const compressionPreflight = (
    id: string,
    providers = useProviders.getState(),
    library = useAssistantLibrary.getState()
  ) => {
    const session = getSession(id)
    if (!session) {
      return unavailableCompression()
    }
    try {
      const prefs = useSettings.getState().compressionPrefs
      const rounds = contextRounds(getVisibleMessages(session), session.inherited)
      const prior = applicableSummary(session.contextSummary, rounds)
      const chatConnection = sessionCompressionConnection(session, providers, library)
      const connection = resolveCompressionModelConnection(chatConnection, prefs.model, providers)
      const model = compressionModelInfo(connection)
      if (prior?.recentOnly) {
        return unavailableCompression(undefined, model)
      }
      const declined = refusalGroups(
        rounds,
        prior,
        session.compressionCheckpoint,
        session.retainedCompressionCheckpoint
      )
      const repairRounds = turnCount(declined.filter((r) => r.end - r.start > 1))
      const resume =
        pendingSelection(rounds, prior, session.retainedCompressionCheckpoint) ||
        unfinishedSplit(rounds, prior, session.compressionCheckpoint) ||
        uncommittedNotes(rounds, prior, session.compressionCheckpoint)
      const retryRounds = turnCount(retainedRetryRanges(prior))
      const retryGroup = retryRounds
        ? retainedRetryWork(rounds, prior, session.retainedCompressionCheckpoint)?.source
        : undefined
      const plan = planCompression(rounds, prior, chatConnection, undefined, undefined, {
        threshold: prefs.threshold,
        keepRecentRounds: prefs.keepRecentRounds,
        density: prefs.density,
      })
      const skipped = skippedForSend(
        connection,
        rounds,
        prior,
        session.compressionCheckpoint,
        session.retainedCompressionCheckpoint
      )
      const pendingRounds =
        compressionWork(plan, rounds, skipped, prefs.keepRecentRounds).pending +
        turnCount(prior?.deferredRanges)
      const before = plan.historyEstimate?.before ?? 0
      const after = plan.historyEstimate?.after ?? 0
      return {
        available: !!resume || retryRounds > 0 || pendingRounds > 0,
        declined,
        repairRounds,
        resumingSelection: !!resume,
        pendingRounds,
        retryRounds,
        retryGroup,
        failure: undefined,
        model,
        saves:
          !!resume ||
          !!prior?.deferredRanges?.length ||
          retryRounds > 0 ||
          (skipped.length ? pendingRounds > 0 : after < before),
        refused: retryRounds === 0 && skipped.length > 0 && pendingRounds === 0,
      }
    } catch (error) {
      // 还在渲染层调用：拿不到连接（没配 Key 等）时只禁用按钮，别让面板崩掉。
      return unavailableCompression(
        error instanceof ApiError ? describeCompressionFailure(error) : undefined
      )
    }
  }

  const compressSession = async (
    id: string,
    choice?: CompressionChoice,
    runOptions?: CustomCompressionRunOptions
  ) => {
    const session = getSession(id)
    if (
      !session ||
      deletingSessions.has(id) ||
      get().importingHistory ||
      getStreamController(id) ||
      contextWrites.has(id)
    ) {
      throw new ApiError('protocol', { key: 'compressionUnavailable' })
    }
    const prefs = useSettings.getState().compressionPrefs
    const keepRecentRounds = runOptions?.keepRecentRounds ?? prefs.keepRecentRounds
    const density = runOptions?.density ?? prefs.density
    const recompressCovered = Boolean(runOptions?.recompressCovered)
    const rounds = contextRounds(getVisibleMessages(session), session.inherited)
    const prior = applicableSummary(session.contextSummary, rounds)
    if (prior?.recentOnly) {
      throw new ApiError('protocol', { key: 'compressionFailedRestoreRequired' })
    }
    const chatConnection = sessionCompressionConnection(session)
    const connection = resolveCompressionModelConnection(
      chatConnection,
      runOptions?.model ?? prefs.model
    )
    const effectivePrior = recompressCovered ? undefined : prior
    const saved = recompressCovered ? undefined : session.retainedCompressionCheckpoint
    const resume = recompressCovered ? undefined : pendingSelection(rounds, effectivePrior, saved)
    const automatic = planCompression(rounds, effectivePrior, chatConnection, undefined, undefined, {
      threshold: prefs.threshold,
      keepRecentRounds,
      density,
    })
    const continuingSplit =
      !recompressCovered &&
      !resume &&
      (unfinishedSplit(rounds, effectivePrior, session.compressionCheckpoint) ||
        uncommittedNotes(rounds, effectivePrior, session.compressionCheckpoint))
    const scope =
      choice ??
      (!continuingSplit && effectivePrior?.deferredRanges?.length
        ? { kind: 'deferred' as const, end: automatic.end }
        : undefined)
    const selection =
      !choice && resume
        ? resume
        : scope &&
          chooseRanges(
            rounds.length,
            effectivePrior,
            recompressCovered
              ? []
              : refusalGroups(rounds, effectivePrior, session.compressionCheckpoint, saved),
            scope
          )
    if (choice && (!selection || resume || continuingSplit)) {
      throw new ApiError('protocol', { key: 'compressionUnavailable' })
    }
    const work = continuingSplit
      ? undefined
      : selection
        ? selectedWork(rounds, selection, saved)
        : retainedRetryWork(rounds, effectivePrior, saved)
    const controller = new AbortController()
    const epoch = getHistoryEpoch()
    const model = compressionModelInfo(connection)
    const queuePause = get().sendQueues.get(id)?.pause
    if (queuePause?.kind === 'compression' && !queuePause.replyId) {
      updateSendQueue(id, (queue) => ({ ...queue, pause: undefined, error: undefined }))
    }
    manualCompressionOutcomes.delete(session.messages)
    set((state) => ({
      streaming: { ...state.streaming, [id]: controller },
      manualCompression: {
        ...state.manualCompression,
        [id]: { model, stopping: false },
      },
    }))
    const retention = retainBackgroundReply(id, false, isChinese(useSettings.getState().locale))
    retention?.showProgress({ phase: 'compressing' })
    let failure: TranslationMessage | undefined
    try {
      if (model.estimated) {
        await prepareCompressionLimits(connection, controller.signal)
        if (
          epoch !== getHistoryEpoch() ||
          getSession(id)?.contextSummary !== session.contextSummary
        ) {
          throw new ApiError('protocol', { key: 'compressionFailedConflict' })
        }
        const checked = compressionModelInfo(connection)
        if (!checked.estimated) {
          set((state) => ({
            manualCompression: {
              ...state.manualCompression,
              [id]: { model: checked, stopping: false },
            },
          }))
        }
      }
      const plan = work
        ? { start: 0, end: work.rounds.length }
        : model.estimated
          ? planCompression(rounds, effectivePrior, chatConnection, undefined, undefined, {
              threshold: prefs.threshold,
              keepRecentRounds,
              density,
            })
          : automatic
      const { summary } = await compressRounds(
        id,
        connection,
        rounds,
        prior,
        plan,
        controller.signal,
        retention?.progress,
        true,
        work,
        runOptions
      )
      recordCompressionReceipt(id, {
        result: 'saved',
        after: getVisibleMessages(session).at(-1)?.id,
        signature: summary.signature,
        windowTokens: contextLength(chatConnection),
        retried:
          work && prior && !selection && !recompressCovered
            ? {
                requested: work.rounds.length,
                processed: compressedRoundCount(summary) - compressedRoundCount(prior),
              }
            : undefined,
      })
      return summary
    } catch (error) {
      failure =
        error instanceof Error && error.name === 'AbortError'
          ? { key: 'compressionCancelled' }
          : describeCompressionFailure(error)
      throw error
    } finally {
      retention?.finish('quiet')
      const current = getSession(id)
      const skipPreflight = manualCompressionFor(get(), id)?.stopping
      if (
        (failure || skipPreflight) &&
        current?.messages === session.messages &&
        epoch === getHistoryEpoch() &&
        !get().importingHistory &&
        !deletingSessions.has(id)
      ) {
        manualCompressionOutcomes.set(current.messages, { failure, skipPreflight })
      }
      set((state) => {
        const { [id]: job, ...manualCompression } = state.manualCompression
        const { [id]: stream, ...streaming } = state.streaming
        if (!job || stream !== controller) {
          return state
        }
        return { manualCompression, streaming }
      })
      if (failure) {
        pauseSendQueue(id, { kind: 'compression', detail: failure })
      } else {
        schedulePendingSend(id)
      }
    }
  }

  const editContextSummary = async (
    id: string,
    original: ContextSummary,
    text: string,
    supplementIndex?: number
  ) => {
    const session = getSession(id)
    const summary = session && currentContextSummary(session)
    const trimmed = text.trim()
    if (
      !session ||
      !summary ||
      summary.recentOnly ||
      summary !== original ||
      !trimmed ||
      getStreamController(id) ||
      deletingSessions.has(id) ||
      get().importingHistory
    ) {
      return false
    }
    let nextSummary: ContextSummary
    if (supplementIndex !== undefined) {
      const supplements = summary.supplements
      if (!supplements || supplementIndex < 0 || supplementIndex >= supplements.length) {
        return false
      }
      const nextSupplements = supplements.map((note, idx) =>
        idx === supplementIndex ? { ...note, text: trimmed } : note
      )
      const candidate: ContextSummary = {
        ...summary,
        supplements: nextSupplements,
        updatedAt: Date.now(),
      }
      if (!validContextSummaryDetails(candidate)) {
        return false
      }
      nextSummary = candidate
    } else {
      if (trimmed.length > remainingSummaryChars(summary)) {
        return false
      }
      nextSummary = { ...summary, text: trimmed, updatedAt: Date.now() }
    }
    const rounds = contextRounds(getVisibleMessages(session), session.inherited)
    const before =
      summary.historyEstimate?.before ?? estimateContextHistory(rounds, undefined).tokens
    const after = estimateContextHistory(rounds, nextSummary).tokens
    try {
      await saveContext(id, { ...nextSummary, historyEstimate: { before, after } })
      return true
    } catch {
      return false
    }
  }

  const restoreFullContext = async (id: string, original: ContextSummary) => {
    const session = getSession(id)
    if (
      !session ||
      currentContextSummary(session) !== original ||
      getStreamController(id) ||
      deletingSessions.has(id) ||
      get().importingHistory
    ) {
      throw new ApiError('protocol', { key: 'compressionUnavailable' })
    }
    await saveContext(id, undefined, undefined, undefined, { clearRetained: true })
    logEvent('chat', 'compression.history.restored', {
      sessionId: id,
      coveredRounds: original.coveredRounds,
      recentOnly: Boolean(original.recentOnly),
    })
  }

  return {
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
  }
}
