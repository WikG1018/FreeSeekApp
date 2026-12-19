import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getVisibleMessages } from '../../services/chat/branches.js'
import { loadSession, readSearchBatch, reportStorageError } from '../../services/chat/db.js'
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
  matchedText: string
  keyword: string
  after: string
}

export type SessionMatches = { total: number; items: MessageMatch[]; pageStarts: number[] }
export type ReadMatchPage = (id: string, start: number, signal: AbortSignal) => Promise<MessageMatch[]>

type Scan = {
  sourceKey: string
  branchRevision: number
  query: string
  matches: Map<string, SessionMatches>
  complete: boolean
  failed: boolean
}
type SearchRow = Pick<Message, 'id' | 'role' | 'createdAt'> & { paragraphs: string[] }
type SearchCacheEntry = { updatedAt: number; branchRevision: number; rows: SearchRow[]; chars: number }

// Most Chinese queries need no case folding. Literal lookup also avoids
// compiling an unbounded regular expression when an entire article is pasted.
const makeMatcher = (keyword: string) => {
  const lower = keyword.toLowerCase()
  const cased = lower !== keyword.toUpperCase()
  if (cased && keyword.length <= 4096) {
    const pattern = new RegExp(keyword.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&'), 'iu')
    return (text: string) => {
      const hit = pattern.exec(text)
      return hit ? { index: hit.index, text: hit[0] } : null
    }
  }
  return (text: string) => {
    if (text.length < keyword.length) {
      return null
    }
    const folded = cased ? text.toLowerCase() : text
    // Case mapping can expand a Unicode character. Keep source offsets exact.
    const index = folded.length === text.length && lower.length === keyword.length
      ? folded.indexOf(lower) : text.indexOf(keyword)
    return index < 0 ? null : { index, text: cased ? text.slice(index, index + keyword.length) : keyword }
  }
}
type Matcher = ReturnType<typeof makeMatcher>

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

const findText = (message: SearchRow, matcher: Matcher) => {
  for (const content of message.paragraphs) {
    const match = matcher(content)
    if (match) {
      return { content, match }
    }
  }
  return null
}

const matchExcerpt = (message: SearchRow, content: string, match: { index: number; text: string }): MessageMatch => {
  // Leave room for the hit itself even in a narrow sidebar.
  let start = Math.max(0, match.index - 7)
  if (start && /[\udc00-\udfff]/.test(content[start])) {
    start--
  }
  const matchEnd = match.index + match.text.length
  const end = Math.min(content.length, matchEnd + 56)
  // Avoid carrying the next heading or list marker into the preview. Search
  // and navigation still use the original text, including literal symbols.
  const tail = content.slice(matchEnd, end)
  const following = message.role === 'assistant'
    ? tail.replace(/\n[ \t]{0,3}(?:#{1,6}|[-+*>])[ \t]+/g, '\n')
    : tail
  return {
    messageId: message.id,
    role: message.role,
    createdAt: message.createdAt,
    before: (start > 0 ? '…' : '') + content.slice(start, match.index).replace(/\s+/g, ' '),
    matchedText: match.text,
    keyword: match.text.slice(0, 96).replace(/\s+/g, ' '),
    after: match.text.length > 96
      ? '…'
      : following.replace(/\s+/g, ' ') + (end < content.length ? '…' : ''),
  }
}

const findMatches = async (
  rows: SearchRow[],
  matcher: Matcher,
  signal: AbortSignal,
  pageStart?: number
): Promise<SessionMatches> => {
  const items: MessageMatch[] = []
  const pageStarts: number[] = []
  const limit = pageStart === undefined ? SEARCH_PREVIEW_SIZE : SEARCH_PAGE_SIZE
  let total = 0
  let yieldAfter = performance.now() + SEARCH_SLICE_MS
  for (let index = Math.min(pageStart ?? rows.length, rows.length - 1); index >= 0 && !signal.aborted; index--) {
    const message = rows[index]
    const result = findText(message, matcher)
    if (result) {
      // One row number per page lets older hits open without rescanning newer pages.
      if (total % SEARCH_PAGE_SIZE === 0) {
        pageStarts.push(index)
      }
      if (items.length < limit) {
        items.push(matchExcerpt(message, result.content, result.match))
      }
      total++
      if (pageStart !== undefined && items.length === limit) {
        break
      }
    }
    if (performance.now() > yieldAfter) {
      await yieldToInput()
      yieldAfter = performance.now() + SEARCH_SLICE_MS
    }
  }
  return { total, items, pageStarts }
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
  const searching = Boolean(matcher)
  // Sorting, pinning and filling missing type metadata do not change the messages.
  const sourceKey = useMemo(
    () => (searching ? JSON.stringify(sessions.map(({ id, updatedAt }) => [id, updatedAt])) : ''),
    [sessions, searching]
  )
  const searches = useMemo(
    () => (sourceKey ? new Map(JSON.parse(sourceKey) as [string, number][]) : new Map<string, number>()),
    [sourceKey]
  )
  const readRows = useCallback(async (
    id: string,
    signal: AbortSignal,
    read: (id: string) => Promise<Session | undefined> = loadSession
  ) => {
    const entries = cache.current
    const updatedAt = searches.get(id)
    const saved = entries.get(id)
    const { sessionCache, streaming } = useChatStore.getState()
    const active = Boolean(streaming[id])
    if (saved && saved.updatedAt === updatedAt && saved.branchRevision === branchRevision && !active) {
      return saved.rows
    }
    entries.delete(id)
    const session = Object.hasOwn(sessionCache, id) ? sessionCache[id] : await read(id)
    signal.throwIfAborted()
    if (!session) {
      throw Error('Search session could not be read')
    }
    const { rows, chars } = await searchableRows(session, signal)
    signal.throwIfAborted()
    // A sequential scan must not evict the very next rows it needs to read.
    if (updatedAt !== undefined && !active && !useChatStore.getState().streaming[id] &&
      entries.size < MAX_CACHED_SESSIONS && chars <= MAX_CACHED_CHARS) {
      const used = [...entries.values()].reduce((sum, entry) => sum + entry.chars, 0)
      if (used + chars <= MAX_CACHED_CHARS) {
        entries.set(id, { updatedAt, branchRevision, rows, chars })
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
    for (const [id, entry] of cache.current) {
      if (entry.branchRevision !== branchRevision || entry.updatedAt !== searches.get(id)) {
        cache.current.delete(id)
      }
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
      // Keep a bounded lookahead, and unpack just the current record. If a batch
      // is unavailable, retry individually (including loadSession's cursor fallback).
      let index = 0
      let records = new Map<string, () => Promise<Session>>()
      const read = async (id: string) => {
        if (!records.has(id)) {
          const { sessionCache } = useChatStore.getState()
          const ids = candidates.slice(index, index + 4).filter((key) =>
            !cache.current.has(key) && !Object.hasOwn(sessionCache, key))
          records = await readSearchBatch(ids, signal).catch(() => new Map())
        }
        signal.throwIfAborted()
        const unpack = records.get(id)
        records.delete(id)
        return unpack ? unpack() : loadSession(id)
      }
      let yieldAfter = performance.now() + SEARCH_SLICE_MS
      for (const id of candidates) {
        if (signal.aborted) {
          break
        }
        try {
          const rows = await readRows(id, signal, read)
          const group = await findMatches(rows, matcher, signal)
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
        if (performance.now() >= yieldAfter && !signal.aborted) {
          await yieldToInput()
          yieldAfter = performance.now() + SEARCH_SLICE_MS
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

  const readPage: ReadMatchPage = useCallback(async (id, start, signal) => {
    if (!matcher || signal.aborted || replacing) {
      return []
    }
    const rows = await readRows(id, signal)
    return (await findMatches(rows, matcher, signal, start)).items
  }, [matcher, replacing, readRows])

  const current = scan?.query === query && scan.sourceKey === sourceKey &&
    scan.branchRevision === branchRevision && !replacing ? scan : null
  const matches = current?.matches
  const filtered = useMemo(
    () =>
      matcher
        ? sessions.filter(({ id, title }) => matches?.has(id) || matcher(title))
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
