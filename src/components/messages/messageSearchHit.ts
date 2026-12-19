// The search drawer shows a short excerpt. Locate the original, case-preserving
// match in rendered text without inserting nodes into React's Markdown tree.
const findHit = (body: Element, text: string) => {
  const start = body.textContent?.indexOf(text) ?? -1
  if (start < 0) {
    return
  }
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  const range = new Range()
  let offset = 0
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const next = offset + (node.nodeValue?.length ?? 0)
    if (start >= offset && start < next) {
      range.setStart(node, start - offset)
    }
    if (start + text.length <= next) {
      range.setEnd(node, start + text.length - offset)
      return range
    }
    offset = next
  }
  return undefined
}

export const revealSearchHit = (
  message: HTMLElement,
  text: string,
  align: (top: number) => void
) => {
  const body = message.querySelector('[data-message-share-body]')
  if (!body) {
    return
  }
  const highlights = globalThis.CSS?.highlights
  const name = 'freeseek-search-hit'
  let highlight: Highlight | undefined
  let observer: MutationObserver | undefined
  let timer: number | undefined
  const clear = () => {
    observer?.disconnect()
    clearTimeout(timer)
    if (highlight && highlights?.get(name) === highlight) {
      highlights.delete(name)
    }
  }
  const locate = () => {
    if (body.querySelector('[data-formatting]')) {
      return
    }
    clear()
    const range = findHit(body, text)
    const rect = range?.getClientRects()[0]
    if (range && rect?.height) {
      align(rect.top)
      if (highlights && typeof Highlight === 'function') {
        highlight = new Highlight(range)
        highlights.set(name, highlight)
        timer = window.setTimeout(clear, 4_000)
      }
    }
  }
  if (body.querySelector('[data-formatting]')) {
    // The long reply is being parsed off the main thread. Never chase its
    // completion after the reader scrolls, navigates or opens a different hit.
    observer = new MutationObserver(locate)
    observer.observe(body, { attributes: true, attributeFilter: ['data-formatting'], childList: true, subtree: true })
    timer = window.setTimeout(clear, 10_000)
  } else {
    locate()
  }
  return clear
}
