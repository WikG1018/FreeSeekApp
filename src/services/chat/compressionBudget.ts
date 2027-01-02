import {
  OFFICIAL_CONTEXT_WINDOW,
  OFFICIAL_OUTPUT_LIMIT,
  modelSettingsFor,
  providerModelContextLimits,
  providerModelOutputLimit,
  providerOutputBudget,
  type Connection,
} from '../providers.js'
import { acceptedModelInput, cachedProviderLimits } from '../providerCatalogLimits.js'
import { compressionDensityRatios, type CompressionDensity } from './compressionSettings.js'

export const DEFAULT_COMPRESSION_WINDOW = 32_768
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
  /** Default network reserve ceiling before the service reports truncation. */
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
  const catalog = cachedProviderLimits(profile, model)
  const hasSetting = Object.hasOwn(profile.contextWindows ?? {}, model)
  const hasCatalog =
    settings?.advertisedContextWindow !== undefined || settings?.advertisedInputLimit !== undefined ||
    catalog?.totalWindow !== undefined || catalog?.inputWindow !== undefined
  const configuredOutput = providerModelOutputLimit(profile, model)
  const advertisedOutput = catalog?.outputLimit === undefined
    ? configuredOutput : Math.min(configuredOutput ?? Infinity, catalog.outputLimit)
  const userOutputBudget =
    settings?.maxOutputTokens ?? advertisedOutput ?? providerOutputBudget(profile, model)
  return {
    totalWindow,
    inputWindow,
    outputLimit: advertisedOutput,
    userOutputBudget,
    requestedOutput: Math.min(userOutputBudget, DEFAULT_SUMMARY_OUTPUT),
    source:
      totalWindow === undefined && inputWindow === undefined
        ? 'unknown'
        : hasSetting && settings?.contextWindowSource !== 'catalog'
          ? 'configured'
          : hasCatalog || hasSetting
            ? 'catalog'
            : 'preset',
  }
}

export const compressionStartingWindow = (connection: Connection) => {
  const accepted = connection.kind === 'custom' && acceptedModelInput(connection.profile, connection.model)
  return Math.min(OFFICIAL_CONTEXT_WINDOW, Math.max(DEFAULT_COMPRESSION_WINDOW, accepted || 0))
}

/** A preview for model settings and planning. Runtime rejection can narrow the working allowance. */
export const compressionWindowEstimate = (connection: Connection) => {
  const { totalWindow, inputWindow } = compressionModelLimits(connection)
  return {
    windowTokens: Math.min(
      totalWindow ?? inputWindow ?? compressionStartingWindow(connection),
      inputWindow ?? Infinity
    ),
    estimated: totalWindow === undefined && inputWindow === undefined,
  }
}

export type CompressionBudgetInput = {
  /** Remaining material in this stage, already estimated by the compression engine. */
  materialTokens: number
  /** Text-size estimate before transport calibration, stable for the same excerpt. */
  writingMaterialTokens?: number
  /** Rolling summary input, if this stage uses one. */
  previousTokens: number
  /** System instructions and request framing. */
  systemTokens: number
  /** Explicit limit returned by this request's service, never a cross-model cache. */
  learnedContextLimit?: number
  learnedOutputLimit?: number
  /** Per-pass working hypothesis for an unknown context, never persisted as a model fact. */
  workingWindowTokens?: number
  /** Reserve requested by a bounded retry of this exact material. */
  desiredOutputTokens?: number
  /** Output headroom observed to be needed by other requests in this stage of the same pass. */
  outputHeadroom?: number
  /** A conservative working allowance after an unquantified parameter rejection. */
  workingOutputLimit?: number
  /** Reserve against the complete, already assembled input rather than sizing a group. */
  fitMaterial?: boolean
  /** The service's input count for this same material, including cached tokens when reported. */
  reportedInputTokens?: number
  density?: CompressionDensity
  stage: 'leaf' | 'merge'
}

export type CompressionBudget = {
  /** Effective planning window. For input-only models, this is the input window. */
  windowTokens: number
  /** Input allowance after safety margin and any shared-window output reserve. */
  inputTokens: number
  /** Actual max output tokens to place in the next request. */
  outputTokens: number
  /** Length requested in the instructions, independent of extra generation room. */
  targetTokens: number
  /** Estimated material tokens the next request can carry; zero means no safe request. */
  segmentTokens: number
  safetyTokens: number
}

const summaryRatio = (
  stage: CompressionBudgetInput['stage'],
  density: CompressionDensity = 'balanced'
) => {
  const ratios = compressionDensityRatios(density)
  return stage === 'leaf' ? ratios.leaf : ratios.merge
}

