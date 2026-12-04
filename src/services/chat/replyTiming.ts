import type { MessageStreamEvent } from '../api/types.js'
import type { GenerationTiming, ReplyTiming } from './types.js'

const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0

export const generationTiming = (
  elapsedMs: unknown,
  tokens: unknown
): GenerationTiming | undefined =>
  positive(elapsedMs) && positive(tokens) ? { elapsedMs, tokens } : undefined

export const addGenerationTiming = (
  previous: GenerationTiming | undefined,
  next: GenerationTiming | undefined
): GenerationTiming | undefined =>
  previous && next
    ? { elapsedMs: previous.elapsedMs + next.elapsedMs, tokens: previous.tokens + next.tokens }
    : (next ?? previous)

/** Timing is optional metadata. An invalid sample must not prevent restoring the conversation. */
export const readReplyTiming = (value: unknown): ReplyTiming | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }
  const { elapsedMs, generation } = value as Partial<ReplyTiming>
  if (elapsedMs !== 0 && !positive(elapsedMs)) {
    return undefined
  }
  return { elapsedMs, generation: generationTiming(generation?.elapsedMs, generation?.tokens) }
}

/** Pair scoped provider counts with the observed output intervals of the same requests. */
export const createReplyOutputMeter = () => {
  let first: number | undefined
  let last = 0
  let elapsedMs = 0
  let tokens = 0
  let total: GenerationTiming | undefined

  const endSpan = () => {
    if (first !== undefined) {
      elapsedMs += Math.max(0, last - first)
      first = undefined
    }
  }
  const endRequest = () => {
    endSpan()
    total = addGenerationTiming(total, generationTiming(Math.round(elapsedMs), tokens))
    elapsedMs = tokens = 0
  }
  const output = (now: number) => {
    first ??= now
    last = now
  }

  return {
    observe(event: MessageStreamEvent, now: number) {
      switch (event.type) {
        case 'message_start':
          endRequest()
          tokens = event.message.usage?.output_tokens ?? 0
          break
        case 'message_usage':
        case 'message_delta':
          tokens = event.usage?.output_tokens ?? tokens
          if (event.type === 'message_delta' && event.delta.stop_reason === 'tool_use') {
            endRequest()
          }
          break
        case 'message_stop':
          endRequest()
          break
        case 'content_block_start': {
          const block = event.content_block
          if (
            (block.type === 'text' && block.text) ||
            (block.type === 'thinking' && block.thinking)
          ) {
            output(now)
          } else if (
            block.type === 'server_tool_use' ||
            block.type === 'web_search_tool_result' ||
            block.type === 'web_fetch_tool_result'
          ) {
            // A service-side tool may run within the same stream.
            endSpan()
          }
          break
        }
        case 'content_block_delta': {
          const { delta } = event
          if (
            (delta.type === 'text_delta' && delta.text) ||
            (delta.type === 'thinking_delta' && delta.thinking) ||
            (delta.type === 'input_json_delta' && delta.partial_json)
          ) {
            output(now)
          }
          break
        }
      }
    },
    finish() {
      endRequest()
      return total
    },
  }
}
