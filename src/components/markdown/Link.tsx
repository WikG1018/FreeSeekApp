import type { Image, Link as LinkNode } from 'mdast'
import { memo, type ReactNode } from 'react'
import { httpLink } from '../../utils/webUrl.js'

const sanitizeUrl = (value: string) => {
  const url = value.trim()
  // 仅为省略协议的域名补全 HTTPS，不能把其他协议改写成可点击的网址。
  if (/^(?:[\w-]+\.)+[\w-]+(?::\d+)?(?:[/?#]|$)/u.test(url)) {
    return httpLink('https://' + url)
  }
  return httpLink(url.startsWith('//') ? 'https:' + url : url)
}

export const Link = memo(function Link({
  node,
  children,
}: {
  node: LinkNode
  children: ReactNode
}) {
  if (node.url.startsWith('#') || node.url.startsWith('mailto:')) {
    return children
  }
  // 流式生成未完成时保留标签位置，地址校验通过后才可点击。
  const href = sanitizeUrl(node.url)
  return (
    <a href={href} title={node.title || undefined} target="_blank" rel="noreferrer">
      {children}
    </a>
  )
})

/** Markdown 图片显示为指向图片地址的链接 */
export function ImageAsLink({ node }: { node: Image }) {
  const url = sanitizeUrl(node.url)
  if (!url) {
    return node.alt ?? null
  }
  return (
    <a href={url} title={node.title ?? ''} target="_blank" rel="noreferrer">
      {url}
    </a>
  )
}
