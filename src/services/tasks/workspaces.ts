import { openDB, type DBSchema } from 'idb'
import { create } from 'zustand'
import { createId } from '../../utils/id.js'
import { logEvent } from '../diagnostics/log.js'
import {
  patchProject,
  projectInstructionNames,
  validateProject,
  validProjectPath,
  workspaceLimits,
  type SourceProject,
} from './projectFiles.js'

export type Workspace = {
  id: string
  name: string
  fileCount: number
  createdAt: number
  updatedAt: number
  revision: number
  firstRevision?: number
  source?: { repository: string; revision: string }
  pendingHistoryImport?: string
}

export type WorkspaceChange = {
  path: string
  before: string | null
  after: string | null
}

type ChangeKind = 'patch' | 'import' | 'restore'
export type WorkspaceRevision = {
  workspaceId: string
  revision: number
  createdAt: number
  kind: ChangeKind
  changes: WorkspaceChange[]
  operation?: string
}

export type WorkspaceRevisionSummary = Pick<
  WorkspaceRevision,
  'workspaceId' | 'revision' | 'createdAt' | 'kind'
> & { fileCount: number }

const summarizeRevision = ({
  workspaceId,
  revision,
  createdAt,
  kind,
  changes,
}: WorkspaceRevision): WorkspaceRevisionSummary => ({
  workspaceId,
  revision,
  createdAt,
  kind,
  fileCount: changes.length,
})

type WorkspaceFile = { workspaceId: string; path: string; text: string }
interface WorkspaceDb extends DBSchema {
  workspaces: { key: string; value: Workspace }
  files: {
    key: [string, string]
    value: WorkspaceFile
    indexes: { workspace: string }
  }
  revisions: { key: [string, number]; value: WorkspaceRevision }
  revisionSummaries: { key: [string, number]; value: WorkspaceRevisionSummary }
}

const database = () =>
  openDB<WorkspaceDb>('freeseek-workspaces', 2, {
    upgrade(db, oldVersion, _newVersion, tx) {
      if (oldVersion === 0) {
        db.createObjectStore('workspaces', { keyPath: 'id' })
        db.createObjectStore('files', { keyPath: ['workspaceId', 'path'] }).createIndex(
          'workspace',
          'workspaceId'
        )
        db.createObjectStore('revisions', { keyPath: ['workspaceId', 'revision'] })
      }
      const summaries = db.createObjectStore('revisionSummaries', {
        keyPath: ['workspaceId', 'revision'],
      })
      if (oldVersion === 1) {
        void (async () => {
          try {
            const revisions = tx.objectStore('revisions')
            for (
              let cursor = await revisions.openCursor();
              cursor;
              cursor = await cursor.continue()
            ) {
              await summaries.add(summarizeRevision(cursor.value))
            }
          } catch {
            tx.abort()
          }
        })()
      }
    },
    blocking(_current, _blocked, event) {
      const db = event.target as IDBDatabase
      db.close()
      connection = undefined
    },
    terminated() {
      connection = undefined
    },
  })
let connection: ReturnType<typeof database> | undefined
const open = () =>
  (connection ??= database().catch((error: unknown) => {
    connection = undefined
    throw error
  }))

export const useWorkspaces = create<{ items: Workspace[] }>(() => ({ items: [] }))
const byTime = (left: Workspace, right: Workspace) => right.updatedAt - left.updatedAt
const receive = (workspace: Workspace) =>
  useWorkspaces.setState(({ items }) => ({
    items: [...items.filter(({ id }) => id !== workspace.id), ...(workspace.pendingHistoryImport ? [] : [workspace])].sort(byTime),
  }))

export const refreshWorkspaces = async () => {
  const items = (await (await open()).getAll('workspaces'))
    .filter((workspace) => !workspace.pendingHistoryImport)
    .sort(byTime)
  useWorkspaces.setState({ items })
  return items
}

export const getWorkspace = async (id: string) => (await open()).get('workspaces', id)
const projectFiles = (files: WorkspaceFile[]): SourceProject =>
  files.map(({ path, text }) => ({ path, text }))

