import { createSearchTextDecoder } from './searchText.js'

const searchText = createSearchTextDecoder()

// Do not transfer Markdown trees, source locations or formatting metadata.
self.onmessage = (event: MessageEvent<string>) => {
  try {
    self.postMessage(searchText(event.data))
  } catch {
    self.postMessage(null)
  }
}
