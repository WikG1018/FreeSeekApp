import { createElement, memo, useMemo, type ReactNode, type Ref } from 'react'
import clsx from 'clsx'
import type {
  BlockContent,
  DefinitionContent,
  List as ListNode,
  ListItem,
  PhrasingContent,
  Root,
  Table as TableNode,
} from 'mdast'
import { CitationLink } from '../search/CitationLink.js'
import { CodeBlock } from './CodeBlock.js'
import { ImageAsLink, Link } from './Link.js'
import { InlineMath, MathBlock } from './MathFormula.js'
import { renderRevealedText } from './renderRevealedText.js'
import type { ReplyRevealRange } from './useReplyReveal.js'

const Html = memo(function Html({ value }: { value: string }) {
  if (/^<br\s*\/?>$/i.test(value)) {
    return <br />
  }
  return <span className="ds-markdown-html">{value}</span>
})

const newTextIn = (node: BlockContent | DefinitionContent | PhrasingContent | ListItem, reveal?: ReplyRevealRange[]) => {
  const first = reveal?.[0]
  if (!first) {
    return undefined
  }
  const end = node.type === 'text' && node.data?.sourceOffset !== undefined
    ? node.data.sourceOffset + node.value.length
    : node.position?.end.offset ?? -1
  return end > first.start ? reveal : undefined
}

const List = memo(function List({
  node, loading, reveal,
}: {
  node: ListNode
  loading: boolean
  reveal?: ReplyRevealRange[]
}) {
  const ListTag = node.ordered ? 'ol' : 'ul'
  return (
    <ListTag start={node.ordered ? node.start || undefined : undefined}>
      {node.children.map((child, index) => {
        // GFM: task item 的 checked 为 boolean；普通 listItem 为 null
        const checked = child.checked
        const isTaskItem = typeof checked === 'boolean'
        return (
          <li key={index} className={isTaskItem ? 'ds-markdown-task-list-item' : undefined}>
            {isTaskItem ? (
              // □ U+25A1 / ☑ U+2611
              <span className="ds-markdown-task-checkbox">{checked ? '☑  ' : '□  '}</span>
            ) : null}
            <MarkdownBlockContentOrDefinitionContent
              nodes={child.children}
              loading={loading}
              reveal={newTextIn(child, reveal)}
            />
          </li>
        )
      })}
    </ListTag>
  )
})

const Table = memo(function Table({ node, reveal }: { node: TableNode; reveal?: ReplyRevealRange[] }) {
  const columnCount = node.children[0]?.children.length
  return (
    <div className="markdown-table-wrapper">
      <table>
        {node.children[0] ? (
          <thead>
            <tr>
              {node.children[0].children.map((cell, cellIndex) => {
                return (
                  <th key={cellIndex}>
                    <MarkdownPhrasingContent nodes={cell.children} reveal={reveal} />
                  </th>
                )
              })}
            </tr>
          </thead>
        ) : null}
        {node.children[1] ? (
          <tbody>
            {node.children.slice(1).map((row, rowIndex) => {
              const curColumnCount = row.children.length || 0
              return (
                <tr key={rowIndex}>
                  {row.children.map((cell, cellIndex) => {
                    return (
                      <td key={cellIndex}>
                        <MarkdownPhrasingContent nodes={cell.children} reveal={reveal} />
                      </td>
                    )
                  })}
                  {/* 补齐到列数 */}
                  {Array.from({ length: columnCount - curColumnCount }).map((_, idx) => (
                    <td key={`ptd_${idx}`} />
                  ))}
                </tr>
              )
            })}
          </tbody>
        ) : null}
      </table>
    </div>
  )
})

const MarkdownPhrasingContent = memo(function MarkdownPhrasingContent({
  nodes,
  reveal,
}: {
  nodes: PhrasingContent[]
  reveal?: ReplyRevealRange[]
}) {
  return (
    <>
      {nodes.map((node, index) => {
        return <MarkdownPhrasingContentItem key={index} node={node} reveal={newTextIn(node, reveal)} />
      })}
    </>
  )
})

