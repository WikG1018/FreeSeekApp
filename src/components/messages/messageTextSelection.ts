import { Capacitor, registerPlugin } from '@capacitor/core'

type MenuAnchor = { id: string; x: number; y: number }
export const nativeMessageText = registerPlugin<{
  wordBounds(args: { text: string; offset: number }): Promise<{ start: number; end: number }>
  presentCopyMenu(args: MenuAnchor & { copyLabel: string }): Promise<{ result: 'copied' | 'dismissed' | 'unavailable' }>
  moveCopyMenu(args: MenuAnchor): Promise<void>
  dismissCopyMenu(args: { id: string }): Promise<void>
}>('MessageText')

// DOM caret offsets are UTF-16 offsets. Keep both halves of a character when hit-testing.
const characterRange = (node: Text, index: number) => {
  if (index < 0 || index >= node.length) {
    return
  }
  const unit = node.data.charCodeAt(index)
  const start = unit >= 0xdc00 && unit <= 0xdfff && index > 0 ? index - 1 : index
  const range = document.createRange()
  range.setStart(node, start)
  range.setEnd(node, start + ((node.data.codePointAt(start) ?? 0) > 0xffff ? 2 : 1))
  return range
}

const wordAt = (character: Range) => {
  const node = character.startContainer as Text
  const index = character.startOffset
  if (!character.toString().trim()) {
    return
  }
  if (typeof Intl.Segmenter === 'function') {
    const words = new Intl.Segmenter(document.documentElement.lang || undefined, {
      granularity: 'word',
    }).segment(node.data)
    const word = words.containing(index)
    if (word) {
      let start = word.index
      let end = word.index + word.segment.length
      // Dictionaries also split short terms such as 北门. Join an isolated pair of
      // single Han characters, while leaving longer runs adjustable from one character.
      const singleHan = (at: number) =>
        /^[\u3400-\u9fff]$/.test(words.containing(at)?.segment ?? '')
      if (singleHan(index)) {
        const left = singleHan(start - 1)
        const right = singleHan(end)
        if (left && !right && !singleHan(start - 2)) {
          start--
        }
        if (right && !left && !singleHan(end + 1)) {
          end++
        }
      }
      character.setStart(node, start)
      character.setEnd(node, end)
    }
  } else {
    // Older Android WebViews still offer the browser's dictionary-based word boundaries.
    const expanded = character.cloneRange() as Range & { expand?: (unit: string) => void }
    expanded.expand?.('word')
    if (
      expanded.startContainer === node &&
      expanded.endContainer === node &&
      expanded.toString().trim()
    ) {
      return expanded
    }
  }
  return character
}

export const messageInteractive =
  'a, button, input, textarea, select, [role="button"], [contenteditable="true"]'

type Caret = { node: Text; offset: number }
const directCaret = (body: HTMLElement, x: number, y: number): Caret | undefined => {
  const modern = document.caretPositionFromPoint?.(x, y)
  const legacy = modern ? null : document.caretRangeFromPoint?.(x, y)
  const node = modern?.offsetNode ?? legacy?.startContainer
  const offset = modern?.offset ?? legacy?.startOffset
  return node instanceof Text &&
    offset !== undefined &&
    body.contains(node) &&
    !node.parentElement?.closest(messageInteractive)
    ? { node, offset }
    : undefined
}

