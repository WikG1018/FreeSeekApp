import { create } from 'zustand'
import { isPeakBeijing, scheduleError, type PeakSchedule } from './peakSchedule.js'
import { localDayKey as dayKey } from '../utils/localDate.js'
import type { CacheCounts, MessageUsage } from './api/types.js'
import { addCacheCounts, recordedCache } from './api/providerUsage.js'
import { getUsageDataVersion, getUsageResetVersion, readUsageRows } from './chat/db.js'
import type { AssistantMessage, Session } from './chat/types.js'
import { usageEntries, type UsageEntry } from './chat/usage.js'
import { THIRD_PARTY_SEARCH_RATE } from './api/search.js'

// DeepSeek billed model-triggered tools from Nov 1 until Nov 18 at 12:00 Beijing time.
const TOOL_BILLING_START = Date.UTC(2026, 9, 31, 16)
const TOOL_BILLING_END = Date.UTC(2026, 10, 18, 4)

/** 服务端返回成功次数；旧归档缺少该字段时沿用历史计数。 */
const toolCalls = (usage: MessageUsage) => {
  const tools = usage.server_tool_use
  return (
    (tools?.tool_search ?? tools?.web_search_requests ?? 0) +
    (tools?.tool_fetch ?? 0) +
    (tools?.tool_image_search ?? 0)
  )
}

/**
 * 本地用量与费用统计：遍历会话中每条回复记录的 usage，按天聚合，
 * 并按官方刊例价（区分高峰/空闲时段）估算费用。实际账单以平台为准。
 */

/** deepseek-flash 官方刊例价（元 / 百万 tokens），高峰时段为空闲的两倍 */
export type FlashPricing = {
  /** 空闲时段：缓存命中输入 */
  offPeakHit: number
  /** 空闲时段：缓存未命中输入 */
  offPeakMiss: number
  /** 空闲时段：输出 */
  offPeakOut: number
  peakHit: number
  peakMiss: number
  peakOut: number
  /** 历史对话联网工具单价（元 / 千次）。 */
  searchPer1k: number
}

export type ModelPricing = FlashPricing & { peakSchedule?: PeakSchedule }

export const DEFAULT_PRICING: FlashPricing = {
  offPeakHit: 0.02,
  offPeakMiss: 1,
  offPeakOut: 4,
  peakHit: 0.04,
  peakMiss: 2,
  peakOut: 8,
  searchPer1k: 5,
}

/** https://api-docs.deepseek.com/zh-cn/quick_start/pricing/，2026-11-26 核对。 */
export const PRO_PRICING: FlashPricing = {
  offPeakHit: 0.15,
  offPeakMiss: 4.5,
  offPeakOut: 13.5,
  peakHit: 0.3,
  peakMiss: 9,
  peakOut: 27,
  searchPer1k: 5,
}
const UNPRICED: FlashPricing = {
  offPeakHit: 0,
  offPeakMiss: 0,
  offPeakOut: 0,
  peakHit: 0,
  peakMiss: 0,
  peakOut: 0,
  searchPer1k: 0,
}
type PricedModel = Pick<AssistantMessage, 'model' | 'responseModel' | 'connection'>
const flashAliases = ['deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp']
const pricedModels = [...flashAliases, 'deepseek-v4-pro']
export const modelPriceKey = (providerId: string, model: string) =>
  JSON.stringify([providerId, model])
export const proPriceKey = modelPriceKey('deepseek', 'deepseek-v4-pro')

const messagePricing = (
  message: PricedModel,
  state: PricingState,
  model = message.responseModel ?? message.model
): ModelPricing | undefined => {
  const providerId = message.connection?.providerId
  if (providerId && providerId !== 'deepseek') {
    return (
      (model ? state.modelPrices[modelPriceKey(providerId, model)] : undefined) ??
      (message.model ? state.modelPrices[modelPriceKey(providerId, message.model)] : undefined)
    )
  }
  if (model === 'deepseek-v4-pro') {
    return state.modelPrices[proPriceKey] ?? PRO_PRICING
  }
  return model && flashAliases.includes(model) ? state.pricing : undefined
}

