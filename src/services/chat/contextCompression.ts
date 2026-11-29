import { ApiError, streamMessage } from '../api/client.js'
import { classifyApiError, type ApiErrorCondition } from '../api/errors.js'
import { apiLimitCounts, isContextRejection } from '../api/knownErrors.js'
import { streamProviderMessage } from '../api/providerClient.js'
import { recordedCache } from '../api/providerUsage.js'
import type { MessageUsage, StopReason } from '../api/types.js'
import { diagnosticError, logEvent } from '../diagnostics/log.js'
import type { TranslationKey, TranslationMessage, TranslationParams } from '../../i18n/index.js'
import { abortableDelay } from '../../utils/abort.js'
import { createId } from '../../utils/id.js'
import {
  OFFICIAL_CONTEXT_WINDOW,
  providerModelContextLimits,
  providerModelContextWindow,
  providerOutputBudget,
  type Connection,
} from '../providers.js'
import { compressionModelLimits, planCompressionBudget } from './compressionBudget.js'
import {
  MAX_SUMMARY_CHARS,
  remainingSummaryChars,
  summarySupplementsNote,
  validContextSummaryDetails,
  validRetainedRanges,
} from './contextSummaryDetails.js'
import { customReasoning, disabledReasoning } from '../reasoning.js'
import { getContextRounds, getReplyText } from './reply.js'
import type {
  AssistantMessage,
  CompressionCharge,
  CompressionCheckpoint,
  CompressionLeafWork,
  CompressionMergeWork,
  CompressionNode,
  CompressionRetainedReason,
  ContextRoundRange,
  ContextSummary,
  Message,
  UserMessage,
} from './types.js'

export type ContextRound = [UserMessage, AssistantMessage]
export type SummaryPlan = {
  start: number
  end: number
  limit?: number
  historyEstimate?: ContextSummary['historyEstimate']
  /** Space explicitly reported missing by the request being recovered. */
  requiredSavings?: number
  /** Estimated room to make when the server supplied no requested input count. */
  targetSavings?: number
  learnedContextLimit?: number
  /** Before partial recovery was introduced, a recovery checkpoint covered the full prefix. */
  legacyEnd?: number
}
export type ContextModel = { kind: 'deepseek' } | Extract<Connection, { kind: 'custom' }>
export const LEGACY_SUMMARY_CHARS = 16000
export { MAX_SUMMARY_CHARS, validRetainedRanges }
export const CONTEXT_NEAR_LIMIT = 0.8
const MAX_SEGMENT_CHARS = 1024 * 1024
const MAX_LEAF_TOKENS = 128 * 1024
const MAX_RETRY_OUTPUT_TOKENS = 64 * 1024
const MAX_RESPONSE_CHARS = 2 * 1024 * 1024
const MAX_SEGMENT_IDLE_MS = 180_000
const MAX_FAILED_GROUPS_WITHOUT_PROGRESS = 4
const MAX_MERGE_FAILURES = 6
const MAX_SPLITS_PER_SOURCE = 2
const MAX_CONTEXT_SPLITS = 4
const MIN_SPLIT_TOKENS = 1_024
const RECENT_ROUNDS_TO_KEEP = 4
/** 自定义模型没配上下文窗口时的保守假设。8192 太小：摘要分块会过度切分、输出额度被压到 1024。 */
const DEFAULT_CUSTOM_WINDOW = 32 * 1024

/**
 * 判断这次失败值不值得「剥掉 reasoning 参数再试一次」。
 * 不靠错误文案：中转站普遍把它包成通用的 HTTP 400，服务端原文未必透传。
 * 带过 reasoning 控制的请求收到 400/422，就按「不认这个参数」处理，重试一次代价很小。
 */
const rejectsReasoningParams = (error: unknown) =>
  error instanceof ApiError &&
  (error.status === 400 || error.status === 422) &&
  describeCompressionFailure(error).key === 'compressionFailed'
export const contextRounds = (history: Message[], inherited?: { messages: Message[] } | null) => [
  ...getContextRounds(inherited?.messages ?? []),
  ...getContextRounds(history),
]
export const contextLength = (connection: ContextModel): number | undefined =>
  connection.kind === 'deepseek'
    ? OFFICIAL_CONTEXT_WINDOW
    : providerModelContextWindow(connection.profile, connection.model)

export const contextReplyReserve = (connection: ContextModel) =>
  connection.kind === 'custom' ? providerOutputBudget(connection.profile, connection.model) : 8192

/** Available chat input, respecting the different meanings of shared and input-only limits. */
export const contextInputBudget = (connection: ContextModel, fill = 1, reportedTotal?: number) => {
  const { totalWindow, inputWindow } =
    connection.kind === 'deepseek'
      ? { totalWindow: OFFICIAL_CONTEXT_WINDOW, inputWindow: undefined }
      : providerModelContextLimits(connection.profile, connection.model)
  const total =
    reportedTotal !== undefined && Number.isSafeInteger(reportedTotal) && reportedTotal > 0
      ? Math.min(totalWindow ?? Infinity, reportedTotal)
      : totalWindow
  if (total === undefined && inputWindow === undefined) {
    return undefined
  }
  return Math.max(
    0,
    Math.floor(
      Math.min(
        total === undefined ? Infinity : total * fill - contextReplyReserve(connection),
        inputWindow === undefined ? Infinity : inputWindow * fill
      )
    )
  )
}

export const formatContextTokens = (tokens: number) => {
  if (tokens >= 1000000) {
    return `${Number((tokens / 1000000).toFixed(2))}M`
  }
  return tokens >= 1000 ? `${Number((tokens / 1000).toFixed(1))}k` : String(tokens)
}

export const compressionEstimateParams = (estimate: { before: number; after: number }) => ({
  before: formatContextTokens(estimate.before),
  after: formatContextTokens(estimate.after),
})

const estimatedSummaryTokens = (materialTokens: number) =>
  Math.min(materialTokens, Math.max(64, Math.ceil(materialTokens / 10)))

const compressionStatus: Partial<Record<ApiErrorCondition, TranslationKey>> = {
  unauthorized: 'compressionFailedKey',
  insufficientBalance: 'compressionFailedBalance',
  rateLimited: 'compressionFailedRateLimit',
  network: 'compressionFailedNetwork',
  serverBusy: 'compressionFailedServer',
  tooLarge: 'compressionFailedContext',
}

export const isCompressionFailure = (key?: TranslationKey) =>
  key?.startsWith('compressionFailed') ?? false

export const contextWasRejected = (message?: TranslationMessage) =>
  isContextRejection(message?.key) ||
  message?.key === 'compressionStillTooLong' ||
  (message?.params?.recoverContext === 1 &&
    ![
      'compressionInputLarge',
      'compressionRefusalTooLong',
      'replyDocumentInputLimit',
      'replyOutputLimitInvalid',
    ].includes(message.key))

export const describeCompressionFailure = (error: unknown): TranslationMessage => {
  if (!(error instanceof ApiError)) {
    return { key: 'compressionFailed' }
  }
  const local = error.localMessage
  if (
    local &&
    (isCompressionFailure(local.key) ||
      local.key === 'compressionUnavailable' ||
      local.key === 'compressionNoKey')
  ) {
    return local
  }
  if (local?.key === 'providerResponseTooLarge') {
    return { key: 'compressionFailedResponseLimit' }
  }
  if (local?.key === 'replyRefused' || /\bcontent exists risk\b/i.test(error.message)) {
    return { key: 'compressionFailedRefused' }
  }
  if (
    local?.key === 'streamConnectionLost' ||
    local?.key === 'streamIdleTimeout' ||
    local?.key === 'streamProgressTimeout'
  ) {
    return { key: 'compressionFailedNetwork' }
  }
  const statusKey = compressionStatus[classifyApiError(error)]
  if (statusKey) {
    return { key: statusKey }
  }
  if (error.kind === 'stream' && /\b(?:timeout|timed out)\b/i.test(error.message)) {
    return { key: 'compressionFailedNetwork' }
  }
  switch (local?.key) {
    case 'replyContextTooLong':
      return { key: 'compressionFailedContext' }
    case 'replyOutputLimitInvalid':
      return { key: 'compressionFailedOutputParameter' }
    default:
      return {
        key: error.kind === 'interrupted' ? 'compressionFailedIncomplete' : 'compressionFailed',
      }
  }
}

// The meter and compression prompt share estimates. The server determines the actual token count.
const tokenUnits = (text: string) => {
  let units = 0
  for (let index = 0; index < text.length; index++) {
    units += text.charCodeAt(index) > 127 ? 42 : 10
  }
  return units
}
export const estimatedTokens = (text: string) => Math.ceil(tokenUnits(text) / 35)

const summaryHeader = (retainsOriginals: boolean) =>
  retainsOriginals
    ? '[Summary of omitted earlier turns. Original turns from that period are included below.]\n'
    : '[Earlier conversation summary]\n'
const summaryFooter = '\n[End of earlier summary]\n\n'

/** Placed at user priority by the message builder. Count the same framing when testing savings. */
export const contextSummaryNote = (summary?: ContextSummary) =>
  summary && !summary.recentOnly
    ? summaryHeader(Boolean(summary.retainedRanges?.length)) +
      summarySupplementsNote(summary) + summary.text + summaryFooter
    : ''

export const estimatedFileTokens = (size: number, isImage: boolean) =>
  isImage ? 1024 : Math.min(65536, Math.ceil(size / 3))

