import { createId } from '../../utils/id.js'
import { translate } from '../../i18n/index.js'
import { logEvent } from '../diagnostics/log.js'
import * as db from './db.js'
import { toSessionSummary, type Session } from './types.js'
import type { SyncActionsContext } from './store.js'

export const createSyncActions = (context: SyncActionsContext) => {
  const {
    get,
    deletingSessions,
    unsavedSessions,
    pendingFiles,
    queueAdmissions,
    queueWrites,
    contextWrites,
    flushChatUpdates,
    getSession,
    getStreamController,
    settleAdmittedDraft,
    draftForSave,
    set,
    sortSessions,
    resyncSessions,
  } = context

  /** 同步只接收已保存且没有待写操作的会话。 */
  const conversationBusyForSync = (id: string) => {
    const state = get()
    return (
      deletingSessions.has(id) ||
      unsavedSessions.has(id) ||
      pendingFiles.has(id) ||
      queueAdmissions.has(id) ||
      queueWrites.has(id) ||
      contextWrites.has(id) ||
      !!state.sendQueues.get(id)?.saved ||
      Object.hasOwn(state.streaming, id) ||
      Object.hasOwn(state.sessionSaveErrors, id) ||
      Object.hasOwn(state.compressing, id) ||
      Object.hasOwn(state.manualCompression, id)
    )
  }

  const unsavedChatSnapshot = () => {
    flushChatUpdates()
    const sessions: Session[] = []
    const originals = new Map<string, Blob>()
    for (const id of new Set([...Object.keys(get().sessionSaveErrors), ...unsavedSessions])) {
      const session = getSession(id)
      if (session) {
        sessions.push(session)
        for (const file of pendingFiles.get(id) ?? []) {
          if ('blob' in file) {
            originals.set(file.id, file.blob)
          }
        }
      }
    }
    return { sessions, originals }
  }

  /** Save a divergent window under a new id, only on explicit request. */
  const keepConflictingChats = () =>
    db.withHistoryReplacement(async (): Promise<number | false> => {
      if (get().importingHistory) {
        return false
      }
      flushChatUpdates()
      let missing = 0
      for (const [id, reason] of Object.entries(get().sessionSaveErrors)) {
        if (reason !== 'conflict') {
          continue
        }
        const session = getSession(id)
        if (!session || getStreamController(id) || deletingSessions.has(id)) {
          return false
        }
        const copy = {
          ...session,
          id: createId(),
          title: translate('conflictingChatCopy', {
            title: session.title || translate('untitledChat'),
          }),
        }
        const missingOriginals = await db.saveSessionCopy(copy, pendingFiles.get(id))
        missing += missingOriginals
        const current = getSession(id) === session
        if (current) {
          pendingFiles.delete(id)
          unsavedSessions.delete(id)
          settleAdmittedDraft(session, draftForSave(id))
        }
        set((state) => {
          return {
            sessions: sortSessions([toSessionSummary(copy), ...state.sessions]),
            activeId: current && state.activeId === id ? copy.id : state.activeId,
            sessionCache: {
              ...(current
                ? Object.fromEntries(
                    Object.entries(state.sessionCache).filter(([key]) => key !== id)
                  )
                : state.sessionCache),
              [copy.id]: copy,
            },
            sessionSaveErrors: current
              ? Object.fromEntries(
                  Object.entries(state.sessionSaveErrors).filter(([key]) => key !== id)
                )
              : state.sessionSaveErrors,
          }
        })
        logEvent('storage', 'history.conflicting-copy-saved', {
          sessionId: copy.id,
          missingOriginals,
        })
        if (!current) {
          return false
        }
      }
      await resyncSessions()
      return missing
    })

  return { conversationBusyForSync, unsavedChatSnapshot, keepConflictingChats }
}
