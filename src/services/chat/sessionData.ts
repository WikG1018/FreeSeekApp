import type { AssistantMessage, FileAttachment, Message, Session } from './types.js'
import { settleReply } from './reply.js'
import type { VoiceRole } from '../speech/roleMarkers.js'
import type { OfficeReceipt } from '../tasks/officeReceipt.js'

/** Retain the completed trace but never leave an executable job on a stopped task. */
export const clearStoppedJob = (reply: AssistantMessage): AssistantMessage => {
  const task = reply.task
  const run = task?.run
  if (!task || run?.status !== 'stopped' || !(task.pendingMcp || task.pendingRuntime ||
    run.requestInFlight || run.pendingQuestion || run.retryAt || run.background || run.foregroundTool)) {
    return reply
  }
  return {
    ...reply,
    task: {
      ...task, pendingRuntime: undefined, pendingMcp: undefined,
      run: { ...run, requestInFlight: false, pendingQuestion: undefined, retryAt: undefined,
        foregroundTool: undefined, background: false },
    },
  }
}

/** Inherited replies are frozen history. Never poll, resume or publish a live job from a snapshot. */
export const freezeInheritedMessage = (message: Message, at: number): Message => {
  if (message.role === 'user') { return message }
  const partial = message.status === 'pending' || message.status === 'streaming'
  const reply = partial ? settleReply(message, 'stopped', at) : message
  const task = reply.task
  const run = task?.run
  if (!task || !(run || task.pendingMcp || task.pendingRuntime || task.artifactSyncPending)) {
    return reply
  }
  return {
    ...reply, nativeActivity: undefined,
    task: {
      ...task, pendingRuntime: undefined, pendingMcp: undefined, artifactSyncPending: undefined,
      run: run && {
        ...run, status: run.status === 'completed' ? 'completed' : 'stopped',
        requestInFlight: false, pendingQuestion: undefined, retryAt: undefined, foregroundTool: undefined, background: false,
      },
    },
  }
}

export const settleStoredHistory = (session: Session): Session => {
  const inherited = session.inherited
  const messages = session.messages.map(m => m.role === 'assistant' ? clearStoppedJob(m) : m)
  return {
    ...session, messages,
    ...(inherited && { inherited: {
      ...inherited, messages: inherited.messages.map(m => freezeInheritedMessage(m, session.createdAt)),
    } }),
  }
}

export const messageFiles = (message: Message): FileAttachment[] =>
  message.role === 'user' ? message.files : (message.task?.artifacts ?? [])

/** 本会话和继承快照共用附件生命周期与重传规则。 */
export const allSessionMessages = (session: Session): Message[] => [
  ...(session.inherited?.messages ?? []),
  ...session.messages,
]

export const sessionOriginalIds = (session: Session): string[] => [
  ...new Set([
    ...allSessionMessages(session).flatMap((message) => messageFiles(message).map(({ id }) => id)),
    ...(session.voiceRoles ?? []).flatMap((role) =>
      role.voiceSample ? [role.voiceSample.id] : []
    ),
    ...(session.inherited?.voiceRoles ?? []).flatMap((role) =>
      role.voiceSample ? [role.voiceSample.id] : []
    ),
  ]),
]

export const mapSessionMessages = (
  session: Session,
  map: (message: Message) => Message
): Session => ({
  ...session,
  messages: session.messages.map(map),
  ...(session.inherited
    ? { inherited: { ...session.inherited, messages: session.inherited.messages.map(map) } }
    : {}),
})

export const mapSessionFileIds = (session: Session, mapId: (id: string) => string): Session => {
  let changed = false
  const mapFiles = <T extends FileAttachment>(files: T[]) =>
    files.map((file) => {
      const id = mapId(file.id)
      if (id === file.id) {
        return file
      }
      changed = true
      return { ...file, id }
    })
  const mapped = mapSessionMessages(session, (message) => {
    if (message.role === 'user' && message.files.length) {
      return { ...message, files: mapFiles(message.files) }
    }
    if (message.role === 'assistant' && message.task) {
      const artifacts = mapFiles(message.task.artifacts).map((file) => {
        const receipt = file.officeReceipt
        if (!receipt) {
          return file
        }
        const sources = receipt.sources.map((source) => ({
          ...source,
          fileId: mapId(source.fileId),
        })) as OfficeReceipt['sources']
        if (sources.every((s, i) => s.fileId === receipt.sources[i].fileId)) {
          return file
        }
        changed = true
        return { ...file, officeReceipt: { ...receipt, sources } }
      })
      const usedPackages = message.task.usedPackages?.map((entry) => {
        const fileId = mapId(entry.fileId)
        if (fileId === entry.fileId) {
          return entry
        }
        changed = true
        return { ...entry, fileId }
      })
      return { ...message, task: { ...message.task, artifacts, usedPackages } }
    }
    return message
  })
  const mapRoles = (roles?: VoiceRole[]) =>
    roles?.map((role) => {
      if (!role.voiceSample) {
        return role
      }
      const id = mapId(role.voiceSample.id)
      if (id === role.voiceSample.id) {
        return role
      }
      changed = true
      return { ...role, voiceSample: { ...role.voiceSample, id } }
    })
  const voiceRoles = mapRoles(mapped.voiceRoles)
  const inheritedRoles = mapRoles(mapped.inherited?.voiceRoles)
  return changed
    ? {
        ...mapped,
        ...(voiceRoles && { voiceRoles }),
        ...(mapped.inherited &&
          inheritedRoles && {
            inherited: { ...mapped.inherited, voiceRoles: inheritedRoles },
          }),
      }
    : session
}
