import { committedForSync } from '../sync/signals.js'
import { Capacitor, registerPlugin } from '@capacitor/core'
import { sensitiveMemory, effectiveTopic, forgetMatches } from './automaticRules.js'
import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { create } from 'zustand'
import { createId } from '../../utils/id.js'
import { diagnosticError, logEvent } from '../diagnostics/log.js'
import { useProviders, validModel, type ModelSelection } from '../providers.js'
import { thirdPartySearchKey, useSettings } from '../settings.js'
import { useAgentExtensions } from '../tasks/extensions.js'
import {
  automaticPreference,
  replacePreferenceFormat,
  type AutoPreference,
} from './automaticRules.js'

export const MEMORY_TEXT_LIMIT = 400
export const AGENT_PROMPT_LIMIT = 6000
const ACTIVITY_LIMIT = 120
const AGENT_LIMIT = 64
const BACKUP_LIMIT = 4 * 1024 * 1024

export type AgentRef = { id: string; name: string }
export type AgentMemory = 'shared' | 'private' | 'off'
export type AgentProfile = AgentRef & {
  revision: string
  prompt: string
  model: ModelSelection | null
  search: boolean
  attachments: boolean
  memory: AgentMemory
}
export type MemoryNote = {
  contextId?: string
  id: string
  revision: string
  text: string
  agentId?: string
  pinned: boolean
  source?: { sessionId: string; messageId: string }
  updatedAt: number
  topic?: string
  observedAt?: number
  parents?: string[]
  inferred?: boolean
}
export type MemoryGrant = { connection: string; name: string; sessionId?: string }
export type MemorySuggestion = {
  id: string
  text: string
  agentId?: string
  source: NonNullable<MemoryNote['source']>
  round: number
  original?: Pick<MemoryNote, 'id' | 'revision' | 'text'>
}
export type MemoryOrigin = {
  contextId?: string
  source: NonNullable<MemoryNote['source']>
  round: number
  agentId?: string
  observedAt: number
  legacyId?: string
}
export type MemoryActivity = {
  id: string
  current: MemoryNote
  prior?: MemoryNote
  round: number
  undone?: boolean
}
export type MemoryMaintenance = {
  unreported?: number
  requests: number
  input: number
  output: number
  lastAt?: number
  recent?: string[]
}
export type PendingMemory = {
  contextId?: string
  id: string
  sessionId: string
  messageId: string
  agentId?: string
  connection: string
  model: string | null
  createdAt: number
  round: number
  kind: 'hint' | 'decision'
  attempted?: boolean
}
export type MemoryResult =
  | 'waiting'
  | 'running'
  | 'saved'
  | 'empty'
  | 'failed'
  | 'cancelled'
  | 'invalid'
type Library = {
  jobs: PendingMemory[]
  deleted: string[]
  rejected: string[]
  epoch?: string
  syncMemory?: boolean
  cloudMemoryWritten?: boolean
  conflicts: MemoryNote[]
  result?: MemoryResult
  completedAt?: number
  enabled: boolean
  automatic: boolean
  automaticVersion?: 1 | 2
  automaticExcludedProviders?: string[]
  automaticAllowedConnections?: string[]
  memories: MemoryNote[]
  suggestions: MemorySuggestion[]
  activity: MemoryActivity[]
  forgotten?: unknown[] // Legacy versions kept readable text here. Purge on first read.
  maintenance: MemoryMaintenance
  agents: AgentProfile[]
  grants: MemoryGrant[]
}
type Backup = Pick<Library, 'memories' | 'agents'> & { deleted?: string[]; skipped?: number }

interface AssistantDB extends DBSchema {
  state: { key: 'library'; value: Library }
}

const empty: Library = {
  deleted: [],
  rejected: [],
  jobs: [],
  conflicts: [],
  enabled: false,
  automatic: false,
  memories: [],
  suggestions: [],
  activity: [],
  forgotten: [],
  maintenance: { requests: 0, input: 0, output: 0 },
  agents: [],
  grants: [],
}
const withDefaults = (stored: Library | undefined): Library =>
  stored
    ? {
        ...empty,
        ...stored,
        forgotten: [],
        enabled: stored.enabled === true,
        automatic:
          (stored.automaticVersion === 1 || stored.automaticVersion === 2) &&
          stored.automatic === true,
      }
    : empty
export const useAssistantLibrary = create(() => ({
  data: empty,
  ready: false,
  failed: false,
}))

let database: Promise<IDBPDatabase<AssistantDB>> | undefined
let updates: BroadcastChannel | undefined
const open = () =>
  (database ??= openDB<AssistantDB>('freeseek-assistants', 1, {
    upgrade: (db) => db.createObjectStore('state'),
    blocking: () => {
      void database?.then(
        (db) => db.close(),
        () => {}
      )
      database = undefined
    },
  }).catch((error: unknown) => {
    database = undefined
    throw error
  }))

const native = registerPlugin<{
  snapshot(input: {
    revision?: number
    value?: string
  }): Promise<{ revision: number; value?: string }>
}>('AssistantDatabase')
const onAndroid = () =>
  Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('AssistantDatabase')
