import { displayLocale } from '../../i18n/numbers.js'
import { memo, useLayoutEffect, useMemo, useRef, type RefObject } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { getVisibleMessages } from '../../services/chat/branches.js'
import {
  applicableSummary,
  contextInputBudget,
  contextLength,
  contextReplyReserve,
  contextRounds,
  describeCompressionFailure,
  estimateContextHistory,
  estimatedFileTokens,
  estimatedSummaryTokens,
  estimatedSystemTokens,
  estimatedTokens,
  formatContextTokens,
  type ContextModel,
} from '../../services/chat/contextCompression.js'
import type { CompressionStyleId } from '../../services/chat/compressionSettings.js'
import { contextReplyWasRejected, previousOfficialTurnLimit } from '../../services/chat/describe.js'
import { EMPTY_DRAFT, getDraft, useDrafts } from '../../services/chat/drafts.js'
import type { Session } from '../../services/chat/types.js'
import {
  compressSession,
  compressionPreflight,
  replySystemPrompt,
  setSessionMemoryPaused,
  useChatStore,
} from '../../services/chat/store.js'
import { localizePersona, selectedPersona, usePersonas } from '../../services/personas.js'
import { useSettings } from '../../services/settings.js'
import { providerModelContextLimits, providerModelLabel, useProviders } from '../../services/providers.js'
import { IconCloseOutline16 } from '../base/icons.js'
import { useOptionPanel } from '../base/OptionPanel.js'
import { showToast } from '../base/toastState.js'
import { openCustomCompression } from '../messages/customCompressionState.js'
import { containsCredential, useAssistantLibrary } from '../../services/assistants/library.js'
import { useChatMode, useSessionAgent } from '../session/SessionAssistant.js'
import { SwitchRow } from '../settings/SettingsRows.js'
import styles from './ContextUsage.module.css'

const RING_LENGTH = 2 * Math.PI * 8
const STYLE_LABEL_KEYS: Record<CompressionStyleId, TranslationKey> = {
  balanced: 'compressionStyleBalanced',
  technical: 'compressionStyleTechnical',
  story: 'compressionStyleStory',
  concise: 'compressionStyleConcise',
}
// Reopening the same search result should not recount the entire conversation.
// Session snapshots are replaced on edits, branch changes and compression.
const historyEstimates = new WeakMap<
  Session,
  { tokens: number; recentOnly?: boolean; roundCount: number; hasSummary: boolean }
>()

