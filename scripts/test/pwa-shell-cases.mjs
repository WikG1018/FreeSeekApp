// Run against a production build. The browser and server are confined to loopback.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { chromium } from 'playwright'

const dist = new URL('../../dist/', import.meta.url)
const types = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
}
const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost')
  if (url.pathname === '/fixture') {
    response.setHeader('Content-Type', 'text/html')
    response.end('<!doctype html><title>Sibling cache fixture</title>')
    return
  }
  if (url.pathname === '/free-a/static/session.json') {
    response.setHeader('Content-Type', 'application/json')
    response.setHeader('Cache-Control', 'public, max-age=60')
    response.end(JSON.stringify({ authenticated: Boolean(request.headers.authorization) }))
    return
  }
  if (url.pathname === '/free-a/static/private.json') {
    response.setHeader('Content-Type', 'application/json')
    response.setHeader('Cache-Control', 'private, no-store')
    response.end('{"private":true}')
    return
  }
  const asset = /^\/free-[ab]\/([a-zA-Z0-9./_-]*)$/.exec(url.pathname)?.[1]
  if (asset === undefined || asset.split('/').includes('..')) {
    response.writeHead(404).end()
    return
  }
  const path = asset || 'index.html'
  try {
    const bytes = await readFile(new URL(path, dist))
    response.setHeader('Content-Type', types[extname(path)] ?? 'application/octet-stream')
    response.setHeader('Cache-Control', 'max-age=0, must-revalidate')
    response.end(bytes)
  } catch {
    response.writeHead(404).end()
  }
})