let nativeReady = false
let serial = Promise.resolve()
const exclusive = <T>(work: () => Promise<T>) => {
  const result = serial.then(work)
  serial = result.then(
    () => {},
    () => {}
  )
  return result
}
async function readNative() {
  let snapshot = await native.snapshot({})
  if (!nativeReady) {
    const old = await open().catch((error: unknown) => {
      if (!snapshot.revision) {
        throw error
      }
    })
    if (!snapshot.revision && old) {
      const value = JSON.stringify(withDefaults(await old.get('state', 'library')))
      await native.snapshot({ revision: 0, value })
      snapshot = await native.snapshot({})
      if (snapshot.value !== value) {
        throw new Error('Assistant migration not verified')
      }
    }
    if (!snapshot.value) {
      throw new Error('Missing library')
    }
    JSON.parse(snapshot.value)
    if (old) {
      await old.delete('state', 'library')
    }
    nativeReady = true
  }
  if (!snapshot.value) {
    throw new Error('Missing library')
  }
  return { data: withDefaults(JSON.parse(snapshot.value)), revision: snapshot.revision }
}
export const readAssistantLibrary = () =>
  exclusive(async () => {
    const data = onAndroid() ? (await readNative()).data : await readWeb()
    useAssistantLibrary.setState({ data, ready: true, failed: false })
    return data
  })
async function readWeb() {
  const db = await open()
  const tx = db.transaction('state', 'readwrite')
  const old = await tx.store.get('library')
  const data = withDefaults(old)
  if (old?.forgotten?.length) {
    await tx.store.put(data, 'library')
  }
  await tx.done
  return data
}

export const refreshAssistantLibrary = async () => {
  try {
    await readAssistantLibrary()
    if (!updates && typeof BroadcastChannel === 'function') {
      updates = new BroadcastChannel('freeseek-assistants')
      updates.onmessage = () => void refreshAssistantLibrary()
    }
  } catch (error) {
    useAssistantLibrary.setState({ failed: true })
    logEvent('storage', 'assistant-library.read-failed', diagnosticError(error), 'warn')
  }
}

const change = (update: (current: Library) => Library) =>
  exclusive(async () => {
    const apply = (current: Library) => {
      const next = update(current)
      if (next === current) {
        return next
      }
      const kept = new Set(next.memories.map((n) => n.id))
      const gone = current.memories.filter((n) => !kept.has(n.id))
      if (!gone.length) {
        return next
      }
      const ids = new Set([...next.deleted, ...gone.map((n) => n.id)])
      const sources = new Set(gone.flatMap((n) => (n.source ? [n.source.messageId] : [])))
      return {
        ...next,
        deleted: [...ids],
        forgotten: [],
        rejected: [...new Set([...next.rejected, ...sources])],
        jobs: next.jobs.filter((j) => !sources.has(j.messageId)),
        activity: next.activity.filter((e) => !ids.has(e.current.id)),
        conflicts: next.conflicts.filter((n) => !ids.has(n.id)),
        suggestions: next.suggestions.filter(
          (s) => !sources.has(s.source.messageId) && !ids.has(s.original?.id ?? '')
        ),
      }
    }
    let next: Library
    if (onAndroid()) {
      const { data, revision } = await readNative()
      next = apply(data)
      if (next === data) {
        return
      }
      await native.snapshot({ revision, value: JSON.stringify(next) })
    } else {
      const tx = (await open()).transaction('state', 'readwrite')
      const data = withDefaults(await tx.store.get('library'))
      next = apply(data)
      if (next === data) {
        await tx.done
        return
      }
      await tx.store.put(next, 'library')
      await tx.done
    }
    const prev = useAssistantLibrary.getState().data
    useAssistantLibrary.setState({ data: next, ready: true, failed: false })
    updates?.postMessage('updated')
    if (
      next.enabled &&
      next.syncMemory &&
      (!prev.syncMemory ||
        prev.deleted.length !== next.deleted.length ||
        next.memories.length !== prev.memories.length ||
        next.memories.some((n, i) => prev.memories[i]?.revision !== n.revision))
    ) {
      committedForSync()
    }
  })

export class AssistantLibraryError extends Error {
  constructor(readonly reason: 'invalid' | 'duplicate' | 'changed' | 'limit' | 'credential') {
    super(reason)
    this.name = 'AssistantLibraryError'
  }
}

export const containsCredential = (text: string) => {
  if (sensitiveMemory(text)) {
    return true
  }
  if (
    /\b(?:sk[-_]|t?tp-|gh[pousr]_|github_pat_|hf_|xox[baprs]-)[a-z0-9_-]{16,}\b|\bAIza[0-9A-Za-z_-]{33,45}\b|\b(?:AKIA|ASIA)[0-9A-Z]{16}\b|\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b|-----BEGIN [A-Z ]*PRIVATE KEY-----|\bbearer\s+[a-z0-9._~+/-]{16,}/i.test(
      text
    )
  ) {
    return true
  }
  const mcpKey = useAgentExtensions.getState().mcp?.key.trim()
  if (mcpKey && text.includes(mcpKey)) {
    return true
  }
  const settings = useSettings.getState()
  const keys = [
    settings.apiKey,
    settings.roleVoice.custom.apiKey,
    settings.roleVoice.gemini.apiKey,
    thirdPartySearchKey(settings),
    ...useProviders.getState().profiles.flatMap((profile) => [
      profile.apiKey,
      ...Object.entries(profile.headers)
        .filter(([name]) => /authorization|key|token|secret/i.test(name))
        .map(([, value]) => value),
    ]),
  ]
  return keys.some((key) => key && key.length >= 8 && text.includes(key))
}

const identity = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9_-]{1,120}$/.test(value)
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
const normalized = (text: string) =>
  text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
const privateCopy = (note: MemoryNote): MemoryNote =>
  ({ ...note, id: createId(), revision: createId(), parents: [] })