export const hasKnownPricing = (message: PricedModel, model?: string) =>
  Boolean(messagePricing(message, usePricing.getState(), model))

const PRICING_KEY = 'freeseek:pricing'
const MODEL_PRICING_KEY = 'freeseek:model-prices'

const isPricing = (value: unknown): value is FlashPricing => {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const pricing = value as Record<string, unknown>
  return (Object.keys(DEFAULT_PRICING) as (keyof FlashPricing)[]).every(
    (key) => typeof pricing[key] === 'number' && Number.isFinite(pricing[key]) && pricing[key] >= 0
  )
}

const loadPricing = (): FlashPricing => {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(PRICING_KEY) ?? 'null')
    if (!isPricing(parsed)) {
      return DEFAULT_PRICING
    }
    // The built-in models always use the built-in calendar.
    delete (parsed as ModelPricing).peakSchedule
    return parsed
  } catch {
    return DEFAULT_PRICING
  }
}

export type ModelPrices = Record<string, ModelPricing>
type PricingState = { pricing: FlashPricing; modelPrices: ModelPrices }
export const readModelPrices = (value: unknown): ModelPrices => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {}
  }
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, price]) => {
      if (!key.startsWith('["') || key.length > 1024 || !isPricing(price)) {
        return []
      }
      const { peakSchedule, ...rates } = price as ModelPricing
      if (key === proPriceKey || peakSchedule === undefined) {
        return [[key, rates]]
      }
      return scheduleError(peakSchedule) ? [] : [[key, price]]
    })
  )
}
const loadModelPrices = () => {
  try {
    return readModelPrices(JSON.parse(localStorage.getItem(MODEL_PRICING_KEY) ?? '{}'))
  } catch {
    return {}
  }
}
export const usePricing = create<PricingState>(() => ({
  pricing: loadPricing(),
  modelPrices: loadModelPrices(),
}))

export const saveModelPrices = (modelPrices: ModelPrices) => {
  try {
    localStorage.setItem(MODEL_PRICING_KEY, JSON.stringify(modelPrices))
    usePricing.setState({ modelPrices })
    return true
  } catch {
    return false
  }
}

export const savePrice = (key: string, pricing?: ModelPricing): boolean => {
  if (
    pricing &&
    (!isPricing(pricing) ||
      (pricing.peakSchedule !== undefined &&
        (key === 'flash' || key === proPriceKey || scheduleError(pricing.peakSchedule))))
  ) {
    return false
  }
  if (key === 'flash' && pricing) {
    try {
      localStorage.setItem(PRICING_KEY, JSON.stringify(pricing))
      usePricing.setState({ pricing })
      return true
    } catch {
      return false
    }
  }
  const modelPrices = usePricing.getState().modelPrices
  return saveModelPrices(
    pricing
      ? { ...modelPrices, [key]: pricing }
      : Object.fromEntries(Object.entries(modelPrices).filter(([id]) => id !== key))
  )
}

export const setPricing = (pricing: FlashPricing): void => {
  try {
    localStorage.setItem(PRICING_KEY, JSON.stringify(pricing))
  } catch {
    // 存储不可用时只在内存中生效
  }
  usePricing.setState({ pricing })
}

export type UsageTotals = {
  unpricedRequests: number
  requests: number
  memoryRequests: number
  /** 缓存命中输入 tokens */
  cacheReadTokens: number
  /** 缓存未命中输入 tokens（含缓存写入） */
  cacheMissTokens: number
  measuredCacheHits: number
  measuredCacheInput: number
  outputTokens: number
  webSearches: number
  imageSearches: number
  /** 按当前价格估算的费用（元） */
  costCny: number
}

export type DayUsage = UsageTotals & { date: string }

const emptyTotals = (): UsageTotals => ({
  unpricedRequests: 0,
  requests: 0,
  memoryRequests: 0,
  cacheReadTokens: 0,
  cacheMissTokens: 0,
  measuredCacheHits: 0,
  measuredCacheInput: 0,
  outputTokens: 0,
  webSearches: 0,
  imageSearches: 0,
  costCny: 0,
})

