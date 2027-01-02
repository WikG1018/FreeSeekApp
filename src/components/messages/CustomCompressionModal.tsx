import { useMemo, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { getVisibleMessages } from '../../services/chat/branches.js'
import {
  applicableSummary,
  contextLength,
  contextRounds,
  describeCompressionFailure,
  estimateContextHistory,
  estimatedSummaryTokens,
  formatContextTokens,
  planCompression,
  type ContextModel,
} from '../../services/chat/contextCompression.js'
import {
  COMPRESSION_DENSITIES,
  COMPRESSION_INSTRUCTION_LIMIT,
  COMPRESSION_KEEP_MAX,
  COMPRESSION_STYLES,
  COMPRESSION_TEMPLATE_LIMIT,
  COMPRESSION_TEMPLATE_NAME_LIMIT,
  isLightweightCompressionModel,
  sanitizeCompressionInstruction,
  type CompressionDensity,
  type CompressionModelPref,
  type CompressionStyleId,
  type CompressionTemplate,
  type CustomCompressionRunOptions,
} from '../../services/chat/compressionSettings.js'
import {
  chooseRanges,
  refusalGroups,
  turnCount,
  type CompressionChoice,
} from '../../services/chat/targetedCompression.js'
import { compressSession, useChatStore } from '../../services/chat/store.js'
import {
  OFFICIAL_MODELS,
  activeConnectionRef,
  modelsInProfile,
  providerModelLabel,
  resolveConnection,
  useProviders,
} from '../../services/providers.js'
import {
  saveCompressionTemplate,
  setCompressionPrefs,
  useSettings,
} from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import { showToast } from '../base/toastState.js'
import { useSessionAgent } from '../session/SessionAssistant.js'
import {
  closeCustomCompression,
  useCustomCompressionModal,
} from './customCompressionState.js'
import styles from './CustomCompressionModal.module.css'

const revealIssue = (node: HTMLParagraphElement | null) => node?.scrollIntoView({ block: 'nearest' })

const STYLE_LABELS: Record<CompressionStyleId, TranslationKey> = {
  balanced: 'compressionStyleBalanced',
  technical: 'compressionStyleTechnical',
  story: 'compressionStyleStory',
  concise: 'compressionStyleConcise',
}

const DENSITY_LABELS: Record<CompressionDensity, TranslationKey> = {
  brief: 'compressionDensityBrief',
  balanced: 'compressionDensityBalanced',
  detailed: 'compressionDensityDetailed',
}

const DENSITY_HINTS: Record<CompressionDensity, TranslationKey> = {
  brief: 'compressionDensityBriefHint',
  balanced: 'compressionDensityBalancedHint',
  detailed: 'compressionDensityDetailedHint',
}

export const encodeCompressionModel = (pref: CompressionModelPref) =>
  pref.mode === 'follow' ? 'follow' : `${pref.providerId}::${pref.model}`

export const decodeCompressionModel = (value: string): CompressionModelPref => {
  if (!value || value === 'follow') {
    return { mode: 'follow' }
  }
  const sep = value.indexOf('::')
  if (sep <= 0 || sep + 2 >= value.length) {
    return { mode: 'follow' }
  }
  return { mode: 'fixed', providerId: value.slice(0, sep), model: value.slice(sep + 2) }
}

export const useCompressionModelOptions = () => {
  const t = useTranslate()
  const hasOfficialKey = useSettings((s) => Boolean(s.apiKey?.trim()))
  const profiles = useProviders((s) => s.profiles)
  return useMemo(() => {
    const economy = t('compressionModelEconomyBadge')
    const options: { value: string; label: string; detail?: string }[] = [
      { value: 'follow', label: t('compressionModelFollow') },
    ]
    if (hasOfficialKey) {
      for (const model of OFFICIAL_MODELS) {
        const label = providerModelLabel(model)
        options.push({
          value: encodeCompressionModel({ mode: 'fixed', providerId: 'deepseek', model }),
          label,
          detail: isLightweightCompressionModel(model) ? `DeepSeek · ${economy}` : 'DeepSeek',
        })
      }
    }
    for (const profile of profiles) {
      for (const model of modelsInProfile(profile)) {
        const label = providerModelLabel(model, profile)
        options.push({
          value: encodeCompressionModel({ mode: 'fixed', providerId: profile.id, model }),
          label,
          detail: isLightweightCompressionModel(model)
            ? `${profile.name} · ${economy}`
            : profile.name,
        })
      }
    }
    return options
  }, [hasOfficialKey, profiles, t])
}

function CustomCompressionDialog({ sessionId }: { sessionId: string }) {
  const t = useTranslate()
  const session = useChatStore((s) => s.sessionCache[sessionId])
  const busy = useChatStore((s) => Boolean(s.streaming[sessionId]) || s.importingHistory)
  const prefs = useSettings((s) => s.compressionPrefs)
  const providers = useProviders()
  const agent = useSessionAgent(sessionId)
  const modelOptions = useCompressionModelOptions()

  const visible = useMemo(() => (session ? getVisibleMessages(session) : []), [session])
  const rounds = useMemo(
    () => (session ? contextRounds(visible, session.inherited) : []),
    [session, visible]
  )
  const prior = useMemo(
    () => applicableSummary(session?.contextSummary, rounds),
    [rounds, session?.contextSummary]
  )
  const total = rounds.length

  const [scopeMode, setScopeMode] = useState<'auto' | 'keep' | 'range'>(() =>
    total >= 2 ? 'keep' : 'auto'
  )
  const [keepCount, setKeepCount] = useState(() =>
    String(Math.min(Math.max(1, total - 1), prefs.keepRecentRounds))
  )
  const [startTurn, setStartTurn] = useState('1')
  const [endTurn, setEndTurn] = useState(() =>
    String(Math.max(1, total - prefs.keepRecentRounds))
  )
  const [recompressCovered, setRecompressCovered] = useState(false)
  const [style, setStyle] = useState<CompressionStyleId>(prefs.style)
  const [density, setDensity] = useState<CompressionDensity>(prefs.density)
  const [instruction, setInstruction] = useState(prefs.customInstruction)
  const [activeTemplateId, setActiveTemplateId] = useState<string | null>(prefs.activeTemplateId)
  const [modelPref, setModelPref] = useState<CompressionModelPref>(prefs.model)
  const [rememberDefault, setRememberDefault] = useState(false)
  const [savingTemplate, setSavingTemplate] = useState(false)
  const [templateName, setTemplateName] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string>()

  const activeSelection = agent?.model ?? providers.selection
  const chatContextModel: ContextModel | undefined = useMemo(() => {
    if (activeSelection.providerId === 'deepseek') {
      return { kind: 'deepseek' }
    }
    const profile = providers.profiles.find((p) => p.id === activeSelection.providerId)
    return profile ? { kind: 'custom', model: activeSelection.model, profile } : undefined
  }, [activeSelection.model, activeSelection.providerId, providers.profiles])

  const declined = useMemo(
    () =>
      session
        ? refusalGroups(
            rounds,
            prior,
            session.compressionCheckpoint,
            session.retainedCompressionCheckpoint
          )
        : [],
    [prior, rounds, session]
  )

  const parsedKeep = Number(keepCount)
  const parsedStart = Number(startTurn)
  const parsedEnd = Number(endTurn)

  const rangeInvalid =
    scopeMode === 'keep'
      ? !Number.isInteger(parsedKeep) || parsedKeep < 1 || parsedKeep >= total
      : scopeMode === 'range'
        ? !Number.isInteger(parsedStart) ||
          !Number.isInteger(parsedEnd) ||
          parsedStart < 1 ||
          parsedStart > total ||
          parsedEnd < 1 ||
          parsedEnd > total
        : false

  const rangeReversed = scopeMode === 'range' && !rangeInvalid && parsedEnd < parsedStart

  const targetBounds = useMemo(() => {
    if (total === 0) {
      return { from: 0, to: 0 }
    }
    if (scopeMode === 'keep') {
      const k = Number.isInteger(parsedKeep) ? Math.min(total - 1, Math.max(1, parsedKeep)) : 4
      return { from: 0, to: Math.max(0, total - k) }
    }
    if (scopeMode === 'range') {
      return { from: Math.max(0, parsedStart - 1), to: Math.min(total, parsedEnd) }
    }
    const from = recompressCovered ? 0 : (prior?.coveredRounds ?? 0)
    const to = Math.max(from, total - prefs.keepRecentRounds)
    return { from, to }
  }, [parsedEnd, parsedKeep, parsedStart, prefs.keepRecentRounds, prior?.coveredRounds, recompressCovered, scopeMode, total])

  const overlapsPrior = Boolean(
    prior &&
      !prior.recentOnly &&
      targetBounds.to > targetBounds.from &&
      targetBounds.from < prior.coveredRounds
  )

  const effectivePrior = recompressCovered && overlapsPrior ? undefined : prior
  const choice = useMemo<Exclude<CompressionChoice, { kind: 'repair' }> | undefined>(
    () =>
      scopeMode === 'auto'
        ? undefined
        : scopeMode === 'keep'
          ? { kind: 'keep', count: parsedKeep }
          : { kind: 'range', start: parsedStart - 1, end: parsedEnd },
    [parsedEnd, parsedKeep, parsedStart, scopeMode]
  )

  const selection = useMemo(() => {
    if (rangeInvalid || rangeReversed || !total) {
      return undefined
    }
    if (!choice) {
      return undefined
    }
    return chooseRanges(
      total,
      effectivePrior,
      recompressCovered && overlapsPrior ? [] : declined,
      choice
    )
  }, [choice, declined, effectivePrior, overlapsPrior, rangeInvalid, rangeReversed, recompressCovered, total])

  const preview = useMemo(() => {
    const limit = chatContextModel ? contextLength(chatContextModel) : undefined
    const beforeStats = estimateContextHistory(rounds, prior)
    const before = beforeStats.tokens
    let ranges: { start: number; end: number }[] = []
    if (scopeMode === 'auto' && chatContextModel) {
      try {
        const conn = resolveConnection(activeConnectionRef(activeSelection), activeSelection.model)
        const planned = planCompression(rounds, effectivePrior, conn, undefined, undefined, {
          threshold: prefs.threshold,
          keepRecentRounds: prefs.keepRecentRounds,
          density,
        })
        if (planned.end > planned.start) {
          ranges = [{ start: planned.start, end: planned.end }]
        }
      } catch {
        if (targetBounds.to > targetBounds.from) {
          ranges = [{ start: targetBounds.from, end: targetBounds.to }]
        }
      }
    } else if (selection) {
      ranges = selection.ranges
    }
    const count = turnCount(ranges)
    let rawMaterial = 0
    for (const r of ranges) {
      rawMaterial += estimateContextHistory(rounds.slice(r.start, r.end)).tokens
    }
    const baselineTokens = recompressCovered && overlapsPrior
      ? estimateContextHistory(rounds, undefined).tokens
      : before
    const estSummary = rawMaterial > 0 ? estimatedSummaryTokens(rawMaterial, density) : 0
    const after =
      count > 0 ? Math.max(0, baselineTokens - rawMaterial + estSummary) : before
    const saved = Math.max(0, before - after)
    const beforePct = limit ? Math.min(100, Math.round((before / limit) * 100)) : null
    const afterPct = limit ? Math.min(100, Math.round((after / limit) * 100)) : null
    const first = ranges[0]?.start
    const last = ranges.at(-1)?.end
    return {
      count,
      from: first !== undefined ? first + 1 : 0,
      to: last ?? 0,
      before,
      after,
      saved,
      limit,
      beforePct,
      afterPct,
    }
  }, [
    activeSelection,
    chatContextModel,
    density,
    effectivePrior,
    overlapsPrior,
    prefs.keepRecentRounds,
    prefs.threshold,
    prior,
    recompressCovered,
    rounds,
    scopeMode,
    selection,
    targetBounds.from,
    targetBounds.to,
  ])

  const validationError = useMemo(() => {
    if (!session || total === 0) {
      return t('compressionUnavailable')
    }
    if (prior?.recentOnly) {
      return t('compressionFailedRestoreRequired')
    }
    if (rangeInvalid) {
      return t('compressionRangeInvalid', { count: scopeMode === 'keep' ? Math.max(1, total - 1) : total })
    }
    if (rangeReversed) {
      return t('compressionRangeReverse')
    }
    if (preview.count === 0) {
      return t('compressionRangeEmpty')
    }
    return undefined
  }, [preview.count, prior?.recentOnly, rangeInvalid, rangeReversed, scopeMode, session, t, total])

  const encodedModel = encodeCompressionModel(modelPref)
  const validEncodedModel = modelOptions.some((o) => o.value === encodedModel)
    ? encodedModel
    : 'follow'

  const applyTemplate = (tpl: CompressionTemplate) => {
    setActiveTemplateId(tpl.id)
    setStyle(tpl.style)
    setDensity(tpl.density)
    setInstruction(tpl.instruction)
  }

  const handleSaveTemplate = () => {
    const saved = saveCompressionTemplate({
      name: templateName,
      instruction,
      style,
      density,
    })
    if (!saved) {
      showToast({
        key:
          prefs.templates.length >= COMPRESSION_TEMPLATE_LIMIT
            ? 'compressionTemplateLimit'
            : 'settingsPreferenceSaveFailed',
        params: { limit: COMPRESSION_TEMPLATE_LIMIT },
      })
      return
    }
    setActiveTemplateId(saved.id)
    setTemplateName('')
    setSavingTemplate(false)
    showToast({ key: 'compressionTemplateSaved' })
  }

  const handleStart = async (close: () => void) => {
    if (validationError || busy || submitting) {
      return
    }
    setSubmitError(undefined)
    const cleanedInstruction = sanitizeCompressionInstruction(instruction)
    const nextKeep =
      scopeMode === 'keep' && Number.isInteger(parsedKeep) ? parsedKeep : prefs.keepRecentRounds
    if (rememberDefault) {
      if (nextKeep > COMPRESSION_KEEP_MAX) {
        setSubmitError(t('compressionDefaultKeepTitle') + ' · ' + t('compressionRangeInvalid', { count: COMPRESSION_KEEP_MAX }))
        return
      }
      const saved = setCompressionPrefs({
        keepRecentRounds: nextKeep,
        style,
        density,
        customInstruction: cleanedInstruction,
        activeTemplateId,
        model: decodeCompressionModel(validEncodedModel),
      })
      if (!saved) {
        setSubmitError(t('settingsPreferenceSaveFailed'))
        return
      }
    }
    const runOptions: CustomCompressionRunOptions = {
      style,
      density,
      customInstruction: cleanedInstruction,
      keepRecentRounds: nextKeep,
      model: decodeCompressionModel(validEncodedModel),
      recompressCovered: recompressCovered && overlapsPrior,
    }
    setSubmitting(true)
    try {
      const promise = compressSession(sessionId, choice, runOptions)
      close()
      await promise
    } catch (error) {
      const failure = describeCompressionFailure(error)
      setSubmitError(t(failure.key, failure.params))
      showToast(failure)
    } finally {
      setSubmitting(false)
    }
  }

  const turnPreviewText = (index: number) => {
    const round = rounds[index]
    if (!round) {
      return ''
    }
    const raw = round[0].content.trim() || round[0].files[0]?.name || ''
    return t('compressionTurnQuote', {
      turn: index + 1,
      preview: raw.slice(0, 46) + (raw.length > 46 ? '…' : ''),
    })
  }

  const adjustKeep = (delta: number) => {
    const max = Math.max(1, total - 1)
    setKeepCount(String(Math.min(max, Math.max(1, (Number(keepCount) || 1) + delta))))
  }
  const adjustStart = (delta: number) => {
    setStartTurn(String(Math.min(total, Math.max(1, (Number(startTurn) || 1) + delta))))
  }
  const adjustEnd = (delta: number) => {
    setEndTurn(String(Math.min(total, Math.max(1, (Number(endTurn) || 1) + delta))))
  }

  const keepValid = !rangeInvalid && scopeMode === 'keep' && parsedKeep >= 1 && parsedKeep < total

  return (
    <Modal
      className={styles.modalContent}
      closable
      dismissible={!submitting}
      scrollEdgeFeedback
      onClose={closeCustomCompression}
      ariaLabel={t('compressionCustomTitle')}
      title={
        <span className={styles.titleRow}>
          <span>{t('compressionCustomTitle')}</span>
          {prior && !prior.recentOnly && (
            <span className={styles.titleTag}>{t('compressionHasSummaryTag')}</span>
          )}
        </span>
      }
      footer={(close) => (
        <div className={styles.footerRow}>
          <label className={styles.remember}>
            <input
              type="checkbox"
              checked={rememberDefault}
              onChange={(e) => {
                setSubmitError(undefined)
                setRememberDefault(e.target.checked)
              }}
            />
            <span>{t('compressionRememberDefault')}</span>
          </label>
          <div className={styles.footerBtns}>
            <Button variant="outlined" disabled={submitting} onClick={close}>
              {t('cancel')}
            </Button>
            <Button
              disabled={Boolean(validationError) || busy || submitting}
              onClick={() => void handleStart(close)}
            >
              {preview.count > 0
                ? t('compressionStartAction', { count: preview.count })
                : t('compressionGenerate')}
            </Button>
          </div>
        </div>
      )}
    >
      <div className={styles.body} data-testid="custom-compression-modal">
        {/* 1. Live savings preview */}
        <div className={styles.preview}>
          <div className={styles.previewTop}>
            <span className={styles.previewSummary}>
              {preview.count > 0 && preview.from > 0 && preview.to >= preview.from
                ? t('compressionPreviewRange', {
                    from: preview.from,
                    to: preview.to,
                    count: preview.count,
                  })
                : t('compressionPreviewRounds', { count: preview.count })}
            </span>
            {preview.saved > 0 ? (
              <span className={styles.previewSave}>
                {t('compressionPreviewSave', { tokens: formatContextTokens(preview.saved) })}
              </span>
            ) : (
              <span className={styles.previewMuted}>{t('compressionPreviewNoGain')}</span>
            )}
          </div>
          {preview.limit && preview.beforePct !== null && preview.afterPct !== null && (
            <div className={styles.meterRow}>
              <div className={styles.meterBar} aria-hidden="true">
                <span className={styles.meterBefore} style={{ width: `${preview.beforePct}%` }} />
                <span className={styles.meterAfter} style={{ width: `${preview.afterPct}%` }} />
              </div>
              <span className={styles.meterNums}>
                <span className={preview.beforePct >= prefs.threshold * 100 ? styles.meterWarn : undefined}>
                  {preview.beforePct}%
                </span>
                {' → '}
                <b>{preview.afterPct}%</b>
                {` (${formatContextTokens(preview.after)} / ${formatContextTokens(preview.limit)})`}
              </span>
            </div>
          )}
        </div>

        {/* 2. Scope selector */}
        <div className={styles.block}>
          <div className={styles.blockHead}>
            <span className={styles.label}>{t('compressionRangeTitle')}</span>
            <span className={styles.metaText}>{t('compressionTotalRounds', { count: total })}</span>
          </div>
          <div className={styles.segments} role="tablist" aria-label={t('compressionRangeTitle')}>
            {(
              [
                ['auto', 'compressionScopeAuto'],
                ['keep', 'compressionScopeKeep'],
                ['range', 'compressionScopeRange'],
              ] as const
            ).map(([key, labelKey]) =>
              key === 'keep' && total < 2 ? null : (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={scopeMode === key}
                  className={styles.segBtn}
                  data-active={scopeMode === key}
                  onClick={() => setScopeMode(key)}
                >
                  {t(labelKey)}
                </button>
              )
            )}
          </div>

          {scopeMode === 'keep' && total >= 2 && (
            <div className={styles.rangeBox}>
              <div className={styles.rangeRow}>
                <div className={styles.rangeText}>
                  <div className={styles.rangeTitle}>{t('compressionKeepHeading')}</div>
                  <div className={styles.rangeQuote}>
                    {keepValid
                      ? t('compressionKeepSummary', {
                          from: total - parsedKeep + 1,
                          to: total,
                          end: total - parsedKeep,
                        })
                      : t('compressionKeepAllVerbatim')}
                  </div>
                </div>
                <div className={styles.stepper}>
                  <button
                    type="button"
                    aria-label={t('compressionRangeDecrease', {
                      label: t('compressionRangeKeepNumber'),
                    })}
                    disabled={parsedKeep <= 1}
                    onClick={() => adjustKeep(-1)}
                  >
                    −
                  </button>
                  <input
                    type="text"
                    inputMode="numeric"
                    aria-label={t('compressionRangeKeepNumber')}
                    value={keepCount}
                    maxLength={4}
                    onChange={(e) => setKeepCount(e.target.value.replace(/[^0-9]/g, ''))}
                  />
                  <button
                    type="button"
                    aria-label={t('compressionRangeIncrease', {
                      label: t('compressionRangeKeepNumber'),
                    })}
                    disabled={parsedKeep >= total - 1}
                    onClick={() => adjustKeep(1)}
                  >
                    +
                  </button>
                </div>
              </div>
            </div>
          )}

          {scopeMode === 'range' && total >= 1 && (
            <div className={styles.rangeBox}>
              <div className={styles.rangeRow}>
                <div className={styles.rangeText}>
                  <div className={styles.rangeTitle}>{t('compressionStartTurn')}</div>
                  {parsedStart >= 1 && parsedStart <= total && (
                    <div className={styles.rangeQuoteClip}>{turnPreviewText(parsedStart - 1)}</div>
                  )}
                </div>
                <div className={styles.stepper}>
                  <button
                    type="button"
                    aria-label={t('compressionRangeDecrease', { label: t('compressionStartTurn') })}
                    disabled={parsedStart <= 1}
                    onClick={() => adjustStart(-1)}
                  >
                    −
                  </button>
                  <input
                    type="text"
                    inputMode="numeric"
                    aria-label={t('compressionStartTurn')}
                    value={startTurn}
                    maxLength={6}
                    onChange={(e) => setStartTurn(e.target.value.replace(/[^0-9]/g, ''))}
                  />
                  <button
                    type="button"
                    aria-label={t('compressionRangeIncrease', { label: t('compressionStartTurn') })}
                    disabled={parsedStart >= total}
                    onClick={() => adjustStart(1)}
                  >
                    +
                  </button>
                </div>
              </div>
              <div className={styles.rangeDivider} />
              <div className={styles.rangeRow}>
                <div className={styles.rangeText}>
                  <div className={styles.rangeTitle}>{t('compressionEndTurn')}</div>
                  {parsedEnd >= 1 && parsedEnd <= total && (
                    <div className={styles.rangeQuoteClip}>{turnPreviewText(parsedEnd - 1)}</div>
                  )}
                </div>
                <div className={styles.stepper}>
                  <button
                    type="button"
                    aria-label={t('compressionRangeDecrease', { label: t('compressionEndTurn') })}
                    disabled={parsedEnd <= 1}
                    onClick={() => adjustEnd(-1)}
                  >
                    −
                  </button>
                  <input
                    type="text"
                    inputMode="numeric"
                    aria-label={t('compressionEndTurn')}
                    value={endTurn}
                    maxLength={6}
                    onChange={(e) => setEndTurn(e.target.value.replace(/[^0-9]/g, ''))}
                  />
                  <button
                    type="button"
                    aria-label={t('compressionRangeIncrease', { label: t('compressionEndTurn') })}
                    disabled={parsedEnd >= total}
                    onClick={() => adjustEnd(1)}
                  >
                    +
                  </button>
                </div>
              </div>
            </div>
          )}

          {overlapsPrior && (
            <label className={styles.recompressPill}>
              <input
                type="checkbox"
                checked={recompressCovered}
                onChange={(e) => setRecompressCovered(e.target.checked)}
              />
              <span>{t('compressionRecompressToggle')}</span>
            </label>
          )}
        </div>

        {/* 3. Style presets, custom templates & instruction */}
        <div className={styles.block}>
          <div className={styles.blockHead}>
            <span className={styles.label}>{t('compressionFocusTitle')}</span>
            <button
              type="button"
              className={styles.subAction}
              disabled={!instruction.trim() || prefs.templates.length >= COMPRESSION_TEMPLATE_LIMIT}
              onClick={() => setSavingTemplate((v) => !v)}
            >
              {t('compressionSaveTemplate')}
            </button>
          </div>
          <div className={styles.chips} role="group" aria-label={t('compressionFocusTitle')}>
            {COMPRESSION_STYLES.map((item) => {
              const active = !activeTemplateId && style === item
              return (
                <button
                  key={item}
                  type="button"
                  className={styles.chip}
                  data-active={active}
                  onClick={() => {
                    setActiveTemplateId(null)
                    setStyle(item)
                  }}
                >
                  {active ? '✓ ' : ''}
                  {t(STYLE_LABELS[item])}
                </button>
              )
            })}
            {prefs.templates.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                className={styles.chip}
                data-custom="true"
                data-active={activeTemplateId === tpl.id}
                onClick={() => applyTemplate(tpl)}
              >
                ★ {tpl.name}
              </button>
            ))}
          </div>

          {savingTemplate && (
            <div className={styles.saveTemplateBar}>
              <input
                type="text"
                value={templateName}
                maxLength={COMPRESSION_TEMPLATE_NAME_LIMIT}
                placeholder={t('compressionTemplateNamePlaceholder')}
                aria-label={t('compressionTemplateName')}
                onChange={(e) => setTemplateName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && templateName.trim()) {
                    e.preventDefault()
                    handleSaveTemplate()
                  }
                }}
              />
              <Button size="s" disabled={!templateName.trim()} onClick={handleSaveTemplate}>
                {t('confirm')}
              </Button>
            </div>
          )}

          <textarea
            className={styles.textarea}
            value={instruction}
            maxLength={COMPRESSION_INSTRUCTION_LIMIT}
            placeholder={t('compressionInstructionPlaceholder')}
            aria-label={t('compressionTemplateInstruction')}
            onChange={(e) => {
              setInstruction(e.target.value)
              setActiveTemplateId(null)
            }}
          />
          <div className={styles.fieldFoot}>
            <span>{t('compressionInstructionHint')}</span>
            <span>
              {instruction.length} / {COMPRESSION_INSTRUCTION_LIMIT}
            </span>
          </div>
        </div>

        {/* 4. Density & dedicated compression model */}
        <div className={styles.paramsCard}>
          <div className={styles.paramRow}>
            <div className={styles.paramMeta}>
              <strong>{t('compressionDensityTitle')}</strong>
              <small>{t(DENSITY_HINTS[density])}</small>
            </div>
            <div className={styles.miniSegs} role="radiogroup" aria-label={t('compressionDensityTitle')}>
              {COMPRESSION_DENSITIES.map((level) => (
                <button
                  key={level}
                  type="button"
                  role="radio"
                  aria-checked={density === level}
                  className={styles.miniSeg}
                  data-active={density === level}
                  onClick={() => setDensity(level)}
                >
                  {t(DENSITY_LABELS[level])}
                </button>
              ))}
            </div>
          </div>
          <div className={styles.paramRow}>
            <div className={styles.paramMeta}>
              <strong>{t('compressionModelRowTitle')}</strong>
              <small>{t('compressionModelRowHint')}</small>
            </div>
            <div className={styles.modelControl}>
              <Select
                ariaLabel={t('compressionModelRowTitle')}
                value={validEncodedModel}
                compactMenu
                showSelectedDetail={false}
                options={modelOptions}
                onChange={(val) => setModelPref(decodeCompressionModel(val))}
              />
            </div>
          </div>
        </div>

        {(validationError || submitError) && (
          <p role="alert" className={styles.issue} ref={submitError ? revealIssue : undefined}>
            {submitError ?? validationError}
          </p>
        )}
      </div>
    </Modal>
  )
}

export const CustomCompressionHost = () => {
  const sessionId = useCustomCompressionModal((s) => s.sessionId)
  if (!sessionId) {
    return null
  }
  return <CustomCompressionDialog key={sessionId} sessionId={sessionId} />
}
