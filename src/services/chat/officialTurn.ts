import { ApiError, streamMessage } from '../api/client.js'
import { apiSingleUserTurnCounts } from '../api/knownErrors.js'
import { documentTextFallback, isPdfAttachment, type ProviderMessage, type ProviderPart } from '../api/providerContent.js'
import type { SearchTool, TaskToolset } from '../api/searchTool.js'
import {
  MAX_OFFICIAL_REQUEST_BYTES,
  supportsOfficialChatExtensions,
  type CreateMessageRequest,
  type MessageParam,
  type MessageStreamEvent,
  type UserContentPart,
} from '../api/types.js'
import { logEvent } from '../diagnostics/log.js'
import { localPdfRef } from '../attachments.js'
import { OFFICIAL_CONTEXT_WINDOW, type ProviderProfile } from '../providers.js'
import { createId } from '../../utils/id.js'
import { estimatedTokens } from './contextCompression.js'
import type { FileAttachment } from './types.js'

// Base64 takes four bytes on the wire for every three bytes of picture data.
const inlineImageBudget = (MAX_OFFICIAL_REQUEST_BYTES / 4) * 3

// On the official extended endpoint this exact 400 measures one user turn. A regular
// context-length error (including one returned by a custom provider) has different semantics.
const turnLimitCounts = (error: unknown) => {
  if (!(error instanceof ApiError) || error.kind !== 'http' || error.status !== 400) {
    return
  }
  const params = error.localMessage?.params
  if (params?.singleUserTurnLimitTokens === 32768 && typeof params.requestedTokens === 'number') {
    return { requested: params.requestedTokens, limit: 32768 }
  }
  return apiSingleUserTurnCounts(error.message)
}

type Options = {
  sessionId: string
  replyId: string
  files: FileAttachment[]
  original: (id: string) => Promise<Blob | undefined>
  onMessages: (messages: MessageParam[], requestId: string) => void
  recoverAfterOffline?: boolean
  continuePreviousQuestion?: boolean
}

const weight = (part: UserContentPart | ProviderPart) =>
  part.type === 'text'
    ? Math.max(1, estimatedTokens(part.text))
    : part.type === 'document'
      ? 32768
      : 2048

const packets = <T extends UserContentPart | ProviderPart>(parts: T[], budget: number): T[][] => {
  const groups: T[][] = []
  let group: T[] = []
  let used = 0
  const add = (part: T) => {
    const size = weight(part)
    if (group.length && used + size > budget) {
      groups.push(group)
      group = []
      used = 0
    }
    group.push(part)
    used += size
  }
  for (const part of parts) {
    if (part.type !== 'text' || weight(part) <= budget) {
      add(part)
      continue
    }
    const width = Math.max(1, Math.floor(part.text.length / Math.ceil(weight(part) / budget)))
    for (let start = 0; start < part.text.length; ) {
      let end = Math.min(part.text.length, start + width)
      if (end < part.text.length && /[\uD800-\uDBFF]/.test(part.text[end - 1])) {
        end++
      }
      add({ ...part, text: part.text.slice(start, end) })
      start = end
    }
  }
  if (group.length) {
    groups.push(group)
  }
  return groups
}

const pdfParts = async (
  file: FileAttachment,
  blob: Blob,
  signal: AbortSignal,
  images: boolean,
  imageLimit: number
) => {
  const { readPDFForChat, DocumentPreviewError } = await import('../tasks/documentPreview.js')
  let pages
  try {
    pages = await readPDFForChat(blob, signal, images, 8 * 1024 * 1024, imageLimit)
  } catch (error) {
    signal.throwIfAborted()
    throw new ApiError('protocol', {
      key:
        error instanceof DocumentPreviewError && error.reason === 'limit'
          ? 'replyTurnFileLarge'
          : 'replyTurnFileUnreadable',
    })
  }
  if (!pages) {
    throw new ApiError('protocol', {
      key: images ? 'replyTurnFileUnreadable' : 'providerProNoImages',
    })
  }
  return [
    { type: 'text' as const, text: '[Document: ' + file.name.replace(/[\r\n]/g, ' ') + ']' },
    ...pages,
  ]
}

const inlineImageBytes = (parts: UserContentPart[]) =>
  parts.reduce(
    (total, part) =>
      total +
      (part.type === 'image' && part.source.type === 'base64'
        ? Math.ceil((part.source.data.length * 3) / 4)
        : 0),
    0
  )