const addUsage = (
  totals: UsageTotals,
  detail: MessageUsageDetail,
  priced: boolean,
  cache: CacheCounts | null,
  memory: boolean
) => {
  totals.requests += 1
  totals.memoryRequests += Number(memory)
  if (!priced) {
    totals.unpricedRequests += 1
  }
  totals.cacheReadTokens += detail.cacheRead
  totals.cacheMissTokens += detail.input + detail.cacheWrite
  totals.measuredCacheHits += cache?.hit ?? 0
  totals.measuredCacheInput += cache?.input ?? 0
  totals.outputTokens += detail.output
  totals.webSearches += detail.searches
  totals.imageSearches += detail.imageSearches
  totals.costCny += detail.costCny
}

export type SessionUsage = UsageTotals & { id: string; title: string }

export type UsageStats = {
  days: DayUsage[]
  total: UsageTotals
  /** 按会话聚合，按 token 总量降序 */
  sessions: SessionUsage[]
}

export const hasUsageEstimate = (
  usage: Pick<UsageTotals, 'requests' | 'unpricedRequests' | 'costCny'>
) => usage.requests > usage.unpricedRequests || usage.costCny > 0

/** 单条回复的用量明细（输入拆分缓存命中/未命中） */
export type MessageUsageDetail = {
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
  searches: number
  imageSearches: number
  tokens: number
  costCny: number
}

/** 按消息时间所处时段计价，计算单条回复的费用 */
export const computeMessageUsage = (
  usage: MessageUsage,
  createdAt: number,
  pricing: ModelPricing = usePricing.getState().pricing
): MessageUsageDetail => {
  const input = usage.input_tokens ?? 0
  const cacheRead = usage.cache_read_input_tokens ?? 0
  const cacheWrite = usage.cache_creation_input_tokens ?? 0
  const output = usage.output_tokens ?? 0
  const modelSearches = toolCalls(usage)
  const standaloneSearches = usage.standalone_search_requests ?? 0
  const toolCost =
    createdAt >= TOOL_BILLING_START && createdAt < TOOL_BILLING_END
      ? (modelSearches * pricing.searchPer1k) / 1000
      : 0
  const peak =
    (pricing.peakHit !== pricing.offPeakHit ||
      pricing.peakMiss !== pricing.offPeakMiss ||
      pricing.peakOut !== pricing.offPeakOut) &&
    isPeakBeijing(createdAt, pricing.peakSchedule)
  const rate = peak
    ? { hit: pricing.peakHit, miss: pricing.peakMiss, out: pricing.peakOut }
    : { hit: pricing.offPeakHit, miss: pricing.offPeakMiss, out: pricing.offPeakOut }
  return {
    input,
    cacheRead,
    cacheWrite,
    output,
    searches: modelSearches + standaloneSearches,
    imageSearches:
      (usage.server_tool_use?.tool_image_search ?? 0) + (usage.standalone_image_requests ?? 0),
    tokens: input + cacheRead + cacheWrite + output,
    costCny:
      (cacheRead * rate.hit + (input + cacheWrite) * rate.miss + output * rate.out) / 1_000_000 +
      toolCost +
      standaloneSearches * THIRD_PARTY_SEARCH_RATE,
  }
}

const estimateEntry = (message: PricedModel, entry: UsageEntry, pricing: PricingState) => {
  const request = entry.providerId !== undefined || entry.requestedModel !== undefined ? {
    connection: entry.providerId === undefined
      ? message.connection : entry.providerId ? { providerId: entry.providerId } : undefined,
    model: entry.requestedModel ?? entry.model ?? null,
    responseModel: entry.model,
  } : message
  const rate = messagePricing(request, pricing, entry.model)
  const detail = computeMessageUsage(entry.usage, entry.createdAt, rate ?? UNPRICED)
  // An older record can include both billable searches and model usage with no token price.
  const priced = Boolean(rate || (detail.tokens === 0 && entry.usage.standalone_search_requests))
  return { detail, priced }
}

const entryCache = (message: PricedModel, { usage, model, providerId }: UsageEntry) => {
  const connection = providerId === undefined ? message.connection?.providerId : providerId
  return recordedCache(usage, connection ? connection === 'deepseek' : model !== undefined && pricedModels.includes(model))
}

