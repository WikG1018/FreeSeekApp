import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getVisibleMessages } from '../../services/chat/branches.js'
import { loadSession, reportStorageError } from '../../services/chat/db.js'
import { useChatStore } from '../../services/chat/store.js'
import { beginDiagnosticOperation } from '../../services/diagnostics/log.js'
import { stripRoleMarkers } from '../../services/speech/roleMarkers.js'
import type { Message, Session, SessionSummary } from '../../services/chat/types.js'

export const SEARCH_PREVIEW_SIZE = 2
export const SEARCH_PAGE_SIZE = 12
const MAX_CACHED_CHARS = 4 * 1024 * 1024
const MAX_CACHED_SESSIONS = 120
const SEARCH_SLICE_MS = 8

export type MessageMatch = {
  messageId: string
  role: Message['role']
  createdAt: number
  before: string
  keyword: string
  after: string
}

export type SessionMatches = { total: number; items: MessageMatch[] }
export type ReadMatchPage = (id: string, offset: number, signal: AbortSignal) => Promise<MessageMatch[]>

type Scan = {
  sourceKey: string
  branchRevision: number
  query: string
  matches: Map<string, SessionMatches>
  complete: boolean
  failed: boolean
}
type SearchRow = Pick<Message, 'id' | 'role' | 'createdAt'> & { paragraphs: string[] }
type SearchCacheEntry = { stamp: string; rows: SearchRow[]; chars: number }