export const readWorkspace = async (id: string, only?: string) => {
  const tx = (await open()).transaction(['workspaces', 'files'])
  const [workspace, files] = await Promise.all([
    tx.objectStore('workspaces').get(id),
    only
      ? tx
          .objectStore('files')
          .get([id, only])
          .then((found) => (found ? [found] : []))
      : tx.objectStore('files').index('workspace').getAll(id),
  ])
  await tx.done
  return workspace && { workspace, files: projectFiles(files) }
}

/** Fetch just instruction files on the path, in a single snapshot of the selected workspace. */
export const readWorkspaceRules = async (id: string, path: string) => {
  if (path && !validProjectPath(path.replace(/\/$/, ''))) { return [] }
  const parts = path.split('/').slice(0, -1)
  const paths = ['']
  for (const part of parts) {
    paths.push(paths[paths.length - 1] + part + '/')
  }
  const tx = (await open()).transaction('files')
  const entries = await Promise.all(paths.flatMap(dir =>
    projectInstructionNames.map(name => tx.store.get([id, dir + name]))))
  await tx.done
  return projectFiles(entries.filter((file): file is WorkspaceFile => !!file))
}

const revisionRange = (id: string) => IDBKeyRange.bound([id, 0], [id, Infinity])

export const workspaceRevisions = async (id: string, limit = 40) => {
  const db = await open()
  const tx = db.transaction('revisionSummaries')
  const revisions: WorkspaceRevisionSummary[] = []
  let cursor = await tx.store.openCursor(revisionRange(id), 'prev')
  while (cursor && revisions.length < limit) {
    revisions.push(cursor.value)
    cursor = await cursor.continue()
  }
  await tx.done
  return revisions
}

export const getWorkspaceRevision = async (id: string, revision: number) =>
  (await open()).get('revisions', [id, revision])

const insertWorkspace = async (
  workspace: Workspace,
  files: SourceProject,
  revisions: WorkspaceRevision[],
  signal?: AbortSignal
) => {
  const db = await open()
  signal?.throwIfAborted()
  const tx = db.transaction(['workspaces', 'files', 'revisions', 'revisionSummaries'], 'readwrite')
  await Promise.all([
    tx.objectStore('workspaces').add(workspace),
    ...files.map((file) => tx.objectStore('files').add({ ...file, workspaceId: workspace.id })),
    ...revisions.flatMap((entry) => {
      const revision = { ...entry, workspaceId: workspace.id }
      return [
        tx.objectStore('revisions').add(revision),
        tx.objectStore('revisionSummaries').add(summarizeRevision(revision)),
      ]
    }),
    tx.done,
  ])
  receive(workspace)
  logEvent('storage', 'workspace.created', { fileCount: workspace.fileCount })
  return workspace
}

export const createWorkspace = async (
  name: string,
  files: SourceProject = [],
  source?: Workspace['source'],
  signal?: AbortSignal
) => {
  validateProject(files, workspaceLimits)
  const now = Date.now()
  return insertWorkspace(
    {
      id: createId(),
      name: name.trim().slice(0, 80) || 'Project',
      fileCount: files.length,
      createdAt: now,
      updatedAt: now,
      revision: 0,
      source,
    },
    files,
    [],
    signal
  )
}

export class WorkspaceConflict extends Error {
  constructor() {
    super('The project changed. Read the latest files and try again.')
    this.name = 'WorkspaceConflict'
  }
}

const differences = (current: SourceProject, next: SourceProject): WorkspaceChange[] => {
  const after = new Map(next.map(({ path, text }) => [path, text]))
  const changes: WorkspaceChange[] = []
  for (const { path, text } of current) {
    const value = after.get(path) ?? null
    if (value !== text) {
      changes.push({ path, before: text, after: value })
    }
    after.delete(path)
  }
  for (const [path, text] of after) {
    changes.push({ path, before: null, after: text })
  }
  return changes.sort((a, b) => a.path.localeCompare(b.path))
}