export const replyCacheCounts = (message: AssistantMessage) =>
  usageEntries(message).reduce<CacheCounts | null>(
    (total, entry) => addCacheCounts(total, entryCache(message, entry)),
    null
  )

export const totalCacheCounts = (value: UsageTotals): CacheCounts => ({
  hit: value.measuredCacheHits,
  input: value.measuredCacheInput,
})

const percentFormatters = new Map<string, Intl.NumberFormat>()
const getPercentFormatter = (locale: string) => {
  let formatter = percentFormatters.get(locale)
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 })
    percentFormatters.set(locale, formatter)
  }
  return formatter
}

export const formatCacheHitRate = (counts: CacheCounts | null, locale: string) =>
  counts && counts.input > 0
    ? getPercentFormatter(locale).format(Math.max(0, Math.min(1, counts.hit / counts.input)))
    : '—'

const visitUsageEntries = (
  session: Session,
  visit: (message: PricedModel, entry: UsageEntry) => void
) => {
  // Inherited messages are snapshots. Their original requests belong to the source chat.
  for (const message of session.messages) {
    if (message.role === 'assistant') {
      for (const entry of usageEntries(message)) {
        visit(message, entry)
      }
    }
  }
  for (const charge of session.compressionUsage ?? []) {
    visit(charge, charge)
  }
}

/** Estimate all recorded requests from this chat, including other branches and compression. */
export const summarizeSessionUsage = (session: Session, pricing = usePricing.getState()) => {
  const total = emptyTotals()
  visitUsageEntries(session, (message, entry) => {
    const { detail, priced } = estimateEntry(message, entry, pricing)
    addUsage(total, detail, priced, entryCache(message, entry), entry.source === 'memory')
  })
  return total
}

export type ModelUsage = {
  key: string
  providerId: string | null
  model: string | null
  days: DayUsage[]
}

type Groups = Map<string, UsageTotals>
const sortedDays = (days: Groups): DayUsage[] =>
  [...days].sort(([a], [b]) => a.localeCompare(b)).map(([date, totals]) => ({ date, ...totals }))

type UsageLedger = { stats: UsageStats; models: ModelUsage[] }
type LedgerStamp = {
  dataVersion: number
  pricing: PricingState
  day: string
  tzOffset: number
}
type CachedLedger = LedgerStamp & { ledger: UsageLedger }
type InflightLedger = LedgerStamp & {
  promise: Promise<UsageLedger>
  controller: AbortController
  waiters: number
}

let cachedLedger: CachedLedger | null = null
let inflightLedger: InflightLedger | null = null

const currentLedgerStamp = (): LedgerStamp => {
  const now = new Date()
  return {
    dataVersion: getUsageDataVersion(),
    pricing: usePricing.getState(),
    day: dayKey(now.getTime()),
    tzOffset: now.getTimezoneOffset(),
  }
}

const sameLedgerStamp = (a: LedgerStamp, b: LedgerStamp) =>
  a.dataVersion === b.dataVersion &&
  a.pricing === b.pricing &&
  a.day === b.day &&
  a.tzOffset === b.tzOffset

