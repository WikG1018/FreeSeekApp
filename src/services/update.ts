import { create } from 'zustand'
import { Capacitor, registerPlugin } from '@capacitor/core'
import { App as CapacitorApp } from '@capacitor/app'
import { abortReason } from '../utils/abort.js'
import { openExternal } from '../utils/openExternal.js'
import { beginDiagnosticOperation, diagnosticError, logEvent } from './diagnostics/log.js'
import { isWindowsDesktop } from './api/windowsTransport.js'

/**
 * 应用内更新：检查版本、预下载并展示发行说明，用户确认安装。
 *
 * - 发布 API 与独立更新清单分别探测，兼容只代理 Release 附件的镜像站
 * - 结果缓存 6 小时，避免每次启动都请求
 * - 原生流式下载与已下载包均须验证大小、摘要、包名、版本与签名
 */
export const REPO = 'WikG1018/FreeSeekApp'
const RELEASES_API = `https://api.github.com/repos/${REPO}/releases`
const RELEASE_API = `${RELEASES_API}/latest`
const RELEASE_MANIFEST = `https://github.com/${REPO}/releases/latest/download/update.json`
const MIRRORS = ['https://gh-proxy.com/', 'https://ghfast.top/', 'https://ghproxy.net/']
const METADATA_SOURCES = [
  RELEASE_API,
  `https://gh-proxy.com/${RELEASE_API}`,
  RELEASE_MANIFEST,
  ...MIRRORS.map((mirror) => `${mirror}${RELEASE_MANIFEST}`),
]
const CACHE_KEY = 'freeseek:update-cache'
const cacheKey = () =>
  isWindowsDesktop()
    ? 'freeseek:windows-update-cache'
    : Capacitor.isNativePlatform()
      ? CACHE_KEY
      : 'freeseek:web-update-cache'
const CACHE_TTL = 6 * 3600_000
const FETCH_TIMEOUT = 8000
const NOTES_CACHE_KEY = 'freeseek:upgrade-notes'
const RELEASES_PER_PAGE = 30
// Keep this fixed range in sync with the native update metadata allowlists.
const RELEASES_MAX_PAGES = 10
const RELEASE_TAG = /^v\d+\.\d+\.\d+$/

type NativeUpdate = {
  /** 原生代发 GET：镜像站普遍不带 CORS 头，WebView 的 fetch 会被拦 */
  get: (o: { url: string; timeoutMs?: number }) => Promise<{ status: number; body: string }>
  hasFile: (
    o: PackageCheck & { fileName: string }
  ) => Promise<{ exists: boolean; path: string; size: number; partialBytes?: number }>
  probe?: (
    o: PackageCheck & { url: string; fileName: string; offset: number }
  ) => Promise<{ bytesPerSecond: number; supportsRange: boolean }>
  download: (
    o: PackageCheck & {
      url: string
      fileName: string
      stopIfSlow?: boolean
      allowRestart?: boolean
      automatic?: boolean
    }
  ) => Promise<
    | { path: string; size: number; cached?: boolean }
    | { restartRequired: true }
    | { storageDeferred: true }
    | { slow: true; bytesPerSecond: number }
  >
  cancel: () => Promise<void>
  install: (o: PackageCheck & { path: string }) => Promise<{ installed: boolean; reason?: string }>
  addListener: (
    event: 'progress',
    cb: (payload: { received: number; total: number }) => void
  ) => Promise<{ remove: () => Promise<void> }>
}

const UpdateNative = registerPlugin<NativeUpdate>('Update')
type PackageCheck = { expectedSize: number; sha256: string | null; version: string }
type PackageUpdater = Pick<
  NativeUpdate,
  'get' | 'hasFile' | 'probe' | 'download' | 'install' | 'addListener'
>
type ReleaseAsset = { name: string; size: number; url: string; sha256: string | null }

declare global {
  interface Window {
    freeseekWindowsUpdate?: PackageUpdater
  }
}

const packageUpdater = () => (isWindowsDesktop() ? window.freeseekWindowsUpdate : UpdateNative)
const browserUpdate = () => !isWindowsDesktop() && !Capacitor.isNativePlatform()
const online = () => navigator.onLine !== false

export type ReleaseInfo = {
  version: string
  tag: string
  notes: string
  publishedAt: string
  pageUrl: string
  apk: ReleaseAsset | null
  windows?: ReleaseAsset
  webFiles?: string[]
}

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'latest'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'error'

type UpdateState = {
  status: UpdateStatus
  release: ReleaseInfo | null
  /** 下载进度 0–100；未知总大小时为 -1 */
  percent: number
  filePath: string
  error: string
  lastCheckedAt: number
}

export const useUpdate = create<UpdateState>(() => ({
  status: 'idle',
  release: null,
  percent: 0,
  filePath: '',
  error: '',
  lastCheckedAt: 0,
}))

const appVersion = (): string =>
  document.querySelector('meta[name="application-version"]')?.getAttribute('content') ?? '0.0.0'

