/* Offline shell for the web app. Each deployment path has its own cache. */
const BUILD = '__FREESEEK_WEB_BUILD__'
const STARTUP_FILES = /* FreeSeek startup assets */ []
const DIALOG_FILES = /* FreeSeek dialog assets */ []
const LANGUAGE_PACKS = /* FreeSeek language packs */ {}
const scope = new URL(self.registration.scope)
const languageKey = new URL('./__active_language__', scope).href
const prefix = 'freeseek-shell-v2:' + scope.href + '|'
const cacheName = prefix + BUILD
const shell = scope.href
const previewPage = scope.pathname + 'static/artifact-preview.html'
const icons = [
  './static/artifact-preview.html',
  ...['', '-classic'].flatMap((suffix) => [
    './manifest' + suffix + '.webmanifest', suffix ? './startup-classic.png' : './startup-mark.png',
    './apple-touch-icon' + suffix + '.png', './icons/icon-192' + suffix + '.png',
    './icons/icon-512' + suffix + '.png', './icons/icon-maskable-512' + suffix + '.png',
  ]),
]
const optional = new Set(icons.map((path) => new URL(path, scope).pathname))
const assetPath = scope.pathname + 'static/'
const staticAsset = /\.(?:js|css|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|otf|wasm|mjs|json)$/

const stagedRequest = (path) =>
  new Request(new URL(path, scope), { cache: 'reload', credentials: 'omit' })

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(cacheName)
      // Leave the previous worker active if a deployment is still missing a startup file.
      try {
        await cache.addAll(['./', ...STARTUP_FILES, ...DIALOG_FILES].map(stagedRequest))
      } catch (error) {
        await caches.delete(cacheName).catch(() => {})
        throw error
      }
      await Promise.all(icons.map((path) => cache.add(stagedRequest(path)).catch(() => undefined)))
      // Staging an update must not evict a user's offline language.
      const previous = (await previousCaches()).slice(-1)[0]
      if (previous) {
        const saved = await lookup(languageKey, previous)
        if (saved) {
          await cacheLanguage(await saved.text()).catch(() => undefined)
        }
      }
      await self.skipWaiting()
    })()
  )
})

const previousCaches = async () =>
  (await caches.keys().catch(() => [])).filter(
    (name) => name !== cacheName && name.startsWith(prefix)
  )

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // Keep the last build's hashed assets for tabs that are still running its code.
      const outdated = (await previousCaches()).slice(0, -1)
      await Promise.all(outdated.map((name) => caches.delete(name)))
      await self.clients.claim()
    })()
  )
})

self.addEventListener('message', (event) => {
  if (event.data === 'freeseek-shell-info' && event.ports[0]) {
    // Report the staged HTML, not the version advertised by the network.
    event.waitUntil((async () => {
      const response = await lookup(shell)
      const html = response ? await response.text() : ''
      const meta = html.match(/<meta\b[^>]*\bname=["']?application-version["']?[^>]*>/i)
      const content = meta && meta[0].match(/\bcontent=["']?([\d.]+)/i)
      const version = content && content[1]
      event.ports[0].postMessage({ version, files: STARTUP_FILES })
    })())
  }
  if (event.data && event.data.type === 'freeseek-language') {
    event.waitUntil(cacheLanguage(event.data.locale).catch(() => undefined))
  }
  if (event.data === 'skip-waiting') {
    event.waitUntil(self.skipWaiting())
  }
})

const cacheable = (response) =>
  response.status === 200 &&
  response.type === 'basic' &&
  !response.redirected &&
  !/\b(?:no-store|private)\b/i.test(response.headers.get('cache-control') || '')

const save = async (request, response) => {
  try {
    await (await caches.open(cacheName)).put(request, response)
  } catch {
    // Quota or private browsing restrictions should leave the network response usable.
  }
}

const lookup = (request, name = cacheName) =>
  caches
    .open(name)
    .then((cache) => cache.match(request))
    .catch(() => undefined)

const network = async (request) => {
  const response = await fetch(request)
  return {
    response,
    saved: cacheable(response) ? save(request, response.clone()) : undefined,
  }
}

// Only fetch compiler-emitted names. No URLs or app data are accepted from a tab.
const cacheLanguage = async (locale) => {
  if (typeof locale !== 'string') {return}
  const cache = await caches.open(cacheName)
  if (locale === 'zh-CN' || locale === 'en-US') {
    await cache.delete(languageKey)
    return
  }
  if (!Object.prototype.hasOwnProperty.call(LANGUAGE_PACKS, locale)) {return}
  await save(languageKey, new Response(locale))
  await Promise.all(LANGUAGE_PACKS[locale].map(async (file) => {
    const request = new Request(new URL(file, scope), {credentials: 'omit'})
    if (await lookup(request)) {return}
    const {saved} = await network(request)
    await saved
  }))
}

const navigate = async (request) => {
  // The active worker serves only the HTML whose startup assets it staged together.
  const staged = await lookup(shell)
  return { response: staged || (await fetch(request).catch(() => Response.error())) }
}

const loadAsset = async (request) => {
  const cached = await lookup(request)
  if (cached) {
    return { response: cached }
  }
  // Current requests can still reference an immutable chunk from the preceding build.
  if (/\.[a-f0-9]{8}\.[^./]+$/i.test(new URL(request.url).pathname)) {
    const previous = (await previousCaches()).slice(-1)[0]
    if (previous) {
      const old = await lookup(request, previous)
      if (old) {
        return { response: old }
      }
    }
  }
  return network(request).catch(() => ({ response: Response.error() }))
}

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (
    request.method !== 'GET' ||
    request.headers.has('range') ||
    request.headers.has('authorization')
  ) {
    return
  }
  const url = new URL(request.url)
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) {
    return
  }
  const navigation = request.mode === 'navigate'
  const isShell = url.pathname === scope.pathname || url.pathname === scope.pathname + 'index.html'
  const asset =
    optional.has(url.pathname) ||
    (url.pathname.startsWith(assetPath) && staticAsset.test(url.pathname))
  if (
    navigation ? !isShell && url.pathname !== previewPage : !asset || request.cache === 'no-store' || request.cache === 'reload'
  ) {
    return
  }
  const result = navigation && isShell ? navigate(request) : loadAsset(request)
  event.respondWith(result.then(({ response }) => response))
  event.waitUntil(result.then(({ saved }) => saved).catch(() => undefined))
})