const computeUsageLedger = async (pricing: PricingState, signal?: AbortSignal): Promise<UsageLedger> => {
  const days: Groups = new Map()
  const total = emptyTotals()
  const sessions: SessionUsage[] = []
  const groupsByProvider = new Map<
    string | null,
    Map<string | null, Omit<ModelUsage, 'days'> & { days: Groups }>
  >()
  const rows = await readUsageRows(signal)
  const prior = rows.some((row) => !row.usageOriginId && /^[0-9a-f]{32}$/.test(row.id))
    ? await import('./sync/catalogue.js')
        .then((sync) => sync.priorUsageOrigins(rows, signal))
        .catch(() => undefined)
    : undefined
  const counted = new Map<string, Set<string>>()
  let processed = 0
  for (const session of rows) {
    signal?.throwIfAborted()
    if (!session.entries.length) {
      continue
    }
    const sessionTotals = emptyTotals()
    const origin = session.usageOriginId ?? prior?.get(session.id) ?? session.id
    let requests = counted.get(origin)
    if (!requests) {
      requests = new Set<string>()
      counted.set(origin, requests)
    }
    for (const entry of session.entries) {
      const request = { model: entry.requestedModel ?? entry.model ?? null }
      const { detail, priced } = estimateEntry(request, entry, pricing)
      const cache = entryCache(request, entry)
      const memory = entry.source === 'memory'
      // Every chat keeps its full history. Only the cross-chat views deduplicate.
      addUsage(sessionTotals, detail, priced, cache, memory)
      if (entry.usageId) {
        if (requests.has(entry.usageId)) {
          continue
        }
        requests.add(entry.usageId)
      }
      const date = dayKey(entry.createdAt)
      let day = days.get(date)
      if (!day) {
        day = emptyTotals()
        days.set(date, day)
      }
      addUsage(day, detail, priced, cache, memory)
      addUsage(total, detail, priced, cache, memory)

      const recorded = entry.model ?? null
      const providerId =
        entry.providerId ?? (recorded && pricedModels.includes(recorded) ? 'deepseek' : null)
      const model =
        providerId === 'deepseek' && recorded && flashAliases.includes(recorded)
          ? 'deepseek-flash'
          : recorded
      let providerGroups = groupsByProvider.get(providerId)
      if (!providerGroups) {
        providerGroups = new Map()
        groupsByProvider.set(providerId, providerGroups)
      }
      let group = providerGroups.get(model)
      if (!group) {
        group = { key: JSON.stringify([providerId, model]), providerId, model, days: new Map() }
        providerGroups.set(model, group)
      }
      let modelDay = group.days.get(date)
      if (!modelDay) {
        modelDay = emptyTotals()
        group.days.set(date, modelDay)
      }
      addUsage(modelDay, detail, priced, cache, memory)
      processed += 1
      if (processed % 2500 === 0) {
        await new Promise((resolve) => setTimeout(resolve, 0))
        signal?.throwIfAborted()
      }
    }
    sessions.push({ ...sessionTotals, id: session.id, title: session.title || '' })
  }
  const models: ModelUsage[] = []
  for (const providerGroups of groupsByProvider.values()) {
    for (const group of providerGroups.values()) {
      models.push({ ...group, days: sortedDays(group.days) })
    }
  }
  return {
    stats: {
      days: sortedDays(days),
      total,
      sessions: sessions.sort((a, b) => usageTokenCount(b) - usageTokenCount(a)),
    },
    models,
  }
}

// Both views share one versioned, single-flight ledger snapshot. Any history
// write, price edit, day rollover or timezone change invalidates immediately.
const usageLedger = async (signal?: AbortSignal): Promise<UsageLedger> => {
  signal?.throwIfAborted()
  const stamp = currentLedgerStamp()
  if (cachedLedger && sameLedgerStamp(cachedLedger, stamp)) {
    return cachedLedger.ledger
  }
  let shared = inflightLedger && !inflightLedger.controller.signal.aborted && sameLedgerStamp(inflightLedger, stamp)
    ? inflightLedger
    : null
  if (!shared) {
    const controller = new AbortController()
    const created: InflightLedger = {
      ...stamp,
      controller,
      waiters: 0,
      promise: computeUsageLedger(stamp.pricing, controller.signal)
        .then((ledger) => {
          const latest = currentLedgerStamp()
          if (sameLedgerStamp(latest, stamp)) {
            cachedLedger = { ...stamp, ledger }
          }
          return ledger
        })
        .finally(() => {
          if (inflightLedger === created) {
            inflightLedger = null
          }
        }),
    }
    inflightLedger = created
    shared = created
  }
  shared.waiters += 1
  if (!signal) {
    try {
      return await shared.promise
    } finally {
      shared.waiters = Math.max(0, shared.waiters - 1)
    }
  }
  return new Promise<UsageLedger>((resolve, reject) => {
    let settled = false
    const onAbort = () => {
      if (settled) {
        return
      }
      settled = true
      shared.waiters = Math.max(0, shared.waiters - 1)
      if (shared.waiters === 0) {
        shared.controller.abort()
      }
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
    }
    if (signal.aborted) {
      onAbort()
      return
    }
    signal.addEventListener('abort', onAbort, { once: true })
    void shared.promise.then(
      (ledger) => {
        if (settled) {
          return
        }
        settled = true
        signal.removeEventListener('abort', onAbort)
        shared.waiters = Math.max(0, shared.waiters - 1)
        resolve(ledger)
      },
      (error: unknown) => {
        if (settled) {
          return
        }
        settled = true
        signal.removeEventListener('abort', onAbort)
        shared.waiters = Math.max(0, shared.waiters - 1)
        reject(error)
      }
    )
  })
}

