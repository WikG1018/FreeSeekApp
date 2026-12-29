import { registerPlugin } from '@capacitor/core'
import type { IDBPDatabase } from 'idb'
import { blobBase64 } from '../../utils/blobBase64.js'
import { createId } from '../../utils/id.js'
import { diagnosticError, logEvent, warnRecoveryFailure } from '../diagnostics/log.js'
import { useHistoryMigration } from './historyMigration.js'
import type { ChatDB } from './db.js'

type Store =
  | 'sessions'
  | 'sessionsStaging'
  | 'files'
  | 'filesStaging'
  | 'sessionSummaries'
  | 'historyState'
type Filter = string | IDBKeyRange
type Row = {
  key: string
  doc: string
  jsonBytes: number
  field: string
  mime: string
  bytes: number
}
type Result = {
  ready?: boolean
  lowSpace?: boolean
  rows?: Row[]
  more?: boolean
  count?: number
  copied?: number
  data?: string
}
type Call = Record<string, unknown>
const sql = registerPlugin<{ request(args: Call): Promise<Result> }>('ChatDatabase')
const chunkBytes = 192 * 1024
// Limit a single stalled bridge call, never the duration of an upgrade.
let migrationTx: string | undefined
const bounded = async <T>(work: Promise<T>, ms = 45_000) => {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new DOMException('Chat upgrade stalled', 'TimeoutError')),
          ms
        )
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
const request = async (args: Call) => {
  try {
    const work = sql.request(args)
    if (args.op === 'open' || (migrationTx && args.tx === migrationTx)) {
      return await bounded(work, args.op === 'commit' ? 120_000 : 45_000)
    }
    return await work
  } catch (error) {
    const code = (error as { code?: string } | null)?.code
    if (code === 'NO_SPACE') {
      throw new DOMException('Chat storage full', 'QuotaExceededError')
    }
    if (code === 'CONSTRAINT') {
      throw new DOMException('Duplicate chat key', 'ConstraintError')
    }
    throw error
  }
}

const where = (filter?: Filter, fileIndex = false): Call => {
  if (filter === undefined) {
    return {}
  }
  if (typeof filter === 'string') {
    return fileIndex ? { file: filter } : { key: filter }
  }
  if (
    fileIndex ||
    filter.lowerOpen ||
    !filter.upperOpen ||
    typeof filter.lower !== 'string' ||
    typeof filter.upper !== 'string'
  ) {
    throw new TypeError('Unsupported chat key range')
  }
  return { lower: filter.lower, upper: filter.upper }
}

// Only the three binary fields in the chat schema cross the bridge separately.
// Encode large JSON the same way, keeping every bridge call below a single cursor window.
const encode = (value: unknown) => {
  const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined
  const field = ['payload', 'blob', 'pendingOriginal'].find((key) => record?.[key] instanceof Blob)
  const blob = field && record ? (record[field] as Blob) : undefined
  const json = JSON.stringify(field ? { ...record, [field]: undefined } : value)
  if (!json) {
    throw new TypeError('Unserializable chat record')
  }
  const big = json.length > 65536 ? new Blob([json]) : undefined
  const header = {
    doc: big ? '' : json,
    jsonBytes: big?.size ?? 0,
    field: field ?? '',
    mime: blob?.type ?? '',
    bytes: blob?.size ?? 0,
  }
  return { header, body: big ? (blob ? new Blob([big, blob]) : big) : blob }
}

// An old installation can still edit or delete a chat after a failed attempt.
// Never skip a saved row on its id or length alone.
const matchesHeader = (row: Row, header: ReturnType<typeof encode>['header']) =>
  row.doc === header.doc && row.jsonBytes === header.jsonBytes && row.field === header.field &&
  row.mime === header.mime && row.bytes === header.bytes

const matchesBody = async (tx: string, store: Store, key: string, body: Blob) => {
  for (let offset = 0; offset < body.size; offset += chunkBytes) {
    const saved = await request({ tx, store, op: 'piece', key, part: offset / chunkBytes })
    if (saved.data !== (await bounded(blobBase64(body.slice(offset, offset + chunkBytes))))) {
      return false
    }
  }
  return true
}