export const currentVersion = appVersion

const parseVersion = (value: string): number[] =>
  value
    .replace(/^v/i, '')
    .split(/[.-]/)
    .map((part) => Number.parseInt(part, 10) || 0)

/** 严格 semver 比较：latest > current 才提示更新 */
export const isNewer = (latest: string, current: string): boolean => {
  const a = parseVersion(latest)
  const b = parseVersion(current)
  const length = Math.max(a.length, b.length)
  for (let i = 0; i < length; i += 1) {
    const left = a[i] ?? 0
    const right = b[i] ?? 0
    if (left !== right) {
      return left > right
    }
  }
  return false
}

export const skipsVersions = (installed: string, available: string) => {
  const [major, minor, patch] = parseVersion(installed)
  return isNewer(available, `${major}.${minor}.${patch + 1}`)
}

export const publicReleaseNotes = (body: unknown): string =>
  typeof body === 'string'
    ? body
        .split(/\r?\n/)
        .filter(
          (line) =>
            !/打[赏賞]|收款[码碼]|感谢开发者|彩蛋|\bdonat(?:e|ion|ions)\b|\beaster eggs?\b/i.test(
              line
            )
        )
        .join('\n')
        .trim()
    : ''

type Cache = { at: number; release: ReleaseInfo | null; withdrawnThrough?: string }

const readCache = (): Cache => {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(cacheKey()) ?? 'null')
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'at' in parsed &&
      typeof parsed.at === 'number' &&
      Number.isFinite(parsed.at) &&
      'release' in parsed
    ) {
      const cached = parsed.release as ReleaseInfo | null
      if (!cached) {
        return { at: parsed.at, release: null }
      }
      if (browserUpdate()) {
        return {
          at: parsed.at,
          release: toWebRelease({
            version: cached.version,
            notes: cached.notes,
            files: cached.webFiles,
          }),
        }
      }
      const release = toRelease({
        tag_name: cached.tag,
        body: typeof cached.notes === 'string' ? cached.notes : '',
        published_at: typeof cached.publishedAt === 'string' ? cached.publishedAt : '',
        assets: [cached.apk, cached.windows].flatMap((asset) =>
          asset
            ? [
                {
                  name: asset.name,
                  size: asset.size,
                  browser_download_url: asset.url,
                  ...(asset.sha256 ? { digest: `sha256:${asset.sha256}` } : {}),
                },
              ]
            : []
        ),
      })
      const withdrawnThrough = 'withdrawnThrough' in parsed && typeof parsed.withdrawnThrough === 'string' &&
        RELEASE_TAG.test('v' + parsed.withdrawnThrough) ? parsed.withdrawnThrough : undefined
      return { at: parsed.at, release, withdrawnThrough }
    }
  } catch {
    // 忽略缓存损坏
  }
  return { at: 0, release: null }
}

const writeCache = (release: ReleaseInfo | null, withdrawnThrough?: string) => {
  try {
    localStorage.setItem(cacheKey(), JSON.stringify({ at: Date.now(), release, withdrawnThrough }))
  } catch {
    // 存储不可用时只在内存生效
  }
}

type GithubAsset = { name: string; size: number; browser_download_url: string; digest?: string }
type GithubRelease = {
  tag_name: string
  name?: string
  body?: string
  published_at?: string
  html_url?: string
  assets?: GithubAsset[]
}

const releaseAsset = (asset: GithubAsset | undefined, tag: string): ReleaseAsset | null => {
  if (!asset) {
    return null
  }
  const url = new URL(asset.browser_download_url)
  if (
    url.origin !== 'https://github.com' ||
    url.username ||
    url.password ||
    url.pathname !== `/${REPO}/releases/download/${tag}/${asset.name}` ||
    url.search ||
    url.hash ||
    !Number.isSafeInteger(asset.size) ||
    asset.size <= 0 ||
    asset.size > 512 * 1024 * 1024
  ) {
    throw new Error('Invalid release asset')
  }
  if (asset.digest != null && !/^sha256:[a-f0-9]{64}$/i.test(asset.digest)) {
    throw new Error('Invalid release digest')
  }
  return {
    name: asset.name,
    size: asset.size,
    url: url.href,
    sha256: asset.digest?.slice(7).toLowerCase() ?? null,
  }
}

export const toRelease = (data: GithubRelease): ReleaseInfo => {
  const tag = data.tag_name ?? ''
  if (!RELEASE_TAG.test(tag)) {
    throw new Error('Invalid release tag')
  }
  const assets = data.assets ?? []
  const apk = releaseAsset(
    assets.find((asset) => asset.name === `freeseek-${tag}-release.apk`),
    tag
  )
  let windows: ReleaseAsset | null = null
  try {
    windows = releaseAsset(
      assets.find((asset) => asset.name === `freeseek-${tag}-windows-x64-setup.exe`),
      tag
    )
  } catch {
    // Windows metadata does not change whether this release can be installed on Android.
  }
  return {
    version: tag.replace(/^v/i, ''),
    tag,
    notes: (data.body ?? '').trim(),
    publishedAt: data.published_at ?? '',
    pageUrl: `https://github.com/${REPO}/releases/tag/${tag}`,
    apk,
    ...(windows?.sha256 ? { windows } : {}),
  }
}

