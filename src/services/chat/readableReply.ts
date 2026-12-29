import { ToolTextFilter } from '../api/toolMarkup.js'
import type { AssistantMessage, ReplyBlock } from './types.js'

// Old versions could persist raw search calls as a successful reply. Keep the stored
// version (including its id, source list and charges) intact. Only the selected
// conversation and its context see the corrected view.
const readable = new WeakMap<AssistantMessage, AssistantMessage>()

export const readableReply = (reply: AssistantMessage): AssistantMessage => {
  if (
    reply.task ||
    !reply.blocks?.length ||
    reply.status === 'streaming' ||
    reply.status === 'pending' ||
    reply.stopReason === 'refusal'
  ) {
    return reply
  }
  const previous = readable.get(reply)
  if (previous) {
    return previous
  }
  let result = reply
  if (reply.blocks.some((block) => block.type === 'text' && /<\s*(?:[|｜│‖]|$)/.test(block.text))) {
    result = repair(reply)
  }
  readable.set(reply, result)
  if (result !== reply) {
    readable.set(result, result)
  }
  return result
}

const repair = (reply: AssistantMessage): AssistantMessage => {
  const filter = new ToolTextFilter()
  const blocks: ReplyBlock[] = []
  let answered = false
  for (const block of reply.blocks) {
    if (block.type !== 'text' || block.isTemplate) {
      blocks.push(block)
      answered = false
      continue
    }
    const text = filter.push(block.text)
    answered ||= /\S/.test(text)
    blocks.push(text === block.text ? block : { ...block, text })
  }
  const tail = filter.finish()
  if (!filter.detected) {
    return reply
  }
  if (tail) {
    blocks.push({ type: 'text', text: tail })
    answered ||= /\S/.test(tail)
  }
  if (!answered && reply.status === 'done' && reply.stopReason !== 'max_tokens') {
    return {
      ...reply,
      blocks,
      status: 'error',
      prefix: false,
      error: { kind: 'interrupted', message: '', localMessage: { key: 'providerToolText' } },
    }
  }
  return { ...reply, blocks }
}
