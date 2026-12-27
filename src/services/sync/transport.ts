import { Capacitor, registerPlugin } from '@capacitor/core'
import { base64, check, decode, encoder, fail, isObject, requireSync } from './common.js'
import type { CloudConfig } from './types.js'

type Id = { id: string }
type VaultSlot = { slot?: 'peers' }
export type Beacon = { data: string; address?: string; port?: number }
type DavParams = Id & Omit<CloudConfig, 'passphrase'> & {
  automatic?: boolean
  method: 'MKCOL' | 'GET' | 'PUT' | 'PROPFIND'
  name?: string
  data?: string
  condition?: string
}
type DavResult = { status: number; data?: string; etag?: string }

export type SyncTransport = {
  dav: (params: DavParams) => Promise<DavResult>
  listen: (params: Id & { automatic?: boolean }) => Promise<{ address: string; port: number }>
  connect: (params: Id & { address: string; port: number; automatic?: boolean }) => Promise<void>
  accept: (params: Id) => Promise<void>
  send: (params: Id & { data: string }) => Promise<void>
  receive: (params: Id) => Promise<{ data: string }>
  close: (params: Id) => Promise<void>
  discover: (params: Id) => Promise<void>
  nextBeacon: (params: Id) => Promise<Partial<Beacon>>
  beacon: (params: Id & Beacon) => Promise<void>
  saveSecret: (params: VaultSlot & { value: string }) => Promise<void>
  hasSecret: (params?: VaultSlot) => Promise<{ present: boolean }>
  readSecret: (params?: VaultSlot) => Promise<{ value?: string }>
  clearSecret: (params?: VaultSlot) => Promise<void>
}

declare global {
  interface Window {
    freeseekSync?: SyncTransport
  }
}

const android = registerPlugin<SyncTransport>('SyncTransport')
const bridge = () => window.freeseekSync ?? (Capacitor.getPlatform() === 'android' ? android : null)
export const supportsNativeSync = () => !!bridge()
export const nativeSync = () => bridge() ?? fail('SYNC_UNSUPPORTED')