const availablePackage = (release: ReleaseInfo) =>
  isWindowsDesktop() ? release.windows : release.apk

const toWebRelease = (data: { version: unknown; notes: unknown; files: unknown }): ReleaseInfo => {
  const { version, notes, files } = data
  if (
    typeof version !== 'string' ||
    !Array.isArray(files) ||
    !files.length ||
    files.length > 32 ||
    files.some(
      (file) =>
        typeof file !== 'string' ||
        !/^static\/(?:js|css)\/(?:async\/)?[\w~.-]+\.[a-f0-9]{8}\.(?:js|css)$/.test(file)
    )
  ) {
    throw new Error('Invalid web update manifest')
  }
  return {
    ...toRelease({ tag_name: 'v' + version, body: typeof notes === 'string' ? notes : '' }),
    webFiles: [...new Set(files as string[])],
  }
}

/** 超时覆盖响应头和完整响应体；拒绝无限滴流与过大的 HTML 错误页。 */
const readText = async (url: string): Promise<{ status: number; text: string }> => {
  const updater = !browserUpdate() && packageUpdater()
  if (updater) {
    const result = await updater.get({ url, timeoutMs: FETCH_TIMEOUT })
    return { status: result.status, text: result.body }
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT)
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      redirect: 'error',
    })
    const reader = response.body?.getReader()
    if (!reader) {
      return { status: response.status, text: '' }
    }
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) {
          break
        }
        size += value.byteLength
        if (size > 2_000_000) {
          throw new Error('Metadata too large')
        }
        chunks.push(value)
      }
      const all = new Uint8Array(size)
      let offset = 0
      for (const chunk of chunks) {
        all.set(chunk, offset)
        offset += chunk.length
      }
      return { status: response.status, text: new TextDecoder().decode(all) }
    } finally {
      void reader.cancel().catch(() => {})
      reader.releaseLock()
    }
  } finally {
    clearTimeout(timer)
  }
}

type VersionNotes = { version: string; notes: string }
type UpgradeNotes = { entries: VersionNotes[]; complete: boolean }
type NotesCache = { range: string; at: number; entries: VersionNotes[] }
let pendingNotes: { range: string; result: Promise<UpgradeNotes> } | undefined

const readNotesPage = async (page: number) => {
  const url = `${RELEASES_API}?per_page=${RELEASES_PER_PAGE}&page=${page}`
  const sources =
    Capacitor.getPlatform() === 'android' ? [url, `https://gh-proxy.com/${url}`] : [url]
  for (const source of sources) {
    try {
      const { status, text } = await readText(source)
      if (status !== 200) {
        continue
      }
      const data: unknown = JSON.parse(text)
      if (Array.isArray(data) && data.length <= RELEASES_PER_PAGE) {
        return data
      }
    } catch {
      // Notes can fall back independently of the package update.
    }
  }
  return null
}

const collectUpgradeNotes = async (installed: string, available: string): Promise<UpgradeNotes> => {
  let cached: NotesCache | undefined
  const range = `${installed}..${available}`
  try {
    const stored = JSON.parse(localStorage.getItem(NOTES_CACHE_KEY) ?? 'null') as NotesCache | null
    if (stored?.range === range && Number.isFinite(stored.at) && Array.isArray(stored.entries)) {
      cached = {
        ...stored,
        entries: stored.entries.filter(
          (entry) =>
            typeof entry?.version === 'string' &&
            RELEASE_TAG.test('v' + entry.version) &&
            typeof entry.notes === 'string' &&
            isNewer(entry.version, installed) &&
            !isNewer(entry.version, available)
        ),
      }
      if (Date.now() - cached.at < CACHE_TTL) {
        return { entries: cached.entries, complete: true }
      }
    }
  } catch {
    // A damaged or unavailable cache does not prevent history retrieval.
  }

  const notes = new Map<string, string>()
  let complete = false
  let foundTarget = false
  for (let page = 1; page <= RELEASES_MAX_PAGES; page += 1) {
    const releases = await readNotesPage(page)
    if (!releases) {
      break
    }
    for (const item of releases) {
      if (
        !item ||
        item.draft !== false ||
        item.prerelease !== false ||
        typeof item.tag_name !== 'string' ||
        !RELEASE_TAG.test(item.tag_name)
      ) {
        continue
      }
      const version = item.tag_name.slice(1)
      if (!isNewer(version, installed) || isNewer(version, available)) {
        continue
      }
      if (version === available) {
        foundTarget = true
      }
      const body = publicReleaseNotes(item.body)
      if (body && !notes.has(version)) {
        notes.set(version, body)
      }
    }
    if (releases.length < RELEASES_PER_PAGE) {
      complete = foundTarget || browserUpdate()
      break
    }
  }
  if (!complete && cached) {
    return { entries: cached.entries, complete: true }
  }
  const entries = Array.from(notes, ([version, notes]) => ({ version, notes })).sort(
    (left, right) => (isNewer(left.version, right.version) ? -1 : 1)
  )
  if (complete) {
    try {
      localStorage.setItem(NOTES_CACHE_KEY, JSON.stringify({ range, at: Date.now(), entries }))
    } catch {
      // History remains usable with storage disabled or full.
    }
  }
  logEvent('update', 'notes.loaded', { version: available, versions: entries.length, complete })
  return { entries, complete }
}