const matchesRecord = async (
  tx: string,
  store: Store,
  key: string,
  { header, body }: ReturnType<typeof encode>
) => {
  const { rows } = await request({ tx, store, op: 'scan', key })
  const row = rows?.[0]
  return !!row && row.key === key && matchesHeader(row, header) &&
    (!body || await matchesBody(tx, store, key, body))
}

const writeRecord = async (
  tx: string,
  store: Store,
  key: string,
  value: unknown,
  add: boolean,
  migration?: { previouslyCopied: boolean }
) => {
  const encoded = encode(value)
  if (migration?.previouslyCopied && (await matchesRecord(tx, store, key, encoded))) {
    return 0
  }
  const { header, body } = encoded
  const files =
    store === 'sessionSummaries' ? (value as { fileIds?: string[] })?.fileIds : undefined
  await request({ tx, store, op: 'put', key, add, ...header, files })
  if (body) {
    for (let offset = 0; offset < body.size; offset += chunkBytes) {
      const data = await bounded(blobBase64(body.slice(offset, offset + chunkBytes)))
      await request({ tx, store, op: 'append', key, part: offset / chunkBytes, data })
    }
  }
  if (migration && !(await matchesRecord(tx, store, key, encoded))) {
    throw new Error('Chat migration readback mismatch')
  }
  return header.doc.length + (body?.size ?? 0)
}

const decode = async (tx: string, store: Store, row: Row): Promise<unknown> => {
  const size = row.jsonBytes + row.bytes
  let json = row.doc
  if (!size && !row.field) {
    return JSON.parse(json)
  }
  const parts: Uint8Array<ArrayBuffer>[] = []
  for (let offset = 0; offset < size; offset += chunkBytes) {
    const { data } = await request({
      tx,
      store,
      op: 'piece',
      key: row.key,
      part: offset / chunkBytes,
    })
    const text = atob(data ?? '')
    if (text.length !== Math.min(size - offset, chunkBytes)) {
      throw new Error('Incomplete chat chunk')
    }
    const bytes = new Uint8Array(text.length)
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = text.charCodeAt(i)
    }
    parts.push(bytes)
  }
  const body = new Blob(parts)
  if (row.jsonBytes) {
    json = await body.slice(0, row.jsonBytes).text()
  }
  const value = JSON.parse(json)
  if (row.field) {
    if (!['payload', 'blob', 'pendingOriginal'].includes(row.field)) {
      throw new Error('Invalid chat binary field')
    }
    value[row.field] = body.slice(row.jsonBytes, size, row.mime)
  }
  return value
}

async function* pages(
  tx: string,
  store: Store,
  selection: Call,
  keysOnly: boolean,
  limit?: number
) {
  let after: string | undefined
  for (;;) {
    const { rows, more } = await request({
      tx,
      store,
      op: 'scan',
      ...selection,
      keysOnly,
      after,
      limit,
    })
    if (!rows || (more && !rows.length)) {
      throw new Error('Incomplete chat page')
    }
    for (const row of rows) {
      yield row
    }
    if (!more) {
      break
    }
    after = rows[rows.length - 1].key
  }
}

// Like a browser transaction, finish after the current chain of microtasks has
// submitted all requests. A pending bridge read/write always keeps it alive.
const channel = new MessageChannel()
const idle: (() => void)[] = []
channel.port1.onmessage = () => idle.shift()?.()
let previous: Promise<unknown> = Promise.resolve()

class ChatTransaction {
  readonly id = createId()
  readonly done: Promise<void>
  readonly store?: Table
  private chain: Promise<void>
  private completed!: () => void
  private failed!: (error: unknown) => void
  private error?: unknown
  private pending = 0
  private ending = false
  private scheduled = false

  constructor(stores: Store | readonly Store[], write: boolean) {
    if (typeof stores === 'string') {
      this.store = new Table(this, stores)
    }
    this.done = new Promise<void>((resolve, reject) => {
      this.completed = resolve
      this.failed = reject
    })
    this.chain = previous
      .then(async () => {
        await request({ op: 'begin', tx: this.id, write })
      })
      .catch((error) => {
        this.error = error
      })
    previous = this.done.catch(() => {})
    this.schedule()
  }