export const localPdfMessages = async (
  messages: MessageParam[],
  files: () => FileAttachment[],
  original: Options['original'],
  cache: Map<string, UserContentPart[]>,
  images: boolean,
  signal: AbortSignal
): Promise<MessageParam[]> => {
  if (
    !messages.some(
      (message) =>
        message.role === 'user' &&
        Array.isArray(message.content) &&
        message.content.some(
          (part) => part.type === 'document' && part.source.file_id.startsWith('local:pdf:')
        )
    )
  ) {
    return messages
  }
  const localFiles = new Map(
    files()
      .filter((f) => f.serverId === localPdfRef(f.id))
      .map((f) => [f.serverId, f])
  )
  const result: MessageParam[] = []
  let imageBytes = 0
  for (const message of messages) {
    if (message.role !== 'user' || !Array.isArray(message.content)) {
      result.push(message)
      continue
    }
    const content: UserContentPart[] = []
    for (const part of message.content) {
      const file = part.type === 'document' && localFiles.get(part.source.file_id)
      if (!file) {
        content.push(part)
        continue
      }
      let parts = cache.get(file.id)
      if (!parts) {
        const blob = await original(file.id)
        if (!blob) {
          throw new ApiError('protocol', { key: 'providerCurrentOriginalMissing' })
        }
        parts = await pdfParts(file, blob, signal, images, inlineImageBudget - imageBytes)
        cache.set(file.id, parts)
      }
      imageBytes += inlineImageBytes(parts)
      if (imageBytes > inlineImageBudget) {
        throw new ApiError('protocol', { key: 'replyTurnFileLarge' })
      }
      for (const block of parts) {
        content.push(block)
      }
    }
    result.push({ role: 'user', content })
  }
  return result
}

const readCurrentDocuments = async (
  parts: UserContentPart[],
  options: Options,
  signal: AbortSignal
) => {
  const result: UserContentPart[] = []
  let changed = false,
    imageBytes = inlineImageBytes(parts)
  for (const part of parts) {
    signal.throwIfAborted()
    const file =
      part.type === 'document' &&
      options.files.find((entry) => entry.serverId === part.source.file_id)
    const blob = file && (await options.original(file.id))
    if (file && blob) {
      if (isPdfAttachment(file)) {
        const pages = await pdfParts(file, blob, signal, true, inlineImageBudget - imageBytes)
        imageBytes += inlineImageBytes(pages)
        for (const page of pages) {
          result.push(page)
        }
        changed = true
        continue
      }
      const text = await documentTextFallback(file, blob, signal).catch(() => undefined)
      signal.throwIfAborted()
      if (text) {
        result.push({ type: 'text', text })
        changed = true
        continue
      }
    }
    result.push(part)
  }
  return { parts: result, changed }
}

const answerSystem =
  '\nThe final user submission spans the consecutive parts separated by the placeholder OK. Use those parts in order as a single submission and answer its original request.'
const continuationSystem =
  '\nThe earlier user submission spans the consecutive parts separated by the placeholder OK. Use those parts as one request when continuing the unfinished answer.'
const submissionIndex = (messages: readonly { role: string }[], continuing?: boolean) => {
  const last = messages.findLastIndex(({ role }) => role === 'user')
  return continuing ? messages.findLastIndex(({ role }, index) => index < last && role === 'user') : last
}
const partTokens = (parts: (UserContentPart | ProviderPart)[]) =>
  parts.reduce((sum, part) => sum + weight(part), 0)
const MAX_INPUT_REPAIRS = 3

/** The fixed DeepSeek preset has its own transport and already prepares attachment content locally. */
export async function* streamPresetDeepSeekTurn({
  profile, model, messages, system, signal, requestId, sessionId, replyId, tools, send, continuePreviousQuestion,
}: {
  profile: ProviderProfile; model: string; messages: ProviderMessage[]; system: string;
  signal: AbortSignal; requestId: string; sessionId: string; replyId: string; tools: boolean;
  continuePreviousQuestion?: boolean;
  send: (messages: ProviderMessage[], system: string, id: string) => AsyncIterable<MessageStreamEvent>;
}): AsyncGenerator<MessageStreamEvent> {
  const index = submissionIndex(messages, continuePreviousQuestion)
  const endpoint = profile.preset?.id === 'deepseek' && new URL(profile.url)
  if (tools || model !== 'deepseek-flash' || !endpoint || endpoint.origin !== 'https://api.deepseek.com' || index < 0) {
    yield* send(messages, system, requestId)
    return
  }
  const parts = messages[index].content
  let groups = [parts]
  let budget = 32768
  let next = messages
  let id = requestId
  const instruction = continuePreviousQuestion ? continuationSystem : answerSystem
  for (let attempt = 0; ; attempt++) {
    let started = false
    try {
      for await (const event of send(next, next === messages ? system : system + instruction, id)) {
        started = true
        yield event
      }
      return
    } catch (error) {
      const counts = turnLimitCounts(error)
      if (started || !counts || signal.aborted) {
        throw error
      }
      const details = {
        sessionId, replyId, requestId: id,
        requestedTokens: counts.requested, turnLimitTokens: counts.limit,
      }
      logEvent('chat', 'input.turn.rejected', details, 'warn')
      const tooLarge = () => new ApiError('protocol', { key: 'replyTurnFileLarge', params: counts })
      if (attempt === MAX_INPUT_REPAIRS || counts.requested >= OFFICIAL_CONTEXT_WINDOW) {
        throw tooLarge()
      }
      const estimate = Math.max(...groups.map(partTokens))
      budget = Math.max(1, Math.floor(Math.min(budget * 0.8, estimate / counts.requested * counts.limit * 0.82)))
      const partitioned = packets(parts, budget)
      if (partitioned.length <= groups.length) {
        throw tooLarge()
      }
      groups = partitioned
      const submission = groups.flatMap((content, index): ProviderMessage[] => index === groups.length - 1
        ? [{ role: 'user', content }]
        : [{ role: 'user', content }, { role: 'assistant', content: [{ type: 'text', text: 'OK' }] }])
      next = [...messages.slice(0, index), ...submission, ...messages.slice(index + 1)]
      id = createId()
      logEvent('chat', 'input.turn.prepared', {
        ...details, requestId: id, parts: groups.length,
      })
    }
  }
}