const changeWorkspace = async (
  id: string,
  expected: number,
  kind: ChangeKind,
  transform: (files: SourceProject) => SourceProject,
  signal?: AbortSignal,
  operation?: string
) => {
  const db = await open()
  signal?.throwIfAborted()
  const tx = db.transaction(['workspaces', 'files', 'revisions', 'revisionSummaries'], 'readwrite')
  const workspaces = tx.objectStore('workspaces')
  const files = tx.objectStore('files')
  const revisions = tx.objectStore('revisions')
  const workspace = await workspaces.get(id)
  if (!workspace) {
    throw new Error('The linked project is missing on this device.')
  }
  if (operation && (await revisions.get([id, workspace.revision]))?.operation === operation) {
    await tx.done
    return workspace
  }
  if (workspace.revision !== expected) {
    throw new WorkspaceConflict()
  }
  const current = projectFiles(await files.index('workspace').getAll(id))
  const next = validateProject(transform(current), workspaceLimits)
  signal?.throwIfAborted()
  const changes = differences(current, next)
  if (!changes.length) {
    await tx.done
    return workspace
  }
  const updated: Workspace = {
    ...workspace,
    revision: expected + 1,
    updatedAt: Date.now(),
    fileCount: next.length,
  }
  const record: WorkspaceRevision = {
    workspaceId: id,
    revision: updated.revision,
    createdAt: updated.updatedAt,
    kind,
    changes,
    operation,
  }
  await Promise.all([
    workspaces.put(updated),
    revisions.add(record),
    tx.objectStore('revisionSummaries').add(summarizeRevision(record)),
    ...changes.map(({ path, after }) =>
      after === null ? files.delete([id, path]) : files.put({ workspaceId: id, path, text: after })
    ),
    tx.done,
  ])
  receive(updated)
  logEvent('storage', 'workspace.updated', {
    fileCount: updated.fileCount,
    count: changes.length,
    versionCode: updated.revision,
  })
  return updated
}

export const applyWorkspacePatch = (
  id: string,
  expected: number,
  patch: string,
  signal: AbortSignal,
  operation?: string
) =>
  changeWorkspace(
    id,
    expected,
    'patch',
    (files) => patchProject(files, patch, workspaceLimits),
    signal,
    operation
  )

export const replaceWorkspaceFiles = (
  id: string,
  expected: number,
  files: SourceProject,
  signal: AbortSignal
) => changeWorkspace(id, expected, 'import', () => files, signal)

export const undoWorkspaceRevision = (
  id: string,
  expected: number,
  revision: WorkspaceRevision
) => {
  if (revision.workspaceId !== id) {
    return Promise.reject(new WorkspaceConflict())
  }
  return changeWorkspace(id, expected, 'restore', (files) => {
    const current = new Map(files.map(({ path, text }) => [path, text]))
    for (const { path, before, after } of revision.changes) {
      if ((current.get(path) ?? null) !== after) {
        throw new WorkspaceConflict()
      }
      if (before === null) {
        current.delete(path)
      } else {
        current.set(path, before)
      }
    }
    return [...current].map(([path, text]) => ({ path, text }))
  })
}

const legacyBackupLimit = 64 * 1024 * 1024
const archiveLimit = 2 * 1024 * 1024 * 1024
const recordLimit = 64 * 1024 * 1024
export const retainedWorkspaceRevisions = 60

export class WorkspaceBackupLimit extends Error {
  constructor() {
    super('Project backup exceeds the supported size.')
    this.name = 'WorkspaceBackupLimit'
  }
}

export const exportWorkspaceBackup = async (id: string) => {
  const tx = (await open()).transaction(['workspaces', 'files', 'revisions'])
  const [workspace, files] = await Promise.all([
    tx.objectStore('workspaces').get(id),
    tx.objectStore('files').index('workspace').getAll(id),
  ])
  if (!workspace) {
    throw new Error('Project missing')
  }
  const parts: Blob[] = []
  let size = 0
  const append = (record: unknown) => {
    const part = new Blob([JSON.stringify(record)])
    size += part.size + 1
    if (part.size > recordLimit || size > archiveLimit) {
      throw new WorkspaceBackupLimit()
    }
    parts.push(part)
  }
  append({ kind: 'freeseek-project', version: 2, workspace })
  append(projectFiles(files))
  let revision = workspace.revision
  for (
    let cursor = await tx.objectStore('revisions').openCursor(revisionRange(id), 'prev');
    cursor;
    cursor = await cursor.continue()
  ) {
    if (cursor.value.revision !== revision--) {
      throw new Error('Incomplete project revisions')
    }
    append(cursor.value)
  }
  await tx.done
  if (revision !== (workspace.firstRevision ?? 1) - 1) {
    throw new Error('Incomplete project revisions')
  }
  if (!workspace.firstRevision && size < legacyBackupLimit) {
    const metadata = JSON.stringify({ kind: 'freeseek-project', version: 1, workspace })
    const history = parts.slice(2).reverse().flatMap((part, index) => index ? [',', part] : [part])
    const legacy = new Blob([
      metadata.slice(0, -1), ',"files":', parts[1], ',"revisions":[', ...history, ']}',
    ], { type: 'application/json' })
    if (legacy.size <= legacyBackupLimit) {
      return legacy
    }
  }
  return new Blob(parts.flatMap((part) => [part, '\n']), { type: 'application/x-ndjson' })
}

