import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getVisibleMessages } from '../../services/chat/branches.js'
import { loadSession, readSearchBatch, reportStorageError } from '../../services/chat/db.js'
import { useChatStore } from '../../services/chat/store.js'
import { beginDiagnosticOperation } from '../../services/diagnostics/log.js'
import { stripRoleMarkers } from '../../services/speech/roleMarkers.js'
import { searchText } from './searchText.js'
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

export type SessionMatches = { partial: boolean; total: number; items: MessageMatch[]; pageStarts: number[] }
export type ReadMatchPage = (id: string, start: number, signal: AbortSignal) => Promise<MessageMatch[]>

type Scan = {
  sourceKey: string
  branchRevision: number
  query: string
  matches: Map<string, SessionMatches>
  complete: boolean
  failed: boolean
}
type SearchRow = Pick<Message, 'id' | 'role' | 'createdAt'> & { paragraphs: Paragraph[] }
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

// One sequential consumer owns this decoder. Never recycle it across searches:
// cancellation must also prevent a delayed result from satisfying a new query.
const searchDecoder = (query: string, signal: AbortSignal) => {
  let worker: Worker | undefined
  let disabled = typeof Worker !== 'function'
  let pending: ((text: string | undefined) => void) | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const counters = { parserStarts: 0, parsedCount: 0, cacheHits: 0, fallbackCount: 0 }
  const finish = (text?: string) => {
    clearTimeout(timer)
    const resolve = pending
    pending = undefined
    resolve?.(text)
  }
  const stop = () => {
    worker?.terminate()
    worker = undefined
    finish()
  }
  signal.addEventListener('abort', stop, { once: true })
  const dispose = () => {
    signal.removeEventListener('abort', stop)
    stop()
  }
  const parse = async (content: string) => {
    signal.throwIfAborted()
    counters.parsedCount++
    if (!disabled) {
      try {
        if (!worker) {
          const parser = new Worker(new URL('./searchText.worker.ts', import.meta.url))
          counters.parserStarts++
          worker = parser
          parser.onmessage = (event: MessageEvent<string | null>) => {
            if (worker === parser) { finish(event.data ?? undefined) }
          }
          parser.onerror = parser.onmessageerror = () => {
            if (worker === parser) { stop() }
          }
        }
        const current = worker
        const result = await new Promise<string | undefined>((resolve) => {
          pending = resolve
          timer = setTimeout(stop, 8000)
          current.postMessage(content)
        })
        signal.throwIfAborted()
        if (result !== undefined) { return result }
      } catch {
        stop()
        signal.throwIfAborted()
      }
      // Rebuild once after a worker failure, then yield between local parses.
      if (!worker && (counters.parserStarts === 0 || counters.parserStarts >= 2)) { disabled = true }
    }
    counters.fallbackCount++
    await yieldToInput()
    signal.throwIfAborted()
    try { return searchText(content) } catch { return content }
  }
  // Formatting can join words across tags, but cannot create an absent Han
  // character unless an HTML entity supplies it. Always check such entities.
  const required = [...new Set(query.match(/[\u3400-\u9fff]/g)?.slice(0, 12))]
  const excluded = (text: string) => !text.includes('&') && required.some(c => !text.includes(c))
  return { parse, excluded, dispose, counters }
}

