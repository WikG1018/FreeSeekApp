import { openDB, type DBSchema } from 'idb'
import { archiveFingerprint, exportOne, importOne, inventory } from './archive.js'
import { check, deferredConversation, fail, hash, hexId, isObject, randomId, requireSync } from './common.js'
import type { SyncOptions, SyncReport } from './types.js'

type Clock = Record<string, number>
export type Version = { id: string; token: string; clock: Clock }
type RecordState = { revision: string; version: Version }
type Source<T> = { version: Version; ref: T }

interface Catalogue extends DBSchema {
  settings: { key: string; value: string }
  sessions: { key: string; value: RecordState }
}

const conflictId = async (id: string, token: string) =>
  (await hash('FreeSeek/copy/' + id + '/' + token)).slice(0, 32)

// Old conflict copies have no embedded origin. Only a matching ledger token
// can prove that the deterministic copy ID came from this conversation.
export const priorUsageOrigins = async (
  sessions: readonly { id: string; createdAt: number; usageOriginId?: string }[],
  signal?: AbortSignal
) => {
  const result = new Map<string, string>()
  const candidates = sessions.filter(s => !s.usageOriginId && hexId(s.id))
  if (!candidates.length || !indexedDB.databases ||
    !(await indexedDB.databases()).some(db => db.name === 'freeseek-device-sync')) { return result }
  const byTime = new Map<number, typeof sessions[number][]>()
  for (const session of sessions) {
    const group = byTime.get(session.createdAt) ?? []
    group.push(session)
    byTime.set(session.createdAt, group)
  }
  const db = await openDB<Catalogue>('freeseek-device-sync', undefined, {
    upgrade(_db, _old, _next, tx) { tx.abort() },
  })
  try {
    for (const copy of candidates) {
      signal?.throwIfAborted()
      const group = byTime.get(copy.createdAt)
      // Avoid a quadratic scan when an imported batch shares a timestamp.
      if (!group || group.length < 2 || group.length > 64) { continue }
      const row = await db.get('sessions', copy.id)
      if (row?.version.id !== copy.id || !hexId(row.version.token)) { continue }
      for (const source of group) {
        if (source.id !== copy.id && await conflictId(source.id, row.version.token) === copy.id) {
          result.set(copy.id, source.usageOriginId ?? source.id)
          break
        }
      }
    }
  } finally {
    db.close()
  }
  return result
}

const bound = 50_000
const validId = (id: unknown): id is string =>
  typeof id === 'string' && !!id.length && id.length <= 512 && !id.includes('\0')

export const parseVersion = (value: unknown): Version => {
  requireSync(isObject(value) && validId(value.id) && hexId(value.token) && isObject(value.clock))
  const keys = Object.keys(value.clock)
  requireSync(keys.length > 0 && keys.length <= 256)
  const clock: Clock = {}
  for (const site of keys) {
    const counter = value.clock[site]
    requireSync(hexId(site) && typeof counter === 'number' && Number.isSafeInteger(counter) && counter > 0)
    clock[site] = counter
  }
  return { id: value.id, token: value.token, clock }
}

const covers = (left: Clock, right: Clock) =>
  Object.entries(right).every(([site, count]) => (left[site] ?? 0) >= count)
const union = (left: Clock, right: Clock) => {
  const merged = { ...left }
  for (const [site, count] of Object.entries(right)) {
    merged[site] = Math.max(merged[site] ?? 0, count)
  }
  requireSync(Object.keys(merged).length <= 256, 'SYNC_TOO_LARGE')
  return merged
}

export const sameVersion = (a: Version, b: Version) =>
  a.token === b.token && covers(a.clock, b.clock) && covers(b.clock, a.clock)