const validateWorkspaceHeader = (workspace: Workspace, files: SourceProject, expected?: string) => {
  const first = workspace?.firstRevision ?? 1
  if (
    !workspace ||
    typeof workspace.id !== 'string' ||
    (expected !== undefined && expected !== workspace.id) ||
    !/^[a-z0-9-]{1,64}$/i.test(workspace.id) ||
    typeof workspace.name !== 'string' || !workspace.name.trim() || workspace.name.length > 80 ||
    !Number.isSafeInteger(workspace.revision) || workspace.revision < 0 ||
    !Number.isSafeInteger(first) || first < 1 || first > Math.max(1, workspace.revision) ||
    !Array.isArray(files) || files.length > workspaceLimits.files ||
    !files.every((file) => typeof file?.path === 'string' && typeof file.text === 'string')
  ) {
    throw new Error('Invalid project backup')
  }
  validateProject(files, workspaceLimits)
}

const stepBack = (item: WorkspaceRevision, expected: number, state: Map<string, string>) => {
  if (
    item?.revision !== expected ||
    !Number.isFinite(item.createdAt) ||
    !['patch', 'import', 'restore'].includes(item.kind) ||
    !Array.isArray(item.changes) || item.changes.length > workspaceLimits.files * 2
  ) {
    throw new Error('Invalid project revision')
  }
  const seen = new Set<string>()
  for (const change of item.changes) {
    if (
      typeof change?.path !== 'string' || !validProjectPath(change.path) || seen.has(change.path) ||
      change.before === change.after ||
      (change.before !== null && typeof change.before !== 'string') ||
      (change.after !== null && typeof change.after !== 'string') ||
      (state.get(change.path) ?? null) !== change.after
    ) {
      throw new Error('Invalid project revision')
    }
    seen.add(change.path)
    if (change.before === null) {
      state.delete(change.path)
    } else {
      state.set(change.path, change.before)
    }
  }
  validateProject([...state].map(([path, text]) => ({ path, text })), workspaceLimits)
  return {
    workspaceId: item.workspaceId,
    revision: expected,
    createdAt: item.createdAt,
    kind: item.kind,
    changes: item.changes.map(({ path, before, after }) => ({ path, before, after })),
  }
}

const restoredWorkspace = (workspace: Workspace, id: string, files: SourceProject): Workspace => ({
  id, name: workspace.name, fileCount: files.length,
  createdAt: Number.isFinite(workspace.createdAt) ? workspace.createdAt : Date.now(),
  updatedAt: Date.now(), revision: workspace.revision,
  ...(workspace.firstRevision && { firstRevision: workspace.firstRevision }),
  ...(workspace.source &&
    typeof workspace.source.repository === 'string' &&
    /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9_.-]{1,100}$/.test(workspace.source.repository) &&
    /^[a-f0-9]{40}$/i.test(workspace.source.revision) && {
      source: { repository: workspace.source.repository, revision: workspace.source.revision },
    }),
})

