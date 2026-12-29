import { asksForLinks, asksForDetails } from '../language/pictureWords.js'
import { foldCommand } from '../language/commands.js'
import { translate } from '../../i18n/index.js'
import { ApiError } from '../api/errorTypes.js'
import {
  pictureIntent,
  imageOrdinal,
  imageOrdinals,
  textOnlyPictures,
  consentID,
  allowedPictures,
  authorizePictures,
  pictureKey,
  requestPictureApproval,
  noNetwork,
} from '../api/imageSearch.js'
import { pictureLink, readPicture } from '../api/pictureMedia.js'
import { createSearchCall, searchForReply } from '../api/search.js'
import type { WebSearchToolResultBlock, ServerToolUseBlock, MessageUsage } from '../api/types.js'
import { activeConnectionRef, type ModelSelection } from '../providers.js'
import type { AssistantMessage, Message, UserMessage } from './types.js'
import { buildReplyView } from './view.js'
import { useSettings } from '../settings.js'
import { supportsOfficialChatExtensions } from '../api/types.js'
import { pictureHits, type PictureHit } from './pictures.js'

export const isPictureBlock = (
  block: AssistantMessage['blocks'][number]
): block is WebSearchToolResultBlock =>
  block.type === 'web_search_tool_result' &&
  block.kind.includes('image_search') &&
  block.tool_use_id.startsWith('search-')
export const pictureUsage = (): MessageUsage => ({
  input_tokens: 0,
  output_tokens: 0,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  standalone_search_requests: 1,
  standalone_image_requests: 1,
})
export const pictureSearchEnabled = (
  settings: ReturnType<typeof useSettings.getState>,
  provider: string | undefined,
  model: string | null
) => {
  const official = provider === 'deepseek'
  if (official && supportsOfficialChatExtensions(model ?? '')) {
    return settings.search
  }
  return (
    settings.thirdPartySearch.enabled &&
    (official ? settings.proSearchOn : settings.thirdPartySearchOn)
  )
}
const currentSearchOn = (reply: AssistantMessage) =>
  pictureSearchEnabled(useSettings.getState(), reply.connection?.providerId, reply.model)
export function photoReference(
  question: UserMessage,
  last: Message | undefined
): { hits: PictureHit[]; count: number; linksOnly: boolean } | undefined {
  if (question.files.length || last?.role !== 'assistant' || last.stopReason === 'refusal') {
    return
  }
  const text = question.content
  const indices = imageOrdinals(text)
  if (!indices.length || pictureIntent(text, true)) {
    return
  }
  const linksOnly = asksForLinks.test(text) || /(?:链接|网址|来源|出处|link|url|source)/iu.test(foldCommand(text))
  if (!linksOnly && !asksForDetails.test(text) && !/(?:解释|介绍|描述|说说|分析|explain|describe)/iu.test(foldCommand(text))) {
    return
  }
  const images = buildReplyView(last, false).images
  if (!images.length) { return }
  const hits = indices.map(i => images[i - 1]).filter(Boolean)
  return { hits: hits.length === indices.length ? hits : [], count: images.length, linksOnly }
}

