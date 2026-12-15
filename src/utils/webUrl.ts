/** 只允许打开网页。服务商、导入记录与正文的链接和站点图标遵守同一规则。 */
export const httpLink = (value: string | null | undefined): string | undefined => {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value.trim())) {
    return undefined
  }
  try {
    const url = new URL(value)
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) {
      return url.href
    }
  } catch {
    // 格式错误的地址仅展示文字。
  }
  return undefined
}