export const importWorkspaceSnapshot = async (
  snapshot: unknown, signal: AbortSignal, expected?: string, pendingHistoryImport?: string
) => {
  const data = snapshot as {
    kind?: unknown
    version?: unknown
    workspace: Workspace
    files: SourceProject
    revisions: WorkspaceRevision[]
  }
  signal.throwIfAborted()
  const { workspace, files, revisions } = data ?? {}
  if (
    data?.kind !== 'freeseek-project' || data.version !== 1 || !workspace ||
    workspace.firstRevision !== undefined || !Array.isArray(revisions) || revisions.length !== workspace.revision
  ) {
    throw new Error('Invalid project backup')
  }
  validateWorkspaceHeader(workspace, files, expected)
  const state = new Map(files.map(({ path, text }) => [path, text]))
  const chain: WorkspaceRevision[] = []
  for (let index = revisions.length - 1; index >= 0; index--) {
    chain.push(stepBack(revisions[index], index + 1, state))
    signal.throwIfAborted()
  }
  const saved = await getWorkspace(workspace.id)
  const id = saved ? createId() : workspace.id
  return insertWorkspace(
    { ...restoredWorkspace(workspace, id, files), pendingHistoryImport },
    files.map(({ path, text }) => ({ path, text })),
    chain.reverse(),
    signal
  )
}

async function* archiveRecords(bytes: AsyncIterable<Uint8Array>, declared: number, signal: AbortSignal) {
  if (declared > archiveLimit) {
    throw new WorkspaceBackupLimit()
  }
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const encoder = new TextEncoder()
  let received = 0, recordBytes = 0
  let parts: string[] = []
  for await (const buffer of bytes) {
    signal.throwIfAborted()
    received += buffer.byteLength
    if (received > declared) {
      throw new Error('Invalid project backup size')
    }
    const lines = decoder.decode(buffer, { stream: true }).split('\n')
    for (const [index, line] of lines.entries()) {
      recordBytes += encoder.encode(line).byteLength
      if (recordBytes > recordLimit) {
        throw new WorkspaceBackupLimit()
      }
      if (line) {
        parts.push(line)
      }
      if (index < lines.length - 1) {
        const text = parts.join('')
        parts = []
        recordBytes = 0
        yield JSON.parse(text) as unknown
      }
    }
  }
  if (decoder.decode() || parts.length || received !== declared) {
    throw new Error('Incomplete project backup')
  }
}

/** Stream and validate the entire history, including the ZIP entry's trailing CRC, before committing. */
export const importWorkspaceArchive = async (
  bytes: AsyncIterable<Uint8Array>, size: number, signal: AbortSignal, expected?: string, pendingHistoryImport?: string
) => {
  const records = archiveRecords(bytes, size, signal)
  try {
    const header = (await records.next()).value as { kind?: string; version?: number; workspace: Workspace } | undefined
    const files = (await records.next()).value as SourceProject
    if (header?.kind !== 'freeseek-project' || header.version !== 2) {
      throw new Error('Invalid project backup')
    }
    const workspace = header.workspace
    validateWorkspaceHeader(workspace, files, expected)
    const state = new Map(files.map(({ path, text }) => [path, text]))
    const tx = (await open()).transaction(['workspaces', 'files', 'revisions', 'revisionSummaries'], 'readwrite')
    const projects = tx.objectStore('workspaces')
    const done = tx.done
    void done.catch(() => {})
    let reading = true
    let failure: unknown
    let waiter: { resolve: () => void; reject: (reason: unknown) => void } | undefined
    const active = () => failure
      ? Promise.reject(failure)
      : new Promise<void>((resolve, reject) => { waiter = { resolve, reject } })
    // Local file reads can yield without an IDB request pending. Keep the single transaction open
    // and resume writes inside an IDB response task, after a record or the final CRC has been verified.
    const keepAlive = (async () => {
      while (reading) {
        await projects.getKey(workspace.id)
        const current = waiter
        waiter = undefined
        current?.resolve()
      }
    })().catch((error: unknown) => {
      failure = error
      waiter?.reject(error)
    })
    let saved: Workspace
    try {
      const id = (await projects.getKey(workspace.id)) ? createId() : workspace.id
      saved = { ...restoredWorkspace(workspace, id, files), pendingHistoryImport }
      const revisions = tx.objectStore('revisions')
      const summaries = tx.objectStore('revisionSummaries')
      const first = workspace.firstRevision ?? 1
      let revision = workspace.revision
      for await (const raw of records) {
        signal.throwIfAborted()
        if (revision < first) {
          throw new Error('Unexpected project revision')
        }
        const entry = { ...stepBack(raw as WorkspaceRevision, revision--, state), workspaceId: id }
        await active()
        await Promise.all([revisions.add(entry), summaries.add(summarizeRevision(entry))])
      }
      signal.throwIfAborted()
      if (revision !== first - 1) {
        throw new Error('Incomplete project revisions')
      }
      await active()
      await Promise.all([
        projects.add(saved),
        ...files.map(({ path, text }) => tx.objectStore('files').add({ workspaceId: id, path, text })),
      ])
    } catch (error) {
      try { tx.abort() } catch { /* Already aborted by the browser. */ }
      throw error
    } finally {
      reading = false
      await keepAlive
    }
    await done
    receive(saved)
    logEvent('storage', 'workspace.created', { fileCount: saved.fileCount })
    return saved
  } finally {
    await records.return(undefined)
  }
}