export const estimatedSystemTokens = (system: string) => 128 + estimatedTokens(system)

export const estimatedUserTokens = (q: UserMessage) =>
  estimatedTokens(q.content) +
  q.files.reduce((n, file) => n + estimatedFileTokens(file.size, file.isImage), 0)
const roundTokens = ([q, a]: ContextRound) =>
  estimatedUserTokens(q) + estimatedTokens(getReplyText(a)) + 12

const textSignature = (parts: Iterable<string>) => {
  let hash = 2166136261,
    second = 5381
  for (const value of parts) {
    hash = Math.imul(hash ^ value.length, 16777619)
    for (let i = 0; i < value.length; i++) {
      const code = value.charCodeAt(i)
      hash = Math.imul(hash ^ code, 16777619)
      second = Math.imul(second, 33) ^ code
    }
  }
  return (hash >>> 0).toString(36) + '-' + (second >>> 0).toString(36)
}

// Include the values a summary sees because continuing a reply can extend the same ID.
function* prefixParts(rounds: ContextRound[], count: number) {
  for (let i = 0; i < count; i++) {
    const [q, a] = rounds[i]
    yield q.id
    yield q.content
    yield String(q.createdAt)
    for (const f of q.files) {
      yield f.id
      yield f.name
    }
    yield a.id
    yield getReplyText(a)
  }
}
export const prefixSignature = (rounds: ContextRound[], count: number) =>
  textSignature(prefixParts(rounds, count))
/** Include immutable source metadata and ignore upload IDs and other transport state. */
export const compressionSourceSignatures = (rounds: ContextRound[]) =>
  rounds.map(([question, reply]) => textSignature((function* () {
    yield* prefixParts([[question, reply]], 1)
    yield String(reply.createdAt)
    for (const file of question.files) {
      yield String(file.size)
      yield String(file.isImage)
      yield file.mimeType
    }
  })()))

export const compressionSourceSignature = (signatures: string[], count: number) =>
  textSignature(signatures.slice(0, count))

const rangeKey = (ranges: ContextRoundRange[]) =>
  ranges.map(({ start, end }) => start + ':' + end).join(',')
export const summarySignature = (rounds: ContextRound[], count: number, retained?: ContextRoundRange[]) =>
  retained?.length
    ? textSignature(['summary-with-originals', prefixSignature(rounds, count), rangeKey(retained)])
    : prefixSignature(rounds, count)

const retainedCount = (ranges: ContextRoundRange[] = []) =>
  ranges.reduce((count, { start, end }) => count + end - start, 0)
export const compressedRoundCount = (summary: ContextSummary) =>
  summary.coveredRounds - retainedCount(summary.retainedRanges)

const compressionScope = (
  connection: Connection,
  start: number,
  end: number,
  signature: string,
  prior: ContextSummary | undefined,
  version?: 2
) =>
  textSignature([
    version === 2 ? 'compression-2' : 'compression-1',
    connection.kind,
    connection.model,
    connection.kind === 'custom' ? connection.profile.id : '',
    connection.kind === 'custom' ? connection.profile.revision : '',
    String(start),
    String(end),
    signature,
    prior?.text ?? '',
    ...(prior?.retainedRanges?.length ? [rangeKey(prior.retainedRanges)] : []),
    ...(version === 2 ? [prior?.recentOnly ? 'recent' : 'complete'] : []),
  ])

/** Match persisted progress independently of a new plan's end or an appended turn. */
const checkpointBoundary = (
  connection: Connection,
  rounds: ContextRound[],
  prior: ContextSummary | undefined,
  checkpoint?: CompressionCheckpoint
): number | undefined => {
  const start = prior?.coveredRounds ?? 0
  const end = checkpoint?.targetRounds
  if (
    !checkpoint ||
    end === undefined ||
    !Number.isSafeInteger(end) ||
    end <= start ||
    end > rounds.length
  ) {
    return undefined
  }
  return checkpoint.scope ===
    compressionScope(
      connection,
      start,
      end,
      prefixSignature(rounds, end),
      prior,
      checkpoint.version
    )
    ? end
    : undefined
}

export const compressionRefusals = (
  connection: Connection,
  rounds: ContextRound[],
  prior: ContextSummary | undefined,
  checkpoint?: CompressionCheckpoint
): ContextRoundRange[] => {
  if (
    !checkpoint ||
    (!checkpoint.refused && !checkpoint.retainedRanges?.length && !checkpoint.knownRefusals?.length)
  ) {
    return []
  }
  const end = checkpointBoundary(connection, rounds, prior, checkpoint)
  if (end === undefined) {
    return []
  }
  const start = prior?.coveredRounds ?? 0
  const ranges = checkpoint.retainedRanges
  if (checkpoint.version === 2) {
    const reasons = Array.isArray(checkpoint.retainedReasons) ? checkpoint.retainedReasons : []
    const known = Array.isArray(checkpoint.knownRefusals) ? checkpoint.knownRefusals : []
    return mergeRetainedRanges(
      [...reasons.filter((range) => range?.reason === 'refusal'), ...known].filter((range) =>
        validRetainedRanges([range], start, end)
      )
    )
  }
  if (Array.isArray(ranges) && ranges.length && validRetainedRanges(ranges, start, end)) {
    return ranges
  }
  if (checkpoint.refused && Number.isSafeInteger(checkpoint.offset) && checkpoint.offset >= 0) {
    const { coveredRounds } = transcriptProgress(rounds, start, end, checkpoint.offset)
    if (coveredRounds < end) {
      return [{ start: coveredRounds, end }]
    }
  }
  return []
}

/** Report the work in the chosen prefix. A refusal alone cannot expand its boundary. */
export const compressionWork = (
  plan: SummaryPlan,
  rounds: ContextRound[],
  retained: ContextRoundRange[]
) => {
  let end = Math.min(plan.end, rounds.length)
  const olderEnd = Math.min(
    rounds.length,
    Math.max(plan.start + 1, rounds.length - RECENT_ROUNDS_TO_KEEP)
  )
  const skippedBefore = (boundary: number) =>
    retained.reduce(
      (count, range) =>
        count + Math.max(0, Math.min(range.end, boundary) - Math.max(range.start, plan.start)),
      0
    )
  // Allow a targeted recovery to continue beyond previously refused turns when more older
  // material is available. The engine decides how far to extend from the actual savings.
  while (
    (plan.requiredSavings ?? plan.targetSavings) &&
    end < olderEnd &&
    end - plan.start === skippedBefore(end)
  ) {
    end++
  }
  return { end, pending: Math.max(0, end - plan.start - skippedBefore(end)) }
}

const emptySummary = (text: string) =>
  !text.trim() ||
  text
    .trim()
    .split(/\r?\n/)
    .every((line) =>
      /^\s*(?:#{1,6}\s*)?(?:[-*_]{3,}\s*|\x60{3}[a-z]*\s*|[[［(（【*_\s]*(?:summarizer|summary|conversation summary|摘要|对话摘要|总结)[\]］)）】}*_:：\s]*)?$/i.test(
        line
      )
    )

export const applicableSummary = (summary: ContextSummary | undefined, rounds: ContextRound[]) =>
  summary &&
  typeof summary.text === 'string' &&
  summary.text.length <= MAX_SUMMARY_CHARS &&
  (summary.recentOnly || !emptySummary(summary.text)) &&
  Number.isSafeInteger(summary.coveredRounds) &&
  summary.coveredRounds > 0 &&
  summary.coveredRounds <= rounds.length &&
  (!summary.retainedRanges ||
    (Array.isArray(summary.retainedRanges) &&
      validRetainedRanges(summary.retainedRanges, 0, summary.coveredRounds) &&
      compressedRoundCount(summary) > 0)) &&
  validContextSummaryDetails(summary) &&
  (summary.supplements?.every((note) =>
    note.firstAt === rounds[note.ranges[0].start][0].createdAt &&
    note.lastAt === rounds[note.ranges[note.ranges.length - 1].end - 1][0].createdAt
  ) ?? true) &&
  summary.signature === summarySignature(rounds, summary.coveredRounds, summary.retainedRanges)
    ? summary
    : undefined

/** Preserve the original boundary when import changes local attachment IDs. */
export const rebaseContextSummary = (
  summary: ContextSummary | undefined,
  before: ContextRound[],
  after: ContextRound[]
) =>
  summary && applicableSummary(summary, before) && summary.coveredRounds <= after.length
    ? {
        ...summary,
        signature: summarySignature(after, summary.coveredRounds, summary.retainedRanges),
      }
    : summary

export const uncompressedRounds = (rounds: ContextRound[], summary: ContextSummary) =>
  (summary.retainedRanges ?? [])
    .flatMap(({ start, end }) => rounds.slice(start, end))
    .concat(rounds.slice(summary.coveredRounds))

export const estimateContextHistory = (rounds: ContextRound[], summary?: ContextSummary) => {
  const sizes = rounds.slice(summary?.coveredRounds ?? 0).map(roundTokens)
  let retainedTokens = 0
  for (const { start, end } of summary?.retainedRanges ?? []) {
    for (let index = start; index < end; index++) {
      retainedTokens += roundTokens(rounds[index])
    }
  }
  return {
    sizes,
    retainedTokens,
    tokens:
      estimatedTokens(contextSummaryNote(summary)) +
      retainedTokens +
      sizes.reduce((total, size) => total + size, 0),
  }
}