const memoryKey = (note: Pick<MemoryNote, 'agentId' | 'text' | 'contextId'>) =>
  (note.contextId ?? '') + '\0' + (note.agentId ?? '') + '\0' + normalized(note.text)

const textField = (value: unknown, limit: number) => {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text || text.length > limit) {
    throw new AssistantLibraryError('invalid')
  }
  if (containsCredential(text)) {
    throw new AssistantLibraryError('credential')
  }
  return text
}

const readAgent = (value: unknown): AgentProfile => {
  const input = object(value)
  const model = object(input.model)
  if (
    !identity(input.id) ||
    !identity(input.revision) ||
    (input.model !== null && (!identity(model.providerId) || !validModel(model.model))) ||
    typeof input.search !== 'boolean' ||
    typeof input.attachments !== 'boolean' ||
    (input.memory !== 'shared' && input.memory !== 'private' && input.memory !== 'off')
  ) {
    throw new AssistantLibraryError('invalid')
  }
  return {
    id: input.id,
    revision: input.revision,
    name: textField(input.name, 48),
    prompt: textField(input.prompt, AGENT_PROMPT_LIMIT),
    model:
      input.model === null
        ? null
        : { providerId: model.providerId as string, model: model.model as string },
    search: input.search,
    attachments: input.attachments,
    memory: input.memory,
  }
}

const invalidContext = (): never => {
  throw new AssistantLibraryError('invalid')
}
const readMemory = (value: unknown): MemoryNote => {
  const input = object(value)
  const source = object(input.source)
  if (
    !identity(input.id) ||
    !identity(input.revision) ||
    (input.agentId !== undefined && !identity(input.agentId)) ||
    typeof input.pinned !== 'boolean' ||
    typeof input.updatedAt !== 'number' ||
    !Number.isFinite(input.updatedAt)
  ) {
    throw new AssistantLibraryError('invalid')
  }
  return {
    id: input.id,
    revision: input.revision,
    text: textField(input.text, MEMORY_TEXT_LIMIT),
    agentId: input.agentId,
    contextId:
      input.contextId === undefined
        ? undefined
        : identity(input.contextId)
          ? input.contextId
          : invalidContext(),
    pinned: input.pinned,
    ...(input.inferred === true && { inferred: true }),
    ...(Array.isArray(input.parents) && { parents: input.parents.filter(identity).slice(0, 128) }),
    ...(identity(source.sessionId) && identity(source.messageId)
      ? { source: { sessionId: source.sessionId, messageId: source.messageId } }
      : {}),
    updatedAt: input.updatedAt,
    ...(typeof input.topic === 'string' &&
    input.topic.length <= 100 &&
    !containsCredential(input.topic)
      ? { topic: input.topic }
      : {}),
    ...(typeof input.observedAt === 'number' && Number.isFinite(input.observedAt)
      ? { observedAt: input.observedAt }
      : {}),
  }
}

const replaceEntry = <T extends { id: string; revision: string }>(
  current: T[],
  item: T,
  revision: string | undefined,
  limit?: number
) => {
  const previous = current.find((entry) => entry.id === item.id)
  if (previous?.revision !== revision) {
    throw new AssistantLibraryError('changed')
  }
  if (!previous && limit !== undefined && current.length >= limit) {
    throw new AssistantLibraryError('limit')
  }
  return [item, ...current.filter((entry) => entry.id !== item.id)]
}

export const saveAgent = async (
  input: Omit<AgentProfile, 'id' | 'revision'>,
  previous?: AgentProfile
) => {
  const item = readAgent({ ...input, id: previous?.id ?? createId(), revision: createId() })
  await change((current) => ({
    ...current,
    agents: replaceEntry(current.agents, item, previous?.revision, AGENT_LIMIT),
  }))
  logEvent('settings', 'assistant.agent-saved', {
    editing: Boolean(previous),
    pinsModel: Boolean(item.model),
  })
  return item
}

export const saveMemory = async (
  input: Pick<MemoryNote, 'text' | 'agentId' | 'pinned' | 'source'>,
  previous?: MemoryNote
) => {
  // Moving out of the shared scope must retire the old shared identity on
  // every peer. The replacement and the deletion are committed together.
  const privatizing = previous && !previous.agentId && !previous.contextId && !!input.agentId
  const item = readMemory({
    ...input,
    id: privatizing ? createId() : previous?.id ?? createId(),
    contextId: previous?.contextId,
    parents: previous && !privatizing ? [previous.revision, ...(previous.parents ?? [])] : [],
    revision: createId(),
    updatedAt: Date.now(),
    topic: automaticPreference(input.text, true)?.topic,
  })
  await change((current) => {
    if (privatizing && !current.memories.some(n => n.id === previous.id && n.revision === previous.revision)) {
      throw new AssistantLibraryError('changed')
    }
    const key = memoryKey(item)
    if (current.memories.some((note) => note.id !== item.id && memoryKey(note) === key)) {
      throw new AssistantLibraryError('duplicate')
    }
    return {
      ...current,
      memories: privatizing
        ? [item, ...current.memories.filter(n => n.id !== previous.id)]
        : replaceEntry(current.memories, item, previous?.revision),
    }
  })
  logEvent('settings', 'assistant.memory-saved', {
    editing: Boolean(previous),
    scoped: Boolean(item.agentId),
  })
  return item
}