export const loadUpgradeNotes = (installed: string, available: string): Promise<UpgradeNotes> => {
  const range = `${installed}..${available}`
  if (pendingNotes?.range === range) {
    return pendingNotes.result
  }
  const result = collectUpgradeNotes(installed, available).finally(() => {
    if (pendingNotes?.result === result) {
      pendingNotes = undefined
    }
  })
  pendingNotes = { range, result }
  return result
}

/** 依次尝试直连与镜像，返回第一个可用结果；全部失败返回 null */
const readReleaseSource = async (
  url: string
): Promise<{ release: ReleaseInfo; mirror: string } | null> => {
  const source = new URL(url).host,
    started = performance.now()
  try {
    const { status, text } = await readText(url)
    logEvent('update', 'metadata.response', {
      source,
      status,
      elapsedMs: Math.round(performance.now() - started),
    })
    if (status === 200) {
      const data = JSON.parse(text) as GithubRelease
      if (data?.tag_name) {
        const release = toRelease(data)
        if (
          availablePackage(release) ||
          (isWindowsDesktop() && !isNewer(release.version, currentVersion()))
        ) {
          return { release, mirror: source }
        }
      }
    }
  } catch (error) {
    logEvent('update', 'metadata.failed', { source, ...diagnosticError(error) }, 'warn')
  }
  return null
}

const fetchRelease = async () => {
  if (browserUpdate()) {
    const { status, text } = await readText(new URL('web-version.json', window.location.href).href)
    return status === 200 ? { release: toWebRelease(JSON.parse(text)), mirror: 'web' } : null
  }
  const official = await readReleaseSource(RELEASE_API)
  if (official) {
    return official
  }
  if (isWindowsDesktop()) {
    return readReleaseSource(RELEASE_MANIFEST)
  }
  // A successful mirror response can still be stale. Try the fallback sources within one timeout window.
  const results = await Promise.all(METADATA_SOURCES.slice(1).map(readReleaseSource))
  let latest: Awaited<ReturnType<typeof readReleaseSource>> = null
  for (const candidate of results) {
    if (candidate?.mirror === new URL(RELEASE_MANIFEST).host) {return candidate}
    if (candidate && (!latest || isNewer(candidate.release.version, latest.release.version))) {
      latest = candidate
    }
  }
  return latest
}

/** 把资源地址映射到某个镜像前缀下 */
const mirrored = (mirror: string, url: string) => (mirror ? `${mirror}${url}` : url)

const fileNameFor = (release: ReleaseInfo, asset: ReleaseAsset) =>
  isWindowsDesktop() ? asset.name : `freeseek-${release.version}.apk`
let preparedWebVersion = ''

const showRelease = async (
  release: ReleaseInfo,
  at: number,
  predownload = true
): Promise<boolean> => {
  const newer = isNewer(release.version, currentVersion())
  let path = ''
  let partialBytes = 0
  const asset = availablePackage(release)
  if (newer && asset && !browserUpdate()) {
    const cached = await packageUpdater()
      ?.hasFile({
        fileName: fileNameFor(release, asset),
        expectedSize: asset.size,
        sha256: asset.sha256,
        version: release.version,
      })
      .catch(() => null)
    if (cached?.exists) {
      path = cached.path
    }
    partialBytes = cached?.partialBytes ?? 0
  }
  const ready = Boolean(path || (release.webFiles && preparedWebVersion === release.version))
  useUpdate.setState({
    release,
    lastCheckedAt: at,
    status: ready ? 'ready' : newer ? 'available' : 'latest',
    filePath: path,
    percent: ready ? 100 : downloadPercent(partialBytes, asset?.size ?? 0),
    error: '',
  })
  if (
    predownload &&
    newer &&
    !ready &&
    online() &&
    (release.webFiles || (asset && (isWindowsDesktop() || Capacitor.getPlatform() === 'android')))
  ) {
    void downloadUpdate('automatic')
  }
  return newer
}

// ServiceWorkerRegistration methods do not accept an AbortSignal. A late result
// must not complete the next update attempt.
const withinUpdate = <T>(operation: Promise<T>, signal: AbortSignal) =>
  new Promise<T>((resolve, reject) => {
    const abort = () => reject(abortReason(signal))
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) {abort()}
    operation.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })

