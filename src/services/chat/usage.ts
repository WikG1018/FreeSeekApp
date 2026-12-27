import type { MessageUsage } from '../api/types.js'
import type { AssistantMessage, ReplyUsageEntry, Session } from './types.js'
import { addCacheCounts, recordedCache } from '../api/providerUsage.js'

export const usageEntries = (message: AssistantMessage): ReplyUsageEntry[] => {
  const entries: ReplyUsageEntry[] = message.usageHistory?.length
    ? message.usageHistory
    : message.usage ? [{ createdAt: message.createdAt, usage: message.usage }] : []
  return entries.map((entry) => ({
    ...entry,
    model: entry.model ?? message.responseModel ?? message.model ?? undefined,
    providerId: entry.providerId === undefined ? message.connection?.providerId : entry.providerId,
    requestedModel: entry.requestedModel ?? (entry.providerId === undefined ||
      entry.providerId === message.connection?.providerId ? message.model ?? undefined : undefined),
  }))
}

export type UsageEntry = ReplyUsageEntry & { source?: 'memory'; usageId?: string }

const billingInputs = (usage: MessageUsage): MessageUsage => {
  const { cache_counts, server_tool_use } = usage
  return {
    input_tokens: usage.input_tokens,
    output_tokens: usage.output_tokens,
    cache_creation_input_tokens: usage.cache_creation_input_tokens,
    cache_read_input_tokens: usage.cache_read_input_tokens,
    cache_counts: cache_counts && { hit: cache_counts.hit, input: cache_counts.input },
    standalone_search_requests: usage.standalone_search_requests,
    standalone_image_requests: usage.standalone_image_requests,
    server_tool_use: server_tool_use && {
      web_search_requests: server_tool_use.web_search_requests,
      tool_search: server_tool_use.tool_search,
      tool_fetch: server_tool_use.tool_fetch,
      tool_image_search: server_tool_use.tool_image_search,
    },
  }
}

// Keep only the inputs needed to reprice a request. Never retain blocks, the
// prompt, tool results, connection credentials or inherited branch snapshots.
export const sessionUsageEntries = (session: Session): UsageEntry[] => {
  const entries: UsageEntry[] = []
  for (const message of session.messages) {
    if (message.role !== 'assistant') {
      continue
    }
    for (const [index, entry] of usageEntries(message).entries()) {
      const { createdAt, usage, model, requestedModel, providerId, requestId } = entry
      // Older archives lack request IDs. Only match within a known conflict
      // family, using the original reply, round position and billing inputs.
      const inputs = billingInputs(usage)
      const usageId = JSON.stringify(requestId ? ['reply', requestId] :
        ['legacy', message.id, message.createdAt, index, createdAt, model, providerId, inputs])
      entries.push({ usageId, createdAt, usage: inputs, model, requestedModel, providerId })
    }
  }
  for (const [index, charge] of (session.compressionUsage ?? []).entries()) {
    const inputs = billingInputs(charge.usage)
    const usageId = JSON.stringify(charge.requestId ? ['charge', charge.requestId] :
      ['legacy-charge', index, charge.createdAt, charge.model, charge.connection?.providerId, charge.source, inputs])
    entries.push({
      usageId, createdAt: charge.createdAt,
      usage: inputs,
      model: charge.model,
      providerId: charge.connection?.providerId,
      source: charge.source,
    })
  }
  return entries
}

export const sumMessageUsage = (
  base: MessageUsage | undefined,
  current: MessageUsage
): MessageUsage => ({
  input_tokens: (base?.input_tokens ?? 0) + current.input_tokens,
  cache_creation_input_tokens:
    (base?.cache_creation_input_tokens ?? 0) + current.cache_creation_input_tokens,
  cache_read_input_tokens: (base?.cache_read_input_tokens ?? 0) + current.cache_read_input_tokens,
  output_tokens: (base?.output_tokens ?? 0) + current.output_tokens,
  ...(base?.cache_counts !== undefined || current.cache_counts !== undefined
    ? { cache_counts: addCacheCounts(base ? recordedCache(base) : null, recordedCache(current)) }
    : {}),
  ...((base?.standalone_image_requests || current.standalone_image_requests) && {
    standalone_image_requests:
      (base?.standalone_image_requests ?? 0) + (current.standalone_image_requests ?? 0),
  }),
  ...(base?.standalone_search_requests || current.standalone_search_requests
    ? {
        standalone_search_requests:
          (base?.standalone_search_requests ?? 0) + (current.standalone_search_requests ?? 0),
      }
    : {}),
  ...(base?.server_tool_use || current.server_tool_use
    ? {
        server_tool_use: {
          web_search_requests:
            (base?.server_tool_use?.web_search_requests ?? 0) +
            (current.server_tool_use?.web_search_requests ?? 0),
          ...(['tool_search', 'tool_fetch', 'tool_image_search'] as const).reduce((result, key) => {
            const left =
              base?.server_tool_use?.[key] ??
              (key === 'tool_search' ? base?.server_tool_use?.web_search_requests : undefined)
            const right =
              current.server_tool_use?.[key] ??
              (key === 'tool_search' ? current.server_tool_use?.web_search_requests : undefined)
            return left !== undefined || right !== undefined
              ? { ...result, [key]: (left ?? 0) + (right ?? 0) }
              : result
          }, {}),
        },
      }
    : {}),
})