const MarkdownPhrasingContentItem = memo(function MarkdownPhrasingContentItem({
  node,
  reveal,
}: {
  node: PhrasingContent
  reveal?: ReplyRevealRange[]
}) {
  switch (node.type) {
    case 'inlineMath':
      return <InlineMath value={node.value} />
    case 'break':
      return <br />
    case 'emphasis':
      return (
        <em>
          <MarkdownPhrasingContent nodes={node.children} reveal={reveal} />
        </em>
      )
    case 'image':
      return <ImageAsLink node={node} />
    case 'html':
      return <Html value={node.value} />
    case 'inlineCode':
      return <code>{node.value}</code>
    case 'link':
      return (
        <Link node={node}>
          <MarkdownPhrasingContent nodes={node.children} reveal={reveal} />
        </Link>
      )
    case 'strong':
      return (
        <strong>
          <MarkdownPhrasingContent nodes={node.children} reveal={reveal} />
        </strong>
      )
    case 'text': {
      const sourceOffset = node.data?.sourceOffset
      if (typeof sourceOffset === 'number') {
        return <TextContent start={sourceOffset} reveal={reveal}>{node.value}</TextContent>
      }
      const start = node.position?.start.offset
      const end = node.position?.end.offset
      // Entities, escapes and transformed citations can change the source-to-text offsets.
      const mapped = start !== undefined && end === start + node.value.length ? reveal : undefined
      return <TextContent start={start ?? 0} reveal={mapped}>{node.value}</TextContent>
    }
    case 'citation':
      return <CitationLink source={node.source} />
    default:
      // 删除线、脚注、引用式链接已在解析时换成文本
      return null
  }
})

// 保留软换行和原字符位置，让同一片文字跨解析批次继续显示。
const TextContent = memo(function TextContent({
  children, start, reveal,
}: {
  children: string
  start: number
  reveal?: ReplyRevealRange[]
}) {
  const result: ReactNode[] = []
  let offset = start
  children.split(/(\r?\n)/).forEach((part, index) => {
    if (index % 2) {
      result.push(<br key={index} />)
    } else {
      result.push(<span key={index}>{renderRevealedText(part, offset, reveal)}</span>)
    }
    offset += part.length
  })
  return result
})

const MarkdownBlockContentOrDefinitionContent = memo(
  function MarkdownBlockContentOrDefinitionContent({
    nodes,
    loading,
    reveal,
  }: {
    nodes: Array<BlockContent | DefinitionContent>
    loading: boolean
    reveal?: ReplyRevealRange[]
  }) {
    return nodes.map((node, index) => {
      const next = newTextIn(node, reveal)
      switch (node.type) {
        case 'math':
          return <MathBlock key={index} value={node.value} />
        case 'thematicBreak':
          return <hr key={index} />
        case 'blockquote':
          return (
            <blockquote key={index}>
              <MarkdownBlockContentOrDefinitionContent nodes={node.children} loading={loading} reveal={next} />
            </blockquote>
          )
        case 'html':
          return <Html key={index} value={node.value} />
        case 'heading':
          return node.children.length === 0
            ? null
            : createElement(
                `h${node.depth}`,
                { key: index },
                <MarkdownPhrasingContent nodes={node.children} reveal={next} />
              )
        case 'paragraph':
          return (
            <p key={index} className="ds-markdown-paragraph">
              <MarkdownPhrasingContent nodes={node.children} reveal={next} />
            </p>
          )
        case 'code':
          return (
            <CodeBlock
              key={index}
              code={node.value}
              infostring={node.lang || 'text'}
              loading={loading}
            />
          )
        case 'table':
          return <Table node={node} key={index} reveal={next} />
        case 'list':
          return <List key={index} node={node} loading={loading} reveal={next} />
        default:
          // 脚注与定义已在解析时换成段落
          return null
      }
    })
  }
)

export const MarkdownAstRenderer = memo(function MarkdownAstRenderer({
  ast,
  className,
  loading = false,
  reveal,
  rootRef,
}: {
  ast: Root
  className?: string
  loading?: boolean
  reveal?: ReplyRevealRange[]
  rootRef?: Ref<HTMLDivElement>
}) {
  return useMemo(
    () => (
      <div ref={rootRef} className={clsx('ds-markdown', className)}>
        {/* 解析器在根节点下产出块级内容。 */}
        <MarkdownBlockContentOrDefinitionContent
          nodes={ast.children as Array<BlockContent | DefinitionContent>}
          loading={loading}
          reveal={reveal}
        />
      </div>
    ),
    [className, ast.children, loading, reveal, rootRef]
  )
})
