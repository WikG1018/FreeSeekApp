import type { Nodes } from 'mdast'
import { toMdAst } from '../../services/markdown/parse.js'

// Keep inline siblings contiguous, just like the DOM range used for highlighting.
// Code literals are already unwrapped by the Markdown parser.
const visibleText = (node: Nodes): string => {
  if (node.type === 'image') {
    return node.url || (node.alt ?? '')
  }
  if (node.type === 'break') {
    return '\n'
  }
  if ('value' in node) {
    return node.value
  }
  if (!('children' in node)) {
    return ''
  }
  const inline = ['paragraph', 'heading', 'strong', 'emphasis', 'link', 'tableCell'].includes(node.type)
  return node.children.map(visibleText).join(inline ? '' : '\n')
}

export const searchText = (source: string) => visibleText(toMdAst(source, { sources: [], disableLink: true }))

// Repeated reports and revised versions often contain the same paragraphs.
// Keep this cache private to one search worker. Only split at a blank line
// before an unindented paragraph or heading. Fences, HTML, math and reference
// definitions can reach across blank lines and must use the full parser.
export const createSearchTextDecoder = () => {
  const cache = new Map<string, string>()
  let chars = 0
  const decode = (part: string) => {
    const cached = cache.get(part)
    if (cached !== undefined) { return cached }
    const value = searchText(part)
    const size = part.length + value.length
    if (size <= 32_768) {
      // Some engines retain the source behind a slice. Limit the number
      // of distinct slices as well as the decoded character count.
      for (const [old, text] of cache) {
        if (cache.size < 64 && chars + size <= 256 * 1024) { break }
        cache.delete(old)
        chars -= old.length + text.length
      }
      cache.set(part, value)
      chars += size
    }
    return value
  }
  return (source: string) => {
    if (source.length < 4096 || source.length > 131_072 || /^\s|[\r`~<[$\\]/.test(source)) {
      return searchText(source)
    }
    const chunks: string[] = []
    let start = 0
    for (const boundary of source.matchAll(/\n\n(?=[\p{L}#])/gu)) {
      if (boundary.index - start < 1536) { continue }
      chunks.push(decode(source.slice(start, boundary.index)))
      start = boundary.index + 2
    }
    chunks.push(decode(source.slice(start)))
    return chunks.join('\n')
  }
}