export const compressionWritingTarget = (
  stage: CompressionBudgetInput['stage'],
  material: number,
  density: CompressionDensity = 'balanced'
) =>
  Math.max(
    8,
    Math.min(
      Math.max(96, Math.ceil(material / summaryRatio(stage, density))),
      Math.floor(material * 0.8),
      DEFAULT_SUMMARY_OUTPUT
    )
  )

/**
 * Plan one leaf or merge request. A shared window reserves output within that
 * window; a declared input-only window is limited independently. A reported
 * shared limit can further constrain either form. Material-to-summary ratios
 * keep one segment from asking a small output budget to preserve too much data.
 */
export const planCompressionBudget = (
  connection: Connection,
  input: CompressionBudgetInput,
  limits = compressionModelLimits(connection),
): CompressionBudget => {
  const reportedContext = positive(input.learnedContextLimit)
  const totalWindow =
    limits.totalWindow === undefined
      ? reportedContext
      : reportedContext === undefined
        ? limits.totalWindow
        : Math.min(limits.totalWindow, reportedContext)
  const inputWindow = limits.inputWindow
  const workingWindow = Math.min(
    OFFICIAL_CONTEXT_WINDOW,
    Math.max(512, positive(input.workingWindowTokens) ?? compressionStartingWindow(connection))
  )
  const windowTokens = totalWindow ?? inputWindow ?? workingWindow
  const safetyMargin = (window: number) => Math.max(64, Math.ceil(window * 0.1))
  const safetyTokens = safetyMargin(windowTokens)
  const materialTokens = Math.max(0, Math.floor(input.materialTokens))
  const previousTokens = Math.max(0, Math.floor(input.previousTokens))
  const systemTokens = Math.max(0, Math.floor(input.systemTokens))
  const framing = systemTokens + previousTokens + 128
  const unknown = totalWindow === undefined && inputWindow === undefined
  const sharedWindow = totalWindow ?? (unknown ? workingWindow : undefined)
  const sharedCapacity =
    sharedWindow === undefined ? Infinity : sharedWindow - safetyMargin(sharedWindow)
  const inputCapacity =
    inputWindow === undefined ? Infinity : inputWindow - safetyMargin(inputWindow)
  const requiredInput = input.fitMaterial
    ? Math.max(framing + materialTokens, positive(input.reportedInputTokens) ?? 0)
    : framing + 1
  const outputCeiling = Math.min(
    limits.outputLimit ?? Infinity,
    limits.userOutputBudget,
    positive(input.learnedOutputLimit) ?? Infinity,
    positive(input.workingOutputLimit) ?? Infinity,
    sharedCapacity - requiredInput,
    unknown ? Math.floor(workingWindow / 4) : Infinity
  )
  if (outputCeiling < MIN_OUTPUT || inputCapacity < requiredInput || materialTokens === 0) {
    return {
      windowTokens,
      inputTokens: 0,
      outputTokens: 0,
      targetTokens: 0,
      segmentTokens: 0,
      safetyTokens,
    }
  }

  const writingTarget = compressionWritingTarget(
    input.stage,
    input.writingMaterialTokens ?? materialTokens,
    input.density
  )
  const initialRoom = unknown
    ? Math.min(1_024, 256 + Math.ceil(materialTokens / 4))
    : Math.min(4_096, 1_024 + Math.ceil(materialTokens * 0.75))
  const initial = Math.min(
    limits.requestedOutput,
    Math.max(initialRoom, Math.ceil(writingTarget * 1.25))
  )
  // Measured pressure in one request informs similar requests. Short unrelated excerpts
  // still cannot inherit the full reserve of an exceptionally large batch.
  const observedRoom = Math.min(
    positive(input.outputHeadroom) ?? 0,
    Math.max(4_096, materialTokens * 2)
  )
  const desired = positive(input.desiredOutputTokens)
  const requested = desired ?? Math.max(initial, observedRoom)
  // Leave space for useful input while sizing a group. Exact retries deduct their full input instead.
  const groupingCeiling =
    !input.fitMaterial && desired === undefined && sharedWindow !== undefined
      ? Math.max(MIN_OUTPUT, Math.floor((sharedCapacity - framing) / 3))
      : Infinity
  const outputTokens = Math.min(outputCeiling, groupingCeiling, Math.max(MIN_OUTPUT, requested))
  const targetTokens = Math.min(writingTarget, Math.max(8, Math.floor(outputTokens * 0.8)))
  const inputTokens = Math.min(sharedCapacity - outputTokens, inputCapacity)
  const segmentTokens = Math.min(
    materialTokens,
    inputTokens - framing,
    Math.ceil(outputTokens * summaryRatio(input.stage, input.density))
  )
  return { windowTokens, inputTokens, outputTokens, targetTokens, segmentTokens, safetyTokens }
}