  objectStore(store: Store) {
    return new Table(this, store)
  }

  run<T>(work: () => Promise<T>): Promise<T> {
    if (this.ending || this.error) {
      throw this.error ?? new DOMException('Transaction ended', 'TransactionInactiveError')
    }
    this.pending++
    const result = this.chain.then(() => {
      if (this.error) {
        throw this.error
      }
      return work()
    })
    this.chain = result
      .then(
        () => {},
        (error) => {
          this.error ??= error
        }
      )
      .then(() => {
        this.pending--
        this.schedule()
      })
    return result
  }

  abort() {
    if (!this.ending) {
      this.error ??= new DOMException('Transaction aborted', 'AbortError')
    }
    this.schedule()
  }

  private schedule() {
    if (this.pending || this.scheduled || this.ending) {
      return
    }
    this.scheduled = true
    idle.push(() => {
      this.scheduled = false
      if (this.pending || this.ending) {
        return
      }
      this.ending = true
      void this.chain
        .then(async () => {
          if (this.error) {
            await request({ op: 'rollback', tx: this.id }).catch((error) => warnRecoveryFailure('storage', 'history.sqlite-rollback-failed', error))
            throw this.error
          }
          await request({ op: 'commit', tx: this.id })
        })
        .then(this.completed, this.failed)
    })
    channel.port2.postMessage(0)
  }
}

class Table {
  constructor(
    private tx: ChatTransaction,
    private name: Store,
    private files = false
  ) {}
  index(name: string) {
    if (name !== 'fileIds' || this.name !== 'sessionSummaries') {
      throw new TypeError('Unknown chat index')
    }
    return new Table(this.tx, this.name, true)
  }

  private scan(filter: Filter | undefined, keys: boolean, single: boolean) {
    return this.tx.run(async () => {
      const result: unknown[] = []
      for await (const row of pages(
        this.tx.id,
        this.name,
        where(filter, this.files),
        keys,
        single ? 1 : undefined
      )) {
        const value = keys ? row.key : await decode(this.tx.id, this.name, row)
        if (single) {
          return value
        }
        result.push(value)
      }
      return single ? undefined : result
    })
  }
  get(key: Filter) {
    return this.scan(key, false, true)
  }
  getKey(key: Filter) {
    return this.scan(key, true, true)
  }
  getAll(filter?: Filter) {
    return this.scan(filter, false, false)
  }
  getAllKeys(filter?: Filter) {
    return this.scan(filter, true, false)
  }
  usagePage(ids: string[]) {
    return this.tx.run(async () => {
      const { rows, count } = await request({ op: 'usagePage', store: this.name, tx: this.tx.id, ids })
      if (!rows || !count || count > ids.length) {
        throw new Error('Incomplete usage page')
      }
      return { count, records: rows.map(row => JSON.parse(row.doc)) }
    })
  }
  // Listing, syncing or pruning files must not read a user's entire attachment library.
  fileHeaders() {
    if (this.name !== 'files' && this.name !== 'filesStaging') {
      throw new TypeError('Not an attachment table')
    }
    return this.tx.run(async () => {
      const result = []
      for await (const row of pages(this.tx.id, this.name, {}, false)) {
        const value = row.jsonBytes ? await decode(this.tx.id, this.name, row) : JSON.parse(row.doc)
        result.push({ ...value, bytes: row.field === 'blob' ? row.bytes : value.disk?.size })
      }
      return result
    })
  }
  count(filter?: Filter) {
    return this.tx.run(async () => {
      const { count } = await request({
        op: 'count',
        tx: this.tx.id,
        store: this.name,
        ...where(filter, this.files),
      })
      if (count === undefined || !Number.isSafeInteger(count)) {
        throw new Error('Invalid chat count')
      }
      return count
    })
  }
  private write(value: { id?: string }, key: string | undefined, add: boolean) {
    const id = key ?? value.id
    if (typeof id !== 'string') {
      throw new TypeError('Missing chat key')
    }
    return this.tx.run(async () => {
      await writeRecord(this.tx.id, this.name, id, value, add)
      return id
    })
  }
  put(value: { id?: string }, key?: string) {
    return this.write(value, key, false)
  }
  add(value: { id?: string }, key?: string) {
    return this.write(value, key, true)
  }
  private remove(filter?: Filter) {
    return this.tx.run(async () => {
      await request({
        tx: this.tx.id,
        store: this.name,
        op: 'remove',
        clear: filter === undefined,
        ...where(filter),
      })
    })
  }
  clear() {
    return this.remove()
  }
  delete(key: Filter) {
    return this.remove(key)
  }
  openCursor(filter?: Filter) {
    const stream = pages(this.tx.id, this.name, where(filter), false)
    const next = (): Promise<unknown> =>
      this.tx.run(async () => {
        const step = await stream.next()
        if (step.done) {
          return null
        }
        const row = step.value
        return {
          primaryKey: row.key,
          key: row.key,
          value: await decode(this.tx.id, this.name, row),
          continue: next,
          delete: () => this.delete(row.key),
        }
      })
    return next()
  }
}