export const removeAgent = (item: AgentProfile) =>
  change((current) => {
    if (current.agents.find(({ id }) => id === item.id)?.revision !== item.revision) {
      throw new AssistantLibraryError('changed')
    }
    return {
      ...current,
      agents: current.agents.filter(({ id }) => id !== item.id),
      suggestions: current.suggestions.filter(({ agentId }) => agentId !== item.id),
    }
  })
export const removeMemory = (item: MemoryNote) =>
  change((current) => {
    if (current.memories.find(({ id }) => id === item.id)?.revision !== item.revision) {
      throw new AssistantLibraryError('changed')
    }
    return {
      ...current,
      memories: current.memories.filter(({ id }) => id !== item.id),
      activity: current.activity.filter(({ current: note }) => note.id !== item.id),
    }
  })
export const setMemoryEnabled = (enabled: boolean) => change((current) => ({ ...current, enabled }))
export const setAutomaticMemory = async (automatic: boolean) => {
  await change((current) => ({
    ...current,
    epoch: automatic ? (current.epoch ?? createId()) : undefined,
    enabled: automatic,
    automatic,
    automaticVersion: 2,
    ...(!automatic && { jobs: [], result: undefined, syncMemory: false }),
  }))
  logEvent('settings', 'assistant.automatic-memory-changed', { enabled: automatic })
}

export const saveAutomaticMemory = async (
  input: AutoPreference | AutoPreference[],
  origin: MemoryOrigin,
  allowed: () => boolean,
  revisions?: ReadonlyMap<string, string>
) => {
  let operation: 'added' | 'updated' | undefined
  const apply = (library: Library, preference: AutoPreference): Library => {
    if (
      !allowed() ||
      !library.automatic ||
      !library.enabled ||
      library.rejected.includes(origin.source.messageId) ||
      containsCredential(preference.text) ||
      (origin.agentId && !library.agents.some(({ id }) => id === origin.agentId))
    ) {
      return library
    }
    // Inference may revise earlier inference at the same revision, never an explicit user fact.
    const key = memoryKey({
      text: preference.text,
      agentId: origin.agentId,
      contextId: origin.contextId,
    })
    if (library.memories.some((note) => memoryKey(note) === key)) {
      return origin.legacyId
        ? {
            ...library,
            suggestions: library.suggestions.filter(({ id }) => id !== origin.legacyId),
          }
        : library
    }
    const matching = library.memories.filter((note) => {
      if (note.contextId !== origin.contextId || note.agentId !== origin.agentId) {
        return false
      }
      const topic = effectiveTopic(note) ?? automaticPreference(note.text, true)?.topic
      return (
        !!topic && (preference.relative ? topic.startsWith('format:') : topic === preference.topic)
      )
    })
    const sameChat = matching.filter((note) => note.source?.sessionId === origin.source.sessionId)
    const applicable = preference.relative ? sameChat : matching
    if (applicable.length > 1 || (preference.relative && applicable.length !== 1)) {
      return library
    }
    const prior = applicable[0]
    if (prior && library.conflicts.some((n) => n.id === prior.id)) {
      return library
    }
    if (
      prior &&
      (prior.pinned ||
        !prior.observedAt ||
        (revisions && (!prior.inferred || revisions.get(prior.id) !== prior.revision)) ||
        (prior.observedAt ?? prior.updatedAt) > origin.observedAt)
    ) {
      return library
    }
    const text =
      preference.relative && prior && preference.format
        ? replacePreferenceFormat(prior.text, preference.format)
        : preference.text
    const current = readMemory({
      id: prior?.id ?? createId(),
      inferred: !!revisions,
      parents: prior ? [prior.revision, ...(prior.parents ?? [])] : [],
      revision: createId(),
      text,
      agentId: origin.agentId,
      contextId: origin.contextId,
      pinned: prior?.pinned ?? false,
      source: origin.source,
      topic:
        preference.topic ?? prior?.topic ?? (prior && automaticPreference(prior.text, true)?.topic),
      updatedAt: Date.now(),
      observedAt: origin.observedAt,
    })
    const normalizedCurrent = memoryKey(current)
    if (library.memories.some((note) => memoryKey(note) === normalizedCurrent)) {
      return library
    }
    operation = prior ? 'updated' : 'added'
    return {
      ...library,
      result: 'saved',
      completedAt: Date.now(),
      memories: replaceEntry(library.memories, current, prior?.revision),
      suggestions: library.suggestions.filter(({ id }) => id !== origin.legacyId),
      activity: [
        { id: createId(), current, prior, round: origin.round },
        ...library.activity,
      ].slice(0, ACTIVITY_LIMIT),
    }
  }
  await change((library) => (Array.isArray(input) ? input : [input]).reduce(apply, library))
  if (operation) {
    logEvent('storage', 'assistant.automatic-memory-written', {
      operation,
      sessionId: origin.source.sessionId,
      scoped: !!origin.agentId,
    })
  }
  return operation !== undefined
}

export const undoAutomaticMemory = (ids: string | string[]) =>
  change((initial) =>
    (Array.isArray(ids) ? ids : [ids]).reduce((library: Library, id: string): Library => {
      const event = library.activity.find((item) => item.id === id)
      if (
        !event ||
        event.undone ||
        library.memories.find((note) => note.id === event.current.id)?.revision !==
          event.current.revision
      ) {
        throw new AssistantLibraryError('changed')
      }
      const remaining = library.memories.filter((note) => note.id !== event.current.id)
      const prior = event.prior
      if (prior && remaining.some((note) => memoryKey(note) === memoryKey(prior))) {
        throw new AssistantLibraryError('duplicate')
      }
      return {
        ...library,
        memories: prior
          ? [
              {
                ...prior,
                parents: [event.current.revision, ...(event.current.parents ?? [])].slice(0, 128),
                revision: createId(),
              },
              ...remaining,
            ]
          : remaining,
        activity: library.activity.map((item) =>
          item.id === id
            ? {
                ...item,
                undone: true,
                current: { ...item.current, text: '', topic: undefined, source: undefined },
                prior: undefined,
              }
            : item
        ),
        rejected: [
          ...new Set([
            ...library.rejected,
            ...(event.current.source ? [event.current.source.messageId] : []),
          ]),
        ],
      }
    }, initial)
  )