export async function* streamOfficialChat(
  key: string,
  body: CreateMessageRequest,
  signal: AbortSignal,
  firstId: string,
  search: SearchTool | undefined,
  task: TaskToolset | undefined,
  options: Options
): AsyncGenerator<MessageStreamEvent> {
  const index = submissionIndex(body.messages, options.continuePreviousQuestion)
  const user = body.messages[index]
  if (task || !supportsOfficialChatExtensions(body.model) || user?.role !== 'user') {
    yield* streamMessage(key, body, signal, firstId, search, task, options.recoverAfterOffline)
    return
  }
  let parts: UserContentPart[] =
    typeof user.content === 'string' ? [{ type: 'text', text: user.content }] : user.content
  let groups = [parts]
  let expanded = false,
    requestId = firstId,
    repairs = 0,
    previousBudget = Infinity
  let next = body
  const instruction = options.continuePreviousQuestion ? continuationSystem : answerSystem
  for (;;) {
    let started = false
    try {
      if (next !== body) {
        options.onMessages(next.messages, requestId)
      }
      for await (const event of streamMessage(key, next, signal, requestId, search, undefined, options.recoverAfterOffline)) {
        started = true
        yield event
      }
      return
    } catch (error) {
      const counts = turnLimitCounts(error)
      if (started || !counts || signal.aborted) {
        throw error
      }
      const details = {
        sessionId: options.sessionId,
        replyId: options.replyId,
        requestId,
        requestedTokens: counts.requested,
        turnLimitTokens: counts.limit,
      }
      logEvent('chat', 'input.turn.rejected', details, 'warn')
      const tooLarge = () =>
        new ApiError('protocol', {
          key: 'replyTurnFileLarge',
          params: {
            requested: counts.requested,
            limit: counts.limit,
          },
        })
      let changed = false
      if (!expanded) {
        const resolved = await readCurrentDocuments(parts, options, signal)
        parts = resolved.parts
        changed = resolved.changed
        expanded = true
      }
      if (++repairs > MAX_INPUT_REPAIRS || (!changed && counts.requested >= OFFICIAL_CONTEXT_WINDOW)) {
        throw tooLarge()
      }
      const size = changed ? partTokens(parts) : Math.max(...groups.map(partTokens))
      const budget = Math.max(
        1,
        Math.min(
          Math.floor(previousBudget * 0.8),
          Math.floor(counts.limit * 0.82 * (changed ? 1 : Math.min(1, size / counts.requested)))
        )
      )
      const tryLocalForm =
        changed && (size <= counts.limit || counts.requested >= OFFICIAL_CONTEXT_WINDOW)
      const nextGroups = tryLocalForm ? [parts] : packets(parts, budget)
      if (!changed && nextGroups.length <= groups.length) {
        throw tooLarge()
      }
      groups = nextGroups
      previousBudget = tryLocalForm ? Infinity : budget
      // The receipt is only message structure. Standalone requests would read and bill the same
      // material again without changing the input that the final request receives.
      const submission: MessageParam[] = groups.flatMap((content, index) =>
        index === groups.length - 1
          ? [{ role: 'user', content }]
          : [
              { role: 'user', content },
              { role: 'assistant', content: [{ type: 'text', text: 'OK' }] },
            ]
      )
      next = {
        ...body,
        system: (body.system ?? '') + (groups.length > 1 ? instruction : ''),
        messages: [
          ...body.messages.slice(0, index),
          ...submission,
          ...body.messages.slice(index + 1),
        ],
      }
      requestId = createId()
      logEvent('chat', 'input.turn.prepared', {
        ...details,
        requestId,
        parts: groups.length,
        localContent: changed,
        finalBlocks: groups[groups.length - 1].length,
      })
    }
  }
}