// Expose only the operations db.ts uses. No global patch to indexedDB or to
// WebView databases belonging to settings, speech or diagnostics.
function adapter(version: number) {
  return {
    version,
    transaction: (stores: Store | readonly Store[], mode?: string) =>
      new ChatTransaction(stores, mode === 'readwrite'),
    async put(store: Store, value: { id?: string }, key: string) {
      const tx = new ChatTransaction(store, true)
      const result = await tx.objectStore(store).put(value, key)
      await tx.done
      return result
    },
    close() {},
  } as unknown as IDBPDatabase<ChatDB>
}

type Source = IDBPDatabase<ChatDB>
const inventory = async (source: Source, stores: readonly Store[]) => {
  const view = source.transaction(stores, 'readonly')
  const result = new Map<Store, string[]>()
  const jobs = stores.map(async (name) => {
    const table = view.objectStore(name)
    const [keys, count] = await Promise.all([table.getAllKeys(), table.count()])
    if (keys.length !== count || keys.some((key) => typeof key !== 'string')) {
      throw new Error('Incomplete source table')
    }
    result.set(name, keys)
  })
  await Promise.all([...jobs, view.done])
  return result
}

// Recheck the actual records under a write lock spanning SQLite activation.
// The source stays intact on any mismatch, interruption or lost acknowledgement.
const activateVerifiedCopy = async (
  source: Source,
  stores: readonly Store[],
  original: Map<Store, string[]>,
  nativeTx: string,
  counts: Partial<Record<Store, number>>
) => {
  const tx = source.transaction(stores, 'readwrite')
  void tx.done.catch(() => {})
  // IndexedDB commits when its last pending request finishes. While waiting
  // for the bridge, keep a single lightweight key read pending and resume
  // within an IndexedDB callback so the same transaction can still be used.
  const withinTransaction = async <T>(operation: Promise<T>) => {
    let done = false
    const finish = () => { done = true }
    void operation.then(finish, finish)
    do {
      await bounded(tx.objectStore('historyState').getKey('confirmedEmpty'))
    } while (!done)
    return operation
  }
  let activated = false
  try {
    for (const store of stores) {
      const table = tx.objectStore(store)
      const remaining = new Set(original.get(store))
      const changed = () => Object.assign(new Error('Changed migration record'), { code: 'RETRY' })
      if (remaining.size !== await bounded(table.count())) { throw changed() }
      // Fetch bounded pages of SQLite headers instead of crossing the bridge
      // once per small row. Source reads themselves keep the transaction alive.
      let after: string | undefined
      while (remaining.size) {
        const { rows, more } = await withinTransaction(request({ tx: nativeTx, store, op: 'scan', after }))
        if (!rows?.length) { throw changed() }
        for (const row of rows) {
          if (!remaining.delete(row.key)) { throw changed() }
          const value = await bounded(table.get(row.key))
          if (value === undefined) { throw changed() }
          const { header, body } = encode(value)
          if (!matchesHeader(row, header) ||
            (body && !await withinTransaction(matchesBody(nativeTx, store, row.key, body)))) {
            throw changed()
          }
        }
        if (!!more !== (remaining.size > 0)) { throw changed() }
        after = rows[rows.length - 1].key
      }
    }
    await withinTransaction(request({ op: 'commit', tx: nativeTx, counts }))
    activated = true
    if ([...original.values()].some(keys => keys.length)) {
      await bounded(Promise.all(stores.map(async name => tx.objectStore(name).clear())))
    }
    await bounded(tx.done)
  } catch (error) {
    try {
      tx.abort()
    } catch {
      /* already aborted */
    }
    await bounded(tx.done).catch(() => {})
    if (!activated) { throw error }
    logEvent('storage', 'history.sqlite-source-retained', diagnosticError(error), 'warn')
  }
}