export const importWorkspaceBackup = async (blob: Blob, signal: AbortSignal) => {
  const prefix = await blob.slice(0, 64).text()
  if (prefix.startsWith('{"kind":"freeseek-project","version":2,')) {
    const bytes = (async function* () {
      const reader = blob.stream().getReader()
      try {
        for (;;) {
          const part = await reader.read()
          if (part.done) {
            return
          }
          yield part.value
        }
      } finally {
        await reader.cancel().catch(() => {})
        reader.releaseLock()
      }
    })()
    return importWorkspaceArchive(bytes, blob.size, signal)
  }
  if (blob.size > legacyBackupLimit) {
    throw new WorkspaceBackupLimit()
  }
  return importWorkspaceSnapshot(JSON.parse(await blob.text()), signal)
}

export const pruneWorkspaceRevisions = async (id: string, expected: number) => {
  const tx = (await open()).transaction(['workspaces', 'revisions', 'revisionSummaries'], 'readwrite')
  const workspaces = tx.objectStore('workspaces')
  const workspace = await workspaces.get(id)
  if (!workspace || workspace.revision !== expected) {
    throw new WorkspaceConflict()
  }
  const firstRevision = workspace.revision - retainedWorkspaceRevisions + 1
  if (firstRevision <= (workspace.firstRevision ?? 1)) {
    await tx.done
    return false
  }
  const range = IDBKeyRange.bound([id, 0], [id, firstRevision], false, true)
  const updated = { ...workspace, firstRevision }
  await Promise.all([
    tx.objectStore('revisions').delete(range), tx.objectStore('revisionSummaries').delete(range),
    workspaces.put(updated), tx.done,
  ])
  receive(updated)
  return true
}

/** Roll back copies created by the current history import. Existing projects are never replaced. */
export const discardImportedWorkspaces = async (ids: Iterable<string>, expected?: number) => {
  const imported = [...ids]
  if (!imported.length) {
    return
  }
  const tx = (await open()).transaction(
    ['workspaces', 'files', 'revisions', 'revisionSummaries'],
    'readwrite'
  )
  const files = tx.objectStore('files')
  if (expected !== undefined && (await tx.objectStore('workspaces').get(imported[0]))?.revision !== expected) {
    throw new WorkspaceConflict()
  }
  for (const id of imported) {
    const keys = await files.index('workspace').getAllKeys(id)
    await Promise.all([
      tx.objectStore('workspaces').delete(id),
      tx.objectStore('revisions').delete(revisionRange(id)),
      tx.objectStore('revisionSummaries').delete(revisionRange(id)),
      ...keys.map((key) => files.delete(key)),
    ])
  }
  await tx.done
  const removed = new Set(imported)
  useWorkspaces.setState(({ items }) => ({ items: items.filter(({ id }) => !removed.has(id)) }))
}

/** The history commit decides which copies become visible. Repeating this after a crash is safe. */
export const finishHistoryWorkspaceImport = async (id: string, keep: ReadonlySet<string>) => {
  const db = await open()
  const tx = db.transaction('workspaces', 'readwrite')
  const discarded: string[] = []
  for (const workspace of await tx.store.getAll()) {
    if (workspace.pendingHistoryImport !== id) {
      continue
    }
    if (keep.has(workspace.id)) {
      await tx.store.put({ ...workspace, pendingHistoryImport: undefined })
    } else {
      discarded.push(workspace.id)
    }
  }
  await tx.done
  await discardImportedWorkspaces(discarded)
  await refreshWorkspaces()
}
export const deleteWorkspace = (id: string, expected: number) => discardImportedWorkspaces([id], expected)