const verifyWebShell = async (release: ReleaseInfo, signal: AbortSignal) => {
  const worker = navigator.serviceWorker?.controller
  if (!worker) {return}
  if (typeof worker.postMessage !== 'function') {throw new Error('Missing shell responder')}
  const { port1, port2 } = new MessageChannel()
  let timer: number | undefined
  try {
    await withinUpdate(new Promise<void>((resolve, reject) => {
      const fail = () => reject(new Error('The offline page is not ready for this build'))
      timer = window.setTimeout(fail, 3000)
      port1.onmessage = ({ data }) => {
        if (worker === navigator.serviceWorker.controller && data?.version === release.version &&
            Array.isArray(data.files) && release.webFiles?.every(file => data.files.includes(file))) {
          resolve()
        } else {
          fail()
        }
      }
      worker.postMessage('freeseek-shell-info', [port2])
    }), signal)
  } finally {
    clearTimeout(timer)
    port1.close()
  }
}

const activateWebShell = async (signal: AbortSignal) => {
  if (!navigator.serviceWorker?.controller) {
    return
  }
  const registration = await withinUpdate(navigator.serviceWorker.getRegistration(), signal)
  if (!registration) {
    return
  }
  if (!registration.installing && !registration.waiting) {
    await withinUpdate(registration.update(), signal)
  }
  const worker = registration.installing ?? registration.waiting
  if (!worker) {
    return
  }
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      worker.removeEventListener('statechange', check)
      signal.removeEventListener('abort', abort)
    }
    const abort = () => {
      cleanup()
      reject(abortReason(signal))
    }
    const check = () => {
      if (worker.state === 'activated') {
        cleanup()
        resolve()
      } else if (worker.state === 'redundant') {
        cleanup()
        reject(new Error('Web update could not stage the application shell'))
      }
    }
    if (signal.aborted) {
      abort()
    } else {
      signal.addEventListener('abort', abort, { once: true })
      worker.addEventListener('statechange', check)
      check()
    }
  })
}

const prepareWebUpdate = async (release: ReleaseInfo, files: string[], trigger: string) => {
  useUpdate.setState({ status: 'downloading', percent: 0, error: '', filePath: '' })
  const finish = beginDiagnosticOperation('update', 'web.prepare', {
    version: release.version,
    trigger,
  })
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 30_000)
  try {
    for (const [index, path] of files.entries()) {
      const response = await fetch(new URL(path, window.location.href), {
        signal: controller.signal,
        mode: 'same-origin',
        cache: 'force-cache',
        redirect: 'error',
      })
      if (!response.ok || response.headers.get('content-type')?.includes('text/html')) {
        throw new Error('Web update resource unavailable')
      }
      await response.arrayBuffer()
      useUpdate.setState({ percent: Math.min(99, Math.round(((index + 1) / files.length) * 100)) })
    }
    await activateWebShell(controller.signal)
    await verifyWebShell(release, controller.signal)
    controller.signal.throwIfAborted()
    preparedWebVersion = release.version
    useUpdate.setState({ status: 'ready', percent: 100 })
    finish('completed', { files: files.length })
    return true
  } catch (error) {
    useUpdate.setState({ status: 'available', percent: 0, error: 'download-failed' })
    finish('failed', diagnosticError(error))
    return false
  } finally {
    clearTimeout(timer)
  }
}

/** 检查更新；返回是否有新版本 */
export const checkForUpdate = async ({ force = false } = {}): Promise<boolean> => {
  const state = useUpdate.getState()
  if (state.status === 'checking' || state.status === 'downloading') {
    return Boolean(state.release && isNewer(state.release.version, currentVersion()))
  }
  const cache = readCache()
  const known =
    state.release && (!cache.release || !isNewer(cache.release.version, state.release.version))
      ? state.release
      : cache.release
  useUpdate.setState({ status: 'checking', error: '' })
  if (!force && cache.release && Date.now() - cache.at < CACHE_TTL) {
    return showRelease(known ?? cache.release, cache.at)
  }

  logEvent('update', 'check.started', { force })
  const offline = async () => {
    if (known && isNewer(known.version, currentVersion())) {
      await showRelease(known, cache.at || state.lastCheckedAt, !browserUpdate())
      if (useUpdate.getState().status !== 'downloading') {
        useUpdate.setState({ error: 'network' })
      }
      logEvent(
        'update',
        'check.cached',
        { version: known.version, ready: useUpdate.getState().status === 'ready' },
        'warn'
      )
      return true
    }
    useUpdate.setState({ status: 'error', error: 'network' })
    return false
  }
  try {
    const found = await fetchRelease()
    if (!found) {
      return await offline()
    }
    const official = found.mirror === new URL(RELEASE_API).host || found.mirror === new URL(RELEASE_MANIFEST).host
    let withdrawnThrough = cache.withdrawnThrough
    if (official && withdrawnThrough && !isNewer(withdrawnThrough, found.release.version)) {
      withdrawnThrough = undefined
    }
    // Do not resurrect a withdrawn installer if the next check only reaches a stale mirror.
    const keepKnown = !official && !found.release.webFiles && known &&
      (isNewer(known.version, found.release.version) ||
        (withdrawnThrough && !isNewer(found.release.version, withdrawnThrough)))
    const release = keepKnown && known ? known : found.release
    if (official && known && isNewer(known.version, release.version)) {
      if (!withdrawnThrough || isNewer(known.version, withdrawnThrough)) {withdrawnThrough = known.version}
      clearTimeout(retryTimer)
      retryTimer = undefined
      retryAt = retryCount = 0
      retryVersion = ''
      preparedWebVersion = ''
    }
    writeCache(release, withdrawnThrough)
    const newer = await showRelease(release, Date.now())
    logEvent('update', 'check.completed', { version: release.version, newer, source: found.mirror })
    return newer
  } catch (error) {
    logEvent('update', 'check.failed', diagnosticError(error), 'error')
    return offline()
  }
}