export const recordMemoryMaintenance = (input: number, output: number) =>
  change((library) => ({
    ...library,
    maintenance: {
      ...library.maintenance,
      unreported: Math.max(0, (library.maintenance.unreported ?? 0) - 1),
      input: library.maintenance.input + input,
      output: library.maintenance.output + output,
    },
  }))

export const claimMemoryMaintenance = async (
  id: string,
  allowed: (state: Library) => boolean,
  ids: string[] = []
) => {
  let result = 'disabled'
  await change((state) => {
    if (!state.enabled || !state.automatic || !allowed(state)) {
      return state
    }
    if (state.maintenance.recent?.includes(id)) {
      result = 'already-evaluated'
      return state
    }
    if (Date.now() - (state.maintenance.lastAt ?? 0) < 60_000) {
      result = 'cooldown'
      return state
    }
    const claimed = new Set(ids)
    const pending = state.jobs.filter((j) => claimed.has(j.id))
    if (pending.length !== claimed.size || (pending.length && pending.every((j) => j.attempted))) {
      return state
    }
    result = 'claimed'
    return {
      ...state,
      result: 'running',
      // A crash after dispatch must not retry a potentially billed request. Keep only
      // source ids so the evidence can be re-evaluated when a new example arrives.
      jobs: state.jobs.map((j) => (claimed.has(j.id) ? { ...j, attempted: true } : j)),
      maintenance: {
        ...state.maintenance,
        requests: state.maintenance.requests + 1,
        unreported: (state.maintenance.unreported ?? 0) + 1,
        lastAt: Date.now(),
        recent: [id, ...(state.maintenance.recent ?? [])].slice(0, 120),
      },
    }
  })
  return result
}

export const allowsMemory = (grant: MemoryGrant, connection: string, sessionId: string) =>
  grant.connection === connection && (!grant.sessionId || grant.sessionId === sessionId)
export const usesAutomaticMemory = (library: Library) =>
  library.automaticVersion === 2 && library.enabled && library.automatic

// A profile keeps its id after the URL or credentials change. Consent must not follow it.
// Older versions only tracked opt-outs. An absent opt-out is not proof of consent.
export const automaticConnectionAllowed = (library: Library, connection: string) => {
  const id = connection.split(':', 1)[0]
  if (library.automaticExcludedProviders?.includes(id)) {return false}
  return id === 'deepseek' || Boolean(library.automaticAllowedConnections?.includes(connection))
}

export const setAutomaticMemoryProvider = (id: string, enabled: boolean, revision?: string) =>
  change((current) => {
    if (id !== 'deepseek' && (!revision || !id || id.includes(':'))) {
      throw new Error('Missing provider revision')
    }
    const excluded = new Set(current.automaticExcludedProviders ?? [])
    const allowed = (current.automaticAllowedConnections ?? []).filter(
      (key) => !key.startsWith(id + ':')
    )
    if (enabled) {
      excluded.delete(id)
      if (id !== 'deepseek') {allowed.push(id + ':' + revision)}
    } else {
      excluded.add(id)
    }
    const next = {
      ...current,
      automaticExcludedProviders: [...excluded],
      automaticAllowedConnections: allowed,
    }
    return { ...next, jobs: current.jobs.filter((job) => automaticConnectionAllowed(next, job.connection)) }
  })

export const canSendMemory = (library: Library, connection: string, sessionId: string) =>
  library.enabled &&
  (usesAutomaticMemory(library)
    ? automaticConnectionAllowed(library, connection)
    : library.grants.some((grant) => allowsMemory(grant, connection, sessionId)))

export const allowMemory = (grant: MemoryGrant) =>
  change((current) => {
    if (!current.enabled) {
      return current
    }
    const { sessionId, connection } = grant
    const existing = current.grants.filter(
      (item) => item.connection !== connection || (sessionId && item.sessionId !== sessionId)
    )
    if (sessionId && existing.some((item) => allowsMemory(item, connection, sessionId))) {
      return current
    }
    return { ...current, grants: [...existing, grant] }
  })
export const revokeMemory = (connection: string, scope?: { sessionId?: string }) =>
  change((current) => ({
    ...current,
    grants: current.grants.filter(
      (item) => item.connection !== connection || (scope && item.sessionId !== scope.sessionId)
    ),
  }))

export const cleanSessionMemory = (sessionId: string, deleteNotes: boolean) =>
  change((current) => {
    const jobs = current.jobs.filter((j) => j.sessionId !== sessionId)
    const grants = current.grants.filter((grant) => grant.sessionId !== sessionId)
    const suggestions = current.suggestions.filter((item) => item.source.sessionId !== sessionId)
    const memories = current.memories.flatMap((note) => {
      if (note.source?.sessionId !== sessionId) {
        return [note]
      }
      return deleteNotes ? [] : [{ ...note, source: undefined }]
    })
    const activity = current.activity.filter(
      (event) =>
        event.current.source?.sessionId !== sessionId &&
        event.prior?.source?.sessionId !== sessionId
    )
    const changed =
      grants.length !== current.grants.length ||
      suggestions.length !== current.suggestions.length ||
      activity.length !== current.activity.length ||
      memories.length !== current.memories.length ||
      memories.some((note, index) => note !== current.memories[index])
    return changed || jobs.length !== current.jobs.length
      ? { ...current, jobs, grants, memories, suggestions, activity }
      : current
  })