export const checkConfig = (config: CloudConfig) => {
  requireSync(isObject(config) && typeof config.baseUrl === 'string' && config.baseUrl.length <= 2048 &&
    typeof config.username === 'string' && config.username.trim() && config.username.length <= 512 &&
    !config.username.includes(':') && typeof config.password === 'string' &&
    config.password.trim().length && config.password.length <= 8192 &&
    ![...config.username, ...config.password].some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127) &&
    typeof config.passphrase === 'string' && Array.from(config.passphrase.trim()).length >= 10 &&
    config.passphrase !== config.password &&
    config.passphrase.length <= 1024, 'SYNC_INVALID')
  try {
    const url = new URL(config.baseUrl.trim())
    requireSync(url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash &&
      !/[?#\\]/.test(config.baseUrl), 'SYNC_INVALID')
    return url.href.replace(/\/+$/, '') + '/'
  } catch {
    return fail('SYNC_INVALID')
  }
}

export const saveCloudConfig = async (config: CloudConfig) => {
  const baseUrl = checkConfig(config)
  const { username, password, passphrase } = config
  await nativeSync().saveSecret({ value: JSON.stringify({ baseUrl, username, password, passphrase }) })
}
export const readCloudConfig = async (): Promise<CloudConfig | null> => {
  if (!supportsNativeSync()) { return null }
  const { value } = await nativeSync().readSecret()
  if (!value) { return null }
  try {
    const saved = JSON.parse(value) as CloudConfig
    checkConfig(saved)
    return saved
  } catch {
    return fail('SYNC_SECRET')
  }
}
export const forgetCloudConfig = () => nativeSync().clearSecret()
export const hasCloudConfig = async () => (await nativeSync().hasSecret()).present

const maxResponse = 4 * 1024 * 1024
const propfind = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>'

/** Browser builds can use only HTTPS providers that explicitly allow WebDAV via CORS. */
const browserDav = async (params: DavParams, signal: AbortSignal): Promise<DavResult> => {
  const { baseUrl, username, password, method, name, data } = params
  const headers = new Headers({ Authorization: 'Basic ' + base64(encoder.encode(username + ':' + password)) })
  if (method === 'PROPFIND') {
    headers.set('Depth', '1')
    headers.set('Content-Type', 'application/xml; charset=utf-8')
  }
  if (method === 'PUT') {
    headers.set('Content-Type', 'application/octet-stream')
    if (params.condition) {
      headers.set(params.condition === '*' ? 'If-None-Match' : 'If-Match', params.condition)
    }
  }
  const paths = method === 'MKCOL' ? ['FreeSeekSync/', 'FreeSeekSync/v1/', 'FreeSeekSync/v1/data/'] :
    ['FreeSeekSync/v1/' + (name ?? '')]
  for (const path of paths) {
    const controller = new AbortController()
    const cancel = () => controller.abort()
    const timeout = window.setTimeout(cancel, 60_000)
    signal.addEventListener('abort', cancel)
    try {
      check(signal)
      const response = await fetch(baseUrl + path, {
        method, headers, body: method === 'PROPFIND' ? propfind : data, credentials: 'omit',
        redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer', signal: controller.signal,
      })
      const status = response.status
      if (method === 'MKCOL' && (response.ok || status === 405)) {
        await response.body?.cancel()
        continue
      }
      if (!response.ok || method === 'PUT' || method === 'MKCOL') {
        await response.body?.cancel()
        return { status }
      }
      const reader = response.body?.getReader()
      if (!reader) { return fail('SYNC_PROTOCOL') }
      const parts: Uint8Array<ArrayBuffer>[] = []
      let size = 0
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) { break }
          size += value.byteLength
          requireSync(size <= maxResponse, 'SYNC_TOO_LARGE')
          parts.push(value)
        }
      } finally {
        await reader.cancel().catch(() => {})
      }
      return { status, etag: response.headers.get('etag') ?? undefined, data: decode(new Uint8Array(await new Blob(parts).arrayBuffer())) }
    } catch (error) {
      check(signal)
      if (controller.signal.aborted) { return fail('SYNC_TIMEOUT') }
      if (error instanceof TypeError) { return fail('SYNC_NETWORK') }
      throw error
    } finally {
      clearTimeout(timeout)
      signal.removeEventListener('abort', cancel)
    }
  }
  return { status: 200 }
}

export const webDav = (id: string, config: CloudConfig, signal: AbortSignal, automatic = false) => {
  const baseUrl = checkConfig(config)
  const { username, password } = config
  const call = async (method: DavParams['method'], name?: string, data?: string, condition?: string, optional=false) => {
    check(signal)
    if (name) {
      requireSync(/^(?:[a-f0-9]{32}|data\/[a-f0-9]{64})\.fs$/.test(name))
    }
    requireSync((data?.length ?? 0) <= maxResponse, 'SYNC_TOO_LARGE')
    const request = { id, baseUrl, username, password, method, name, data, condition, automatic }
    const transport = bridge()
    const result = transport ? await transport.dav(request) : await browserDav(request, signal)
    check(signal)
    const { status } = result
    if(optional&&status===404){return result}
    if (status === 401 || status === 403) { return fail('SYNC_AUTH') }
    if (status === 412 || status === 409 || status === 423) { return fail('SYNC_CHANGED') }
    if (status === 429) { return fail('SYNC_RATE_LIMIT') }
    if (status === 507) { return fail('SYNC_QUOTA') }
    if (status === 413) { return fail('SYNC_TOO_LARGE') }
    requireSync(status >= 200 && status < 300, status >= 500 ? 'SYNC_NETWORK' : 'SYNC_PROTOCOL')
    return result
  }
  return {
    prepare: () => call('MKCOL'),
    list: async () => (await call('PROPFIND')).data ?? '',
    optional: (name:string)=>call('GET',name,undefined,undefined,true),
    getIndex: (name: string) => call('GET', name),
    get: async (name: string) => (await call('GET', name)).data ?? '',
    put: (name: string, data: string, condition?: string) => call('PUT', name, data, condition),
  }
}