const downloadPercent = (received: number, total: number) =>
  total > 0 ? Math.min(99, Math.round((received / total) * 100)) : 0

const RETRY_DELAYS = [15_000, 45_000, 120_000, 300_000]
let retryTimer: number | undefined
let retryAt = 0
let retryCount = 0
let retryVersion = ''

const resumeNativeUpdate = (networkRestored = false) => {
  if (browserUpdate() || !online() || (!networkRestored && Date.now() < retryAt)) {
    return
  }
  const { status, release } = useUpdate.getState()
  if (status === 'available' && release && availablePackage(release)) {
    void downloadUpdate('automatic')
  }
}

const scheduleUpdateRetry = () => {
  const delay = RETRY_DELAYS[Math.min(retryCount, RETRY_DELAYS.length - 1)]
  retryCount += 1
  retryAt = Date.now() + delay
  retryTimer = window.setTimeout(() => {
    retryTimer = undefined
    retryAt = 0
    resumeNativeUpdate()
  }, delay)
}

/** 尝试直连，连接失败或速度过慢时按镜像实际传输表现继续下载。 */
export const downloadUpdate = async (
  trigger: 'automatic' | 'manual' = 'manual'
): Promise<boolean> => {
  const { release, status } = useUpdate.getState()
  if (!release) {
    return false
  }
  if (status !== 'available' || !isNewer(release.version, currentVersion())) {
    return status === 'ready'
  }
  if (browserUpdate()) {
    return release.webFiles ? prepareWebUpdate(release, release.webFiles, trigger) : false
  }
  const asset = availablePackage(release)
  const updater = packageUpdater()
  if (!asset || !updater || (trigger === 'automatic' && !online())) {
    return false
  }

  clearTimeout(retryTimer)
  retryTimer = undefined
  if (retryVersion !== release.version) {
    retryVersion = release.version
    retryCount = 0
  }
  useUpdate.setState({ status: 'downloading', error: '', filePath: '' })
  const finish = beginDiagnosticOperation('update', 'download.transfer', {
    version: release.version,
    trigger,
    expectedBytes: asset.size,
    checksumAvailable: Boolean(asset.sha256),
  })
  let receivedBytes = 0
  const updateProgress = (received: number) => {
    receivedBytes = received
    useUpdate.setState({ percent: downloadPercent(received, asset.size) })
  }
  const listener = await updater
    .addListener('progress', ({ received }) => {
      if (useUpdate.getState().status === 'downloading') {
        updateProgress(received)
      }
    })
    .catch(() => null)

  const check = {
    fileName: fileNameFor(release, asset),
    expectedSize: asset.size,
    sha256: asset.sha256,
    version: release.version,
  }
  const ready = (
    path: string,
    source: string,
    extra: { cached?: boolean; resumedBytes?: number }
  ) => {
    retryAt = 0
    retryCount = 0
    useUpdate.setState({ status: 'ready', percent: 100, filePath: path })
    finish('completed', { source, receivedBytes: asset.size, ...extra })
    return true
  }

  let failure: unknown
  let attempts = 0
  let directRate = 0
  const deferredForSpace = new Error('Insufficient headroom for automatic download')
  const restartSources = new Set<string>()
  const attempt = async (url: string, stopIfSlow: boolean, allowRestart = false) => {
    attempts += 1
    const source = new URL(url).host
    try {
      const resumedBytes = receivedBytes
      const result = await updater.download({
        url, ...check, stopIfSlow, allowRestart,
        ...(trigger === 'automatic' && Capacitor.getPlatform() === 'android' && { automatic: true }),
      })
      if ('storageDeferred' in result) { throw deferredForSpace }
      if ('path' in result) {
        return ready(result.path, source, { cached: result.cached, resumedBytes })
      }
      if ('restartRequired' in result) {
        restartSources.add(url)
        logEvent('update', 'download.range-unavailable', { source, receivedBytes }, 'warn')
      } else {
        directRate = result.bytesPerSecond
        logEvent(
          'update',
          'download.direct-slow',
          { source, receivedBytes, bytesPerSecond: directRate },
          'warn'
        )
      }
    } catch (error) {
      if (error === deferredForSpace) { throw error }
      logEvent(
        'update',
        'download.source-failed',
        { source, receivedBytes, ...diagnosticError(error) },
        'warn'
      )
    }
    return false
  }

  try {
    const cached = await updater.hasFile(check)
    if (cached.exists) {
      return ready(cached.path, 'cache', { cached: true })
    }
    updateProgress(cached.partialBytes ?? 0)
    if (await attempt(asset.url, true)) {
      return true
    }
    if (online()) {
      const partial = await updater.hasFile(check).catch(() => null)
      updateProgress(partial?.partialBytes ?? receivedBytes)
      const offset = receivedBytes
      const probe = updater.probe
      const mirrorUrls = MIRRORS.map((mirror) => mirrored(mirror, asset.url))
      const measured = probe
        ? await Promise.all(
            mirrorUrls.map(async (url) => {
              const speed = await probe({ ...check, url, offset }).catch(() => null)
              return { url, speed }
            })
          )
        : []
      const ordered = measured
        .filter((item) => item.speed && item.speed.bytesPerSecond > 0)
        .sort(
          (left, right) =>
            (offset > 0
              ? Number(right.speed?.supportsRange) - Number(left.speed?.supportsRange)
              : 0) || (right.speed?.bytesPerSecond ?? 0) - (left.speed?.bytesPerSecond ?? 0)
        )
      if (probe) {
        logEvent('update', 'download.mirrors-measured', {
          candidates: measured.length,
          reachable: ordered.length,
          partialBytes: offset,
          bestBytesPerSecond: ordered[0]?.speed?.bytesPerSecond ?? 0,
        })
      }
      const fasterThanDirect = ({ speed }: (typeof measured)[number]) => {
        if (!speed) {
          return false
        }
        const actualRate =
          speed.bytesPerSecond * (speed.supportsRange ? 1 : 1 - offset / asset.size)
        return actualRate > directRate * 1.25
      }
      // Some mirrors reject a bounded sample but still serve a regular package request.
      const mirrors =
        ordered.length > 0
          ? ordered.filter(fasterThanDirect)
          : directRate === 0 && !restartSources.has(asset.url) && (probe || !isWindowsDesktop())
            ? mirrorUrls.map((url) => ({ url, speed: null }))
            : []
      for (const { url, speed } of mirrors) {
        if (offset > 0 && speed && !speed.supportsRange) {
          restartSources.add(url)
        } else if (await attempt(url, false)) {
          return true
        }
        if (!online()) {
          break
        }
      }
      // A full restart is useful only after resumable alternatives have been tried.
      if (online()) {
        for (const url of restartSources) {
          if (await attempt(url, false, true)) {
            return true
          }
          if (!online()) {
            break
          }
        }
        if (online() && directRate > 0 && !restartSources.has(asset.url)) {
          if (await attempt(asset.url, false)) {
            return true
          }
          if (
            online() &&
            restartSources.has(asset.url) &&
            (await attempt(asset.url, false, true))
          ) {
            return true
          }
        }
      }
    }
  } catch (error) {
    failure = error
    if (error !== deferredForSpace) {
      logEvent('update', 'download.failed', diagnosticError(error), 'error')
    }
  } finally {
    await listener?.remove().catch(() => {})
    if (useUpdate.getState().status === 'downloading') {
      const remaining = await updater.hasFile(check).catch(() => null)
      if (remaining?.exists) {
        ready(remaining.path, 'cache', { cached: true })
      } else if (failure === deferredForSpace) {
        // Retry on foreground or a new update check, never by cycling through mirrors.
        updateProgress(remaining?.partialBytes ?? receivedBytes)
        finish('cancelled', { reason: 'storage', attempts, receivedBytes })
        useUpdate.setState({ status: 'available', error: '', filePath: '' })
      } else {
        if (remaining) {
          updateProgress(remaining.partialBytes ?? 0)
        }
        finish('failed', {
          reason: 'sources-exhausted',
          attempts,
          receivedBytes,
          ...(failure ? diagnosticError(failure) : {}),
        })
        useUpdate.setState({ status: 'available', error: 'download-failed', filePath: '' })
        scheduleUpdateRetry()
      }
    }
  }
  return useUpdate.getState().status === 'ready'
}

