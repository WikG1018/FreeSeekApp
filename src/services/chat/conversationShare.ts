import { Capacitor } from '@capacitor/core'
import type { Nodes, RootContent } from 'mdast'
import { translate, type TranslationKey } from '../../i18n/index.js'
import { copyText } from '../../utils/clipboard.js'
import {
  androidGalleryAvailable,
  saveAndroidImagesToGallery,
  shareAndroidFile,
  shareAndroidImages,
  shareAndroidText,
} from '../androidShare.js'
import { toMdAst } from '../markdown/parse.js'
import { modelLabel } from '../providers.js'
import { saveBackup } from '../saveBackup.js'
import type { Message } from './types.js'
import { buildReplyView } from './view.js'
import type { PictureHit } from './pictures.js'
import { httpLink } from '../../utils/webUrl.js'

export const shareReplyText = (message: Message) =>
  message.role === 'user'
    ? message.content
    : message.stopReason === 'refusal'
      ? ''
      : (buildReplyView(message, message.status === 'streaming', Boolean(message.task)).answer
          ?.text ?? '')

export type ShareMessage = {
  id: string
  role: Message['role']
  turn: number
  text: string
  model?: string
  pictures?: PictureHit[]
}

export const snapshotShareMessages = (messages: readonly Message[]): ShareMessage[] => {
  const entries: ShareMessage[] = []
  let turn = 0
  for (const message of messages) {
    if (message.role === 'user') {
      turn++
    }
    const view =
      message.role === 'assistant' && message.stopReason !== 'refusal'
        ? buildReplyView(message, message.status === 'streaming', Boolean(message.task))
        : undefined
    const text = message.role === 'user' ? message.content : (view?.answer?.text ?? '')
    const pictures = view?.images
    if (text.trim() || pictures?.length) {
      const model = message.role === 'assistant' ? message.responseModel || message.model : null
      entries.push({
        id: message.id,
        role: message.role,
        turn,
        text,
        ...(pictures?.length && { pictures }),
        model: model ? modelLabel(model) : undefined,
      })
    }
  }
  return entries
}

export type ShareBlock = { text: string; kind: 'body' | 'heading' | 'code' }

const nodeText = (node: Nodes): string => {
  if (node.type === 'image') {
    return node.alt ?? ''
  }
  if (node.type === 'break') {
    return '\n'
  }
  if (node.type === 'html') {
    return ''
  }
  if ('value' in node && typeof node.value === 'string') {
    return node.value
  }
  return 'children' in node ? node.children.map(nodeText).join('') : ''
}

const blockText = (node: RootContent): ShareBlock[] => {
  switch (node.type) {
    case 'heading':
      return [{ text: nodeText(node), kind: 'heading' }]
    case 'code':
    case 'math':
      return [{ text: node.value, kind: 'code' }]
    case 'table':
      return node.children.map((row) => ({
        text: row.children.map(nodeText).join('  │  '),
        kind: 'body',
      }))
    case 'list':
      return node.children.flatMap((item, index) => {
        const checkbox = typeof item.checked === 'boolean' ? (item.checked ? '☑ ' : '□ ') : ''
        const prefix = node.ordered ? String((node.start ?? 1) + index) + '. ' + checkbox : checkbox || '• '
        const blocks = item.children.flatMap(blockText)
        const first = blocks[0]
        return first ? [{ ...first, text: prefix + first.text }, ...blocks.slice(1)] : []
      })
    case 'blockquote':
      return node.children.flatMap(blockText)
    default:
      return [{ text: nodeText(node), kind: 'body' }]
  }
}

/** Only the visible question and answer text is shared. Images and links never need fetching. */
export const shareMessageBlocks = (message: ShareMessage): ShareBlock[] => {
  if (message.role === 'assistant') {
    const blocks = toMdAst(message.text, { disableLink: true, sources: undefined })
      .children.flatMap(blockText)
      .filter(({ text }) => text.trim())
    if (blocks.length > 0) {
      return blocks
    }
  }
  return [{ text: message.text, kind: 'body' }]
}

export const shareRoleKey = (role: ShareMessage['role']): TranslationKey =>
  role === 'user' ? 'shareConversationMe' : 'shareConversationAssistant'

const shareDate = () => new Date().toISOString().replace(/[:.]/g, '-')
const isCancelled = (error: unknown) =>
  (error as { name?: string } | undefined)?.name === 'AbortError'

export const sharedSources = (message: ShareMessage) => {
  const links = new Set<string>()
  for (const hit of message.pictures ?? []) {
    for (const value of hit.origins) {
      const safe = httpLink(value)
      if (!safe) {
        continue
      }
      const url = new URL(safe)
      url.hash = ''
      for (const key of [...url.searchParams.keys()]) {
        if (/auth|access|token|signature|pass|secret|key|credential|^sig$|^x-amz/i.test(key)) {
          url.searchParams.delete(key)
        }
      }
      links.add(url.href)
    }
  }
  return links.size ? '\n\n' + translate('photoResults') + '\n' + [...links].join('\n') : ''
}
export const deliverConversationText = async (messages: readonly ShareMessage[]) => {
  const text = messages
    .map(
      (message) =>
        translate(shareRoleKey(message.role)) +
        '\n' +
        shareMessageBlocks(message)
          .map((part) => part.text)
          .join('\n\n') +
        sharedSources(message)
    )
    .join('\n\n')
  if (Capacitor.getPlatform() === 'android') {
    // Larger text exceeds the safe size of an Android share intent.
    const launched =
      text.length > 100_000
        ? await shareAndroidFile(
            'FreeSeek-' + shareDate() + '.txt',
            new Blob([text], { type: 'text/plain' }),
            true
          )
        : await shareAndroidText(text)
    return launched ? 'opened' : 'cancelled'
  }
  if (navigator.share && (!navigator.canShare || navigator.canShare({ text }))) {
    try {
      await navigator.share({ text })
      return 'opened'
    } catch (error) {
      if (isCancelled(error)) {
        return 'cancelled'
      }
      throw error
    }
  }
  if (!(await copyText(text))) {
    throw new Error('Clipboard unavailable')
  }
  return 'copied'
}

export const canShareConversationImages = (images: readonly File[]) =>
  Capacitor.getPlatform() === 'android' ||
  (typeof navigator.share === 'function' && navigator.canShare?.({ files: [...images] }) === true)

export const deliverConversationImages = async (images: readonly File[]) => {
  if (Capacitor.getPlatform() === 'android') {
    return (await shareAndroidImages(images)) ? 'opened' : 'cancelled'
  }
  try {
    await navigator.share({ files: [...images] })
    return 'opened'
  } catch (error) {
    if (isCancelled(error)) {
      return 'cancelled'
    }
    throw error
  }
}

export const canSaveConversationImagesToGallery = () =>
  Capacitor.getPlatform() === 'android' ? androidGalleryAvailable() : Promise.resolve(false)

export const saveConversationImages = async (images: readonly File[], gallery: boolean) => {
  if (gallery) {
    return saveAndroidImagesToGallery(images)
  }
  if (images.length === 1) {
    return saveBackup(images[0].name, images[0], 'chat')
  }
  const { zipSync } = await import('fflate')
  const contents = Object.fromEntries(
    await Promise.all(
      images.map(async (image) => [image.name, new Uint8Array(await image.arrayBuffer())])
    )
  )
  const archive = new Blob([zipSync(contents, { level: 0 }) as Uint8Array<ArrayBuffer>], {
    type: 'application/zip',
  })
  return saveBackup('FreeSeek-' + shareDate() + '.zip', archive, 'chat')
}
