import { attachmentBudget, base64Bytes, documentExcerpt, jsonBytes } from './attachmentBudget.js'
import { ApiError } from './errorTypes.js'
import { pdfParts } from '../chat/pdfParts.js'
import { getContextRounds, getReplyText } from '../chat/reply.js'
import type { AssistantMessage, Message, UserMessage, FileAttachment } from '../chat/types.js'
import type { ProviderModelParameters } from '../providers.js'
import type { MessageParam } from './types.js'
import { loadFile } from '../chat/db.js'
import { readArchive, readEntry, skipEntry } from '../chat/history/zipReader.js'
import { normalizeImageFile } from '../image.js'
import { abortReason } from '../../utils/abort.js'

export type ProviderPart =
  | { type: 'text'; text: string }
  | { type: 'image' | 'pdf'; name: string; mime: string; data: string }
export type ProviderMessage = { role: 'user' | 'assistant'; content: ProviderPart[] }
export type ProviderConversation = {
  history: Message[]
  question: UserMessage
  prefix?: AssistantMessage
  inherited?: { messages: Message[] } | null
}
const base64 = (blob: Blob, signal: AbortSignal) =>
  new Promise<string>((resolve, reject) => {
    signal.throwIfAborted()
    const reader = new FileReader()
    const abort = () => reader.abort()
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.onerror = () => reject(reader.error)
    reader.onabort = () => reject(abortReason(signal))
    reader.onloadend = () => signal.removeEventListener('abort', abort)
    reader.readAsDataURL(blob)
    signal.addEventListener('abort', abort, { once: true })
  })

export const wordText = (document: Document, paragraph: Element, namespace: string) => {
  const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_ELEMENT, {
    acceptNode: (node) => {
      const element = node as Element
      if (element.namespaceURI !== namespace) {
        return NodeFilter.FILTER_SKIP
      }
      if (['del', 'moveFrom'].includes(element.localName)) {
        return NodeFilter.FILTER_REJECT
      }
      return ['t', 'tab', 'br', 'cr'].includes(element.localName)
        ? NodeFilter.FILTER_ACCEPT
        : NodeFilter.FILTER_SKIP
    },
  })
  const pieces: string[] = []
  let node: Node | null
  while ((node = walker.nextNode())) {
    const name = (node as Element).localName
    pieces.push(name === 't' ? (node.textContent ?? '') : name === 'tab' ? '\t' : '\n')
  }
  return pieces.join('')
}

export const docxText = async (blob: Blob, signal: AbortSignal, plainOnly = false, onPartial?: () => void) => {
  const extra: string[] = []
  let partial = false
  let result: string | undefined,
    total = 0
  for await (const entry of readArchive(new File([blob], 'document.docx'))) {
    signal.throwIfAborted()
    total += entry.size
    if (total > 64 * 1024 * 1024 || entry.size > 16 * 1024 * 1024) {
      throw new ApiError('protocol', { key: 'providerFileTooLarge' })
    }
    const main = entry.path === 'word/document.xml'
    const section = /^word\/(header\d*|footer\d*|footnotes|endnotes|comments)\.xml$/i.exec(entry.path)?.[1]
    const binary = /^word\/(?:media|embeddings|charts|diagrams)\//i.test(entry.path)
    if (plainOnly && (section || binary)) {return undefined}
    if (binary) {partial = true}
    if (main || section) {
      if (entry.size > 8 * 1024 * 1024) {
        throw new ApiError('protocol', { key: 'providerFileTooLarge' })
      }
      const text = await (await readEntry(entry)).text()
      if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(text)) {
        throw new ApiError('protocol', { key: 'providerFileUnsupported' })
      }
      const document = new DOMParser().parseFromString(text, 'application/xml')
      const namespace = document.documentElement.namespaceURI ?? ''
      if (
        ![
          'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
          'http://purl.oclc.org/ooxml/wordprocessingml/main',
        ].includes(namespace) ||
        document.getElementsByTagName('parsererror').length
      ) {
        if (main) {throw new ApiError('protocol', { key: 'providerFileUnsupported' })}
        partial = true
        continue
      }
      if (plainOnly && document.getElementsByTagNameNS(namespace, 'tbl').length) {return undefined}
      if (['drawing', 'object', 'pict', 'oMath', 'altChunk'].some(
        name => document.getElementsByTagNameNS('*', name).length > 0
      )) {
        if (plainOnly) {return undefined}
        partial = true
      }
      const body = main ? document.getElementsByTagNameNS(namespace, 'body')[0] : document.documentElement
      if (!body) {
        throw new ApiError('protocol', { key: 'providerFileUnsupported' })
      }
      const content = Array.from(body.getElementsByTagNameNS(namespace, 'p'))
        .filter((paragraph) => !paragraph.closest('del, moveFrom'))
        .map((paragraph) => wordText(document, paragraph, namespace))
        .join('\n\n')
      if (main) {result = content}
      else if (content.trim()) {extra.push('[' + section + ']\n' + content)}
    } else {
      await skipEntry(entry)
    }
  }
  if (result === undefined || (!result.trim() && !extra.length)) {
    throw new ApiError('protocol', { key: 'providerFileUnsupported' })
  }
  if (partial) {onPartial?.()}
  return [
    ...(partial ? ['[Partial Word text. Images, embedded objects or unreadable sections were omitted.]'] : []),
    result,
    ...extra,
  ].join('\n\n')
}

