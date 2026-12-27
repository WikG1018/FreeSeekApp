import { MAX_PROVIDER_REQUEST_BYTES } from './types.js'
import type { FileAttachment } from '../chat/types.js'

const encoder = new TextEncoder()
export const base64Bytes = (bytes: number) => 4 * Math.ceil(bytes / 3)
export const jsonBytes = (text: string) => encoder.encode(JSON.stringify(text)).byteLength

/** Reserve space for message wrappers, tools and file labels before allocating the
 * remaining bytes. The final serialized request is checked again at the transport. */
export const attachmentBudget = (
  texts: string[],
  files: FileAttachment[],
  extraBody?: Record<string, unknown>
) => {
  let remaining = MAX_PROVIDER_REQUEST_BYTES - 256 * 1024
  if (extraBody) {
    remaining -= encoder.encode(JSON.stringify(extraBody)).byteLength
  }
  for (const text of texts) {
    remaining -= 128 + jsonBytes(text)
  }
  for (const file of files) {
    remaining -= 384 + jsonBytes(file.name) * 2
  }
  return Math.max(0, remaining)
}

// A marked extract is useful evidence, never a substitute for an explicitly requested file.
export const documentExcerpt = (text: string, query: string) => {
  const terms = new Set(
    (query.slice(-512).match(/[a-z0-9_]{3,}|[\u3400-\u9fff]{2,}/gi) ?? [])
      .flatMap((word) =>
        /[\u3400-\u9fff]/.test(word) && word.length > 3
          ? Array.from({ length: word.length - 1 }, (_, i) => word.slice(i, i + 2))
          : [word]
      )
      .filter(
        (term) => !/^(?:请问|文件|文档|附件|中的|哪些|这个|内容|the|this|that|file)$/i.test(term)
      )
      .slice(0, 16)
  )
  const ranges: [number, number][] = [
    [0, 260],
    [Math.max(0, text.length - 160), text.length],
  ]
  if (terms.size) {
    const lower = text.toLowerCase()
    for (const term of terms) {
      const at = lower.indexOf(term.toLowerCase())
      if (at > 260 && at < text.length - 160) {
        ranges.push([Math.max(0, at - 80), at + 160])
        if (ranges.length === 4) {
          break
        }
      }
    }
  }
  const pieces: string[] = []
  let offset = 0
  for (const [start, end] of ranges.sort((a, b) => a[0] - b[0])) {
    if (end > offset) {
      const part = text.slice(Math.max(start, offset), end)
      pieces.push(part.replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, ''))
      offset = end
    }
  }
  return pieces.join('\n[…]\n')
}
