import type { ProviderProfile } from './providers.js'

export type ProviderCatalogLimits = {
  totalWindow?: number
  inputWindow?: number
  outputLimit?: number
}

const LOOKUP_TTL = 60 * 60_000
const RETRY_TTL = 5 * 60_000
const MAX_ENTRIES = 200

const catalogs = new Map<string, { limits?: ProviderCatalogLimits; expiresAt: number }>()
const acceptedInputs = new Map<string, { tokens: number; expiresAt: number }>()

export const modelCapabilityKey = (profile: ProviderProfile, model: string) =>
  JSON.stringify([profile.id, profile.revision, profile.protocol, profile.url, profile.modelListUrl, model])

const read = <T extends { expiresAt: number }>(entries: Map<string, T>, key: string) => {
  const item = entries.get(key)
  if (item && item.expiresAt > Date.now()) {
    return item
  }
  entries.delete(key)
  return undefined
}

const write = <T>(entries: Map<string, T>, key: string, item: T) => {
  entries.delete(key)
  entries.set(key, item)
  if (entries.size > MAX_ENTRIES) {
    const oldest = entries.keys().next().value
    if (oldest !== undefined) {
      entries.delete(oldest)
    }
  }
}

export const cachedCatalogLookup = (key: string) => read(catalogs, key)

export const cachedProviderLimits = (profile: ProviderProfile, model: string) =>
  cachedCatalogLookup(modelCapabilityKey(profile, model))?.limits

export const cacheCatalogLimits = (key: string, limits: ProviderCatalogLimits | undefined, retry = false) =>
  write(catalogs, key, {
    limits,
    expiresAt: Date.now() + (retry ? RETRY_TTL : LOOKUP_TTL),
  })

export const acceptedModelInput = (profile: ProviderProfile, model: string) =>
  read(acceptedInputs, modelCapabilityKey(profile, model))?.tokens

/** A single successful request establishes a lower bound, never an advertised maximum. */
export const rememberAcceptedModelInput = (profile: ProviderProfile, model: string, tokens: number) => {
  const key = modelCapabilityKey(profile, model)
  if (Number.isSafeInteger(tokens) && tokens > (read(acceptedInputs, key)?.tokens ?? 0)) {
    write(acceptedInputs, key, { tokens, expiresAt: Date.now() + LOOKUP_TTL })
  }
}