export const ContextUsage = memo(function ContextUsage({
  sessionId,
  editorRef,
  disabled,
}: {
  sessionId: string | null
  editorRef: RefObject<HTMLTextAreaElement>
  disabled: boolean
}) {
  const t = useTranslate()
  const agent = useSessionAgent(sessionId)
  const { providerId, model } = useProviders((state) => agent?.model ?? state.selection)
  const official = providerId === 'deepseek'
  const profile = useProviders((state) =>
    official ? undefined : state.profiles.find((item) => item.id === providerId)
  )
  const connection: ContextModel | undefined = official
    ? { kind: 'deepseek' }
    : profile && { kind: 'custom', model, profile }
  // Recalculate settled history after generation or compression, never on stream frames.
  const settled = useChatStore((state) =>
    sessionId !== null && !state.streaming[sessionId] ? state.sessionCache[sessionId] : undefined
  )
  const generating = useChatStore((state) => sessionId !== null && Boolean(state.streaming[sessionId]))
  const stable = useRef<Session>()
  const session = settled ?? (generating && sessionId !== null
    ? stable.current?.id === sessionId ? stable.current : useChatStore.getState().sessionCache[sessionId]
    : undefined)
  useLayoutEffect(() => {
    stable.current = session
  }, [session])
  const inheritance = useChatStore((state) => (sessionId === null ? state.inheritFrom : null))
  const locale = useSettings((state) => state.locale)
  const compressionPrefs = useSettings((state) => state.compressionPrefs)
  const providers = useProviders()
  const assistantLibrary = useAssistantLibrary()
  const importing = useChatStore((state) => state.importingHistory)
  const mode = useChatMode(sessionId)
  const draftId = useChatStore((state) => sessionId === null ? state.draftPersonaId : undefined)
  const defaultPrompt = usePersonas((state) =>
    sessionId === null && mode !== 'agent'
      ? localizePersona(selectedPersona(state, draftId), locale).prompt
      : undefined
  )
  const visible = useMemo(() => (session ? getVisibleMessages(session) : []), [session])
  const lastReply = visible.at(-1)
  const memoryUse =
    lastReply?.role === 'assistant' && lastReply.status === 'done' ? lastReply.memoryUse : undefined
  const memoryReadFailed =
    lastReply?.role === 'assistant' && lastReply.status === 'done' && lastReply.memoryReadFailed
  const notes = useAssistantLibrary((state) => state.data.memories)
  const decisions = useAssistantLibrary(state=>state.data.jobs)
  const memoryEnabled = useAssistantLibrary((state) => state.data.enabled)
  const draftMemoryPaused = useChatStore((state) => sessionId === null && state.draftMemoryPaused)
  const lastQuestion = visible.at(-2)
  const lastError =
    lastReply?.role === 'assistant' && lastReply.status === 'error' && !previousOfficialTurnLimit(lastReply)
      ? lastReply.error?.localMessage
      : undefined
  const rejected =
    contextReplyWasRejected(lastError) ||
    lastError?.key === 'compressionInputLarge' ||
    lastError?.key === 'compressionRefusalTooLong' ||
    lastError?.key === 'replyDocumentInputLimit'
  const reported = lastError?.params
  const requestFiles = Number(
    reported?.requestQuestionFiles ??
      (lastQuestion?.role === 'user' ? lastQuestion.files.length : 0)
  )
  const requestDocs = Number(reported?.requestDocumentCount)
  const documentLimit = Number(reported?.documentLimit)
  const requestCount = Number(reported?.requestedTokens)
  const requestLimit = Number(reported?.contextLimitTokens)
  const requestEstimate = Number(reported?.estimatedRequestTokens)
  const historyContext = useMemo(() => {
    if (sessionId !== null && !session) {
      return undefined
    }
    const cached = session && historyEstimates.get(session)
    if (cached) {
      return cached
    }
    const rounds = contextRounds(visible, session?.inherited ?? inheritance)
    const summary = applicableSummary(
      session?.contextSummary ?? inheritance?.contextSummary,
      rounds
    )
    const estimate = {
      tokens: estimateContextHistory(rounds, summary).tokens,
      recentOnly: summary?.recentOnly,
      roundCount: rounds.length,
      hasSummary: Boolean(summary),
    }
    if (session) {
      historyEstimates.set(session, estimate)
    }
    return estimate
  }, [inheritance, session, sessionId, visible])
  const title = t('contextUsageTitle')
  const panel = useOptionPanel(title, {
    side: 'top',
    kind: 'details',
    align: 'end',
    editorRef,
    disabled,
    measureKey: getDraft(sessionId),
  })
  // The closed ring shows history only. Track the empty dot without scanning
  // the whole draft or rendering the breakdown on every composition update.
  const noHistory = visible.length === 0 && !session?.inherited && !inheritance
  const empty = useDrafts((state) => {
    if (!noHistory) {
      return false
    }
    const current = state.drafts.get(sessionId)
    return !current || (!/\S/.test(current.text) &&
      !current.attachments.some((file) => file.isImage || file.file.size > 0))
  })
  const draft = useDrafts((state) => panel.open ? state.drafts.get(sessionId) ?? EMPTY_DRAFT : EMPTY_DRAFT)
  const draftTokens = useMemo(
    () =>
      estimatedTokens(draft.text.trim()) +
      draft.attachments.reduce(
        (total, file) => total + estimatedFileTokens(file.file.size, file.isImage),
        0
      ),
    [draft]
  )
  const prompt = agent?.prompt ?? session?.persona?.prompt ?? defaultPrompt
  const systemTokens = useMemo(
    () => estimatedSystemTokens(replySystemPrompt(prompt, official)),
    [prompt, official]
  )
  const history = historyContext && historyContext.tokens + systemTokens
  const reserved = connection ? contextReplyReserve(connection) : undefined
  const limit = connection ? contextLength(connection) : undefined
  const inputBudget = connection ? contextInputBudget(connection) : undefined
  const providerLimits = profile && providerModelContextLimits(profile, model)
  const independentInput = providerLimits?.inputWindow !== undefined &&
    inputBudget === providerLimits.inputWindow
  // 环形只量历史；单条消息本身就可能超限，这时压缩历史也腾不出空间，需要单独提醒。
  const inputOnly = systemTokens + draftTokens
  const inputTooLarge = inputBudget !== undefined && inputOnly > inputBudget
  const ratio = history !== undefined && limit ? history / limit : null
  const roundedPercent = Math.round((ratio ?? 0) * 100)
  const percent = (ratio ?? 0) < 1 ? Math.min(99, roundedPercent) : roundedPercent
  const percentText = ratio === null ? null : ratio > 0 && ratio < 0.01 ? '<1%' : `${percent}%`
  const progress = Math.min(1, ratio ?? 0)
  const visualProgress = progress > 0 ? Math.max(progress, 0.08) : 0
  const level = progress >= 1 ? 'full' : progress >= compressionPrefs.threshold ? 'near' : undefined
  const label = percentText === null
    ? history !== undefined && connection && !limit ? t('contextUsageLimitUnknown') : title
    : t('contextUsageLabel', { percent: percentText })
  const displayModel = providerModelLabel(model, profile)

  const quickCompression = useMemo(() => {
    if (!panel.open || sessionId === null || !session || generating || importing) {
      return undefined
    }
    const rounds = contextRounds(visible, session.inherited)
    const saved = applicableSummary(session.contextSummary, rounds)
    if (saved?.recentOnly || (rounds.length < 2 && !saved)) {
      return undefined
    }
    const preflight = compressionPreflight(sessionId, providers, assistantLibrary)
    const start = saved?.coveredRounds ?? 0
    const end = Math.max(start, rounds.length - compressionPrefs.keepRecentRounds)
    let estimatedSave = 0
    if (end > start) {
      const rawTokens = estimateContextHistory(rounds.slice(start, end)).tokens
      estimatedSave = Math.max(
        0,
        rawTokens - estimatedSummaryTokens(rawTokens, compressionPrefs.density)
      )
    }
    const modelPref = compressionPrefs.model
    const modelLabel =
      modelPref.mode === 'fixed'
        ? providerModelLabel(
            modelPref.model,
            providers.profiles.find((p) => p.id === modelPref.providerId)
          )
        : t('compressionQuickFollowModel')
    return {
      canQuick: preflight.available && preflight.saves && !preflight.failure,
      estimatedSave,
      modelLabel,
    }
  }, [
    assistantLibrary,
    compressionPrefs.density,
    compressionPrefs.keepRecentRounds,
    compressionPrefs.model,
    generating,
    importing,
    panel.open,
    providers,
    session,
    sessionId,
    t,
    visible,
  ])

  return (
    <>
      <button
        type="button"
        ref={panel.anchorRef}
        className={styles.trigger}
        data-testid="context-usage"
        data-toolbar-control="context"
        data-level={level}
        aria-label={label}
        title={label}
        disabled={disabled}
        {...panel.trigger}
      >
        <span className={styles.face}>
          <svg
            className={styles.ring}
            aria-hidden="true"
            viewBox="0 0 20 20"
            fill="none"
            strokeWidth="2.5"
          >
            <circle className={styles.ringTrack} cx="10" cy="10" r="8" />
            {empty ? (
              <circle className={styles.ringEmpty} cx="10" cy="10" r="2.1" />
            ) : progress > 0 ? (
              <circle
                className={styles.ringFill}
                cx="10"
                cy="10"
                r="8"
                strokeLinecap="round"
                strokeDasharray={RING_LENGTH}
                strokeDashoffset={RING_LENGTH * (1 - visualProgress)}
                transform="rotate(-90 10 10)"
              />
            ) : null}
          </svg>
        </span>
      </button>
      {panel.open && panel.render(
        <div className={styles.detail} data-level={level}>
          <div className={styles.heading}>
            <div className={styles.headingText}>
              <h2>{title}</h2>
              <p title={displayModel}>{displayModel}</p>
            </div>
            <button
              type="button"
              className={styles.close}
              aria-label={t('close')}
              data-panel-item=""
              onClick={() => panel.close(true)}
            >
              <IconCloseOutline16 />
            </button>
          </div>
          {history === undefined || reserved === undefined ? (
            <p className={styles.status}>
              {t(connection ? 'contextUsageUpdating' : 'contextUsageUnavailable')}
            </p>
          ) : (
            <>
              <div className={styles.meter}>
                <span>
                  {percentText !== null && <strong>{percentText}</strong>}
                  {t('contextUsageEstimated')}
                </span>
                <span title={limit?.toLocaleString(displayLocale())}>
                  {limit
                    ? t('contextUsageFraction', {
                        count: formatContextTokens(history),
                        limit: official ? '1M' : formatContextTokens(limit),
                      })
                    : t('contextUsageCount', { count: formatContextTokens(history) })}
                </span>
              </div>
              {limit ? (
                <div className={styles.bar} aria-hidden="true">
                  <span style={{ width: `${progress * 100}%` }} />
                </div>
              ) : (
                <p className={styles.status}>{t('contextUsageLimitUnknown')}</p>
              )}
              {inputTooLarge && (
                <p className={styles.overflow} role="status">
                  {t(independentInput ? 'contextUsageDraftInputOverHint' : 'contextUsageDraftOverHint', {
                    count: formatContextTokens(inputOnly + (independentInput ? 0 : reserved)),
                    limit: formatContextTokens(independentInput ? inputBudget : (providerLimits?.totalWindow ?? limit ?? inputBudget)),
                  })}
                </p>
              )}
              <dl className={styles.breakdown}>
                <div>
                  <dt>{t('contextUsageHistory')}</dt>
                  <dd>{formatContextTokens(history)}</dd>
                </div>
                <div>
                  <dt>{t('contextUsageDraft')}</dt>
                  <dd>{formatContextTokens(draftTokens)}</dd>
                </div>
                <div>
                  <dt>{t('contextUsageReserved')}</dt>
                  <dd>{formatContextTokens(reserved)}</dd>
                </div>
              </dl>
              {quickCompression && sessionId !== null && (
                <div className={styles.compressQuick} data-testid="context-quick-compress">
                  <div className={styles.compressQuickHead}>
                    <strong>{t('compressionQuickTitle')}</strong>
                    {quickCompression.estimatedSave > 0 && (
                      <span className={styles.compressQuickBadge}>
                        {t('compressionQuickSaveBadge', {
                          tokens: formatContextTokens(quickCompression.estimatedSave),
                        })}
                      </span>
                    )}
                  </div>
                  <div className={styles.compressQuickBtns}>
                    <button
                      type="button"
                      className={`${styles.compressQuickBtn} ${styles.compressQuickPrimary}`}
                      data-panel-item=""
                      disabled={!quickCompression.canQuick}
                      onClick={() => {
                        panel.close(true)
                        void compressSession(sessionId).catch((error) => {
                          showToast(describeCompressionFailure(error))
                        })
                      }}
                    >
                      {t('compressionQuickRun')}
                    </button>
                    <button
                      type="button"
                      className={`${styles.compressQuickBtn} ${styles.compressQuickOutline}`}
                      data-panel-item=""
                      onClick={() => {
                        panel.close(true)
                        openCustomCompression(sessionId)
                      }}
                    >
                      {t('compressionCustomOpen')}
                    </button>
                  </div>
                  <p className={styles.compressQuickNote}>
                    {t('compressionQuickDefaultHint', {
                      keep: compressionPrefs.keepRecentRounds,
                      style: t(STYLE_LABEL_KEYS[compressionPrefs.style]),
                      model: quickCompression.modelLabel,
                    })}
                  </p>
                </div>
              )}
              {memoryEnabled && memoryUse && (
                <details className={styles.memoryDetails}>
                  <summary>
                    {t('assistantMemoryUsed', { count: memoryUse.references.length })}
                    {' · '}
                    {formatContextTokens(memoryUse.tokens)} tokens
                  </summary>
                  <ul>
                    {memoryUse.references.map(({ id, revision }) => (
                      <li key={id}>
                        {notes.find((note) => note.id === id && note.revision === revision && !containsCredential(note.text))?.text ??
                          (decisions.some(j=>j.kind==='decision'&&j.id===id)?t('memoryMatched'):t('assistantMemoryChanged'))}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {memoryReadFailed && (
                <p className={styles.status}>{t('assistantMemoryReadFailed')}</p>
              )}
              {sessionId === null && memoryEnabled && (
                <SwitchRow
                  label={t('assistantMemoryPaused')}
                  checked={draftMemoryPaused}
                  change={(paused) => setSessionMemoryPaused(null, paused)}
                />
              )}
              {historyContext?.recentOnly && (
                <p className={styles.status}>{t('compressionRecentSummary')}</p>
              )}
              {rejected && (
                <div className={styles.rejected}>
                  <strong>{t('contextUsageRejected')}</strong>
                  {requestCount > 0 ? (
                    <p>
                      {requestLimit > 0
                        ? t('contextUsageReportedCounts', {
                            count: requestCount.toLocaleString(displayLocale()),
                            limit: requestLimit.toLocaleString(displayLocale()),
                          })
                        : t('contextUsageReportedRequest', {
                            count: requestCount.toLocaleString(displayLocale()),
                          })}
                    </p>
                  ) : (
                    <p>
                      {requestEstimate > 0
                        ? t('contextUsageEstimatedRequest', {
                            count: formatContextTokens(requestEstimate),
                          })
                        : t('contextUsageMissingRequest')}
                    </p>
                  )}
                  {!requestCount && requestLimit > 0 && (
                    <p>
                      {t('contextUsageReportedLimit', { limit: requestLimit.toLocaleString(displayLocale()) })}
                    </p>
                  )}
                  {requestDocs > 0 && documentLimit > 0 && (
                    <p>
                      {t('contextUsageDocumentCount', { count: requestDocs, limit: documentLimit })}
                    </p>
                  )}
                  {requestFiles > 0 && (
                    <p>{t('contextUsageRequestFiles', { count: requestFiles })}</p>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </>
  )
})
