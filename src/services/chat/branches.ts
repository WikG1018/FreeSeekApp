import type { AssistantMessage, Message, Session } from './types.js'
import { readableReply } from './readableReply.js'

// Some official histories end on an unanswered question. Preserve it as a
// stopped turn when another user question follows, including older saved chats.
const restoreUnansweredTurns = (session: Session): Session => {
  const users = new Set(session.messages.filter(m => m.role === 'user').map(m => m.id))
  const gaps = session.messages.filter(m => m.role === 'user' && m.parentId && users.has(m.parentId))
  if (!gaps.length) { return session }
  const used = new Set(session.messages.map(m => m.id))
  const replies = new Map<string, AssistantMessage>()
  let serial = 0
  for (const child of gaps) {
    let id: string
    do { id = 'unanswered-' + (++serial) } while (used.has(id))
    used.add(id)
    replies.set(child.id, {
      id, parentId: child.parentId, selectedChildId: child.id, role: 'assistant',
      model: null, createdAt: child.createdAt, prefix: false, status: 'stopped', blocks: [],
    })
  }
  const messages: Message[] = []
  for (const message of session.messages) {
    const before = replies.get(message.id)
    const after = message.selectedChildId && replies.get(message.selectedChildId)
    if (before) { messages.push(before) }
    messages.push(before || after ? {
      ...message, parentId: before?.id ?? message.parentId,
      selectedChildId: after ? after.id : message.selectedChildId,
    } : message)
  }
  return { ...session, messages }
}

/** 将线性消息列表规范化为单分支，保留消息 ID、内容及时间。 */
export const normalizeSession = (session: Session): Session => restoreUnansweredTurns(
  session.rootMessageId !== undefined
    ? session
    : {
        ...session,
        rootMessageId: session.messages[0]?.id ?? null,
        messages: session.messages.map((message, index, messages) => ({
          ...message,
          parentId: messages[index - 1]?.id ?? null,
          selectedChildId: messages[index + 1]?.id,
        })),
      }
)

const visiblePaths = new WeakMap<
  Message[],
  { rootId: string | null | undefined; path: Message[] }
>()
const present = (message: Message) =>
  message.role === 'assistant' ? readableReply(message) : message

/** 展示内容与请求上下文共用当前选中的分支路径。消息有改动时会生成新的数组。 */
export const getVisibleMessages = (
  session: Pick<Session, 'messages' | 'rootMessageId'>
): Message[] => {
  const { messages, rootMessageId } = session
  const cached = visiblePaths.get(messages)
  if (cached && cached.rootId === rootMessageId) {
    return cached.path
  }
  if (rootMessageId === undefined) {
    const path = messages.some((item) => present(item) !== item) ? messages.map(present) : messages
    visiblePaths.set(messages, { rootId: rootMessageId, path })
    return path
  }
  const byId = new Map(messages.map((message) => [message.id, message]))
  const path: Message[] = []
  let id = rootMessageId
  while (id) {
    const message = byId.get(id)
    if (!message) {
      break
    }
    path.push(present(message))
    byId.delete(id)
    id = message.selectedChildId ?? null
  }
  visiblePaths.set(messages, { rootId: rootMessageId, path })
  return path
}

export type MessageVersions = { ids: string[]; index: number }
const messageVersions = new WeakMap<Message[], {
  linear: boolean
  versions: ReadonlyMap<string, MessageVersions>
}>()

/** 一次遍历收集兄弟版本；版本列表未变化时复用旧对象与索引，避免流式正文更新重绘历史消息。 */
export const buildMessageVersions = (
  session: Session,
  previous: ReadonlyMap<string, MessageVersions>
): ReadonlyMap<string, MessageVersions> => {
  const { messages, rootMessageId } = session
  const linear = rootMessageId === undefined
  const cached = messageVersions.get(messages)
  if (cached?.linear === linear) {
    return cached.versions
  }
  const groups = new Map<string | null | undefined, string[]>()
  for (const message of messages) {
    const key = linear ? message.id : message.parentId
    const ids = groups.get(key)
    if (ids) {
      ids.push(message.id)
    } else {
      groups.set(key, [message.id])
    }
  }

  const versions = new Map<string, MessageVersions>()
  let unchanged = previous.size === messages.length
  for (const ids of groups.values()) {
    const cachedIds = previous.get(ids[0])?.ids
    const stableIds =
      cachedIds?.length === ids.length && ids.every((id, index) => id === cachedIds[index])
        ? cachedIds
        : ids
    ids.forEach((id, index) => {
      const cached = previous.get(id)
      const version =
        cached?.ids === stableIds && cached.index === index ? cached : { ids: stableIds, index }
      versions.set(id, version)
      if (version !== cached) {
        unchanged = false
      }
    })
  }
  const result = unchanged ? previous : versions
  messageVersions.set(messages, { linear, versions: result })
  return result
}

/** A streamed reply changes its body and progress without changing the conversation tree. */
export const replaceReplyBody = (session: Session, reply: AssistantMessage): Session => {
  const index = session.messages.findLastIndex(({ id }) => id === reply.id)
  if (index < 0) {
    return session
  }
  const old = session.messages[index]
  const replacement = { ...reply, parentId: old.parentId, selectedChildId: old.selectedChildId }
  const messages = session.messages.slice()
  messages[index] = replacement
  const cachedVersions = messageVersions.get(session.messages)
  if (cachedVersions) {
    messageVersions.set(messages, cachedVersions)
  }
  const cachedPath = visiblePaths.get(session.messages)
  if (cachedPath && cachedPath.rootId === session.rootMessageId) {
    const visibleIndex = cachedPath.path.lastIndexOf(present(old))
    if (visibleIndex < 0) {
      visiblePaths.set(messages, cachedPath)
    } else {
      const path = cachedPath.path.slice()
      path[visibleIndex] = readableReply(replacement)
      visiblePaths.set(messages, { rootId: cachedPath.rootId, path })
    }
  }
  return { ...session, messages }
}

/** 新消息挂在指定父节点下，并选择新分支；原节点与其后续对话保持不变。 */
export const appendBranch = (
  original: Session,
  parentId: string | null,
  messages: Message[]
): Session => {
  const session = normalizeSession(original)
  const first = messages[0]
  if (!first) {
    return session
  }
  const next = {
    ...session,
    rootMessageId: parentId === null ? first.id : session.rootMessageId,
    messages: [
      ...session.messages.map((message) =>
        message.id === parentId ? { ...message, selectedChildId: first.id } : message
      ),
      ...messages.map((message, index) => ({
        ...message,
        parentId: messages[index - 1]?.id ?? parentId,
        selectedChildId: messages[index + 1]?.id,
      })),
    ],
  }
  return first.role === 'user' && parentId && session.messages.some(m => m.id === parentId && m.role === 'user')
    ? restoreUnansweredTurns(next) : next
}

/** 切换当前路径上的兄弟版本，或展开历史停留点之后的第一层消息。 */
export const selectVersion = (original: Session, messageId: string): Session => {
  const session = normalizeSession(original)
  const message = session.messages.find((item) => item.id === messageId)
  const path = getVisibleMessages(session)
  if (!message || !(path.some((item) => item.parentId === message.parentId) ||
    (message.parentId && path.at(-1)?.id === message.parentId))) {
    return original
  }
  return {
    ...session,
    rootMessageId: message.parentId === null ? message.id : session.rootMessageId,
    messages: session.messages.map((item) =>
      item.id === message.parentId ? { ...item, selectedChildId: message.id } : item
    ),
  }
}