type Decoder = ReturnType<typeof searchDecoder>
type Paragraph = string | { source: string }
const prepare = (raw: string): Paragraph => {
  const text = stripRoleMarkers(raw)
  return /[*_\x60\\&]|\]\(|\[citation:|^ {0,3}(?:#{1,6} |~~~)/m.test(text) ? { source: text } : text
}

const searchableRows = async (session: Session, signal: AbortSignal) => {
  const rows: SearchRow[] = []
  let chars = 0
  let yieldAfter = performance.now() + SEARCH_SLICE_MS
  for (const message of getVisibleMessages(session)) {
    const { role, id, createdAt } = message
    const paragraphs: Paragraph[] = []
    if (role === 'user') {
      paragraphs.push(message.content)
    } else if (message.stopReason !== 'refusal') {
      let content = ''
      for (const block of message.blocks) {
        if (block.type === 'text' && !block.isTemplate) {
          content += block.text
        } else if (content) {
          paragraphs.push(prepare(content))
          content = ''
        }
      }
      if (content) {
        paragraphs.push(prepare(content))
      }
    }
    if (paragraphs.length) {
      rows.push({ id, role, createdAt, paragraphs })
      chars += 50 + paragraphs.reduce((sum, text) => sum + (typeof text === 'string' ? text : text.source).length, 0)
    }
    if (performance.now() > yieldAfter) {
      await yieldToInput()
      signal.throwIfAborted()
      yieldAfter = performance.now() + SEARCH_SLICE_MS
    }
  }
  return { rows, chars }
}

const findText = async (message: SearchRow, matcher: Matcher, decoder: Decoder, quick: boolean) => {
  let deferred = false
  for (const [index, part] of message.paragraphs.entries()) {
    let content: string
    if (typeof part === 'string') {
      content = part
    } else {
      if (decoder.excluded(part.source)) { continue }
      if (quick && !matcher(part.source)) {
        deferred = true
        continue
      }
      content = await decoder.parse(part.source)
      message.paragraphs[index] = content
    }
    const match = matcher(content)
    if (match) { return { content, match } }
  }
  return deferred ? 'deferred' : null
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
  // and navigation still use the same text, including literal code symbols.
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
  decoder: Decoder,
  quick: boolean,
  pageStart?: number,
  preview?: (items: MessageMatch[]) => void
): Promise<SessionMatches> => {
  const items: MessageMatch[] = []
  const pageStarts: number[] = []
  const limit = pageStart === undefined ? SEARCH_PREVIEW_SIZE : SEARCH_PAGE_SIZE
  let partial = false
  let total = 0
  let yieldAfter = performance.now() + SEARCH_SLICE_MS
  for (let index = Math.min(pageStart ?? rows.length, rows.length - 1); index >= 0 && !signal.aborted; index--) {
    const message = rows[index]
    const result = await findText(message, matcher, decoder, quick)
    if (result === 'deferred') {
      partial = true
    } else if (result) {
      // One row number per page lets older hits open without rescanning newer pages.
      if (total % SEARCH_PAGE_SIZE === 0) {
        pageStarts.push(index)
      }
      if (items.length < limit) {
        items.push(matchExcerpt(message, result.content, result.match))
        // A single conversation can take longer to scan than the rest of the
        // library. Its newest verified hits can be opened before totals settle.
        if (index > 0 && !signal.aborted) { preview?.(items) }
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
  return { total, items, pageStarts, partial }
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
    read: (id: string) => Promise<Session | undefined> = loadSession,
    decoder?: Decoder
  ) => {
    const entries = cache.current
    const updatedAt = searches.get(id)
    const saved = entries.get(id)
    const { sessionCache, streaming } = useChatStore.getState()
    const active = Boolean(streaming[id])
    if (saved && saved.updatedAt === updatedAt && saved.branchRevision === branchRevision && !active) {
      entries.delete(id)
      entries.set(id, saved)
      if (decoder) { decoder.counters.cacheHits++ }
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
    if (updatedAt !== undefined && !active && !useChatStore.getState().streaming[id] && chars <= MAX_CACHED_CHARS) {
      let used = 0
      for (const entry of entries.values()) { used += entry.chars }
      for (const [oldest, entry] of entries) {
        if (used + chars <= MAX_CACHED_CHARS && entries.size < MAX_CACHED_SESSIONS) { break }
        entries.delete(oldest)
        used -= entry.chars
      }
      entries.set(id, { updatedAt, branchRevision, rows, chars })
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
      const decoder = searchDecoder(query, signal)
      const deferred: string[] = []
      const started = performance.now()
      let firstHitMs: number | undefined
      let lastPaint = started
      let yieldAfter = lastPaint + SEARCH_SLICE_MS
      const visit = async (ids: string[], quick: boolean) => {
        // Read hits from cache before admitting new records to avoid LRU churn.
        const order = ids.filter(id => cache.current.has(id)).concat(ids.filter(id => !cache.current.has(id)))
        let records = new Map<string, () => Promise<Session>>()
        const read = async (id: string) => {
          if (!records.has(id)) {
            const { sessionCache } = useChatStore.getState()
            const batch = order.slice(index, index + 4).filter((key) =>
              !cache.current.has(key) && !Object.hasOwn(sessionCache, key))
            records = await readSearchBatch(batch, signal).catch(() => new Map())
          }
          signal.throwIfAborted()
          const unpack = records.get(id)
          records.delete(id)
          return unpack ? unpack() : loadSession(id)
        }
        let index = 0
        for (const id of order) {
          if (signal.aborted) { return }
          try {
            const rows = await readRows(id, signal, read, decoder)
            const group = await findMatches(rows, matcher, signal, decoder, quick, undefined, items => {
              const now = performance.now()
              firstHitMs ??= Math.round(now - started)
              if (matches.size && now - lastPaint < 70) { return }
              const old = matches.get(id)
              if (old && old.items.length >= items.length) { return }
              matches.set(id, { items: items.slice(), partial: true, total: items.length, pageStarts: [] })
              publish(false)
              lastPaint = now
            })
            if (signal.aborted) { return }
            if (group.partial) { deferred.push(id) }
            if (group.total) {
              firstHitMs ??= Math.round(performance.now() - started)
              matches.set(id, group)
              changed = true
            }
          } catch (error) {
            if (signal.aborted) { return }
            if (!failed) { report(error) }
            failed = true
          }
          if (changed && (matches.size === 1 || performance.now() - lastPaint >= 70)) {
            publish(false)
            lastPaint = performance.now()
          }
          if (performance.now() >= yieldAfter && !signal.aborted) {
            await yieldToInput()
            yieldAfter = performance.now() + SEARCH_SLICE_MS
          }
          index++
        }
      }
      try {
        await visit(candidates, true)
        if (changed) { publish(false) }
        if (!signal.aborted && deferred.length) { await visit(deferred, false) }
      } finally {
        decoder.dispose()
      }
      publish(true)
      let matchedMessages = 0
      for (const group of matches.values()) { matchedMessages += group.total }
      finish(signal.aborted ? 'cancelled' : failed ? 'failed' : 'completed', {
        ...decoder.counters,
        firstHitMs,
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
    const decoder = searchDecoder(query, signal)
    try {
      return (await findMatches(rows, matcher, signal, decoder, false, start)).items
    } finally {
      decoder.dispose()
    }
  }, [matcher, query, replacing, readRows])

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