const textExtension =
  /\.(?:txt|md|markdown|csv|json|jsonl|ya?ml|xml|html?|log|js|ts|jsx|tsx|py|java|c|cpp|h|css|sql|sh|toml|ini)$/i

export const isLocalOfficeText = (file: FileAttachment) =>
  !file.isImage &&
  (file.mimeType.startsWith('text/') || textExtension.test(file.name) || /\.docx$/i.test(file.name))

export const isPdfAttachment = (file: FileAttachment) =>
  !file.isImage && (file.mimeType === 'application/pdf' || /\.pdf$/i.test(file.name))

const DOCUMENT_TEXT_RETRY_BYTES = 4 * 1024 * 1024

export const documentTextFallback = async (
  file: FileAttachment,
  blob: Blob,
  signal: AbortSignal,
  plainOnly = true
): Promise<string | undefined> => {
  if (file.isImage) {
    return undefined
  }
  let raw: string | undefined
  if (isPdfAttachment(file)) {
    const { readPDFForChat } = await import('../tasks/documentPreview.js')
    const pages = await readPDFForChat(blob, signal, false, DOCUMENT_TEXT_RETRY_BYTES)
    raw = pages?.map((part) => (part.type === 'text' ? part.text : '')).join('\n\n')
  } else if (blob.size <= DOCUMENT_TEXT_RETRY_BYTES) {
    raw = /\.docx$/i.test(file.name)
      ? await docxText(blob, signal, plainOnly)
      : file.mimeType.startsWith('text/') || textExtension.test(file.name)
        ? await blob.text()
        : undefined
  }
  signal.throwIfAborted()
  if (!raw?.trim() || raw.includes('\0') || raw.includes('\uFFFD')) {
    return undefined
  }
  const name = file.name.replace(/[\r\n]/g, ' ')
  return '[Document: ' + name + ']\n' + raw
}

export const inlineDocuments = (messages: MessageParam[], texts: ReadonlyMap<string, string>) =>
  messages.map((message): MessageParam => {
    if (message.role !== 'user' || !Array.isArray(message.content)) {
      return message
    }
    return {
      ...message,
      content: message.content.map((part) => {
        const text = part.type === 'document' ? texts.get(part.source.file_id) : undefined
        return text === undefined ? part : { type: 'text', text }
      }),
    }
  })

type SkippedReason = 'missing' | 'unsupported' | 'size'
export type HistoryAttachmentStats = {
  currentFiles: number
  historyFiles: number
  currentBytes: number
  inlineBytes: number
  limit: number
  skippedForSize: number
  skippedMissing: number
  skippedUnsupported: number
  reusedFiles: number
  excerptFiles: number
  compactImages: number
  partialWordFiles?: number
}

