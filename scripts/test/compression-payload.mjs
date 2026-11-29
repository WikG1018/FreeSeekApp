/** Read summary material from either the old rolling request or an independent leaf or merge. */
export const readCompressionInput = (body) => {
  const content = body.messages?.find(({ role }) => role === 'user')?.content
  const text = Array.isArray(content) ? content.find(({ type }) => type === 'text')?.text : content
  if (typeof text !== 'string') return
  try {
    const input = JSON.parse(text)
    if (typeof input?.conversation_excerpt === 'string' || Array.isArray(input?.summaries))
      return input
  } catch {}
}