export const peekUsageStats = (): { stats: UsageStats; fresh: boolean } | null => {
  if (!cachedLedger || cachedLedger.dataVersion < getUsageResetVersion()) {
    return null
  }
  return {
    stats: cachedLedger.ledger.stats,
    fresh: sameLedgerStamp(cachedLedger, currentLedgerStamp()),
  }
}

export const peekModelUsage = (): { models: ModelUsage[]; fresh: boolean } | null => {
  if (!cachedLedger || cachedLedger.dataVersion < getUsageResetVersion()) {
    return null
  }
  return {
    models: cachedLedger.ledger.models,
    fresh: sameLedgerStamp(cachedLedger, currentLedgerStamp()),
  }
}

/** 提前计算用量账本，供悬浮/聚焦或进入设置时静默预热。 */
export const prewarmUsageLedger = () => {
  const stamp = currentLedgerStamp()
  if (
    (cachedLedger && sameLedgerStamp(cachedLedger, stamp)) ||
    (inflightLedger && sameLedgerStamp(inflightLedger, stamp))
  ) {
    return
  }
  void usageLedger().catch(() => {})
}

export const collectUsage = async (signal?: AbortSignal): Promise<UsageStats> =>
  (await usageLedger(signal)).stats

export const collectModelUsage = async (signal?: AbortSignal): Promise<ModelUsage[]> =>
  (await usageLedger(signal)).models

export const usageTokenCount = (value: UsageTotals) =>
  value.cacheReadTokens + value.cacheMissTokens + value.outputTokens

export const sumUsage = (items: UsageTotals[]) => {
  const total = emptyTotals()
  const fields = Object.keys(total) as (keyof UsageTotals)[]
  for (const item of items) {
    for (const field of fields) {
      total[field] += item[field] ?? 0
    }
  }
  return total
}

/** 近 N 天（含今天）的日序列，缺失补零；用于图表 */
export const recentDays = (stats: UsageStats, count: number): DayUsage[] => {
  const byDate = new Map(stats.days.map((day) => [day.date, day]))
  const result: DayUsage[] = []
  const now = new Date()
  for (let offset = count - 1; offset >= 0; offset -= 1) {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset)
    const key = dayKey(date.getTime())
    result.push(byDate.get(key) ?? { date: key, ...emptyTotals() })
  }
  return result
}

export const todayKey = (): string => dayKey(Date.now())

type ReplyUsage = MessageUsageDetail & Pick<UsageTotals, 'requests' | 'unpricedRequests'>

/** 单条回复汇总历次续写，分别按各次请求的时段计费。 */
export const computeReplyUsage = (
  message: AssistantMessage,
  pricing: FlashPricing = usePricing.getState().pricing
): ReplyUsage => {
  const total: MessageUsageDetail = {
    input: 0,
    cacheRead: 0,
    cacheWrite: 0,
    output: 0,
    searches: 0,
    imageSearches: 0,
    tokens: 0,
    costCny: 0,
  }
  const state = { ...usePricing.getState(), pricing }
  const entries = usageEntries(message)
  let unpricedRequests = 0
  for (const entry of entries) {
    const { detail, priced } = estimateEntry(message, entry, state)
    if (!priced) {
      unpricedRequests += 1
    }
    for (const key of Object.keys(total) as (keyof MessageUsageDetail)[]) {
      total[key] += detail[key]
    }
  }
  return { ...total, requests: entries.length, unpricedRequests }
}