type AttachmentContext = {
  readLocalPdf?: boolean
  requested?: ReadonlyMap<string, string>
  query?: string
  system?: string
  extraBody?: Record<string, unknown>
}
type PreparedFile = { part: ProviderPart; following?: ProviderPart[]; bytes: number; excerpt?: boolean; compact?: boolean; partialWord?: boolean }
const tooLarge = () => new ApiError('protocol', { key: 'providerFileTooLarge' })

/** Convert only the copy for this request. Neither the source blob nor the message is changed. */
const prepareFile = async (
  file: FileAttachment,
  blob: Blob,
  parameters: Pick<ProviderModelParameters, 'vision' | 'pdf'>,
  signal: AbortSignal,
  budget: number,
  priority: 'current' | 'requested' | 'other',
  compact: boolean,
  query: string,
  readLocalPdf: boolean
): Promise<PreparedFile> => {
  const asText = (text: string) => {
    const bytes = text.length > DOCUMENT_TEXT_RETRY_BYTES ? Infinity : jsonBytes(text)
    if (bytes <= budget) {
      return { part: { type: 'text' as const, text }, bytes }
    }
    if (priority !== 'other') {
      throw tooLarge()
    }
    const sample =
      '[Excerpts only. Do not assume omitted details.]\n' + documentExcerpt(text, query)
    const size = jsonBytes(sample)
    if (size > budget) {
      throw tooLarge()
    }
    return { part: { type: 'text' as const, text: sample }, bytes: size, excerpt: true }
  }
  const large = blob.size > 16 * 1024 * 1024
  if (isPdfAttachment(file)) {
    // The fixed DeepSeek preset uses the OpenAI-shaped transport, not file IDs.
    // Resolve the local original here, where current and referenced files share a byte budget.
    if (readLocalPdf) {
      const blocks = await pdfParts(file, blob, signal, parameters.vision, Math.floor(budget * 3 / 4))
      signal.throwIfAborted()
      let total = 0
      const parts = blocks.map((block): ProviderPart => {
        if (block.type === 'text') {
          total += jsonBytes(block.text) + 64
          return block
        }
        total += block.source.data.length + 128
        return { type: 'image', name: file.name, mime: block.source.media_type, data: block.source.data }
      })
      if (total > budget) {throw tooLarge()}
      return { part: parts[0], following: parts.slice(1), bytes: total }
    }
    const fits = !large && parameters.pdf && base64Bytes(blob.size) <= budget
    // Only use extracted text for a PDF with no graphics, annotations or scanned pages.
    if ((!fits || compact) && (parameters.pdf || priority !== 'current')) {
      const text = await documentTextFallback(file, blob, signal).catch(() => {
        signal.throwIfAborted()
        return undefined
      })
      if (
        text &&
        (!fits ||
          (text.length <= DOCUMENT_TEXT_RETRY_BYTES && jsonBytes(text) < base64Bytes(blob.size)))
      ) {
        return asText(text)
      }
    }
    if (!parameters.pdf) {
      throw new ApiError('protocol', { key: 'providerPdfDisabled' })
    }
    if (!fits) {
      throw tooLarge()
    }
    const data = await base64(blob, signal)
    return {
      part: { type: 'pdf', name: file.name, mime: 'application/pdf', data },
      bytes: data.length,
    }
  }
  if (large) {
    throw tooLarge()
  }
  if (file.isImage) {
    if (!parameters.vision) {
      throw new ApiError('protocol', { key: 'providerVisionDisabled' })
    }
    const normalized = await normalizeImageFile(
      new File([blob], file.name, { type: file.mimeType || blob.type }),
      signal,
      compact
    )
    if (base64Bytes(normalized.size) > budget) {
      throw tooLarge()
    }
    const data = await base64(normalized, signal)
    return {
      part: { type: 'image', name: file.name, mime: normalized.type, data },
      bytes: data.length,
      compact: compact && normalized.size < blob.size,
    }
  }
  let partialWord = false
  const text = /\.docx$/i.test(file.name)
    ? await docxText(blob, signal, false, () => { partialWord = true })
    : isLocalOfficeText(file)
      ? await blob.text()
      : undefined
  signal.throwIfAborted()
  if (text === undefined || text.includes('\0') || text.includes('\uFFFD')) {
    throw new ApiError('protocol', { key: 'providerFileUnsupported' })
  }
  return { ...asText('\n[' + file.name.replace(/[\r\n]/g, ' ') + ']\n' + text + '\n'), partialWord }
}

