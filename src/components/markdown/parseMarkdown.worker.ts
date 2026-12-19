import { toMdAst } from '../../services/markdown/parse.js'
import type { MarkdownPatch, MarkdownRequest } from './useStreamingMarkdown.js'

let previous: string[] = []

self.onmessage = ({ data }: MessageEvent<MarkdownRequest>) => {
  try {
    const ast = toMdAst(data.content, data.options)
    if (data.expanded) {
      self.postMessage({ retained: 0, suffix: ast } satisfies MarkdownPatch)
      return
    }
    // A later definition, table delimiter or citation can change an earlier block.
    // Compare the parsed result off-thread, then transfer only changed blocks.
    const blocks = ast.children.slice(0, -1).map((block) => JSON.stringify(block))
    let retained = 0
    while (retained < blocks.length && blocks[retained] === previous[retained]) {
      retained++
    }
    const suffix = { ...ast, children: ast.children.slice(retained) }
    self.postMessage({ retained, suffix } satisfies MarkdownPatch)
    previous = blocks
  } catch {
    self.postMessage(null)
  }
}