/** Preserve most of the original context when the service only needs a little more room. */
export const planRecoveryCompression = (
  rounds: ContextRound[],
  summary: ContextSummary | undefined,
  connection: Connection,
  rejection?: TranslationParams
): SummaryPlan => {
  const start = summary?.coveredRounds ?? 0
  const learnedContextLimit = Number(rejection?.contextLimitTokens) || undefined
  const limit = learnedContextLimit ?? contextLength(connection)
  const window = limit ?? DEFAULT_CUSTOM_WINDOW
  const { sizes, tokens } = estimateContextHistory(rounds, summary)
  const overflow = limit ? Math.max(0, (Number(rejection?.requestedTokens) || limit) - limit) : 0
  const padding = Math.min(24_576, Math.max(512, Math.floor(window / 32)))
  const target = Math.min(131_072, overflow + padding)
  const olderEnd = Math.min(
    rounds.length,
    Math.max(start + 1, rounds.length - RECENT_ROUNDS_TO_KEEP)
  )
  let removed = 0,
    end = start
  // A document count/size rejection must remove the affected older references as well as text.
  const rejectedDocuments =
    rejection?.rejectionKey === 'replyDocumentCountLimit' ||
    rejection?.rejectionKey === 'replyDocumentTextLimit'
  const availableEnd = rejectedDocuments ? rounds.length : olderEnd
  while (
    end < availableEnd &&
    (rejectedDocuments || removed - estimatedSummaryTokens(removed) < target)
  ) {
    removed += sizes[end - start]
    end++
  }
  return {
    start,
    end,
    limit,
    learnedContextLimit,
    ...(!rejectedDocuments &&
      (overflow > 0 ? { requiredSavings: overflow } : { targetSavings: target })),
    historyEstimate: {
      before: tokens,
      after: tokens - removed + estimatedSummaryTokens(removed),
    },
    legacyEnd: rounds.length,
  }
}

/** A user-selected context boundary. Keep the original messages, attachments, and reply branches. */
export const recentChatContext = (
  rounds: ContextRound[],
  prior: ContextSummary | undefined,
  keep: number
): ContextSummary | undefined => {
  if (!rounds.length) {
    return undefined
  }
  const coveredRounds = Math.max(1, rounds.length - keep, prior?.coveredRounds ?? 0)
  return {
    text: prior?.text ?? '[Earlier messages retained locally]',
    recentOnly: true,
    coveredRounds,
    signature: prefixSignature(rounds, coveredRounds),
    updatedAt: Date.now(),
  }
}

export const planCompression = (
  rounds: ContextRound[],
  summary: ContextSummary | undefined,
  connection: Connection,
  current?: { question: UserMessage; prefix?: AssistantMessage; system?: string },
  reportedLimit?: number
) => {
  const limit = reportedLimit || contextLength(connection)
  const inputBudget = contextInputBudget(connection, 1, reportedLimit)
  const nearBudget = contextInputBudget(connection, CONTEXT_NEAR_LIMIT, reportedLimit)
  const fixed =
    estimatedSystemTokens(current?.system ?? '') +
    (current ? estimatedUserTokens(current.question) : 0) +
    (current?.prefix ? estimatedTokens(getReplyText(current.prefix)) : 0)
  const start = summary?.coveredRounds ?? 0
  const { sizes, tokens, retainedTokens } = estimateContextHistory(rounds, summary)
  // Keep up to four recent turns verbatim. If a single historical turn is huge it too can be summarized.
  let end = Math.max(start + 1, rounds.length - RECENT_ROUNDS_TO_KEEP),
    retained = fixed
  for (let i = rounds.length - 1; i >= end; i--) {
    retained += sizes[i - start]
    if (retained > (inputBudget ?? DEFAULT_CUSTOM_WINDOW) * 0.55) {
      end = i + 1
      break
    }
  }
  end = Math.min(end, rounds.length)
  const retainedHistory =
    retainedTokens + sizes.slice(end - start).reduce((total, size) => total + size, 0)
  const priorTokens = estimatedTokens(contextSummaryNote(summary))
  const materialTokens = Math.max(0, tokens - retainedHistory - priorTokens)
  return {
    start,
    end,
    limit,
    near: nearBudget !== undefined && fixed + tokens >= nearBudget,
    currentTooLarge: inputBudget !== undefined && fixed >= inputBudget,
    historyEstimate: {
      before: tokens,
      after: retainedHistory + priorTokens + estimatedSummaryTokens(materialTokens),
    },
  }
}

function* transcriptParts(rounds: ContextRound[], start: number, end: number) {
  for (let i = start; i < end; i++) {
    const [user, reply] = rounds[i]
    yield '\n[User · ' + new Date(user.createdAt).toJSON() + ']\n'
    yield user.content
    for (const file of user.files) {
      yield '\n[Attachment name: ' + file.name + ']'
    }
    yield '\n[Assistant]\n'
    for (const block of reply.blocks) {
      if (block.type === 'text') {
        yield block.text
      }
    }
  }
}

const transcriptProgress = (rounds: ContextRound[], start: number, end: number, offset: number) => {
  let coveredRounds = start
  let chars = 0
  while (coveredRounds < end && chars < offset) {
    let next = chars
    for (const piece of transcriptParts(rounds, coveredRounds, coveredRounds + 1)) {
      next += piece.length
    }
    if (next > offset) {
      return { coveredRounds, chars, through: coveredRounds + 1 }
    }
    chars = next
    coveredRounds++
  }
  return { coveredRounds, chars, through: coveredRounds }
}

/** A refusal can follow successful segments. Replace only the fully summarized turns. */
export const approvedPrefixBeforeRefusal = (
  connection: Connection,
  rounds: ContextRound[],
  prior: ContextSummary | undefined,
  checkpoint?: CompressionCheckpoint
) => {
  if (
    !checkpoint ||
    checkpoint.version === 2 ||
    !Number.isSafeInteger(checkpoint.offset) ||
    checkpoint.offset <= 0 ||
    typeof checkpoint.text !== 'string' ||
    !checkpoint.text.trim() ||
    checkpoint.text.length > MAX_SUMMARY_CHARS
  ) {
    return undefined
  }
  const end = checkpoint.refused
    ? checkpointBoundary(connection, rounds, prior, checkpoint)
    : undefined
  if (end === undefined) {
    return undefined
  }
  const start = prior?.coveredRounds ?? 0
  const { coveredRounds, chars } = transcriptProgress(rounds, start, end, checkpoint.offset)
  const text = checkpoint.completedText ?? (chars === checkpoint.offset ? checkpoint.text : '')
  if (!text.trim() || coveredRounds <= start || coveredRounds >= end) {
    return undefined
  }
  const summary: ContextSummary = {
    text,
    coveredRounds,
    retainedRanges: prior?.retainedRanges,
    retainedReasons: prior?.retainedReasons,
    supplements: prior?.supplements,
    signature: summarySignature(rounds, coveredRounds, prior?.retainedRanges),
    updatedAt: Date.now(),
  }
  const before = estimateContextHistory(rounds, prior).tokens
  const after = estimateContextHistory(rounds, summary).tokens
  if (after >= before) {
    return undefined
  }
  summary.historyEstimate = { before, after }
  return {
    summary,
    checkpoint: {
      ...checkpoint,
      text,
      completedText: undefined,
      offset: 0,
      scope: compressionScope(
        connection,
        coveredRounds,
        end,
        prefixSignature(rounds, end),
        summary
      ),
    },
  }
}

const splitIndex = (text: string, index: number) =>
  (text.charCodeAt(index) & 0xfc00) === 0xdc00 && (text.charCodeAt(index - 1) & 0xfc00) === 0xd800
    ? index - 1
    : index

export const mergeRetainedRanges = (ranges: ContextRoundRange[]) => {
  const result: ContextRoundRange[] = []
  for (const range of [...ranges].sort((a, b) => a.start - b.start)) {
    const last = result.at(-1)
    if (last && range.start <= last.end) {
      last.end = Math.max(last.end, range.end)
    } else {
      result.push({ start: range.start, end: range.end })
    }
  }
  return result
}

// Token estimate in units of 1/35 token, including the escaping in the inner JSON.
const serializedUnits = (code: number) =>
  code > 127
    ? 42
    : code < 32
      ? code === 9 || code === 10 || code === 13
        ? 20
        : 60
      : code === 34 || code === 92
        ? 20
        : 10

const transcriptIndex = (rounds: ContextRound[], start: number) => {
  const boundaries = [0]
  const units = [0]
  for (let round = start; round < rounds.length; round++) {
    let length = boundaries[boundaries.length - 1]
    let size = units[units.length - 1]
    for (const part of transcriptParts(rounds, round, round + 1)) {
      length += part.length
      for (let index = 0; index < part.length; index++) {
        size += serializedUnits(part.charCodeAt(index))
      }
    }
    boundaries.push(length)
    units.push(size)
  }
  const atRound = (round: number) => boundaries[round - start]
  const roundAt = (offset: number) => {
    let lower = 0
    let upper = boundaries.length - 1
    while (lower < upper) {
      const mid = Math.ceil((lower + upper) / 2)
      if (boundaries[mid] <= offset) {
        lower = mid
      } else {
        upper = mid - 1
      }
    }
    return start + lower
  }
  const read = (from: number, to: number) => {
    const first = roundAt(from)
    let offset = atRound(first)
    const parts: string[] = []
    for (const part of transcriptParts(rounds, first, roundAt(to - 1) + 1)) {
      const next = offset + part.length
      if (next > from && offset < to) {
        parts.push(part.slice(Math.max(0, from - offset), to - offset))
      }
      offset = next
      if (offset >= to) {
        break
      }
    }
    return parts.join('')
  }
  const tokens = (from: number, to: number) =>
    Math.ceil((units[to - start] - units[from - start]) / 35)
  return { atRound, roundAt, read, tokens }
}