/** A provider never receives another service's file IDs. Allocate in priority order,
 * then reconstruct the original transcript without changing the stored history. */
export const prepareProviderMessages = async (
  parameters: Pick<ProviderModelParameters, 'vision' | 'pdf'>,
  conversation: ProviderConversation,
  signal: AbortSignal,
  getOriginal: (id: string) => Promise<Blob | undefined> = loadFile,
  onHistoryInfo?: (
    files: FileAttachment[],
    stats: HistoryAttachmentStats,
    excerpts: FileAttachment[]
  ) => void,
  context: AttachmentContext = {}
): Promise<ProviderMessage[]> => {
  signal.throwIfAborted()
  const rounds = [
    ...getContextRounds(conversation.inherited?.messages ?? []),
    ...getContextRounds(conversation.history),
  ]
  const question = conversation.question
  const replies = rounds.map(([, reply]) => getReplyText(reply))
  const prefix = conversation.prefix && getReplyText(conversation.prefix)
  const history = rounds.flatMap(([user]) => user.files)
  const current = new Set(question.files.map((file) => file.id))
  const required = context.requested ?? new Map<string, string>()
  const all = [...history, ...question.files]
  const limit = all.length
    ? attachmentBudget(
        [
          context.system ?? '',
          question.content,
          prefix ?? '',
          ...rounds.map(([user]) => user.content),
          ...replies,
        ],
        all,
        context.extraBody
      )
    : 0
  const entries = new Map<string, { file: FileAttachment; order: number; copies: number }>()
  for (const file of all) {
    const existing = entries.get(file.id)
    if (existing) {
      existing.copies++
    } else {
      entries.set(file.id, { file, order: entries.size + 1, copies: 1 })
    }
  }
  const ordered = [...entries.values()]
  const older = ordered
    .filter(({ file }) => !current.has(file.id) && !required.has(file.id))
    .reverse()
  const requested = ordered.filter(({ file }) => required.has(file.id))
  const newest = ordered.filter(({ file }) => current.has(file.id) && !required.has(file.id))
  const prepared = new Map<string, PreparedFile>()
  const skipped = new Map<string, { file: FileAttachment; reason: SkippedReason }>()
  const excerpts: FileAttachment[] = []
  let inlineBytes = 0,
    currentBytes = 0,
    partialWordFiles = 0,
    compactImages = 0
  let pendingBytes = older.reduce(
    (sum, { file }) =>
      sum + (file.isImage || isPdfAttachment(file) ? base64Bytes(file.size) : file.size),
    0
  )
  let left = older.length
  for (const { file } of [...newest, ...requested, ...older]) {
    signal.throwIfAborted()
    const optional = !current.has(file.id) && !required.has(file.id)
    const remaining = limit - inlineBytes
    const compact = optional && pendingBytes > remaining
    if (optional) {
      pendingBytes -= file.isImage || isPdfAttachment(file) ? base64Bytes(file.size) : file.size
      left--
    }
    // Leave room for short, labelled excerpts if full documents would crowd out the rest.
    const budget = compact ? remaining - Math.min(remaining / 4, left * 3072) : remaining
    if (optional && budget <= 0) {
      skipped.set(file.id, { file, reason: 'size' })
      continue
    }
    const blob = await getOriginal(file.id)
    signal.throwIfAborted()
    try {
      if (!blob) {
        throw new ApiError('protocol', { key: 'providerCurrentOriginalMissing' })
      }
      const result = await prepareFile(
        file,
        blob,
        parameters,
        signal,
        budget,
        optional ? 'other' : required.has(file.id) ? 'requested' : 'current',
        compact,
        context.query ?? question.content,
        context.readLocalPdf === true
      )
      signal.throwIfAborted()
      prepared.set(file.id, result)
      inlineBytes += result.bytes
      if (current.has(file.id)) {
        currentBytes += result.bytes
      }
      if (result.excerpt) {
        excerpts.push(file)
      }
      if (result.partialWord) {partialWordFiles++}
      if (result.compact) {
        compactImages++
      }
    } catch (error) {
      signal.throwIfAborted()
      const key = error instanceof ApiError ? error.localMessage?.key : undefined
      const reason: SkippedReason =
        key === 'providerCurrentOriginalMissing'
          ? 'missing'
          : key === 'providerFileTooLarge'
            ? 'size'
            : 'unsupported'
      if (required.has(file.id)) {
        throw new ApiError('protocol', {
          key:
            reason === 'size'
              ? 'historyFileTooLarge'
              : reason === 'missing'
                ? 'historyFileMissing'
                : 'historyFileUnsupported',
          params: { file: file.name },
        })
      }
      if (!optional) {
        throw error
      }
      skipped.set(file.id, { file, reason })
    }
  }

  const included = new Set<string>()
  const user = (message: UserMessage, historical: boolean): ProviderMessage => {
    const content: ProviderPart[] = []
    let missing = false,
      excluded = false
    for (const file of message.files) {
      const result = prepared.get(file.id)
      const entry = entries.get(file.id)
      if (!result || !entry) {
        if (skipped.get(file.id)?.reason === 'missing') {
          missing = true
        } else {
          excluded = true
        }
        continue
      }
      if (included.has(file.id) || (historical && current.has(file.id))) {
        content.push({
          type: 'text',
          text: '[Same attachment #' + entry.order + ' in this conversation.]',
        })
        continue
      }
      included.add(file.id)
      const label = required.get(file.id)
      if (entry.copies > 1 || label) {
        content.push({
          type: 'text',
          text: label ?? '[Attachment #' + entry.order + ': ' + JSON.stringify(file.name) + ']',
        })
      }
      content.push(result.part)
      if (result.following) {content.push(...result.following)}
    }
    if (missing) {
      content.push({ type: 'text', text: '[Earlier attachment unavailable on this device.]' })
    }
    if (excluded) {
      content.push({
        type: 'text',
        text: '[Earlier attachment not included because of the current model or request limits. Use the earlier discussion only as a clue. Do not claim to have read the file.]',
      })
    }
    if (message.content) {
      content.push({ type: 'text', text: message.content })
    }
    return { role: 'user', content }
  }
  const result: ProviderMessage[] = []
  for (const [i, [previous]] of rounds.entries()) {
    result.push(user(previous, true), {
      role: 'assistant',
      content: [{ type: 'text', text: replies[i] }],
    })
  }
  result.push(user(question, false))
  if (prefix?.trim()) {
    result.push(
      { role: 'assistant', content: [{ type: 'text', text: prefix }] },
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: 'Continue the previous answer exactly where it stopped, without repeating its existing text.',
          },
        ],
      }
    )
  }
  signal.throwIfAborted()
  if (skipped.size || excerpts.length || compactImages || partialWordFiles || all.length > entries.size) {
    const issues = [...skipped.values()]
    onHistoryInfo?.(
      issues.map((item) => item.file),
      {
        currentFiles: question.files.length,
        historyFiles: history.length,
        currentBytes,
        inlineBytes,
        limit,
        reusedFiles: all.length - entries.size,
        skippedForSize: issues.filter((item) => item.reason === 'size').length,
        skippedMissing: issues.filter((item) => item.reason === 'missing').length,
        skippedUnsupported: issues.filter((item) => item.reason === 'unsupported').length,
        excerptFiles: excerpts.length,
        ...(partialWordFiles && { partialWordFiles }),
        compactImages,
      },
      excerpts
    )
  }
  return result
}
