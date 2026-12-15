// Preserve UTF-16 offsets until the live cursor has consumed a sentence. In particular a
// question mark inside a link target must not split it into two separately spoken parts.
const mask = (length: number) => '\u200b'.repeat(length)

export const maskSpeechLinks = (text: string) => {
  const token = /!?\[([^[\]\n]*)\]\(|\[citation:\d+\]|https?:\/\//gi
  let result = ''
  let cursor = 0
  let match: RegExpExecArray | null
  while ((match = token.exec(text))) {
    result += text.slice(cursor, match.index)
    let end = token.lastIndex
    const label = match[1]
    if (label !== undefined) {
      let nesting = 1
      while (end < text.length && nesting && !/[\r\n]/.test(text[end])) {
        const ch = text[end++]
        if (ch === '\\' && end < text.length) {
          end++
        } else if (ch === '(') {
          nesting++
        } else if (ch === ')') {
          nesting--
        }
      }
      result += label + mask(end - match.index - label.length)
    } else {
      if (match[0][0] !== '[') {
        while (end < text.length && !/[\s<>，。！？；、」』）]/.test(text[end])) {
          end++
        }
      }
      result += mask(end - match.index)
    }
    token.lastIndex = cursor = end
  }
  return cursor ? result + text.slice(cursor) : text
}

export const speakableText = (text: string) => text
  .replace(/\u200b+/g, '')
  .replace(/^ {0,3}(?:#{1,6} +|> *|[*+-] +)/gm, '')
  .replace(/\*\*|__|~~/g, '')
  .replace(/[ \t]{2,}/g, ' ')
  .replace(/(\n *){3,}/g, '\n\n')
  .trim()

export const hasSpokenWords = (text: string) => /[\p{L}\p{N}]/u.test(text)

/** Split at nearby sentence boundaries and keep surrogate pairs intact. */
export const splitSpeechText = (text: string, limit: number): string[] => {
  limit = Math.max(2, limit)
  const parts: string[] = []
  for (let start = 0; start < text.length; ) {
    let end = start
    let boundary = start
    let wordBoundary = start
    let units = 0
    while (end < text.length) {
      const code = text.codePointAt(end) ?? 0
      units += code <= 0x7f ? 1 : 2
      if (units > limit) {
        break
      }
      const character = text[end]
      end += code > 0xffff ? 2 : 1
      if (units >= limit / 2) {
        if (/[。！？；，、.!?;,\n]/.test(character)) {
          boundary = end
        } else if (/\s/.test(character)) {
          wordBoundary = end
        }
      }
    }
    const preferred = boundary > start ? boundary : wordBoundary
    const cut = end < text.length && preferred > start ? preferred : end
    const part = text.slice(start, cut).trim()
    if (part) {
      parts.push(part)
    }
    start = cut
  }
  return parts
}