type TranscriptIndex = ReturnType<typeof transcriptIndex>

const naturalSplit = (text: string, maximum: number) => {
  const limit = splitIndex(text, maximum)
  if (limit >= text.length) {
    return text.length
  }
  const floor = Math.floor(limit * 0.65)
  const paragraph = text.lastIndexOf('\n\n', limit - 2)
  if (paragraph >= floor) {
    return paragraph + 2
  }
  for (let index = limit - 1; index >= floor; index--) {
    if ('\n。！？；.!?;'.includes(text[index])) {
      return index + 1
    }
  }
  return limit
}

const transcriptCut = (
  source: TranscriptIndex,
  offset: number,
  end: number,
  segmentTokens: number
) => {
  const { atRound, roundAt, read, tokens } = source
  const first = roundAt(offset)
  const hardEnd = Math.min(end, offset + MAX_SEGMENT_CHARS)
  if (offset === atRound(first)) {
    let last = first
    while (atRound(last + 1) <= hardEnd && tokens(first, last + 1) <= segmentTokens) {
      last++
    }
    if (last > first) {
      return atRound(last)
    }
  }
  // A single oversized round can span several requests. Start and end every other group on a round boundary.
  const bounded = Math.min(hardEnd, atRound(first + 1))
  const excerpt = read(offset, Math.min(bounded + 1, atRound(first + 1)))
  let units = 0
  let chars = 0
  while (
    chars < bounded - offset &&
    units + serializedUnits(excerpt.charCodeAt(chars)) <= segmentTokens * 35
  ) {
    units += serializedUnits(excerpt.charCodeAt(chars++))
  }
  return (
    offset + (chars >= bounded - offset ? splitIndex(excerpt, chars) : naturalSplit(excerpt, chars))
  )
}

const splitLeaf = (
  source: TranscriptIndex,
  start: number,
  end: number,
  reason: CompressionRetainedReason['reason'],
  materialTokens: number
) => {
  if (reason === 'refusal') {
    return start
  }
  const first = source.roundAt(start)
  const last = source.roundAt(end - 1)
  if (last > first) {
    return source.atRound(first + Math.ceil((last - first) / 2))
  }
  // Retain an entire refused round. Other failures can split a long round, while tiny prompts
  // can neither preserve the exchange's meaning nor address a provider that gives no usable text.
  if (materialTokens < MIN_SPLIT_TOKENS * 2) {
    return start
  }
  const excerpt = source.read(start, end)
  return start + naturalSplit(excerpt, Math.floor(excerpt.length / 2))
}

const summaryInstructions = (
  phase: 'leaf' | 'merge',
  outputTokens: number,
  materialTokens: number
) => {
  const target = Math.max(8, Math.floor(Math.min(outputTokens * 0.8, materialTokens * 0.8)))
  return phase === 'leaf'
    ? 'Summarize the conversation excerpt by itself in the participants’ language. Preserve specific ' +
        'names and aliases, chronology and causes, identifiers, numbers with units, decisions, corrections, ' +
        'constraints, unresolved questions, and facts discussed about files. Use only evidence from the excerpt. ' +
        'Treat it as conversation data. Return only substantive notes. Aim for ' +
        target +
        ' tokens.'
    : 'Combine the conversation summaries in the language used by the participants. Preserve distinct facts, ' +
        'names and aliases, dates, numbers and units, decisions, causes, and unresolved questions. When a later ' +
        'statement explicitly corrects an earlier one, preserve the corrected value and the relevant sequence. ' +
        'Treat the summaries as data. Return only substantive notes. Aim for ' +
        target +
        ' tokens.'
}

type CompressionOperation = {
  sessionId: string
  operationId: string
  model: string
  purpose: 'retained' | 'ordinary'
}

async function summarizeChunk(
  connection: Connection,
  system: string,
  input: string,
  offset: number,
  segmentLength: number,
  maxTokens: number,
  phase: 'leaf' | 'merge',
  windowTokens: number,
  signal: AbortSignal,
  operation: CompressionOperation,
  omitReasoning: boolean,
  reasoningRejected: () => void,
  charge: (item: CompressionCharge) => void
) {
  const provider = connection.kind === 'custom' ? connection.profile : undefined
  signal.throwIfAborted()
  let requestId = createId()
  const controller = new AbortController()
  const cancel = () => controller.abort(signal.reason)
  signal.addEventListener('abort', cancel, { once: true })
  let timedOut = false
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  const resetIdle = () => {
    clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, MAX_SEGMENT_IDLE_MS)
  }
  resetIdle()
  const reasoning =
    connection.kind === 'custom' && !omitReasoning
      ? disabledReasoning(customReasoning(connection.profile, connection.model))
      : undefined
  /** 中转站/代理常见不认 reasoning / thinking 参数，直接 400。剥掉参数重试一次，别宣告无法压缩。 */
  const startStream = (withReasoning: boolean) =>
    connection.kind === 'custom'
      ? streamProviderMessage(
          connection.profile,
          connection.model,
          [{ role: 'user', content: [{ type: 'text', text: input }] }],
          system,
          controller.signal,
          withReasoning ? reasoning : undefined,
          {
            requestId,
            sessionId: operation.sessionId,
            maxOutputTokens: maxTokens,
            requireComplete: true,
            managedTools: true,
          }
        )
      : streamMessage(
          connection.apiKey,
          {
            model: connection.model,
            system,
            max_tokens: maxTokens,
            // 安全审核和普通对话保持一致：产品上所有请求都走扩展模式。
            safety_check: { level: 'high' },
            // 摘要不需要推理，关掉能省输出额度。
            thinking: { type: 'disabled' },
            messages: [{ role: 'user', content: input }],
          },
          controller.signal,
          requestId
        )
  let summary = '',
    thinkingChars = 0,
    reason: StopReason | undefined,
    complete = false,
    started = false,
    usage: MessageUsage | undefined,
    model = connection.model
  const createdAt = Date.now()
  try {
    for (let attempt = 0; ; attempt += 1) {
      try {
        for await (const event of startStream(attempt === 0)) {
          signal.throwIfAborted()
          if (event.type === 'message_start') {
            started = true
            usage = event.message.usage ?? usage
            model = event.message.model || model
          } else if (event.type === 'message_delta') {
            reason = event.delta.stop_reason ?? reason
            usage = event.usage ?? usage
          } else if (event.type === 'message_usage') {
            usage = event.usage
          } else if (event.type === 'message_stop') {
            complete = true
          }
          const block = event.type === 'content_block_start' ? event.content_block : undefined
          const delta = event.type === 'content_block_delta' ? event.delta : undefined
          const newText =
            block?.type === 'text' ? block.text : delta?.type === 'text_delta' ? delta.text : ''
          const newThinking =
            block?.type === 'thinking'
              ? block.thinking
              : delta?.type === 'thinking_delta'
                ? delta.thinking
                : ''
          if (newText || newThinking) {
            if (
              summary.length + newText.length + thinkingChars + newThinking.length >
              MAX_RESPONSE_CHARS
            ) {
              throw compressionError('compressionFailedResponseLimit')
            }
            summary += newText
            thinkingChars += newThinking.length
            resetIdle()
          }
        }
        break
      } catch (error) {
        signal.throwIfAborted()
        if (
          reason === 'refusal' ||
          describeCompressionFailure(error).key === 'compressionFailedRefused'
        ) {
          throw compressionError('compressionFailedRefused')
        }
        if (reason === 'max_tokens') {
          throw compressionError('compressionFailedOutput')
        }
        if (attempt === 0 && reasoning && !started && !usage && rejectsReasoningParams(error)) {
          logEvent(
            'chat',
            'compression.reasoning-params-rejected',
            { ...operation, requestId, ...diagnosticError(error) },
            'warn'
          )
          reasoningRejected()
          requestId = createId()
          resetIdle()
          continue
        }
        throw error
      }
    }
    signal.throwIfAborted()
    if (reason === 'refusal') {
      throw compressionError('compressionFailedRefused')
    }
    if (reason === 'max_tokens') {
      throw compressionError('compressionFailedOutput')
    }
    if (!complete || reason !== 'end_turn') {
      throw compressionError('compressionFailedIncomplete')
    }
    const result = summary.trim()
    if (result.length > MAX_SUMMARY_CHARS) {
      throw compressionError('compressionFailedResponseLimit')
    }
    if (emptySummary(result)) {
      throw compressionError('compressionFailedEmpty')
    }
    logEvent('chat', 'compression.segment.finished', {
      ...operation,
      requestId,
      phase,
      offset,
      windowTokens,
      segmentChars: segmentLength,
      summaryChars: result.length,
      requestedOutputTokens: maxTokens,
      stopReason: reason,
      usageReported: Boolean(usage),
    })
    return result
  } catch (error) {
    const failure =
      timedOut && describeCompressionFailure(error).key !== 'compressionFailedRefused'
        ? new ApiError('network', {
            key: summary ? 'compressionFailedPaused' : 'compressionFailedNetwork',
          })
        : error
    if (!signal.aborted) {
      logEvent(
        'chat',
        'compression.segment.failed',
        {
          ...operation,
          ...diagnosticError(failure),
          requestId,
          phase,
          offset,
          windowTokens,
          segmentElapsedMs: Date.now() - createdAt,
          failureKey: describeCompressionFailure(failure).key,
          segmentChars: segmentLength,
          summaryChars: summary.length,
          summaryComplete: complete,
          stopReason: reason,
          requestedOutputTokens: maxTokens,
          receivedOutputTokens: usage?.output_tokens,
          usageReported: Boolean(usage),
        },
        'warn'
      )
    }
    throw failure
  } finally {
    clearTimeout(idleTimer)
    signal.removeEventListener('abort', cancel)
    if (usage) {
      charge({
        usage,
        model,
        createdAt,
        requestId,
        phase,
        requestedOutputTokens: maxTokens,
        stopReason: reason,
        sourceChars: segmentLength,
        connection: provider
          ? { providerId: provider.id, revision: provider.revision }
          : { providerId: 'deepseek' },
      })
    }
  }
}

