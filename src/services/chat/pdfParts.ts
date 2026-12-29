import { ApiError } from '../api/errorTypes.js'
import type { FileAttachment } from './types.js'

/** Shared by the file-ID and inline-content transports. Scans must not silently lose images. */
export const pdfParts = async (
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