const transient = (error: unknown) => {
  const code = (error as { code?: string } | null)?.code
  return (
    code === 'BUSY' ||
    code === 'RETRY' ||
    (error instanceof DOMException &&
      ['AbortError', 'TimeoutError', 'UnknownError', 'InvalidStateError'].includes(error.name))
  )
}
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const openStore = async () => {
  const { ready, lowSpace } = await request({ op: 'open' })
  if (typeof ready !== 'boolean') {
    throw new Error('Unknown native chat database state')
  }
  return { ready, lowSpace }
}

const pendingRecords = async (tx: string, stores: readonly Store[], count: number) => {
  const previous = new Map<Store, Set<string>>()
  let found = 0
  for (const store of stores) {
    const ids = new Set<string>()
    if (count) {
      for await (const row of pages(tx, store, {}, true)) {
        ids.add(row.key)
      }
    }
    previous.set(store, ids)
    found += ids.size
  }
  if (found !== count) {
    throw new Error('Incomplete checkpoint inventory')
  }
  return previous
}

// SQLite holds private, verified batches with ready=0. The whole source remains
// authoritative and untouched until one final activation has been read back.
const copyHistory = async (
  tx: string,
  legacy: Source,
  stores: readonly Store[],
  original: Map<Store, string[]>
) => {
  const total = [...original.values()].reduce((sum, keys) => sum + keys.length, 0)
  const { copied = 0 } = await request({ op: 'begin', migrate: true, tx })
  const prior = await pendingRecords(tx, stores, copied)
  let resumed = 0
  for (const [store, keys] of original) {
    const seen = prior.get(store)
    if (seen?.size) {
      resumed += keys.filter((key) => seen.has(key)).length
    }
  }
  if (
    (prior.get('sessions')?.size ?? 0) + (prior.get('sessionsStaging')?.size ?? 0) > 0 &&
    !original.get('sessions')?.length &&
    !original.get('sessionsStaging')?.length &&
    (await legacy.get('historyState', 'confirmedEmpty')) !== true
  ) {
    throw new Error('Source history disappeared while upgrading')
  }
  useHistoryMigration.setState({ total, processed: resumed, resumed, rechecking: resumed > 0 })
  logEvent('storage', 'history.sqlite-migration-started', { total, previousCount: resumed })
  let processed = resumed
  let checked = 0
  let reused = 0
  let batch = 0
  let batchBytes = 0
  let lastCheckpoint = performance.now()
  let updated = lastCheckpoint
  const counts: Partial<Record<Store, number>> = {}
  for (const store of stores) {
    const keys = original.get(store)
    const pending = prior.get(store)
    if (!keys || !pending) {
      throw new Error('Incomplete migration source')
    }
    counts[store] = keys.length
    for (const key of keys) {
      const value = await bounded(legacy.get(store, key))
      if (value === undefined) {
        throw new Error('Missing source record')
      }
      const previouslyCopied = pending.delete(key)
      const bytes = await writeRecord(tx, store, key, value, !previouslyCopied, {
        previouslyCopied,
      })
      if (bytes) {
        batch++
        batchBytes += bytes
      } else {
        reused++
      }
      if (previouslyCopied) {
        checked++
      } else {
        processed++
      }
      if (
        batch &&
        (batch >= 16 || batchBytes >= 2 * 1024 * 1024 || performance.now() - lastCheckpoint > 800)
      ) {
        await request({ op: 'checkpoint', tx })
        lastCheckpoint = performance.now()
        batch = batchBytes = 0
      }
      if (
        (previouslyCopied && checked === resumed) ||
        (!previouslyCopied && (processed === total || performance.now() - updated >= 65))
      ) {
        updated = performance.now()
        useHistoryMigration.setState({ processed, rechecking: checked < resumed })
      }
    }
  }
  // Never revive rows actually removed from the original during a fallback.
  // Discard stale checkpoint keys only in the final atomic publication.
  for (const [store, unused] of prior) {
    for (const key of unused) {
      await request({ tx, op: 'remove', store, key })
    }
    if ((await request({ op: 'count', tx, store })).count !== counts[store]) {
      throw new Error('Chat migration count mismatch')
    }
  }
  return { counts, reused, processed }
}

