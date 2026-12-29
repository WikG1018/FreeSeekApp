import type { ProviderProfile } from '../providers.js'
import type { MessageStreamEvent } from './types.js'
import type { ProviderToolTurn } from './toolProtocols.js'
import { ApiError } from './errorTypes.js'
import { logEvent } from '../diagnostics/log.js'
import { ToolTextFilter } from './toolMarkup.js'

type Round = AsyncGenerator<MessageStreamEvent, ProviderToolTurn | undefined>

/** Filter before draft checkpoints, read-aloud and rendering. Forward usage and real tool
 * events unchanged. An instruction-only round cannot complete as a successful answer. */
export async function* guardToolText(stream: Round, protocol: ProviderProfile['protocol']): Round {
  const filter = new ToolTextFilter()
  let hasText = false
  let refusal = false
  let exhausted = false
  let heldStop: Extract<MessageStreamEvent, { type: 'content_block_stop' }> | undefined
  let lastIndex = -1
  const clean = (part: string) => {
    const text = filter.push(part)
    hasText ||= /\S/.test(text)
    return text
  }
  const check = () => {
    if (!filter.detected || refusal) {
      return
    }
    logEvent('api', 'reply.tool-text', { protocol, hasAnswer: hasText }, 'warn')
    if (!hasText && !exhausted) {
      throw new ApiError('interrupted', { key: 'providerToolText' })
    }
  }
  let ended = false
  try {
    for (;;) {
      const result = await stream.next()
      const event = result.done ? undefined : result.value
      const start = event?.type === 'content_block_start' && event.content_block.type === 'text'
      if (heldStop && !start) {
        const text = filter.finish()
        if (text) {
          hasText ||= /\S/.test(text)
          yield {
            type: 'content_block_delta',
            index: heldStop.index,
            delta: { type: 'text_delta', text },
          }
        }
        yield heldStop
        heldStop = undefined
      }
      if (result.done) {
        ended = true
        if (!result.value) {
          check()
        }
        return result.value
      }
      if (!event) {
        continue
      }
      if (event.type === 'content_block_start' && event.content_block.type === 'text') {
        if (heldStop) {
          yield heldStop
          heldStop = undefined
        }
        lastIndex = event.index
        const text = clean(event.content_block.text)
        yield text === event.content_block.text
          ? event
          : { ...event, content_block: { ...event.content_block, text } }
      } else if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
        const text = clean(event.delta.text)
        if (text) {
          yield text === event.delta.text ? event : { ...event, delta: { ...event.delta, text } }
        }
      } else if (
        event.type === 'content_block_stop' &&
        event.index === lastIndex &&
        filter.pending
      ) {
        heldStop = event
      } else {
        if (event.type === 'message_delta') {
          refusal = event.delta.stop_reason === 'refusal'
          exhausted = event.delta.stop_reason === 'max_tokens'
        }
        if (event.type === 'message_stop') {
          check()
          yield event
          return undefined
        }
        yield event
      }
    }
  } catch (error) {
    // Some gateways set finish_reason to tool_calls even though they only sent text.
    if (error instanceof ApiError && error.localMessage?.key === 'providerToolUnsupported') {
      check()
    }
    throw error
  } finally {
    if (!ended) {
      await stream.return(undefined)
    }
  }
}