export const cleanReplacedHistoryMemory = (
  restored: ReadonlySet<string>,
  replaced?: ReadonlySet<string>
) =>
  change((current) => {
    const grants = current.grants.filter(
      ({ sessionId }) => !sessionId || (replaced && !replaced.has(sessionId))
    )
    const suggestions = current.suggestions.filter((item) => restored.has(item.source.sessionId))
    const memories = current.memories.map((note) =>
      note.source && !restored.has(note.source.sessionId) ? { ...note, source: undefined } : note
    )
    const activity = current.activity.filter(
      (event) =>
        (!event.current.source || restored.has(event.current.source.sessionId)) &&
        (!event.prior?.source || restored.has(event.prior.source.sessionId))
    )
    const jobs = current.jobs.filter(
      (j) => restored.has(j.sessionId) && !!replaced && !replaced.has(j.sessionId)
    )
    return jobs.length !== current.jobs.length ||
      grants.length !== current.grants.length ||
      suggestions.length !== current.suggestions.length ||
      activity.length !== current.activity.length ||
      memories.some((note, index) => note !== current.memories[index])
      ? { ...current, jobs, grants, memories, suggestions, activity }
      : current
  })

export const exportAssistantLibrary = async () => {
  const state = await readAssistantLibrary()
  const memories = state.memories.filter(
    (n) => !containsCredential(n.text) && !state.conflicts.some((x) => x.id === n.id)
  )
  const agents = state.agents.filter(
    (n) => !containsCredential(n.prompt) && !containsCredential(n.name)
  )
  return new Blob(
    [
      JSON.stringify(
        {
          format: 'freeseek-assistants',
          version: 2,
          memories,
          agents,
          ...(state.deleted.length && { deleted: state.deleted }),
        },
        null,
        2
      ),
    ],
    {
      type: 'application/json',
    }
  )
}

export const readAssistantBackup = async (file: File): Promise<Backup> => {
  if (file.size > BACKUP_LIMIT) {
    throw new AssistantLibraryError('limit')
  }
  let input: Record<string, unknown>
  try {
    input = object(JSON.parse(await file.text()))
  } catch {
    throw new AssistantLibraryError('invalid')
  }
  if (
    input.format !== 'freeseek-assistants' ||
    (input.version !== 1 && input.version !== 2) ||
    !Array.isArray(input.memories) ||
    !Array.isArray(input.agents)
  ) {
    throw new AssistantLibraryError('invalid')
  }
  if (input.agents.length > AGENT_LIMIT) {
    throw new AssistantLibraryError('limit')
  }
  const deleted =
    Array.isArray(input.deleted) && input.version === 2 ? input.deleted.filter(identity) : []
  const removed = new Set([...deleted, ...(await readAssistantLibrary()).deleted])
  const memories = input.memories
    .filter((value) => {
      const { text, id } = object(value)
      return (
        !(typeof text === 'string' && containsCredential(text)) &&
        !(identity(id) && removed.has(id))
      )
    })
    .map(readMemory)
  const agents = input.agents.map(readAgent)
  if (
    new Set(memories.map(({ id }) => id)).size !== memories.length ||
    new Set(agents.map(({ id }) => id)).size !== agents.length
  ) {
    throw new AssistantLibraryError('invalid')
  }
  return { memories, agents, deleted, skipped: input.memories.length - memories.length }
}

// Validate the final values together, so swapping two texts is still allowed.
// Do not discard a separate local note (its pin and source can differ).
export const memoryReplacementConflict = (local: MemoryNote[], backup: Backup) => {
  const incoming = new Map(backup.memories.map((note) => [note.id, note]))
  const keys = new Set<string>()
  for (const note of local) {
    const key = memoryKey(incoming.get(note.id) ?? note)
    if (keys.has(key)) {
      return true
    }
    keys.add(key)
  }
  return false
}

export const importAssistantBackup = async (backup: Backup, replace: boolean) => {
  await change((current) => {
    if (replace && memoryReplacementConflict(current.memories, backup)) {
      throw new AssistantLibraryError('duplicate')
    }
    const merge = <T extends { id: string; revision: string }>(local: T[], imported: T[]) => {
      const merged = new Map(local.map((item) => [item.id, item]))
      for (const item of imported) {
        if (!merged.has(item.id)) {
          merged.set(item.id, item)
        } else if (replace && JSON.stringify(merged.get(item.id)) !== JSON.stringify(item)) {
          merged.set(item.id, { ...item, revision: createId() })
        }
      }
      return [...merged.values()]
    }
    const deleted = [
      ...new Set([
        ...current.deleted,
        ...(backup.deleted ?? []).filter((id) => !current.memories.some((n) => n.id === id)),
      ]),
    ]
    const mergedMemories = merge(
      current.memories,
      backup.memories.filter((n) => !deleted.includes(n.id))
    )
    const localIds = new Set(current.memories.map(({ id }) => id))
    const memoryKeys = new Set(mergedMemories.filter(({ id }) => localIds.has(id)).map(memoryKey))
    const memories = mergedMemories.filter((note) => {
      if (localIds.has(note.id)) {
        return true
      }
      const key = memoryKey(note)
      if (memoryKeys.has(key)) {
        return false
      }
      memoryKeys.add(key)
      return true
    })
    const agents = merge(current.agents, backup.agents)
    if (agents.length > AGENT_LIMIT) {
      throw new AssistantLibraryError('limit')
    }
    const shared = new Set(current.memories.filter(n => !n.contextId && !n.agentId).map(n => n.id))
    return {
      ...current, agents, deleted,
      memories: memories.map(n => shared.has(n.id) && (n.agentId || n.contextId) ? privateCopy(n) : n),
    }
  })
  logEvent('settings', 'assistant.backup-imported', {
    hadMemories: backup.memories.length > 0,
    hadAgents: backup.agents.length > 0,
  })
}

