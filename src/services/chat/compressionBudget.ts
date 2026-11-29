import {
  OFFICIAL_CONTEXT_WINDOW,
  OFFICIAL_OUTPUT_LIMIT,
  modelSettingsFor,
  providerModelContextLimits,
  providerModelOutputLimit,
  providerOutputBudget,
  type Connection,
} from '../providers.js'

const UNKNOWN_CONTEXT_START = 8_192
const DEFAULT_SUMMARY_OUTPUT = 32_768
const MIN_OUTPUT = 16

export type CompressionModelLimits = {
  /** A shared input + output limit, when it is known. */
  totalWindow?: number
  /** A separately declared input limit. It is never added to a total limit. */
  inputWindow?: number
  /** Advertised model limit. It can still differ from a gateway's live limit. */
  outputLimit?: number
  /** User's allowed request budget, or the official compression-only ceiling. */
  userOutputBudget: number
  /** Initial summary output target. A truncated request may increase it. */
  requestedOutput: number
  source: 'official' | 'configured' | 'catalog' | 'preset' | 'unknown'
}

const positive = (value: number | undefined): number | undefined =>
  value !== undefined && Number.isSafeInteger(value) && value > 0 ? value : undefined

/** Resolve limits for this exact connection and model. No inferred limit is saved globally. */
export const compressionModelLimits = (connection: Connection): CompressionModelLimits => {
  if (connection.kind === 'deepseek') {
    return {
      totalWindow: OFFICIAL_CONTEXT_WINDOW,
      outputLimit: OFFICIAL_OUTPUT_LIMIT,
      userOutputBudget: OFFICIAL_OUTPUT_LIMIT,
      requestedOutput: DEFAULT_SUMMARY_OUTPUT,
      source: 'official',
    }
  }
  const { profile, model } = connection
  const { totalWindow, inputWindow } = providerModelContextLimits(profile, model)
  const settings = modelSettingsFor(profile, model)
  const hasSetting = Object.hasOwn(profile.contextWindows ?? {}, model)
  const hasCatalog = settings?.advertisedContextWindow !== undefined ||
    settings?.advertisedInputLimit !== undefined
  const advertisedOutput = providerModelOutputLimit(profile, model)
  const userOutputBudget = settings?.maxOutputTokens ?? advertisedOutput ?? providerOutputBudget(profile, model)
  return {
    totalWindow,
    inputWindow,
    outputLimit: advertisedOutput,
    userOutputBudget,
    requestedOutput: Math.min(userOutputBudget, DEFAULT_SUMMARY_OUTPUT),
    source: totalWindow === undefined && inputWindow === undefined
      ? 'unknown'
      : hasSetting && settings?.contextWindowSource !== 'catalog'
        ? 'configured'
        : hasCatalog || hasSetting ? 'catalog' : 'preset',
  }
}

export type CompressionBudgetInput = {
  /** Remaining material in this stage, already estimated by the compression engine. */
  materialTokens: number
  /** Rolling summary input, if this stage uses one. */
  previousTokens: number
  /** System instructions and request framing. */
  systemTokens: number
  /** Explicit limit returned by this request's service, never a cross-model cache. */
  learnedContextLimit?: number
  learnedOutputLimit?: number
  /** Per-pass working hypothesis for an unknown context, never persisted as a model fact. */
  workingWindowTokens?: number
  /** Output target after a known truncation. */
  desiredOutputTokens?: number
  stage: 'leaf' | 'merge'
}

export type CompressionBudget = {
  /** Effective planning window. For input-only models, this is the input window. */
  windowTokens: number
  /** Input allowance after safety margin and any shared-window output reserve. */
  inputTokens: number
  /** Actual max output tokens to place in the next request. */
  outputTokens: number
  /** Estimated material tokens the next request can carry; zero means no safe request. */
  segmentTokens: number
  safetyTokens: number
}

/**
 * Plan one leaf or merge request. A shared window reserves output within that
 * window; a declared input-only window is limited independently. A reported
 * shared limit can further constrain either form. Material-to-summary ratios
 * keep one segment from asking a small output budget to preserve too much data.
 */
export const planCompressionBudget = (
  connection: Connection,
  input: CompressionBudgetInput
): CompressionBudget => {
  const limits = compressionModelLimits(connection)
  const reportedContext = positive(input.learnedContextLimit)
  const totalWindow = limits.totalWindow === undefined
    ? reportedContext
    : reportedContext === undefined
      ? limits.totalWindow
      : Math.min(limits.totalWindow, reportedContext)
  const inputWindow = limits.inputWindow
  const workingWindow = Math.min(OFFICIAL_CONTEXT_WINDOW,
    Math.max(512, positive(input.workingWindowTokens) ?? UNKNOWN_CONTEXT_START))
  const windowTokens = totalWindow ?? inputWindow ?? workingWindow
  const safetyMargin = (window: number) => Math.max(64, Math.ceil(window * 0.1))
  const safetyTokens = safetyMargin(windowTokens)
  const materialTokens = Math.max(0, Math.floor(input.materialTokens))
  const previousTokens = Math.max(0, Math.floor(input.previousTokens))
  const systemTokens = Math.max(0, Math.floor(input.systemTokens))
  const framing = systemTokens + previousTokens + 128
  const unknown = totalWindow === undefined && inputWindow === undefined
  const sharedWindow = totalWindow ?? (unknown ? workingWindow : undefined)
  const sharedCapacity = sharedWindow === undefined
    ? Infinity
    : sharedWindow - safetyMargin(sharedWindow)
  const inputCapacity = inputWindow === undefined
    ? Infinity
    : inputWindow - safetyMargin(inputWindow)
  const outputCeiling = Math.min(
    limits.outputLimit ?? Infinity,
    limits.userOutputBudget,
    positive(input.learnedOutputLimit) ?? Infinity,
    sharedCapacity - framing - 1,
    unknown ? Math.floor(workingWindow / 4) : Infinity
  )
  if (outputCeiling < MIN_OUTPUT || inputCapacity <= framing || materialTokens === 0) {
    return { windowTokens, inputTokens: 0, outputTokens: 0, segmentTokens: 0, safetyTokens }
  }
  const summaryRatio = input.stage === 'leaf' ? 10 : 5
  const requested = positive(input.desiredOutputTokens) ?? Math.min(
    limits.requestedOutput,
    Math.max(256, Math.ceil(materialTokens / summaryRatio))
  )
  const outputTokens = Math.min(outputCeiling, Math.max(MIN_OUTPUT, requested))
  const inputTokens = Math.min(sharedCapacity - outputTokens, inputCapacity)
  const segmentTokens = Math.min(
    materialTokens,
    inputTokens - framing,
    outputTokens * summaryRatio
  )
  return { windowTokens, inputTokens, outputTokens, segmentTokens, safetyTokens }
}