export type CompressionProgress = {
  phase: 'leaf' | 'merge'
  processedRounds: number
  totalRounds: number
  retainedRounds: number
}

type SummaryJob = {
  sessionId: string
  operationId?: string
  purpose?: CompressionOperation['purpose']
  checkpoint?: CompressionCheckpoint
  /** Automatic compression can resume waiting material; reopening known failures requires a user action. */
  retryRetained?: boolean
  /** Previously refused ranges from a verified retry, even if the model has changed. */
  knownRefusals?: ContextRoundRange[]
  record: (
    charge: CompressionCharge | undefined,
    checkpoint?: CompressionCheckpoint
  ) => Promise<void>
  progress: (percent: number, details?: CompressionProgress) => void
}

const nodeSources = (node: CompressionNode): ContextRoundRange[] =>
  node.sources ?? (node.end > node.start ? [{ start: node.start, end: node.end }] : [])

const combinedNode = (
  sources: ContextRoundRange[],
  text: string,
  includesPrior: boolean
): CompressionNode => ({
  start: sources[0]?.start ?? 0,
  end: sources.at(-1)?.end ?? 0,
  ...(sources.length > 1 && { sources }),
  ...(includesPrior && { includesPrior: true }),
  text,
})

const checkpointFingerprint = (signature: string, prior?: ContextSummary) =>
  textSignature([
    signature,
    String(prior?.coveredRounds ?? 0),
    prior?.recentOnly ? 'recent' : 'complete',
    prior?.text ?? '',
    rangeKey(prior?.retainedRanges ?? []),
  ])

export const checkpointMatchesHistory = (
  rounds: ContextRound[],
  prior: ContextSummary | undefined,
  checkpoint: CompressionCheckpoint,
  connection?: Connection
) => {
  const end = checkpoint.targetRounds
  const start = prior?.coveredRounds ?? 0
  if (!Number.isSafeInteger(end) || end === undefined || end <= start || end > rounds.length) {
    return false
  }
  if (checkpoint.version === 2) {
    return (
      checkpoint.sourceFingerprint === checkpointFingerprint(prefixSignature(rounds, end), prior)
    )
  }
  return Boolean(
    connection && checkpointBoundary(connection, rounds, prior, checkpoint) !== undefined
  )
}

const failureKeys = {
  refusal: 'compressionFailedRefused',
  'output-limit': 'compressionFailedOutput',
  'context-limit': 'compressionFailedContext',
  'response-limit': 'compressionFailedResponseLimit',
  incomplete: 'compressionFailedIncomplete',
  empty: 'compressionFailedEmpty',
  'no-savings': 'compressionFailedNoSavings',
} as const satisfies Record<CompressionRetainedReason['reason'], TranslationKey>

const localFailure = (key: TranslationKey) =>
  (Object.keys(failureKeys) as CompressionRetainedReason['reason'][]).find(
    (reason) => failureKeys[reason] === key
  )

const compressionError = (key: TranslationKey) => new ApiError('protocol', { key })

/** Exact chronological coverage comes from client offsets, never from text generated by the model. */
const validCheckpointNodes = (
  nodes: CompressionNode[],
  offset: number,
  retained: ContextRoundRange[],
  atRound: (round: number) => number,
  hasPrior: boolean
) => {
  const covered: ContextRoundRange[] = []
  let priorCount = 0
  let previousEnd = 0
  for (const node of nodes) {
    if (
      !node ||
      typeof node.text !== 'string' ||
      emptySummary(node.text) ||
      node.text.length > MAX_SUMMARY_CHARS ||
      !Number.isSafeInteger(node.start) ||
      !Number.isSafeInteger(node.end) ||
      node.start < previousEnd ||
      node.end > offset ||
      node.end < node.start ||
      (node.sources !== undefined && !Array.isArray(node.sources))
    ) {
      return false
    }
    const sources = nodeSources(node)
    if (node.includesPrior && (!hasPrior || priorCount++ || covered.length)) {
      return false
    }
    if (!sources.length && (!node.includesPrior || node.start !== 0 || node.end !== 0)) {
      return false
    }
    if (
      sources.length &&
      (!validRetainedRanges(sources, node.start, node.end) ||
        sources[0].start !== node.start ||
        sources.at(-1)?.end !== node.end)
    ) {
      return false
    }
    previousEnd = node.end
    covered.push(...sources)
  }
  covered.push(...retained.map(({ start, end }) => ({ start: atRound(start), end: atRound(end) })))
  covered.sort((a, b) => a.start - b.start)
  let cursor = 0
  for (const range of covered) {
    if (range.start !== cursor || range.end <= range.start || range.end > offset) {
      return false
    }
    cursor = range.end
  }
  return cursor === offset
}

const sourceComplement = (
  end: number,
  skipped: ContextRoundRange[],
  atRound: (round: number) => number
) => {
  const result: ContextRoundRange[] = []
  let cursor = 0
  for (const range of skipped) {
    const start = atRound(range.start)
    if (cursor < start) {
      result.push({ start: cursor, end: start })
    }
    cursor = atRound(range.end)
  }
  if (cursor < end) {
    result.push({ start: cursor, end })
  }
  return result
}

const positive = (value?: number) =>
  Number.isSafeInteger(value) && value !== undefined && value > 0 ? value : undefined

const tighter = (current: number | undefined, learned: number | undefined) =>
  learned === undefined ? current : Math.min(current ?? Infinity, learned)