export const openAndroidHistory = async (
  legacyOpen: () => Promise<Source>,
  stores: readonly Store[],
  version: number
): Promise<Source> => {
  const database = adapter(version)
  const started = performance.now()
  let legacy: Source | undefined
  let show: ReturnType<typeof setTimeout> | undefined
  let canUseLegacy = false
  let stage = 'open'
  useHistoryMigration.setState({
    phase: 'idle',
    lowSpace: false,
    processed: 0,
    total: 0,
    resumed: 0,
    rechecking: false,
    verified: false,
  })
  try {
    for (let attempt = 0; ; attempt++) {
      const tx = createId()
      migrationTx = tx
      let startedCopy = false
      try {
        canUseLegacy = false
        stage = 'open'
        const store = await openStore()
        if (store.ready) {
          legacy?.close()
          logEvent('storage', 'history.sqlite-active')
          return database
        }
        show ??= setTimeout(() => useHistoryMigration.setState({ phase: 'copying' }), 450)
        canUseLegacy = true
        stage = 'source'
        legacy ??= await legacyOpen()
        if (store.lowSpace) {
          throw new DOMException('Chat storage full', 'QuotaExceededError')
        }
        const original = await bounded(inventory(legacy, stores))
        startedCopy = true
        canUseLegacy = false
        stage = 'copy'
        const result = await copyHistory(tx, legacy, stores, original)
        stage = 'activate'
        await activateVerifiedCopy(legacy, stores, original, tx, result.counts)
        if (result.processed) { useHistoryMigration.setState({ verified: true }) }
        legacy.close()
        logEvent('storage', 'history.sqlite-migration-completed', {
          processed: result.processed,
          previousCount: result.reused,
          elapsedMs: Math.round(performance.now() - started),
        })
        return database
      } catch (error) {
        if (startedCopy) {
          await request({ op: 'rollback', tx }).catch((error) => warnRecoveryFailure('storage', 'history.sqlite-rollback-failed', error))
          // Lost bridge acknowledgement: ask SQLite which side actually committed.
          // No answer is never permission to write to the old store.
          const failedStage = stage
          stage = 'verify-activation'
          if ((await openStore()).ready) {
            legacy?.close()
            useHistoryMigration.setState({ verified: true })
            logEvent('storage', 'history.sqlite-activation-confirmed')
            return database
          }
          stage = failedStage
          canUseLegacy = true
        }
        if (attempt >= 2 || !transient(error)) {
          throw error
        }
        if (error instanceof DOMException && error.name === 'InvalidStateError') {
          legacy?.close()
          legacy = undefined
        }
        logEvent(
          'storage',
          'history.sqlite-migration-retry',
          { stage, attempt: attempt + 1, ...diagnosticError(error) },
          'warn'
        )
        await delay(attempt ? 650 : 180)
      }
    }
  } catch (error) {
    const lowSpace = error instanceof DOMException && error.name === 'QuotaExceededError'
    logEvent(
      'storage',
      'history.sqlite-migration-failed',
      {
        stage,
        lowSpace,
        fallback: canUseLegacy && !!legacy,
        processed: useHistoryMigration.getState().processed,
        elapsedMs: Math.round(performance.now() - started),
        ...diagnosticError(error),
      },
      'error'
    )
    if (!canUseLegacy || !legacy) {
      legacy?.close()
      useHistoryMigration.setState({ phase: 'blocked', lowSpace })
      throw error
    }
    useHistoryMigration.setState({ phase: 'legacy', lowSpace })
    return legacy
  } finally {
    migrationTx = undefined
    clearTimeout(show)
  }
}