// Restored chats contain source metadata but may have no usable pixels or media URL.
// Inspect only local records. Never initiate a fresh paid search while opening history.
async function reusablePictures(block: WebSearchToolResultBlock) {
  const hits = pictureHits(block.content.filter(item => item.type === 'web_search_result'))
  if (!hits.length) { return false }
  const available = await Promise.all(hits.map(async hit => {
    const link = await pictureLink(hit.id, hit.source)
    return !!(link?.preview || link?.project ||
      (link && (link.originOnly || link.expires > Date.now()) && (link.full || link.small)))
  }))
  return available.every(Boolean)
}
export const lookupPhotoTurn = async (
  sessionId: string,
  reply: AssistantMessage,
  question: UserMessage,
  history: Message[],
  signal: AbortSignal,
  load: (id: string) => Promise<Blob | undefined>,
  progress: (block: ServerToolUseBlock) => void
) => {
  const text = question.content.trim()
  if (
    !text ||
    noNetwork(text) ||
    reply.agent?.search === false ||
    question.files.some((f) => !f.isImage)
  ) {
    return
  }
  const textOnly = textOnlyPictures(text)
  const files = textOnly ? [] : question.files
  const index = imageOrdinal(text)
  const last = history.at(-1)
  const prior =
    !textOnly && !files.length && index && last?.role === 'assistant' && last.stopReason !== 'refusal'
      ? buildReplyView(last, false).images
      : []
  const intent = pictureIntent(text, files.length > 0 || !!prior.length)
  if (!intent) {
    return
  }
  if (!reply.search || !currentSearchOn(reply)) {
    return
  }
  const cached = reply.blocks.find(isPictureBlock)
  if (cached && await reusablePictures(cached)) {
    return { result: cached, explain: intent.explain, reused: true, billed: false }
  }
  const key = pictureKey(reply.connection, reply.model)
  if (!key) {
    throw new ApiError('protocol', { key: 'thirdPartySearchMissingKey' })
  }
  const photo = !!(files.length || prior.length)
  let selected: UserMessage['files'][number] | undefined =
    files.length === 1 && !index ? files[0] : files[index - 1]
  const fromPrior = prior[index - 1]
  if (intent.index < 0 || (index && photo && !selected && !fromPrior)) {
    const count = files.length || prior.length
    throw new ApiError('protocol', count
      ? { key: 'photoRange', params: { count } }
      : { key: 'photoMissing' })
  }
  if (!selected && !index) {
    selected = files.find((f) => picked.has(f.id))
  }
  if (selected) {
    picked.delete(selected.id)
  }
  const choices = files.length > 1 && !index && !selected ? files : []
  const grant = await consentID(reply.connection, key, photo)
  const needsPermission = !allowedPictures(grant)
  if (cached || needsPermission || choices.length) {
    const answer = await requestPictureApproval(
      { sessionId, needsPermission, photo, choices, refresh: !!cached },
      signal
    )
    if (answer === undefined) {
      signal.throwIfAborted()
      if (cached) {
        return { result: cached, explain: false, reused: true, billed: false, cancelled: true }
      }
      throw new ApiError('protocol', { key: 'photoNoAccess' })
    }
    if (choices.length) {
      selected = choices.find((f) => f.id === answer)
    }
    if (needsPermission) {
      authorizePictures(grant)
    }
  }
  signal.throwIfAborted()
  const image = selected
    ? await load(selected.id)
    : fromPrior
      ? await readPicture(fromPrior.id, fromPrior.source, false, signal).catch(() => undefined)
      : undefined
  if (photo && !image) {
    throw new ApiError('protocol', { key: fromPrior ? 'photoExpired' : 'photoInvalid' })
  }
  if (
    !currentSearchOn(reply) ||
    key !== pictureKey(reply.connection, reply.model) ||
    !allowedPictures(grant)
  ) {
    throw new ApiError('protocol', { key: 'photoNoAccess' })
  }
  const call = createSearchCall(intent.query, true)
  progress(call)
  const searched = await searchForReply(
    {
      query: intent.query,
      count: intent.count,
      type: image ? 'image_to_image' : 'text_to_image',
      image,
    },
    key,
    signal,
    45000,
    sessionId
  )
  const result: WebSearchToolResultBlock = {
    type: 'web_search_tool_result',
    tool_use_id: call.id,
    content: searched.content,
    kind: 'image_search',
  }
  return { result, explain: intent.explain, reused: false, billed: searched.billed }
}
export function photoText(block: WebSearchToolResultBlock) {
  const hits = new Set(
    block.content.flatMap((i) =>
      i.type === 'web_search_result' && i.picture_id ? [i.image_url || i.picture_id] : []
    )
  )
  return hits.size
    ? translate('photoCount', { count: hits.size })
    : block.content.length
      ? translate('photoBroken')
      : translate('photoEmpty')
}

// Preflight the current draft before the user bubble is committed. The stream
// checks credentials again, including queued sends and edits from other paths.
const picked = new Set<string>()
export const preparePictureDraft = async (
  sessionId: string | null,
  selection: ModelSelection,
  text: string,
  images: { file: File; id: string; isImage: boolean }[],
  signal: AbortSignal
) => {
  if (textOnlyPictures(text)) { images = images.filter(a => !a.isImage) }
  const intent = pictureIntent(text, !!images.length)
  if (!intent || intent.index < 0 || images.some((a) => !a.isImage)) {
    return
  }
  const connection = activeConnectionRef(selection)
  const state = useSettings.getState()
  if (!pictureSearchEnabled(state, selection.providerId, selection.model)) {
    return
  }
  const key = pictureKey(connection, selection.model)
  if (!key) {
    return
  }
  const grant = await consentID(connection, key, images.length > 0)
  const choices =
    images.length > 1 && !intent.index ? images.map((f) => ({ id: f.id, name: f.file.name })) : []
  const needsPermission = !allowedPictures(grant)
  if (needsPermission || choices.length) {
    const consent = await requestPictureApproval(
      { sessionId, needsPermission, photo: !!images.length, choices },
      signal
    )
    if (consent === undefined || signal.aborted) {
      return false
    }
    if (key !== pictureKey(connection, selection.model)) {
      return false
    }
    if (needsPermission) {
      authorizePictures(grant)
    }
    if (choices.length) {
      for (const f of images) {
        if (f.id === consent) {
          picked.add(f.id)
        } else {
          picked.delete(f.id)
        }
      }
    }
  }
  return true
}