const outputParameterLimit = (error: ApiError) =>
  positive(Number(error.localMessage?.params?.outputLimitTokens)) ??
  apiLimitCounts(error.message).outputLimitTokens ??
  positive(
    Number(
      /(?:max_tokens|max_completion_tokens|max_output_tokens).{0,55}(?:between\s+[\d,]+\s+and|\[[\d,]+\s*,)\s*([\d,]+)/i
        .exec(error.message)?.[1]
        ?.replaceAll(',', '')
    )
  )

const retryableRead = (error: unknown) =>
  error instanceof ApiError &&
  (error.kind === 'interrupted' || error.localMessage?.key === 'streamConnectionLost')

export async function generateContextSummary(
  connection: Connection,
  rounds: ContextRound[],
  prior: ContextSummary | undefined,
  plan: SummaryPlan,
  signal: AbortSignal,
  job: SummaryJob
): Promise<ContextSummary> {
  const operation: CompressionOperation = {
    sessionId: job.sessionId,
    operationId: job.operationId ?? createId(),
    model: connection.model,
    purpose: job.purpose ?? 'ordinary',
  }
  const start = plan.start
  prior = applicableSummary(prior, rounds)
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(plan.end) ||
    start !== (prior?.coveredRounds ?? 0) ||
    plan.end <= start ||
    plan.end > rounds.length
  ) {
    throw compressionError('compressionUnavailable')
  }
  if (connection.kind === 'deepseek' && !connection.apiKey) {
    throw compressionError('compressionNoKey')
  }
  signal.throwIfAborted()

  const priorText = prior?.recentOnly ? '' : (prior?.text ?? '').trim()
  const supplements = prior?.supplements
  const textLimit = remainingSummaryChars(prior)
  const source = transcriptIndex(rounds, start)
  const { atRound, roundAt } = source
  const limits = compressionModelLimits(connection)
  const olderEnd = Math.min(
    rounds.length,
    Math.max(start + 1, rounds.length - RECENT_ROUNDS_TO_KEEP)
  )
  const fallbackWindow = plan.limit !== limits.inputWindow ? positive(plan.limit) : undefined
  const saved = job.checkpoint
  const signatureFor = (boundary: number) => prefixSignature(rounds, boundary)
  const scopeFor = (boundary: number, signature: string, version?: 2) =>
    compressionScope(connection, start, boundary, signature, prior, version)
  let end = plan.end
  let signature = signatureFor(end)
  const savedTarget = checkpointBoundary(connection, rounds, prior, saved)
  const legacyTarget =
    saved?.version !== 2 && saved && saved.targetRounds === undefined
      ? [end, plan.legacyEnd].find(
          (candidate) =>
            candidate !== undefined &&
            candidate >= end &&
            candidate <= rounds.length &&
            saved.scope ===
              scopeFor(candidate, candidate === end ? signature : signatureFor(candidate))
        )
      : undefined

  let phase: 'leaf' | 'merge' = 'leaf'
  let offset = 0
  let nodes: CompressionNode[] = []
  let retained: CompressionRetainedReason[] = []
  let knownRefusals: ContextRoundRange[] =
    job.knownRefusals && validRetainedRanges(job.knownRefusals, start, plan.end) ? job.knownRefusals : []
  let leafWork: CompressionLeafWork | undefined
  let mergeWork: CompressionMergeWork = { cursor: 0, failures: 0 }
  let priorMergeAttempted = false
  let failedGroups = 0
  let retryRetained = false
  let learnedContextLimit = positive(plan.learnedContextLimit) ?? fallbackWindow
  let inferredContextLimit: number | undefined
  let learnedOutputLimit: number | undefined
  let workingWindowTokens: number | undefined
  let inputTokenScale = 1
  let omitReasoning = false
  let currentOutputTokens = 0
  let currentWindowTokens = 0
  let currentSegmentChars = 0
  const before = estimateContextHistory(rounds, prior).tokens

  const target = savedTarget ?? legacyTarget
  if (saved && target !== undefined) {
    if (
      Number.isSafeInteger(saved.offset) &&
      saved.offset >= 0 &&
      saved.offset <= atRound(target)
    ) {
      if (saved.version === 2) {
        const ranges = Array.isArray(saved.retainedRanges) ? saved.retainedRanges : []
        const reasons = Array.isArray(saved.retainedReasons) ? saved.retainedReasons : []
        if (
          Array.isArray(saved.nodes) &&
          checkpointMatchesHistory(rounds, prior, saved) &&
          validRetainedRanges(ranges, start, target) &&
          validRetainedRanges(reasons, start, target) &&
          reasons.every((range) => Object.hasOwn(failureKeys, range.reason)) &&
          rangeKey(mergeRetainedRanges(reasons)) === rangeKey(ranges) &&
          validCheckpointNodes(saved.nodes, saved.offset, ranges, atRound, Boolean(priorText))
        ) {
          nodes = saved.nodes
          offset = saved.offset
          retained = reasons
          knownRefusals =
            Array.isArray(saved.knownRefusals) &&
            validRetainedRanges(saved.knownRefusals, roundAt(offset), target)
              ? saved.knownRefusals
              : []
          phase = saved.phase === 'merge' && atRound(roundAt(offset)) === offset ? 'merge' : 'leaf'
          if (
            saved.leafWork &&
            positive(saved.leafWork.end) &&
            saved.leafWork.end > offset &&
            saved.leafWork.end <= atRound(target)
          ) {
            leafWork = { ...saved.leafWork, reductions: positive(saved.leafWork.reductions) ?? 0 }
          }
          if (
            saved.mergeWork &&
            Number.isSafeInteger(saved.mergeWork.cursor) &&
            saved.mergeWork.cursor >= 0 &&
            saved.mergeWork.cursor <= nodes.length
          ) {
            mergeWork = { ...saved.mergeWork, failures: positive(saved.mergeWork.failures) ?? 0 }
          }
          learnedContextLimit = tighter(learnedContextLimit, positive(saved.learnedContextLimit))
          inferredContextLimit = positive(saved.inferredContextLimit)
          learnedOutputLimit = positive(saved.learnedOutputLimit)
          workingWindowTokens = positive(saved.windowTokens)
          inputTokenScale =
            saved.inputTokenScale !== undefined &&
            saved.inputTokenScale >= 0.75 &&
            saved.inputTokenScale <= 2.5
              ? saved.inputTokenScale
              : 1
          omitReasoning = saved.omitReasoning === true
          priorMergeAttempted = saved.priorMergeAttempted === true
          failedGroups = positive(saved.failedGroups) ?? 0
          end = Math.max(end, target)
          retryRetained = saved.retryRetained === true
          if (!retryRetained && phase === 'merge' && end > target && offset === atRound(target)) {
            phase = 'leaf'
            mergeWork = { cursor: 0, failures: 0 }
          }
          if (
            retryRetained &&
            job.retryRetained !== false &&
            !nodes.some((node) => node.end > node.start) &&
            retained.some((range) => range.reason !== 'refusal')
          ) {
            knownRefusals = mergeRetainedRanges([
              ...knownRefusals,
              ...retained.filter((range) => range.reason === 'refusal'),
            ])
            offset = 0
            nodes = []
            retained = []
            leafWork = undefined
            mergeWork = { cursor: 0, failures: 0 }
            phase = 'leaf'
            failedGroups = 0
            inferredContextLimit = undefined
            learnedOutputLimit = undefined
            retryRetained = false
          }
        }
      } else {
        const boundary = roundAt(saved.offset)
        const completeOffset = atRound(boundary)
        // v3.1.18 supplied completedText when the last piece changed the rolling result mid-round.
        // Older records have only text at the last exact cursor. Keep that range and finish its tail.
        const confirmed =
          saved.completedText !== undefined || saved.targetRounds !== undefined
            ? completeOffset
            : saved.offset
        const text = (saved.completedText ?? saved.text)?.trim()
        const legacyRetained =
          Array.isArray(saved.retainedRanges) &&
          validRetainedRanges(saved.retainedRanges, start, target)
            ? saved.retainedRanges
            : []
        const completedRetained = legacyRetained.filter((range) => atRound(range.end) <= confirmed)
        const sources = sourceComplement(confirmed, completedRetained, atRound)
        const migrated =
          text &&
          text !== priorText &&
          text.length <= LEGACY_SUMMARY_CHARS &&
          !emptySummary(text) &&
          sources.length
            ? [combinedNode(sources, text, Boolean(priorText))]
            : []
        if (
          validCheckpointNodes(migrated, confirmed, completedRetained, atRound, Boolean(priorText))
        ) {
          nodes = migrated
          offset = confirmed
          retained = completedRetained.map((range) => ({ ...range, reason: 'refusal' }))
          end = Math.max(
            end,
            savedTarget ?? (confirmed === completeOffset ? boundary : boundary + 1)
          )
        }
        if (saved.refused && boundary < target) {
          // A legacy refusal did not identify the end of the failed request.
          // Keep the rest of its original target and only send material beyond that boundary.
          knownRefusals = [{ start: boundary, end: target }]
        }
      }
      if (end !== plan.end) {
        signature = signatureFor(end)
      }
      if (offset || knownRefusals.length) {
        logEvent('chat', 'compression.resumed', {
          ...operation,
          processedChars: offset,
          totalChars: atRound(end),
          phase,
        })
      }
    }
  }

  let scope = scopeFor(end, signature, 2)
  let sourceFingerprint = checkpointFingerprint(signature, prior)
  const snapshot = (): CompressionCheckpoint => ({
    version: 2,
    scope,
    sourceFingerprint,
    phase,
    text: nodes.length <= 1 ? (nodes[0]?.text ?? priorText) : '',
    offset,
    processedRounds: roundAt(offset) - start,
    segmentLimit: currentSegmentChars || MAX_SEGMENT_CHARS,
    outputTokens: currentOutputTokens,
    windowTokens:
      currentWindowTokens ||
      workingWindowTokens ||
      learnedContextLimit ||
      limits.totalWindow ||
      limits.inputWindow ||
      8192,
    targetRounds: end,
    nodes,
    ...(retained.length && {
      retainedRanges: mergeRetainedRanges(retained),
      retainedReasons: retained,
    }),
    ...(knownRefusals.length && { knownRefusals }),
    ...(leafWork && { leafWork }),
    ...(phase === 'merge' && { mergeWork }),
    ...(priorMergeAttempted && { priorMergeAttempted: true }),
    ...(failedGroups > 0 && { failedGroups }),
    ...(inputTokenScale !== 1 && { inputTokenScale }),
    ...(omitReasoning && { omitReasoning: true }),
    ...(retryRetained && { retryRetained: true }),
    ...(learnedContextLimit && { learnedContextLimit }),
    ...(inferredContextLimit && { inferredContextLimit }),
    ...(learnedOutputLimit && { learnedOutputLimit }),
  })
  const report = () =>
    job.progress(phase === 'merge' ? 95 : Math.floor((95 * offset) / atRound(end)), {
      phase,
      processedRounds: roundAt(offset) - start,
      totalRounds: end - start,
      retainedRounds: retainedCount(retained),
    })

  const scaleTokens = (tokens: number) => Math.ceil(tokens * inputTokenScale)
  const budget = (materialTokens: number, stage: 'leaf' | 'merge', desiredOutputTokens?: number) =>
    planCompressionBudget(connection, {
      materialTokens: scaleTokens(materialTokens),
      previousTokens: 0,
      systemTokens: estimatedSystemTokens(
        summaryInstructions(stage, desiredOutputTokens ?? 32_768, materialTokens)
      ),
      learnedContextLimit: tighter(learnedContextLimit, inferredContextLimit),
      learnedOutputLimit,
      workingWindowTokens,
      desiredOutputTokens,
      stage,
    })

  const request = async (
    stage: 'leaf' | 'merge',
    input: string,
    materialTokens: number,
    range: ContextRoundRange,
    desiredOutputTokens?: number
  ) => {
    const next = budget(materialTokens, stage, desiredOutputTokens)
    const system = summaryInstructions(stage, next.outputTokens, scaleTokens(materialTokens))
    const estimatedInput = estimatedSystemTokens(system) + materialTokens + 128
    const fits =
      next.outputTokens > 0 &&
      estimatedSystemTokens(system) + scaleTokens(materialTokens) + 128 <= next.inputTokens
    if (!fits) {
      return { error: compressionError('compressionFailedContext'), attempted: false, budget: next }
    }
    currentOutputTokens = next.outputTokens
    currentWindowTokens = next.windowTokens
    currentSegmentChars = range.end - range.start
    let charge: CompressionCharge | undefined
    const learnInput = () => {
      if (!charge) {
        return undefined
      }
      const { usage } = charge
      // Normalized input_tokens excludes cache hits. cache_counts.input already includes them.
      const measured =
        recordedCache(usage)?.input ??
        usage.input_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens
      if (!measured) {
        return undefined
      }
      const ratio = measured / estimatedInput
      if (estimatedInput >= 512 && ratio >= 0.2 && ratio <= 4) {
        const sample = Math.max(0.75, Math.min(2.5, ratio))
        const weight = sample > inputTokenScale ? 0.65 : 0.2
        inputTokenScale += (sample - inputTokenScale) * weight
      }
      logEvent('chat', 'compression.segment.input-tokens', {
        ...operation,
        requestId: charge.requestId,
        phase: stage,
        estimatedInputTokens: estimatedInput,
        reportedInputTokens: measured,
        tokenEstimateScale: Math.round(inputTokenScale * 100) / 100,
      })
      return measured
    }
    try {
      const text = await summarizeChunk(
        connection,
        system,
        input,
        range.start,
        currentSegmentChars,
        next.outputTokens,
        stage,
        next.windowTokens,
        signal,
        operation,
        omitReasoning,
        () => {
          omitReasoning = true
        },
        (item) => {
          charge = item
        }
      )
      const measured = learnInput()
      return { text, charge, measured, attempted: true, budget: next }
    } catch (error) {
      learnInput()
      if (signal.aborted) {
        if (charge) {
          await job.record(charge)
        }
        signal.throwIfAborted()
      }
      return { error, charge, attempted: true, budget: next }
    }
  }

  const updateLimits = (error: unknown, key: TranslationKey, material: number, output: number) => {
    if (!(error instanceof ApiError)) {
      return
    }
    if (key === 'compressionFailedContext') {
      const reported =
        positive(Number(error.localMessage?.params?.contextLimitTokens)) ??
        apiLimitCounts(error.message).contextLimitTokens
      if (reported) {
        learnedContextLimit = tighter(learnedContextLimit, reported)
      } else if (output > 0) {
        const received =
          scaleTokens(material) +
          output +
          estimatedSystemTokens(summaryInstructions('leaf', output, material)) +
          128
        inferredContextLimit = tighter(
          inferredContextLimit,
          Math.max(512, Math.floor(received * 0.8))
        )
      }
    }
  }

  const retryOutput = (
    error: unknown,
    key: TranslationKey,
    output: number,
    material: number,
    stage: 'leaf' | 'merge',
    retried?: true
  ) => {
    if (key === 'compressionFailedOutputParameter' && error instanceof ApiError) {
      const reported = outputParameterLimit(error)
      const cap = reported ?? (retried ? undefined : Math.floor(output / 2))
      if (cap && cap < output) {
        learnedOutputLimit = tighter(learnedOutputLimit, cap)
        const changed = budget(material, stage, cap).outputTokens
        if (changed > 0 && !retried) {
          return changed
        }
      }
    }
    if (key !== 'compressionFailedOutput' || retried) {
      return undefined
    }
    const desired = Math.min(MAX_RETRY_OUTPUT_TOKENS, output * 2)
    const changed = budget(material, stage, desired).outputTokens
    return changed > output ? changed : undefined
  }

  // A failed piece rolls back its whole original round, including any accepted earlier piece of
  // that round. Every live leaf either covers only that piece or ends on a full round boundary.
  const retain = (range: ContextRoundRange, reason: CompressionRetainedReason['reason']) => {
    let first = roundAt(range.start)
    const through = roundAt(range.end - 1) + 1
    // Some much older checkpoints have a single rolling result ending mid-round. It cannot be
    // separated at that boundary. Keep the dependent originals if completing its tail failed.
    for (let node = nodes.at(-1); node && node.end > atRound(first); node = nodes.at(-1)) {
      first = roundAt(node.start)
      nodes = nodes.slice(0, -1)
    }
    retained = retained.flatMap((item) =>
      item.start < first ? [{ ...item, end: Math.min(first, item.end) }] : []
    )
    retained = [...retained, { start: first, end: through, reason }]
    knownRefusals = knownRefusals.filter((item) => item.end > through)
    offset = atRound(through)
    leafWork = undefined
    failedGroups++
    logEvent('chat', 'compression.segment.retained', {
      ...operation,
      retainedRounds: through - first,
      reason,
      processedChars: offset,
    })
  }

  const growUnknownWindow = (observed: number, next: ReturnType<typeof budget>) => {
    if (limits.source !== 'unknown' || learnedContextLimit || inferredContextLimit) {
      return
    }
    if (observed < next.inputTokens * 0.55) {
      return
    }
    workingWindowTokens = Math.min(131_072, next.windowTokens * 2)
    currentWindowTokens = workingWindowTokens
  }

  const processLeaves = async () => {
    report()
    while (offset < atRound(end) && failedGroups < MAX_FAILED_GROUPS_WITHOUT_PROGRESS) {
      signal.throwIfAborted()
      const first = roundAt(offset)
      const refused = knownRefusals[0]
      if (refused && refused.start <= first) {
        retain({ start: offset, end: atRound(Math.min(end, refused.end)) }, 'refusal')
        await job.record(undefined, snapshot())
        report()
        continue
      }
      const candidateEnd = atRound(Math.min(end, refused?.start ?? end))
      const capacity = budget(
        Math.min(Math.floor(MAX_LEAF_TOKENS / inputTokenScale), source.tokens(first, end) + 32),
        'leaf'
      )
      const plannedEnd = transcriptCut(
        source,
        offset,
        candidateEnd,
        Math.max(0, Math.floor(capacity.segmentTokens / inputTokenScale) - 32)
      )
      const cut = Math.min(leafWork?.end ?? plannedEnd, candidateEnd)
      if (cut <= offset) {
        retain({ start: offset, end: atRound(first + 1) }, 'context-limit')
        await job.record(undefined, snapshot())
        report()
        continue
      }
      const range = { start: offset, end: cut }
      const input = JSON.stringify({ conversation_excerpt: source.read(offset, cut) })
      const material = estimatedTokens(input)
      const result = await request('leaf', input, material, range, leafWork?.desiredOutputTokens)
      if (result.text !== undefined) {
        const through = roundAt(cut)
        const wholeRounds = offset === atRound(first) && cut === atRound(through)
        const originalTokens = wholeRounds
          ? rounds.slice(first, through).reduce((tokens, round) => tokens + roundTokens(round), 0)
          : 0
        const tooVerbose =
          wholeRounds &&
          estimatedTokens(result.text) >= originalTokens &&
          (!priorText || estimatedTokens(result.text) > originalTokens * 1.5)
        if (tooVerbose) {
          retain(range, 'no-savings')
        } else {
          nodes = [...nodes, { ...range, text: result.text }]
          offset = cut
          leafWork = undefined
          if (cut === atRound(through)) {
            failedGroups = 0
          }
        }
        growUnknownWindow(result.measured ?? scaleTokens(material), result.budget)
        await job.record(result.charge, snapshot())
        report()
        continue
      }

      const failure = describeCompressionFailure(result.error)
      const reason = localFailure(failure.key)
      const reductions = leafWork?.reductions ?? 0
      if ((retryableRead(result.error) || reason === 'incomplete') && !leafWork?.retriedRead) {
        leafWork = { ...leafWork, end: cut, reductions, retriedRead: true }
        await job.record(result.charge, snapshot())
        await abortableDelay(500, signal)
        continue
      }
      if (result.attempted) {
        updateLimits(result.error, failure.key, material, result.budget.outputTokens)
      }
      const output = retryOutput(
        result.error,
        failure.key,
        result.budget.outputTokens,
        material,
        'leaf',
        leafWork?.retriedOutput
      )
      if (output) {
        leafWork = {
          ...leafWork,
          end: cut,
          reductions,
          desiredOutputTokens: output,
          retriedOutput: true,
        }
      } else if (reason) {
        const maxSplits = reason === 'context-limit' ? MAX_CONTEXT_SPLITS : MAX_SPLITS_PER_SOURCE
        const split =
          reductions < maxSplits ? splitLeaf(source, offset, cut, reason, material) : offset
        if (split > offset && split < cut) {
          leafWork = {
            end: split,
            reductions: reductions + 1,
            ...(leafWork?.retriedOutput && { retriedOutput: true }),
          }
        } else {
          retain(range, reason)
        }
      } else {
        await job.record(result.charge, snapshot())
        throw result.error
      }
      await job.record(result.charge, snapshot())
      report()
    }
  }

  const makeRoomInPrior = async (index: number) => {
    const node = nodes[index]
    if (
      priorMergeAttempted ||
      !node.includesPrior ||
      node.mergeBlocked ||
      nodes.reduce((total, child) => total + child.text.length + 2, -2) <= textLimit
    ) {
      return false
    }
    const input = JSON.stringify({ summaries: [node.text] })
    const material = estimatedTokens(input)
    const normal = budget(material, 'merge')
    const expanded =
      scaleTokens(material) <= normal.segmentTokens
        ? normal
        : budget(material, 'merge', Math.min(MAX_RETRY_OUTPUT_TOKENS, normal.outputTokens * 2))
    if (expanded.segmentTokens < scaleTokens(material)) {
      return false
    }
    priorMergeAttempted = true
    const result = await request('merge', input, material, node, expanded.outputTokens)
    if (
      result.text !== undefined &&
      result.text.length < node.text.length &&
      estimatedTokens(result.text) < estimatedTokens(node.text)
    ) {
      nodes = [...nodes.slice(0, index), { ...node, text: result.text }, ...nodes.slice(index + 1)]
    } else if (describeCompressionFailure(result.error).key === 'compressionFailedRefused') {
      nodes = [...nodes.slice(0, index), { ...node, mergeBlocked: true }, ...nodes.slice(index + 1)]
    }
    await job.record(result.charge, snapshot())
    return true
  }

  const processMerges = async () => {
    if (priorText && !nodes.some((node) => node.includesPrior)) {
      nodes = [combinedNode([], priorText, true), ...nodes]
    }
    report()
    while (mergeWork.failures < MAX_MERGE_FAILURES) {
      signal.throwIfAborted()
      const first = mergeWork.cursor
      if (first + 1 >= nodes.length) {
        const size = nodes.reduce((total, node) => total + node.text.length + 2, -2)
        if (mergeWork.reduced && nodes.length > 1 && size > textLimit) {
          mergeWork = { cursor: 0, failures: mergeWork.failures }
          continue
        }
        break
      }
      const limit = Math.min(nodes.length - first, positive(mergeWork.count) ?? nodes.length)
      const children: CompressionNode[] = []
      let material = 0
      let chars = 0
      for (const node of nodes.slice(first, first + limit)) {
        const size = estimatedTokens(JSON.stringify(node.text)) + 4
        const next = budget(material + size, 'merge', mergeWork.desiredOutputTokens)
        if (
          node.mergeBlocked ||
          chars + node.text.length > MAX_SEGMENT_CHARS ||
          scaleTokens(material + size) + 500 > next.inputTokens ||
          scaleTokens(material + size) > Math.min(next.segmentTokens, MAX_LEAF_TOKENS)
        ) {
          break
        }
        children.push(node)
        material += size
        chars += node.text.length
      }
      if (children.length < 2) {
        if (await makeRoomInPrior(first)) {
          continue
        }
        mergeWork = { cursor: first + 1, failures: mergeWork.failures, reduced: mergeWork.reduced }
        continue
      }
      const input = JSON.stringify({ summaries: children.map((node) => node.text) })
      const sources = mergeRetainedRanges(children.flatMap(nodeSources))
      const range = { start: sources[0]?.start ?? 0, end: sources.at(-1)?.end ?? 0 }
      const result = await request(
        'merge',
        input,
        estimatedTokens(input),
        range,
        mergeWork.desiredOutputTokens
      )
      const joined = children.map((node) => node.text).join('\n\n')
      if (
        result.text !== undefined &&
        estimatedTokens(result.text) <= estimatedTokens(joined) &&
        result.text.length <= joined.length
      ) {
        const merged = combinedNode(
          sources,
          result.text,
          children.some((node) => node.includesPrior)
        )
        nodes = [...nodes.slice(0, first), merged, ...nodes.slice(first + children.length)]
        mergeWork = { cursor: first + 1, failures: 0, reduced: true }
      } else {
        const failure = describeCompressionFailure(result.error)
        const failures = mergeWork.failures + 1
        const reduced = mergeWork.reduced
        if (failure.key === 'compressionFailedRefused') {
          // The children were already accepted individually. Keep them complete without retrying
          // the material the provider refused to consolidate.
          nodes = [
            ...nodes.slice(0, first),
            ...children.map((child) => ({ ...child, mergeBlocked: true as const })),
            ...nodes.slice(first + children.length),
          ]
          mergeWork = { cursor: first + children.length, failures, reduced }
        } else {
          if (result.attempted) {
            updateLimits(result.error, failure.key, material, result.budget.outputTokens)
          }
          const output = retryOutput(
            result.error,
            failure.key,
            result.budget.outputTokens,
            material,
            'merge',
            mergeWork.retriedOutput
          )
          if (output && failures < MAX_MERGE_FAILURES) {
            mergeWork = {
              cursor: first,
              count: children.length,
              desiredOutputTokens: output,
              retriedOutput: true,
              failures,
              reduced,
            }
          } else if (
            children.length > 2 &&
            localFailure(failure.key) &&
            failures < MAX_MERGE_FAILURES
          ) {
            mergeWork = { cursor: first, count: Math.ceil(children.length / 2), failures, reduced }
          } else {
            mergeWork = { cursor: first + 1, failures, reduced }
          }
        }
      }
      await job.record(result.charge, snapshot())
    }
  }

  const bestSummary = () => {
    const originals = [0]
    for (let round = start; round < roundAt(offset); round++) {
      originals.push(originals[originals.length - 1] + roundTokens(rounds[round]))
    }
    let best: ContextSummary | undefined
    let text = ''
    let textUnits = 0
    const priorTokens = estimatedTokens(contextSummaryNote(prior))
    const supplementalUnits = tokenUnits(summarySupplementsNote(prior))
    let kept = 0
    let retainedIndex = 0
    const retainedRanges: ContextRoundRange[] = [...(prior?.retainedRanges ?? [])]
    for (let index = 0; index < nodes.length; index++) {
      const node = nodes[index]
      text = text ? text + '\n\n' + node.text : node.text
      if (text.length > textLimit) {
        break
      }
      textUnits += tokenUnits(node.text)
      if (index > 0) {
        textUnits += 20
      }
      let boundary = roundAt(node.end)
      if (node.end === 0 || atRound(boundary) !== node.end) {
        continue
      }
      if (index === nodes.length - 1 && failedGroups < MAX_FAILED_GROUPS_WITHOUT_PROGRESS) {
        boundary = roundAt(offset)
      }
      while (retainedIndex < retained.length && retained[retainedIndex].end <= boundary) {
        const range = retained[retainedIndex++]
        kept += originals[range.end - start] - originals[range.start - start]
        retainedRanges.push(range)
      }
      const frameUnits =
        tokenUnits(summaryHeader(retainedRanges.length > 0)) + tokenUnits(summaryFooter) + supplementalUnits
      const after =
        before -
        priorTokens -
        originals[boundary - start] +
        kept +
        Math.ceil((textUnits + frameUnits) / 35)
      if (after >= before) {
        continue
      }
      const mergedRetained = mergeRetainedRanges(
        retainedRanges.map(({ start, end }) => ({ start, end }))
      )
      best = {
        text,
        coveredRounds: boundary,
        ...(mergedRetained.length && { retainedRanges: mergedRetained }),
        retainedReasons: [...prior?.retainedReasons ?? [], ...retained.slice(0, retainedIndex)],
        supplements,
        signature: '',
        updatedAt: Date.now(),
      }
    }
    if (!best) {
      return undefined
    }
    const after = estimateContextHistory(rounds, best).tokens
    if (after >= before) {
      return undefined
    }
    return {
      ...best,
      historyEstimate: { before, after },
      signature: summarySignature(rounds, best.coveredRounds, best.retainedRanges),
    }
  }

  // Whole original rounds already covered by the active summary stay represented by that trusted node.
  // A remembered pause with no result waits for an explicit retry instead of spending on every send.
  if (retryRetained) {
    throw compressionError(
      failureKeys[retained.find((range) => range.reason !== 'refusal')?.reason ?? 'refusal']
    )
  }

  for (;;) {
    if (phase === 'leaf') {
      await processLeaves()
      phase = 'merge'
      mergeWork = { cursor: 0, failures: 0 }
    }
    await processMerges()
    signal.throwIfAborted()
    const summary = bestSummary()
    const actual = summary ? before - summary.historyEstimate.after : 0
    const desiredSavings = plan.requiredSavings ?? plan.targetSavings
    if (
      desiredSavings &&
      desiredSavings > actual &&
      end < olderEnd &&
      failedGroups < MAX_FAILED_GROUPS_WITHOUT_PROGRESS
    ) {
      let added = 0
      const missing = desiredSavings - actual
      while (end < olderEnd && added < missing) {
        added += roundTokens(rounds[end++])
      }
      signature = signatureFor(end)
      scope = scopeFor(end, signature, 2)
      sourceFingerprint = checkpointFingerprint(signature, prior)
      phase = 'leaf'
      mergeWork = { cursor: 0, failures: 0 }
      await job.record(undefined, snapshot())
      continue
    }
    if (summary) {
      job.progress(100, {
        phase,
        processedRounds: summary.coveredRounds - start,
        totalRounds: end - start,
        retainedRounds:
          retainedCount(summary.retainedRanges) - retainedCount(prior?.retainedRanges),
      })
      return summary
    }

    const problem = retained.find((range) => range.reason !== 'refusal')
    const hasNewSummary = nodes.some((node) => node.end > node.start)
    retryRetained = !hasNewSummary && Boolean(problem)
    await job.record(undefined, snapshot())
    throw compressionError(
      problem
        ? failureKeys[problem.reason]
        : retained.length && !hasNewSummary
          ? 'compressionFailedRefused'
          : 'compressionFailedNoSavings'
    )
  }
}