const waitForSavedHistory = async () => {
  const { saveChatsBeforeRestart, useChatStore } = await import('./chat/store.js')
  const drafts = await import('./chat/drafts.js')
  const busy = () => {
    const risk = drafts.draftExitRisk()
    if (risk === 'draft-unsaved') {return risk}
    if (risk === 'draft-attachments' || ((browserUpdate() || isWindowsDesktop()) &&
        Object.keys(useChatStore.getState().streaming).length > 0)) {return 'active-chat'}
    return undefined
  }
  const reason = busy()
  if (reason) {return reason}
  if (!(await saveChatsBeforeRestart())) {return 'history-unsaved'}
  return busy()
}

/** 安装已下载的包或刷新网页。 */
export const installUpdate = async (): Promise<{ installed: boolean; reason?: string }> => {
  const { filePath, release, status } = useUpdate.getState()
  if (browserUpdate()) {
    if (status !== 'ready' || !release?.webFiles) {
      return { installed: false, reason: 'no-release' }
    }
    try {
      const reason = await waitForSavedHistory()
      if (reason) {
        return { installed: false, reason }
      }
      if (!navigator.onLine) {
        return { installed: false, reason: 'web-offline' }
      }
      logEvent('update', 'web.reload', { version: release.version })
      window.location.reload()
      return { installed: true }
    } catch (error) {
      logEvent('update', 'web.reload-failed', diagnosticError(error), 'error')
      return { installed: false, reason: 'install-failed' }
    }
  }
  if (!filePath || status !== 'ready') {
    return { installed: false, reason: 'no-file' }
  }
  try {
    const updater = packageUpdater()
    const asset = release && availablePackage(release)
    if (!release || !asset || !updater) {
      return { installed: false, reason: 'no-release' }
    }
    logEvent('update', 'install.requested', { version: release.version })
    const reason = await waitForSavedHistory()
    if (reason) {
      logEvent('update', 'install.waiting-for-history', { reason }, 'warn')
      return { installed: false, reason }
    }
    const result = await updater.install({
      path: filePath,
      expectedSize: asset.size,
      sha256: asset.sha256,
      version: release.version,
    })
    logEvent(
      'update',
      'install.result',
      {
        launched: result.installed,
        permissionRequired: result.reason === 'permission',
        version: release.version,
      },
      result.installed ? 'info' : 'warn'
    )
    if (!result.installed && result.reason !== 'permission') {
      useUpdate.setState({ status: 'available', filePath: '', percent: 0, error: 'install-failed' })
    }
    return result
  } catch (error) {
    logEvent('update', 'install.failed', diagnosticError(error), 'error')
    useUpdate.setState({ status: 'available', filePath: '', percent: 0, error: 'install-failed' })
    return { installed: false, reason: 'install-failed' }
  }
}