const siblingCache = 'other-site-cache'
const openSettings = async (tab) => {
  const button = tab.getByTestId('sider-footer').getByRole('button', { name: '设置', exact: true })
  if (!(await button.isVisible())) {
    await tab.locator('[aria-controls="mobile-sider"]').click()
  }
  await button.click()
}
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port
const browser = await chromium.launch()
try {
  const context = await browser.newContext({
    locale: 'zh-CN',
    viewport: { width: 390, height: 844 },
  })
  await context.addInitScript(() => {
    window.cspViolations = []
    document.addEventListener('securitypolicyviolation', (event) => {
      window.cspViolations.push(event.effectiveDirective)
    })
    // The shell must cache compatibility chunks even if they loaded before worker activation.
    Object.defineProperty(Array.prototype, 'toReversed', {
      configurable: true,
      writable: true,
      value: undefined,
    })
    localStorage.setItem('freeseek:notice-version', '1')
    localStorage.setItem('freeseek:onboarded', '1')
    localStorage.setItem('freeseek:author-note-seen', '1')
  })
  const page = await context.newPage()
  await page.goto(origin + '/fixture')
  await page.evaluate(async (key) => {
    const cache = await caches.open(key)
    await cache.put('/fixture', new Response('keep sibling data'))
  }, siblingCache)
  await page.goto(origin + '/free-a/')
  await page.getByTestId('chat-composer').waitFor()
  assert.deepEqual(await page.evaluate(() => window.cspViolations), [], 'CSP blocked the app startup')
  const inlineAllowed = await page.evaluate(() => {
    const script = document.createElement('script')
    script.textContent = 'window.unapprovedScriptRan = true'
    document.head.appendChild(script)
    script.remove()
    return Boolean(window.unapprovedScriptRan)
  })
  assert.equal(inlineAllowed, false, 'production page allowed an unapproved inline script')
  await page.waitForFunction(() => window.cspViolations.includes('script-src-elem'))
  // Localhost is a secure context. Register explicitly since the production page expects HTTPS.
  await page.evaluate(() => navigator.serviceWorker.register('./sw.js').then(() => true))
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller))
  const shell = await page.evaluate(async () => {
    const version = await (await fetch('./web-version.json', { cache: 'no-store' })).json()
    const info = await new Promise((resolve, reject) => {
      const channel = new MessageChannel()
      const timer = setTimeout(() => reject(new Error('Missing worker version')), 3000)
      channel.port1.onmessage = e => {
        clearTimeout(timer)
        channel.port1.close()
        resolve(e.data)
      }
      navigator.serviceWorker.controller.postMessage('freeseek-shell-info', [channel.port2])
    })
    return { version, info }
  })
  assert.equal(shell.info.version, shell.version.version)
  assert.deepEqual(shell.info.files, shell.version.files)
  const online = await page.evaluate(async (siblingCache) => {
    const response = await fetch('./static/session.json', {
      headers: { Authorization: 'Bearer test-session' },
    })
    await fetch('./static/private.json')
    await fetch('./web-version.json', { cache: 'no-store' })
    const keys = await caches.keys()
    return {
      sibling: keys.includes(siblingCache),
      authenticated: (await response.json()).authenticated,
      cachedAuthenticated: Boolean(
        await caches.match(new URL('./static/session.json', location.href))
      ),
      cachedPrivate: Boolean(await caches.match(new URL('./static/private.json', location.href))),
      cachedVersion: Boolean(await caches.match(new URL('./web-version.json', location.href))),
      keys,
    }
  }, siblingCache)

  assert(!shell.info.files.some(file=>file.includes('locale-')), 'additional languages must load on demand')
  await page.evaluate(()=>localStorage.setItem('freeseek:locale','ar'))
  const second = await context.newPage()
  await second.goto(origin + '/free-b/')
  await second.getByTestId('chat-composer').waitFor()
  await second.evaluate(() => navigator.serviceWorker.register('./sw.js').then(() => true))
  await second.waitForFunction(() => Boolean(navigator.serviceWorker.controller))
  await second.waitForFunction(async () => {
    const cacheName=(await caches.keys()).find(name => name.includes('/free-b/'))
    if(!cacheName) return false
    const items=await (await caches.open(cacheName)).keys()
    return items.some(item=>item.url.includes('/locale-ar.'))
  }, null,{ timeout:10_000 })
  const requestedLanguages=await second.evaluate(()=>performance.getEntriesByType('resource').filter(e=>e.name.includes('/locale-')).map(e=>e.name))
  assert.equal(requestedLanguages.length,1)
  assert.match(requestedLanguages[0],/\/locale-ar\./)
  const afterSecondInstall = await second.evaluate(() => caches.keys())

  await context.setOffline(true)
  const offlineArabic = await context.newPage()
  await offlineArabic.goto(origin + '/free-b/')
  await offlineArabic.getByTestId('chat-composer').waitFor({timeout:10_000})
  assert.deepEqual(await offlineArabic.evaluate(()=>[document.documentElement.lang,document.documentElement.dir,window.cspViolations]), ['ar','rtl',[]])
  await offlineArabic.evaluate(()=>localStorage.removeItem('freeseek:locale'))
  await offlineArabic.close()
  const offline = await context.newPage()
  const failures = []
  offline.on('requestfailed', (request) => {
    failures.push({ path: new URL(request.url()).pathname, error: request.failure()?.errorText })
  })
  offline.on('pageerror', (error) => failures.push({ error: error.message }))
  let composerReady = false
  try {
    await offline.goto(origin + '/free-a/', { waitUntil: 'domcontentloaded', timeout: 10_000 })
    await offline.getByTestId('chat-composer').waitFor({ timeout: 10_000 })
    composerReady = await offline.evaluate(() => typeof Array.prototype.toReversed === 'function')
  } catch (error) {
    console.log('Offline startup:', error.message.split('\n')[0])
    const state = await offline
      .evaluate(() => ({
        controlled: Boolean(navigator.serviceWorker.controller),
        startup: window.__FreeSeekStartup?.snapshot?.(),
      }))
      .catch(() => undefined)
    console.log(JSON.stringify({ failures, state }))
  }
  console.log(JSON.stringify({ online, afterSecondInstall, composerReady }))
  assert.equal(online.sibling, true, 'activation must keep caches owned by another site')
  assert.equal(online.authenticated, true)
  assert.equal(
    online.cachedAuthenticated,
    false,
    'an authenticated response must never enter the shell cache'
  )
  assert.equal(online.cachedPrivate, false, 'private responses must remain network-only')
  assert.equal(online.cachedVersion, false, 'web updates must be checked against the network')
  assert.equal(afterSecondInstall.includes(siblingCache), true)
  assert.equal(
    afterSecondInstall.filter((key) => key !== siblingCache).length,
    2,
    'scopes keep separate shell caches'
  )
  assert.equal(composerReady, true, 'the app must open offline after just one online visit')
  // No settings route has been opened yet. Both its CSS and JS must work from the shell.
  await openSettings(offline)
  await offline.getByTestId('settings-directory').waitFor({ timeout: 5000 })
  await offline.getByText('数据管理', { exact: true }).click()
  await offline.getByText('导入历史对话', { exact: true }).waitFor({ timeout: 5000 })
  assert.deepEqual(failures.filter((item) => item.path?.includes('/dialog-')), [])
  console.log('PASS settings and backup entry available on first offline open')
  console.log(
    'PASS production PWA cold offline startup, separate cache scopes and network-only responses'
  )
  await context.close()

  // A failed dynamic import must not poison subsequent opens for the life of the tab.
  const interrupted = await browser.newContext({
    locale: 'zh-CN', viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  })
  try {
    await interrupted.addInitScript(() => {
      for (const key of ['notice-version', 'onboarded', 'author-note-seen', 'role-voice-intro-seen', 'theme-intro-seen']) {
        localStorage.setItem('freeseek:' + key, '1')
      }
    })
    const tab = await interrupted.newPage()
    const settingsScript = /\/dialog-settings\.[a-f0-9]+\.js$/
    let offline = true
    let retries = 0
    const block = Promise.withResolvers()
    await tab.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) {return route.abort()}
      if (settingsScript.test(url.pathname)) {
        // Warm-up, pointer entry and an explicit open can each start the import.
        if (offline) return route.abort('internetdisconnected')
        retries++
        return block.promise.then(() => route.continue())
      }
      return route.continue()
    })
    const warmup = tab.waitForEvent('requestfailed', request => settingsScript.test(request.url()))
    await tab.goto(origin + '/free-a/')
    await tab.getByTestId('chat-composer').waitFor()
    await warmup
    const error = tab.getByText('暂时打不开，请再试一次。', { exact: true })
    assert.equal(await error.isVisible(), false, 'a failed background warm-up must stay silent')
    await openSettings(tab)
    await error.waitFor({ timeout: 5000 })
    offline = false
    const pending = tab.waitForRequest(settingsScript, { timeout: 5000 })
    await openSettings(tab)
    await pending
    await tab.evaluate(() => new Promise((resolve) => {
      window.addEventListener('popstate', () => requestAnimationFrame(() => resolve()), { once: true })
      history.back()
    }))
    const loaded = tab.waitForResponse(settingsScript, { timeout: 5000 })
    block.resolve()
    await (await loaded).finished()
    await tab.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    assert.equal(await tab.getByTestId('mobile-sider').getAttribute('aria-hidden'), 'false',
      'back during a slow settings import must leave the drawer open')
    assert.equal(await tab.getByTestId('settings-directory').count(), 0)
    await openSettings(tab)
    await tab.getByTestId('settings-directory').waitFor({ timeout: 5000 })
    assert.equal(await error.isVisible(), false)
    assert.equal(retries, 1, 'a successful retry must be shared and cached')
    console.log('PASS reopening settings retries a failed chunk in the same tab')
    console.log('PASS back before settings finish loading does not close the drawer or reopen settings')
  } finally {
    await interrupted.close()
  }

  // The development harness imports all polyfills. Exercise the real bootstrap on partially
  // modern runtimes, where the startup APIs existed but newer array methods did not.
  for (const missing of ['toReversed', 'toSorted', 'findLast', 'AbortController', 'throwIfAborted']) {
    const search = missing === 'toReversed'
    const legacy = await browser.newContext({
      locale: 'zh-CN',
      viewport: { width: 390, height: 844 },
      serviceWorkers: 'block',
    })
    try {
      await legacy.addInitScript(({ missing, search }) => {
        if (missing === 'AbortController') {
          delete window.AbortController
          delete window.AbortSignal
        } else if (missing === 'throwIfAborted') {
          delete AbortSignal.prototype.throwIfAborted
        } else {
          Object.defineProperty(Array.prototype, missing, {
            configurable: true,
            writable: true,
            value: undefined,
          })
        }
        localStorage.setItem('freeseek:notice-version', '1')
        localStorage.setItem('freeseek:onboarded', '1')
        localStorage.setItem('freeseek:author-note-seen', '1')
        localStorage.setItem('freeseek:role-voice-intro-seen', '1')
        localStorage.setItem('freeseek:api-key', 'sk-production-compat-fixture')
        localStorage.setItem('freeseek:search', String(search))
      }, { missing, search })

      const messages = []
      let uploads = 0
      await legacy.route('**/*', async (route) => {
        const url = new URL(route.request().url())
        if (url.origin === origin) {
          await route.continue()
          return
        }
        if (url.pathname === '/anthropic/v1/files') uploads++
        if (url.pathname !== '/anthropic/v1/messages') {
          await route.fulfill({ status: 503, contentType: 'application/json', body: '{}' })
          return
        }
        messages.push(route.request().postDataJSON())
        const usage = { input_tokens: 3, output_tokens: 2 }
        const body = [
          { type: 'message_start', message: { usage: { ...usage, output_tokens: 0 } } },
          {
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'text', text: '兼容性测试回复' },
          },
          { type: 'content_block_stop', index: 0 },
          { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage },
          { type: 'message_stop' },
        ].map((event) => 'data: ' + JSON.stringify(event) + '\n\n').join('')
        await route.fulfill({ status: 200, contentType: 'text/event-stream', body })
      })

      const page = await legacy.newPage()
      await page.goto(origin + '/free-a/')
      const input = page.getByTestId('chat-composer').locator('textarea')
      await input.waitFor()
      assert.equal(await page.evaluate(() => typeof structuredClone), 'function')
      if (missing === 'AbortController' || missing === 'throwIfAborted') {
        assert.equal(await page.evaluate(() => {
          const controller = new AbortController()
          controller.signal.throwIfAborted()
          controller.abort()
          try {
            controller.signal.throwIfAborted()
          } catch (error) {
            return error.name
          }
          return 'not cancelled'
        }), 'AbortError')
      } else {
        assert.equal(await page.evaluate((name) => typeof Array.prototype[name], missing), 'function')
      }
      await input.fill('111')
      await page.getByRole('button', { name: '发送', exact: true }).click()
      await page.getByText('兼容性测试回复', { exact: true }).waitFor()
      assert.equal(messages.length, 1)
      assert.equal(uploads, 0)
      assert.equal(
        messages[0].tools?.some((tool) => tool.type === 'deepseek_web_search') ?? false,
        search
      )
      console.log('PASS production chat when WebView lacks ' + missing)
    } finally {
      await legacy.close()
    }
  }
} finally {
  await browser.close()
  server.close()
}