export const openCatalogue = async ({ signal, onProgress, automatic }: SyncOptions, report: SyncReport) => {
  const background = automatic ? signal : undefined
  check(signal)
  onProgress({ phase: 'comparing' })
  const sessions = await inventory()
  requireSync(sessions.length <= bound, 'SYNC_TOO_LARGE')
  check(signal)
  // Only opaque IDs and revisions belong in the sync ledger, never text or credentials.
  const db = await openDB<Catalogue>('freeseek-device-sync', 1, {
    upgrade(db) {
      db.createObjectStore('settings')
      db.createObjectStore('sessions')
    },
  }).catch(() => fail('SYNC_STORAGE'))
  const state = new Map<string, RecordState>()
  const postponed = new Set<string>()
  const defer = (id: string) => {
    if (!postponed.has(id)) { report.skipped++ }
    postponed.add(id)
  }
  const known = new Set<string>()
  let site: string
  try {
    const tx = db.transaction(['sessions', 'settings'], 'readwrite')
    const settings = tx.objectStore('settings')
    const records = tx.objectStore('sessions')
    const [savedSite, entries] = await Promise.all([settings.get('site'), records.getAll()])
    site = savedSite ?? randomId()
    const previous = new Map(entries.map(row => [row.version.id, row]))
    for (const id of previous.keys()) { known.add(id) }
    const writes: Promise<unknown>[] = []
    if (!savedSite) { writes.push(settings.put(site, 'site')) }
    for (const { id, revision } of sessions) {
      const existing = previous.get(id)
      if (existing && existing.revision === revision) {
        state.set(id, existing)
        continue
      }
      const clock = { ...existing?.version.clock }
      clock[site] = (clock[site] ?? 0) + 1
      const row = { revision, version: { id, token: randomId(), clock } }
      writes.push(records.put(row, id))
      state.set(id, row)
      known.add(id)
    }
    await Promise.all([...writes, tx.done])
  } catch {
    db.close()
    return fail('SYNC_STORAGE')
  }

  const store = async (version: Version, revision: string) => {
    const row = { revision, version }
    await db.put('sessions', row, version.id).catch(() => fail('SYNC_STORAGE'))
    state.set(version.id, row)
    known.add(version.id)
  }

  const read = (version: Version) => {
    check(signal)
    const row = state.get(version.id)
    requireSync(row?.version.token === version.token, 'SYNC_CHANGED')
    return exportOne(version.id, row.revision)
  }

  // Merge concurrent edits without using wall clocks. A deterministic extra ID
  // keeps retries idempotent even if power is lost between copying and replacing.
  const merge = async <T>(incoming: Source<T>[], fetch: (ref: T) => Promise<Blob>) => {
    const groups = new Map<string, Source<T>[]>()
    for (const source of incoming) {
      const { id } = source.version
      const group = groups.get(id) ?? []
      group.push(source)
      groups.set(id, group)
    }
    requireSync(groups.size <= bound, 'SYNC_TOO_LARGE')
    const jobs: { id: string; heads: Source<T | null>[] }[] = []
    for (const [id, group] of groups) {
      const local = state.get(id)
      // Deletions stay local. A previously seen chat must not silently come back.
      if (!local && known.has(id)) { continue }
      const byToken = new Map<string, Source<T | null>>()
      if (local) { byToken.set(local.version.token, { version: local.version, ref: null }) }
      for (const source of group) {
        const { version } = source
        const present = byToken.get(version.token)
        if (present) {
          present.version = { ...version, clock: union(present.version.clock, version.clock) }
        } else {
          byToken.set(version.token, { ...source })
        }
      }
      const all = [...byToken.values()]
      const heads = all.filter(a => !all.some(b => a !== b && covers(b.version.clock, a.version.clock)
        && !covers(a.version.clock, b.version.clock)))
      if (heads.length === 1 && local && sameVersion(local.version, heads[0].version)) { continue }
      // Token order must be independent of the user's locale and numeric collation.
      heads.sort((a, b) => a.version.token < b.version.token ? -1 : 1)
      jobs.push({ id, heads })
    }
    // New copies precede replacements, including copies created on a peer.
    jobs.sort((a, b) => Number(state.has(a.id)) - Number(state.has(b.id)))
    const total = jobs.length
    let completed = 0
    const missingTokens = new Set<string>()
    for (const { id, heads } of jobs) {
      check(signal)
      const local = state.get(id)
      const missingCopy = local && postponed.size > 0 && (missingTokens.has(local.version.token) ||
        postponed.has(await conflictId(id, local.version.token)))
      if (postponed.has(id) || missingCopy) {
        defer(id)
        continue
      }
      // Hold at most this conversation's competing versions. A LAN peer offers each once.
      const cached = new Map<string, Blob>()
      const load = async (source: Source<T | null>) => {
        const { token } = source.version
        const blob = cached.get(token)
        if (blob) { return blob }
        onProgress({ phase: 'receiving', completed, total })
        const file = source.ref === null ? await read(source.version) : await fetch(source.ref)
        check(signal)
        cached.set(token, file)
        return file
      }
      try {
        const [winner, ...others] = heads
        let clock = winner.version.clock
        let keep = winner.ref === null
        if (others.length) {
          // Two devices may have imported the same ZIP independently. Compare full
          // contents including originals before making a copy or replacing anything.
          const fingerprint = await archiveFingerprint(await load(winner))
          const seen = new Set([fingerprint])
          for (const other of others) {
            clock = union(clock, other.version.clock)
            const file = await load(other)
            const value = await archiveFingerprint(file)
            if (other.ref === null && value === fingerprint) { keep = true }
            if (seen.has(value)) { continue }
            seen.add(value)
            const copyId = await conflictId(id, other.version.token)
            const copy = { ...other.version, id: copyId }
            const old = state.get(copyId)
            check(signal)
            if (old) {
              if (!covers(old.version.clock, copy.clock)) {
                const actual = await archiveFingerprint(await read(old.version))
                requireSync(actual === await archiveFingerprint(file, copyId), 'SYNC_CHANGED')
                await store(copy, old.revision)
              }
              continue
            }
            requireSync(!known.has(copyId), 'SYNC_CHANGED')
            onProgress({ phase: 'saving', completed, total })
            await store(copy, await importOne(file, id, copyId, null, background))
            report.copies++
            if (other.ref !== null) { report.received++ }
          }
        }
        const version = { ...winner.version, clock }
        if (keep && local) {
          await store(version, local.revision)
        } else {
          const file = await load(winner)
          check(signal)
          onProgress({ phase: 'saving', completed, total })
          const revision = await importOne(file, id, id, local?.revision ?? null, background)
          await store(version, revision)
          report.received++
        }
      } catch (error) {
        if (!deferredConversation(error)) { throw error }
        // A new conflict copy shares its token with the replaced original.
        // Keep that original in place while unrelated chats continue.
        if (!local) {
          for (const head of heads) { missingTokens.add(head.version.token) }
        }
        defer(id)
      }
      completed++
    }
  }
  return {
    site,
    read,
    merge,
    defer,
    list: () => [...state.values()].map(row => row.version).filter(version => !postponed.has(version.id)),
    close: () => db.close(),
  }
}

export type LocalCatalogue = Awaited<ReturnType<typeof openCatalogue>>