/** 打开发布页（查看更新说明 / 手动下载） */
export const openReleasePage = async (): Promise<void> => {
  const { release } = useUpdate.getState()
  await openExternal(release?.pageUrl ?? `https://github.com/${REPO}/releases/latest`)
}

/** 自动检查节流：防止快速重启/切前后台时反复请求 */
const AUTO_CHECK_THROTTLE = 60_000
/** 回到前台时，距上次检查超过这个时间才补查 */
const FOREGROUND_INTERVAL = 30 * 60_000
/** 常驻运行时每 6 小时检查一次 */
const PERIODIC_INTERVAL = 6 * 3600_000

let lastAutoCheck = 0

/**
 * 自动检查更新：
 * 1. 每次启动都查（不再被 6 小时缓存挡住），首屏渲染后 2.5 秒开始
 * 2. 回到前台超过 30 分钟补查一次
 * 3. 常驻运行时每 6 小时查一次
 * 查到新版本后自动准备安装包或网页资源，侧边栏可查看更新说明与进度。
 */
export const initUpdateChecker = (): void => {
  const run = (reason: string) => {
    const now = Date.now()
    if (now - lastAutoCheck < AUTO_CHECK_THROTTLE) {
      return
    }
    lastAutoCheck = now
    void checkForUpdate({ force: true }).catch(() => {
      // 网络异常时保持静默，用户手动点「检查更新」会看到失败提示
    })
    logEvent('update', 'auto-check', { reason })
  }

  // 启动检查：避开首屏渲染高峰
  window.setTimeout(() => run('startup'), 2500)

  // 回到前台补查（WebView 切后台会暂停定时器，所以用可见性事件兜底）
  const onForeground = () => {
    resumeNativeUpdate()
    if (Date.now() - lastAutoCheck > FOREGROUND_INTERVAL) {
      run('foreground')
    }
  }
  const onVisible = () => {
    if (document.visibilityState === 'visible') {
      onForeground()
    }
  }
  document.addEventListener('visibilitychange', onVisible)
  if (Capacitor.isNativePlatform()) {
    void CapacitorApp.addListener('appStateChange', ({ isActive }) => {
      if (isActive) {
        onForeground()
      }
    })
  }

  window.addEventListener('online', () => {
    if (browserUpdate()) {
      return
    }
    resumeNativeUpdate(true)
    const { status, error } = useUpdate.getState()
    if (status === 'idle' || status === 'error' || error === 'network') {
      void checkForUpdate({ force: true })
    }
  })

  window.addEventListener('offline', () => {
    if (Capacitor.getPlatform() === 'android' && useUpdate.getState().status === 'downloading') {
      void UpdateNative.cancel().catch((error) =>
        logEvent('update', 'download.disconnect-failed', diagnosticError(error), 'warn'))
    }
  })

  // 常驻检查
  window.setInterval(() => run('periodic'), PERIODIC_INTERVAL)
}