/** Browsers can return the paragraph element, a control, or no caret in line-end whitespace. */
export const messageCaretAtPoint = (body: HTMLElement, x: number, y: number): Caret | undefined => {
  const direct = directCaret(body, x, y)
  if (direct && direct.node.data.trim()) {
    for (const index of [direct.offset, direct.offset - 1]) {
      const rect = characterRange(direct.node, index)?.getBoundingClientRect()
      if (rect && rect.height && y >= rect.top && y <= rect.bottom) {
        return direct
      }
    }
  }
  // Only inspect rendered line boxes on a miss. Ordinary handle moves use the native caret.
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  const measure = document.createRange()
  let nearest: { node: Text; rect: DOMRect; dx: number; dy: number } | undefined
  for (let entry = walker.nextNode(); entry; entry = walker.nextNode()) {
    const node = entry as Text
    if (!node.data.trim() || node.parentElement?.closest(messageInteractive)) {
      continue
    }
    measure.selectNodeContents(node)
    for (const rect of measure.getClientRects()) {
      if (!rect.width || !rect.height) {
        continue
      }
      const dy = Math.max(0, rect.top - y, y - rect.bottom)
      const dx = Math.max(0, rect.left - x, x - rect.right)
      if (!nearest || dy < nearest.dy || (dy === nearest.dy && dx < nearest.dx)) {
        nearest = { node, rect, dx, dy }
      }
    }
  }
  if (!nearest) {
    return
  }
  const { node, rect } = nearest
  const projected = directCaret(
    body,
    Math.min(rect.right - 0.5, Math.max(rect.left + 0.5, x)),
    rect.top + rect.height / 2
  )
  if (projected && projected.node.data.trim()) {
    return projected
  }
  const rtl = getComputedStyle(node.parentElement ?? body).direction === 'rtl'
  return { node, offset: x < rect.left + rect.width / 2 !== rtl ? 0 : node.length }
}

export const messageWordAtPoint = (body: HTMLElement, x: number, y: number) => {
  const previouslySelectable = body.hasAttribute('data-message-native-selection')
  body.setAttribute('data-message-native-selection', '')
  try {
    const caret = messageCaretAtPoint(body, x, y)
    if (!caret) {
      return
    }
    const { node, offset } = caret
    for (const index of [offset, offset - 1]) {
      const glyph = characterRange(node, index)
      if (!glyph) {
        continue
      }
      const rect = glyph.getBoundingClientRect()
      if (
        rect.width > 0 &&
        x >= rect.left &&
        x <= rect.right &&
        y >= rect.top &&
        y <= rect.bottom
      ) {
        const word = wordAt(glyph)
        if (word) {
          return word
        }
      }
    }
    // Prefer a word near the insertion point to trailing spaces or standalone punctuation.
    for (let distance = 0; distance < node.length; distance++) {
      for (const index of [offset - 1 - distance, offset + distance]) {
        if (index < 0 || index >= node.length || /[\s\p{P}]/u.test(node.data[index])) {
          continue
        }
        const glyph = characterRange(node, index)
        if (glyph) {
          return wordAt(glyph)
        }
      }
    }
    const fallback = characterRange(node, Math.max(0, Math.min(offset, node.length - 1)))
    return fallback && wordAt(fallback)
  } finally {
    if (!previouslySelectable) {
      body.removeAttribute('data-message-native-selection')
    }
  }
}

export const refineAndroidWord = async (range: Range) => {
  const node = range.startContainer
  if (
    !(node instanceof Text) ||
    !/^[\u3400-\u9fff]$/.test(range.toString()) ||
    Capacitor.getPlatform() !== 'android' ||
    !Capacitor.isPluginAvailable('MessageText')
  ) {
    return range
  }
  const offset = range.startOffset
  const left = Math.max(0, offset - 64)
  const text = node.data.slice(left, offset + 65)
  try {
    const bounds = await nativeMessageText.wordBounds({ text, offset: offset - left })
    if (
      node.isConnected &&
      node.data.slice(left, left + text.length) === text &&
      bounds.start >= 0 &&
      bounds.start <= offset - left &&
      bounds.end > offset - left &&
      bounds.end <= text.length
    ) {
      range.setStart(node, left + bounds.start)
      range.setEnd(node, left + bounds.end)
    }
  } catch {
    // The original visible character remains a usable starting point.
  }
  return range
}

export const firstMessageWord = (body: HTMLElement) => {
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  for (let entry = walker.nextNode(); entry; entry = walker.nextNode()) {
    const node = entry as Text
    if (node.parentElement?.closest(messageInteractive)) {
      continue
    }
    const range = characterRange(node, node.data.search(/\S/))
    if (range && range.getBoundingClientRect().width > 0) {
      return wordAt(range)
    }
  }
  return undefined
}