export const dropMemoryJobs = (sessionId: string) =>
  change((s) =>
    s.jobs.some((j) => j.sessionId === sessionId)
      ? { ...s, jobs: s.jobs.filter((j) => j.sessionId !== sessionId) }
      : s
  )
export const discardMemoryJobs = (ids: string[]) =>
  change((s) => ({ ...s, jobs: s.jobs.filter((j) => !ids.includes(j.id)) }))
export const memoryResult = (result: MemoryResult, completed: string[] = []) =>
  change((s) => ({
    ...s,
    result,
    completedAt: Date.now(),
    jobs: completed.length ? s.jobs.filter((j) => !completed.includes(j.id)) : s.jobs,
  }))
const MAX_DECISION_JOBS = 100
export const addMemoryJob = (item: PendingMemory, allowed: () => boolean) =>
  change((s) => {
    if (
      !s.automatic ||
      !allowed() ||
      !canSendMemory(s, item.connection, item.sessionId) ||
      s.rejected.includes(item.messageId) ||
      s.jobs.some((j) => j.id === item.id) ||
      s.maintenance.recent?.some((x) => x.split('/').includes(item.id))
    ) {
      return s
    }

    const nextJobs = [item, ...s.jobs]
    let decisionsSeen = 0
    const boundedJobs = nextJobs.filter((j) => {
      if (j.kind !== 'decision') {
        return true
      }
      decisionsSeen += 1
      return decisionsSeen <= MAX_DECISION_JOBS
    })
    return {
      ...s,
      jobs: boundedJobs,
      ...(item.kind === 'hint' && { result: 'waiting' as const }),
    }
  })
export const forgetAutomaticTopic = (
  topic: string,
  origin: MemoryOrigin,
  allowed: () => boolean,
  relatedJobs: ReadonlySet<string>
) =>
  change((s) => {
    if (!s.enabled || !s.automatic || !allowed()) {
      return s
    }
    const matches = s.memories.filter(
      (n) =>
        n.contextId === origin.contextId &&
        n.agentId === origin.agentId &&
        forgetMatches(topic, n) &&
        n.updatedAt <= origin.observedAt &&
        !n.pinned &&
        n.observedAt
    )
    const jobs = s.jobs.filter((j) => !relatedJobs.has(j.id))
    if (!matches.length && jobs.length === s.jobs.length) {
      return s
    }
    return {
      ...s,
      memories: s.memories.filter((n) => !matches.includes(n)),
      jobs,
      rejected: [...new Set([...s.rejected, ...relatedJobs])],
      suggestions: s.suggestions.filter(
        (n) => n.agentId !== origin.agentId || !forgetMatches(topic, n)
      ),
    }
  })

export const setMemorySync = (syncMemory: boolean) => change((s) => ({ ...s, syncMemory }))
export const syncEnabled = () => {
  const { data, ready, failed } = useAssistantLibrary.getState()
  return ready && !failed && data.syncMemory === true && data.enabled
}
export async function memoryPacket() {
  const s = await readAssistantLibrary()
  if (!syncEnabled()) {
    return
  }
  const memories = s.memories
    .filter((n) => !n.agentId && !n.contextId && !containsCredential(n.text))
    .map((n) => ({ ...n, source: undefined }))
  return JSON.stringify({
    format: 'freeseek-memory-sync',
    version: 1,
    memories,
    deleted: s.deleted,
  })
}
// A remote edit can become identical to a different local note. Resolve this
// after applying all revisions, so packet order and which peer received it first
// cannot change the surviving identity. Never combine separate private scopes.
function mergeSharedDuplicates(
  records: Map<string, MemoryNote>, deleted: Set<string>, conflicts: MemoryNote[]
) {
  const keys = new Map<string, MemoryNote>()
  for (const note of records.values()) {
    if (note.agentId || note.contextId) { continue }
    const key = memoryKey(note)
    const other = keys.get(key)
    if (!other) {
      keys.set(key, note)
      continue
    }
    const [winner, loser] = note.id < other.id ? [note, other] : [other, note]
    const merged = {
      ...winner,
      source: winner.source ?? loser.source,
      pinned: winner.pinned || loser.pinned,
      updatedAt: Math.max(winner.updatedAt, loser.updatedAt),
      parents: [...new Set([loser.revision, ...(winner.parents ?? []), ...(loser.parents ?? [])])].slice(0, 128),
    }
    if (merged.pinned !== winner.pinned) {
      merged.parents = [winner.revision, ...merged.parents].slice(0, 128)
      merged.revision = createId()
    }
    records.delete(loser.id)
    records.set(winner.id, merged)
    keys.set(key, merged)
    deleted.add(loser.id)
    conflicts = conflicts.map(n => n.id === loser.id ? { ...n, id: winner.id } : n)
  }
  return conflicts
}

