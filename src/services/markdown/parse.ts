import type { Node as MdAstNode, Nodes, Parent, RootContent, Root, Text } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { mathFromMarkdown } from 'mdast-util-math'
import { gfm } from 'micromark-extension-gfm'
import { math } from 'micromark-extension-llm-math'
import type { Source } from '../chat/view.js'

/** 正文里的 [citation:N]，已换成对应来源 */
export interface CitationNode extends MdAstNode {
  type: 'citation'
  source: Source
}

declare module 'mdast' {
  interface RootContentMap {
    citation: CitationNode
  }

  interface PhrasingContentMap {
    citation: CitationNode
  }

  interface TextData {
    sourceOffset?: number
  }
}

const text = (value: string): Text => ({ type: 'text', value })

const replaceCitations = (node: Text, sources: Map<number, Source>): Array<Text | CitationNode> => {
  const parts: Array<Text | CitationNode> = []
  const start = node.position?.start.offset
  const mapped = start !== undefined && node.position?.end.offset === start + node.value.length
  let cursor = 0
  const addText = (end: number) => {
    if (end > cursor) {
      const part = text(node.value.slice(cursor, end))
      if (mapped) {
        part.data = { sourceOffset: start + cursor }
      }
      parts.push(part)
    }
  }
  for (const match of node.value.matchAll(/\[citation:(\d+)\]/g)) {
    addText(match.index)
    const source = sources.get(Number(match[1]))
    if (source) {
      parts.push({ type: 'citation', source })
    }
    cursor = match.index + match[0].length
  }
  if (!cursor) {
    return [node]
  }
  addText(node.value.length)
  return parts
}

const escapePunctuation = (character: string) => /[!-/:-@[-`{-~]/.test(character)

// Supply only the missing delimiters so the Markdown parser can validate the
// caption and distinguish a pending link from literal text in code or an image.
const linkClosure = (resource: string): string | undefined => {
  if (/\r?\n[ \t]*\r?\n/.test(resource)) {
    return undefined
  }
  const angled = resource.startsWith('<')
  let depth = 0
  let index = angled ? 1 : 0
  for (; index < resource.length; index++) {
    const character = resource[index]
    if (character === '\\') {
      if (index === resource.length - 1) {
        return '\\' + (angled ? '>)' : ')'.repeat(depth + 1))
      }
      if (escapePunctuation(resource[index + 1])) {
        index++
        continue
      }
    }
    if (angled) {
      if (character === '>') {
        if (index === resource.length - 1) {
          return ')'
        }
        index++
        break
      }
      if (character === '<' || /[\r\n]/.test(character)) {
        return undefined
      }
    } else if (character === '(') {
      depth++
    } else if (character === ')') {
      if (depth === 0) {
        return undefined
      }
      depth--
    } else if (/\s/.test(character)) {
      break
    }
  }
  if (index === resource.length) {
    return angled ? '>)' : ')'.repeat(depth + 1)
  }
  if (depth || !/\s/.test(resource[index])) {
    return undefined
  }
  const title = resource.slice(index).trimStart()
  if (!title) {
    return ')'
  }
  const opener = title[0]
  if (opener !== '"' && opener !== "'" && opener !== '(') {
    return undefined
  }
  const end = opener === '(' ? ')' : opener
  for (let cursor = 1; cursor < title.length; cursor++) {
    if (title[cursor] === '\\') {
      if (cursor === title.length - 1) {
        return '\\' + end + ')'
      }
      if (escapePunctuation(title[cursor + 1])) {
        cursor++
        continue
      }
    }
    if (title[cursor] === end) {
      return title.slice(cursor + 1).trim() ? undefined : ')'
    }
  }
  return end + ')'
}

const parseMarkdown = (input: string) => fromMarkdown(input, {
  extensions: [
    // codeIndented 语法导致有前导空格的列表无法正常渲染
    { ...gfm(), disable: { null: ['codeIndented'] } },
    math({ singleDollarTextMath: true }),
  ],
  mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
})

const parseReply = (input: string) => {
  const open = input.lastIndexOf('](')
  const suffix = open >= 0 ? linkClosure(input.slice(open + 2).trimStart()) : undefined
  if (suffix) {
    const preview = parseMarkdown(input + suffix)
    let tail: Nodes | undefined = preview
    while (tail && tail.type !== 'link' && 'children' in tail) {
      tail = tail.children[tail.children.length - 1]
    }
    const start = tail?.position?.start.offset
    if (tail?.type === 'link' && start !== undefined && start < open && input[start] === '[' &&
      tail.position?.end.offset === input.length + suffix.length) {
      tail.url = ''
      tail.title = null
      return preview
    }
  }
  return parseMarkdown(input)
}

/**
 * 解析正文，并把渲染器不单独处理的节点提前换掉，渲染时无需再读原文：
 * - 传入 sources 时，[citation:N] 换成角标节点，找不到来源的直接去掉
 * - disableLink 时链接只保留文字
 * - 删除线保留原样的 ~ 定界符，脚注、引用式链接与定义显示原文
 */
export function toMdAst(
  input: string,
  { sources, disableLink, stabilizeLinks }: {
    sources: Source[] | undefined
    disableLink: boolean
    stabilizeLinks?: boolean
  }
): Root {
  const ast = stabilizeLinks ? parseReply(input) : parseMarkdown(input)
  const sourcesByIndex = sources && new Map(sources.map((source) => [source.index, source]))
  const raw = (node: Nodes) => input.slice(node.position?.start.offset, node.position?.end.offset)
  // 先处理子节点，再按需把当前节点换成若干节点
  const simplify = (node: Nodes): Nodes[] => {
    if ('children' in node) {
      ;(node as Parent).children = node.children.flatMap(simplify) as RootContent[]
    }
    switch (node.type) {
      case 'text':
        return sourcesByIndex && node.value.includes('[citation:') ? replaceCitations(node, sourcesByIndex) : [node]
      case 'link':
        return disableLink ? node.children : [node]
      case 'delete': {
        // 解析器保证首尾定界符等长
        const delimiter = raw(node).match(/^~+/)?.[0] ?? ''
        return [text(delimiter), ...node.children, text(delimiter)]
      }
      case 'footnoteReference':
      case 'imageReference':
      case 'linkReference':
        return [text(raw(node))]
      case 'footnoteDefinition':
      case 'definition':
        return [{ type: 'paragraph', children: [text(raw(node))] }]
      default:
        return [node]
    }
  }
  simplify(ast)
  return ast
}