const makeMatcher = (keyword: string) =>
  new RegExp(keyword.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&'), 'iu')

const yieldToInput = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

const searchableRows = async (session: Session, signal: AbortSignal) => {
  const rows: SearchRow[] = []
  let chars = 0
  let yieldAfter = performance.now() + SEARCH_SLICE_MS
  for (const message of getVisibleMessages(session)) {
    const { role, id, createdAt } = message
    const paragraphs = role === 'user' ? [message.content] : message.stopReason === 'refusal'
      ? []
      : message.blocks.flatMap((block) => block.type === 'text' && !block.isTemplate
        ? [stripRoleMarkers(block.text)] : [])
    if (paragraphs.length) {
      rows.push({ id, role, createdAt, paragraphs })
      chars += 50 + paragraphs.reduce((sum, text) => sum + text.length, 0)
    }
    if (performance.now() > yieldAfter) {
      await yieldToInput()
      signal.throwIfAborted()
      yieldAfter = performance.now() + SEARCH_SLICE_MS
    }
  }
  return { rows, chars }
}

const findText = (message: SearchRow, matcher: RegExp) => {
  for (const content of message.paragraphs) {
    const match = matcher.exec(content)
    if (match) {
      return { content, match }
    }
  }
  return null
}

const matchExcerpt = (message: SearchRow, content: string, match: RegExpExecArray): MessageMatch => {
  const start = Math.max(0, match.index - 12)
  const matchEnd = match.index + match[0].length
  const end = Math.min(content.length, matchEnd + 56)
  return {
    messageId: message.id,
    role: message.role,
    createdAt: message.createdAt,
    before: (start > 0 ? '…' : '') + content.slice(start, match.index).replace(/\s+/g, ' '),
    keyword: match[0].slice(0, 96).replace(/\s+/g, ' '),
    after: match[0].length > 96
      ? '…'
      : content.slice(matchEnd, end).replace(/\s+/g, ' ') + (end < content.length ? '…' : ''),
  }
}

const readSessionForSearch = (id: string) => {
  const cache = useChatStore.getState().sessionCache
  return Object.hasOwn(cache, id) ? cache[id] : loadSession(id)
}

const findMatches = async (
  rows: SearchRow[],
  matcher: RegExp,
  signal: AbortSignal,
  offset: number,
  limit: number,
  countAll: boolean
): Promise<SessionMatches> => {
  if (signal.aborted) {
    return { total: 0, items: [] }
  }
  const items: MessageMatch[] = []
  let total = 0
  let yieldAfter = performance.now() + SEARCH_SLICE_MS
  for (let index = rows.length - 1; index >= 0 && !signal.aborted; index--) {
    const message = rows[index]
    const result = findText(message, matcher)
    if (result) {
      if (total >= offset && items.length < limit) {
        items.push(matchExcerpt(message, result.content, result.match))
      }
      total++
      if (!countAll && items.length === limit) {
        break
      }
    }
    if (performance.now() > yieldAfter) {
      await yieldToInput()
      yieldAfter = performance.now() + SEARCH_SLICE_MS
    }
  }
  return { total, items }
}

export const useSessionSearch = (sessions: SessionSummary[], query: string, active: boolean) => {
  const [scan, setScan] = useState<Scan | null>(null)
  const [attempt, setAttempt] = useState(0)
  const replacing = useChatStore((state) => state.importingHistory)
  const ready = useChatStore((state) => state.ready)
  const branchRevision = useChatStore((state) => state.historyBranchRevision)
  const streaming = useChatStore((state) => state.streaming)
  const cache = useRef(new Map<string, SearchCacheEntry>())
  const previousStreaming = useRef(streaming)
  const completedScan = useRef<Scan>()
  const matcher = useMemo(() => (query ? makeMatcher(query) : null), [query])
  // Sorting, pinning and filling missing type metadata do not change the messages.
  const sourceKey = useMemo(
    () => (matcher ? JSON.stringify(sessions.map(({ id, updatedAt }) => [id, updatedAt])) : ''),
    [sessions, matcher]
  )
  const searches = useMemo(
    () => (sourceKey ? new Map(JSON.parse(sourceKey) as [string, number][]) : new Map<string, number>()),
    [sourceKey]
  )
  const readRows = useCallback(async (id: string, signal: AbortSignal) => {
    const entries = cache.current
    const stamp = JSON.stringify([searches.get(id), branchRevision])
    const saved = entries.get(id)
    entries.delete(id)
    const active = Boolean(useChatStore.getState().streaming[id])
    if (saved?.stamp === stamp && !active) {
      entries.set(id, saved)
      return saved.rows
    }
    const session = await readSessionForSearch(id)
    signal.throwIfAborted()
    if (!session) {
      throw Error('Search session could not be read')
    }
    const { rows, chars } = await searchableRows(session, signal)
    signal.throwIfAborted()
    if (!active && !useChatStore.getState().streaming[id] && chars <= MAX_CACHED_CHARS) {
      entries.set(id, { stamp, rows, chars })
      let capacity = [...entries.values()].reduce((sum, entry) => sum + entry.chars, 0)
      for (const [key, entry] of entries) {
        if (entries.size <= MAX_CACHED_SESSIONS && capacity <= MAX_CACHED_CHARS) {
          break
        }
        entries.delete(key)
        capacity -= entry.chars
      }
    }
    return rows
  }, [branchRevision, searches])

  useEffect(() => {
    if (replacing) {
      cache.current.clear()
    }
    if (replacing || streaming !== previousStreaming.current) {
      completedScan.current = undefined
    }
    for (const id of [...Object.keys(previousStreaming.current), ...Object.keys(streaming)]) {
      cache.current.delete(id)
    }
    previousStreaming.current = streaming
    if (!matcher || replacing || !ready || searches.size === 0) {
      setScan(null)
      return
    }
    if (!active) {
      return
    }
    const previous = completedScan.current
    if (previous?.sourceKey === sourceKey && previous.branchRevision === branchRevision && previous.query === query) {
      setScan(previous)
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    let failed = false
    let changed = false
    let matchedMessages = 0
    const matches = new Map<string, SessionMatches>()
    const candidates =
      previous && previous.sourceKey === sourceKey && previous.branchRevision === branchRevision &&
      query.length > previous.query.length && query.startsWith(previous.query)
        ? [...previous.matches.keys()]
        : [...searches.keys()]
    const report = reportStorageError('search conversation')
    const publish = (complete: boolean) => {
      if (!signal.aborted) {
        const snapshot = { sourceKey, branchRevision, query, matches: new Map(matches), failed, complete }
        setScan(snapshot)
        if (complete && !failed && !Object.keys(streaming).length) {
          completedScan.current = snapshot
        }
        changed = false
      }
    }
    const search = async () => {
      const finish = beginDiagnosticOperation('search', 'history', { sessionCount: candidates.length })
      // Read one session at a time and keep only the two previews per session.
      let index = 0
      for (const id of candidates) {
        if (signal.aborted) {
          break
        }
        try {
          const rows = await readRows(id, signal)
          const group = await findMatches(rows, matcher, signal, 0, SEARCH_PREVIEW_SIZE, true)
          if (group.total && !signal.aborted) {
            matches.set(id, group)
            matchedMessages += group.total
            changed = true
          }
        } catch (error) {
          if (!failed && !signal.aborted) {
            report(error)
          }
          failed = true
        }
        if (changed && (index === 0 || index % 24 === 23)) {
          publish(false)
        }
        if (index % 24 === 23) {
          await yieldToInput()
        }
        index++
      }
      publish(true)
      finish(signal.aborted ? 'cancelled' : failed ? 'failed' : 'completed', {
        matchedSessionCount: matches.size,
        matchedMessageCount: matchedMessages,
      })
    }
    const timer = window.setTimeout(() => void search(), 160)
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [active, matcher, ready, replacing, searches, sourceKey, branchRevision, query, streaming, attempt, readRows])

  const readPage: ReadMatchPage = useCallback(async (id, offset, signal) => {
    if (!matcher || signal.aborted || replacing) {
      return []
    }
    const rows = await readRows(id, signal)
    return (await findMatches(rows, matcher, signal, offset, SEARCH_PAGE_SIZE, false)).items
  }, [matcher, replacing, readRows])

  const current = scan?.query === query && scan.sourceKey === sourceKey &&
    scan.branchRevision === branchRevision && !replacing ? scan : null
  const matches = current?.matches
  const filtered = useMemo(
    () =>
      matcher
        ? sessions.filter(({ id, title }) => matcher.test(title) || matches?.has(id))
        : sessions,
    [sessions, matcher, matches]
  )
  return {
    sessions: filtered,
    matches,
    readPage,
    searching: Boolean(matcher && (!ready || replacing || (sessions.length > 0 && !current?.complete))),
    failed: current?.failed ?? false,
    retry: () => {
      setScan(null)
      setAttempt((value) => value + 1)
    },
  }
}