export async function receiveMemoryPacket(raw: string) {
  if (!syncEnabled()) {
    return
  }
  if (raw.length > BACKUP_LIMIT) {
    throw new AssistantLibraryError('limit')
  }
  const data = object(JSON.parse(raw))
  if (
    data.format !== 'freeseek-memory-sync' ||
    data.version !== 1 ||
    !Array.isArray(data.memories) ||
    !Array.isArray(data.deleted) ||
    !data.deleted.every(identity)
  ) {
    throw new AssistantLibraryError('invalid')
  }
  const incoming = data.memories.map(readMemory)
  if (new Set(incoming.map((n) => n.id)).size !== incoming.length) {
    throw new AssistantLibraryError('duplicate')
  }
  const tombstones = data.deleted
  await change((s) => {
    if (!s.syncMemory || !s.enabled) {
      return s
    }
    const privateIds = new Set(s.memories.filter((n) => n.agentId || n.contextId).map((n) => n.id))
    const deleted = new Set([...s.deleted, ...tombstones.filter((id) => !privateIds.has(id))])
    // Older versions kept the same id when a shared note became private.
    // A stale peer is evidence to withdraw that id, never to publish its local text.
    const shared = new Set(incoming.filter(n => !n.agentId && !n.contextId).map(n => n.id))
    const records = new Map(s.memories
      .filter(n => !deleted.has(n.id))
      .map(n => privateIds.has(n.id) && shared.has(n.id) ? privateCopy(n) : n)
      .map(n => [n.id, n]))
    let conflicts = s.conflicts.filter((n) => !deleted.has(n.id))
    for (const entry of incoming) {
      if (entry.agentId || entry.contextId || privateIds.has(entry.id) || deleted.has(entry.id)) {
        continue
      }
      const next = { ...entry, source: undefined }
      const previous = records.get(next.id)
      if (!previous) {
        records.set(next.id, next)
        continue
      }
      if (previous.revision === next.revision || previous.parents?.includes(next.revision)) {
        continue
      }
      if (next.parents?.includes(previous.revision)) {
        records.set(next.id, next)
        conflicts = conflicts.filter((n) => n.id !== next.id || !next.parents?.includes(n.revision))
      } else if (memoryKey(previous) === memoryKey(next) && previous.pinned === next.pinned) {
        const [a, b] = previous.revision < next.revision ? [previous, next] : [next, previous]
        records.set(a.id, {
          ...a, source: previous.source,
          parents: [...new Set([b.revision, ...(a.parents ?? []), ...(b.parents ?? [])])].slice(0, 128),
        })
      } else if (!conflicts.some((n) => n.revision === next.revision)) {
        conflicts.push(next)
      }
    }

    conflicts = mergeSharedDuplicates(records, deleted, conflicts)
    if (
      deleted.size === s.deleted.length &&
      records.size === s.memories.length &&
      s.memories.every((n) => records.get(n.id) === n) &&
      conflicts.length === s.conflicts.length &&
      conflicts.every((n, i) => n === s.conflicts[i])
    ) {
      return s
    }
    return { ...s, deleted: [...deleted], memories: [...records.values()], conflicts }
  })
}
export const resolveMemoryConflict = (
  local: MemoryNote,
  remote: MemoryNote,
  preferRemote: boolean
) =>
  change((s) => {
    if (
      !s.memories.some((n) => n.id === local.id && n.revision === local.revision) ||
      !s.conflicts.some((n) => n.id === local.id && n.revision === remote.revision)
    ) {
      throw new AssistantLibraryError('changed')
    }
    const merged = {
      ...(preferRemote ? remote : local),
      updatedAt: Date.now(),
      revision: createId(),
      parents: [
        ...new Set([
          local.revision,
          remote.revision,
          ...(local.parents ?? []),
          ...(remote.parents ?? []),
        ]),
      ].slice(0, 128),
    }
    const records = new Map(s.memories.map(n => [n.id, n.id === local.id ? merged : n]))
    const deleted = new Set(s.deleted)
    const conflicts = mergeSharedDuplicates(records, deleted, s.conflicts.filter(n => n.revision !== remote.revision))
    return { ...s, memories: [...records.values()], deleted: [...deleted], conflicts }
  })
export const clearSensitiveMemories = () =>
  change((s) => ({
    ...s,
    memories: s.memories.filter((n) => !containsCredential(n.text)),
    activity: s.activity.filter(
      (e) => !containsCredential(e.current.text) && !containsCredential(e.prior?.text ?? '')
    ),
    suggestions: s.suggestions.filter((n) => !containsCredential(n.text)),
    conflicts: s.conflicts.filter((n) => !containsCredential(n.text)),
  }))

export const markCloudMemory = (cloudMemoryWritten: boolean) =>
  change((s) => (!!s.cloudMemoryWritten === cloudMemoryWritten ? s : { ...s, cloudMemoryWritten }))
export const clearPendingHints = (providerId?: string) =>
  change((s) => {
    // Grants are "deepseek:<origin>" or "<profile id>:<revision>".
    const matches = (j: PendingMemory) =>
      j.kind === 'hint' && (providerId === undefined || j.connection.split(':', 1)[0] === providerId)
    return s.jobs.some(matches)
      ? { ...s, jobs: s.jobs.filter((j) => !matches(j)), result: 'cancelled' }
      : s
  })
