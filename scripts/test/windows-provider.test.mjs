import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electron from 'electron'
import { _electron } from 'playwright'

const root = fileURLToPath(new URL('../../', import.meta.url))
const requests = []
const server = createServer(async (request, response) => {
  if (request.url === '/redirect') {
    response.writeHead(302, { Location: '/unexpected' }).end()
    return
  }
  if (request.url === '/session') {
    response.writeHead(429, {
      'Content-Type': 'application/json',
      'Mcp-Session-Id': 'local-fixture-session',
      'Retry-After': '4',
      'Set-Cookie': 'upstream=fixture',
    }).end('{}')
    return
  }
  if (request.url !== '/v1/chat/completions') {
    requests.push({ path: request.url })
    response.writeHead(404).end()
    return
  }
  const parts = []
  for await (const chunk of request) parts.push(chunk)
  const payload = Buffer.concat(parts).toString()
  requests.push({ body: JSON.parse(payload), headers: request.headers })
  response.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const delta = (content) => 'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n'
  if (payload.includes('检查未完成回复')) {
    response.write(delta('关窗前最后一段'))
    return
  }
  response.write(delta('桌面流式'))
  setTimeout(() => {
    response.end(delta('回复成功') + 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
  }, 45)
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const url = 'http://127.0.0.1:' + server.address().port
const temp = await realpath(tmpdir())
const profile = await mkdtemp(join(temp, 'freeseek-desktop-transport-'))
let app
try {
  app = await _electron.launch({
    executablePath: electron,
    args: [join(root, 'desktop', 'main.cjs'), '--user-data-dir=' + profile],
  })
  const page = await app.firstWindow()
  await page.waitForURL('freeseek://app/')
  const csp = await page.evaluate(async () => {
    const invalid = document.createElement('script')
    invalid.textContent = 'window.__unexpectedInline = true'
    document.head.appendChild(invalid)
    invalid.remove()
    return { blocked: !window.__unexpectedInline, policy: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content }
  })
  assert.match(csp.policy, /script-src 'self'/)
  assert.equal(csp.blocked, true, 'production renderer must reject unapproved inline scripts')
  await page.evaluate((base) => {
    localStorage.setItem('freeseek:locale', 'zh-CN')
    localStorage.setItem('freeseek:notice-version', '1')
    localStorage.setItem('freeseek:onboarded', '1')
    localStorage.setItem('freeseek:author-note-seen', '1')
    localStorage.setItem('freeseek:theme-intro-seen', '1')
    localStorage.setItem('freeseek:role-voice-intro-seen', '1')
    const model = 'local-desktop-fixture'
    const id = 'custom-desktop-fixture'
    localStorage.setItem('freeseek:providers', JSON.stringify({
      profiles: [{ id, revision: 'fixture', name: '本地测试', model, protocol: 'openai', url: base + '/v1', apiKey: 'fixture-key' }],
      selection: { providerId: id, model },
    }))
  }, url)
  await page.reload()
  const localeMenu = () => app.evaluate(({ Menu }) => {
    const menu = Menu.getApplicationMenu()
    return menu?.getMenuItemById('new-chat')?.label
  })
  for (const [locale, label, direction] of [
    ['ar', 'دردشة جديدة', 'rtl'],
    ['ja-JP', '新しいチャット', 'ltr'],
    ['zh-CN', '新对话', 'ltr'],
  ]) {
    await page.evaluate(code => localStorage.setItem('freeseek:locale', code), locale)
    await page.reload()
    await page.waitForFunction(([code,dir])=>document.documentElement.lang===code &&
      document.documentElement.dir===dir && document.querySelector('textarea'),[locale,direction])
    const end = Date.now()+5000
    while (await localeMenu() !== label && Date.now()<end) await page.waitForTimeout(50)
    assert.equal(await localeMenu(), label)
    await page.evaluate(()=>window.freeseekDesktopMenu.setLocale('__proto__'))
    assert.equal(await localeMenu(), label)
  }
  if (process.platform === 'win32') {
    // Keep the real renderer, preload bridge, name checks and staged bytes.
    // Stub only the two OS endpoints so this never replaces a user's clipboard.
    await app.evaluate(({ clipboard, shell }) => {
      const results = []
      const fs = process.getBuiltinModule('node:fs')
      const record = (action, file) => {
        const path = process.getBuiltinModule('node:path')
        results.push([action, path.extname(file), fs.readFileSync(file).toString('hex')])
      }
      const originalWrite = clipboard.write
      const originalOpen = shell.openPath
      globalThis.finishFileProbe = () => {
        clipboard.write = originalWrite
        shell.openPath = originalOpen
        delete globalThis.finishFileProbe
        return results
      }
      clipboard.write = async ([item]) => {
        const uri = await (await item.getType('text/uri-list')).text()
        record('copy', process.getBuiltinModule('node:url').fileURLToPath(uri))
      }
      shell.openPath = async file => { record('open', file); return '' }
    })
    const blocked = await page.evaluate(async () => {
      const bytes = new Uint8Array([4, 8, 15, 16, 23, 42])
      const name = '动画.webm'
      await window.freeseekCopyTaskOutput({ name, bytes })
      await window.freeseekOpenTaskOutput({ name, bytes })
      await window.freeseekCopyTaskOutput({ name: '项目🐳'.repeat(67) + '.txt', bytes })
      return Promise.all(['../bad.txt', 'nul.doc', 'file.pdf.exe', 'test.cmd', 'bad.svg'].map(
        name => window.freeseekOpenTaskOutput({ name, bytes }).then(() => false, () => true)
      ))
    })
    const deliveries = await app.evaluate(() => globalThis.finishFileProbe())
    assert.deepEqual(blocked, [true, true, true, true, true])
    assert.deepEqual(deliveries, [
      ['copy', '.webm', '04080f10172a'],
      ['open', '.webm', '04080f10172a'],
      ['copy', '.txt', '04080f10172a'],
    ])
    console.log('PASS Windows transfers video and long Unicode document names with exact original bytes')
    const shortcuts = await app.evaluate(({ shell }, { root, profile }) => {
      const local = process.getBuiltinModule('node:module').createRequire(root + 'desktop/main.cjs')
      const { updateShortcuts } = local('./appIcon.cjs')
      const fs = local('node:fs')
      const path = local('node:path')
      const desktop = path.join(profile, 'fixture-desktop')
      const start = path.join(profile, 'Microsoft', 'Windows', 'Start Menu', 'Programs')
      fs.mkdirSync(desktop)
      fs.mkdirSync(start, { recursive: true })
      const fixture = { getPath: place => place === 'desktop' ? desktop : profile }
      const exe = path.join(profile, 'FreeSeek.exe')
      const resources = path.join(root, 'assets')
      const original = path.join(resources, 'windows-classic.ico')
      const file = path.join(desktop, 'FreeSeek.lnk')
      const unrelated = path.join(start, 'FreeSeek.lnk')
      fs.writeFileSync(exe, '')
      shell.writeShortcutLink(file, { target: exe, description: 'Test shortcut' })
      shell.writeShortcutLink(unrelated, { target: process.execPath })
      updateShortcuts(shell, fixture, exe, resources, true)
      const classic = shell.readShortcutLink(file)
      const untouched = shell.readShortcutLink(unrelated)
      updateShortcuts(shell, fixture, exe, resources, false)
      const current = shell.readShortcutLink(file)
      shell.writeShortcutLink(file, 'update', { icon: process.execPath, iconIndex: 0 })
      updateShortcuts(shell, fixture, exe, resources, true)
      return {
        switched: classic.icon === original && current.icon === exe,
        intact: classic.target === exe && current.description === 'Test shortcut',
        unrelated: untouched.target === process.execPath && untouched.icon !== original,
        custom: shell.readShortcutLink(file).icon === process.execPath,
      }
    }, { root, profile })
    assert.deepEqual(shortcuts, { switched: true, intact: true, unrelated: true, custom: true })
    console.log('PASS only the matching FreeSeek shortcuts change, preserving custom artwork and targets')
    for (const [style, preference, zoom] of [['dawn', 'light', 1.25], ['firefly', 'light', 0.8], ['classic', 'dark', 1]]) {
      await page.evaluate(([theme, mode]) => {
        localStorage.setItem('freeseek:fs-theme', theme)
        localStorage.setItem('freeseek:theme-preference', mode)
      }, [style, preference])
      await app.evaluate(({ BrowserWindow }, zoom) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(zoom), zoom)
      await page.reload()
      await page.waitForFunction(style => {
        const bar = document.querySelector('.fs-window-caption')
        const content = document.querySelector('.app-scaler')
        if (!bar || !content || document.body.dataset.fsTheme !== style) return false
        const top = bar.getBoundingClientRect()
        const body = content.getBoundingClientRect()
        const controls = navigator.windowControlsOverlay.getTitlebarAreaRect()
        return top.height > 0 && Math.abs(top.height - controls.height) < 1.5 &&
          Math.abs(top.bottom - body.top) < 1.5 && Math.abs(body.bottom - innerHeight) < 1.5 &&
          getComputedStyle(bar).backgroundColor === getComputedStyle(document.body).backgroundColor &&
          getComputedStyle(bar, '::after').webkitAppRegion === 'drag' &&
          getComputedStyle(bar.querySelector('button')).webkitAppRegion === 'no-drag'
      }, style, { timeout: 8000 })
      const color = await page.evaluate(() => {
        const context = document.createElement('canvas').getContext('2d')
        context.fillStyle = getComputedStyle(document.body).backgroundColor
        return context.fillStyle
      })
      const chrome = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBackgroundColor())
      assert.equal(chrome.toLowerCase(), color.toLowerCase())
    }
    console.log('PASS Windows caption geometry, drag targets and active theme at three zoom levels')
    const initial = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds())
    const resize = bounds => app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setBounds(size), bounds)
    const text = '周末想在成都散步，沿途有树荫。'.repeat(24)
    const input = page.getByTestId('chat-composer').locator('textarea')
    await input.fill(text)
    for (const width of [370, 767, 768, 784, 1060]) {
      await resize({ width, height: 420 })
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-chat-mode-send]')
        if (!el) return false
        const r = el.getBoundingClientRect()
        return r.bottom <= innerHeight && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
      })
      assert.equal(await input.inputValue(), text)
    }
    await input.fill('')
    await resize(initial)
    console.log('PASS Windows minimum height preserves multiline draft and reachable send button')
  }
  const composer = page.getByTestId('chat-composer')
  await composer.locator('textarea').fill('检查桌面聊天转发')
  await composer.getByRole('button', { name: '发送', exact: true }).click()
  await page.getByText('桌面流式回复成功', { exact: true }).waitFor()
  const reply = requests.find(({ body }) => body)
  assert.equal(reply.body.model, 'local-desktop-fixture')
  assert.match(JSON.stringify(reply.body.messages), /检查桌面聊天转发/)
  assert.equal(reply.headers.authorization, 'Bearer fixture-key')
  assert.equal(reply.headers['x-freeseek-network'], undefined)
  assert.equal(reply.headers['x-freeseek-request-id'], undefined)
  const bridge = await page.evaluate(async (base) => {
    const receive = (path) => fetch('freeseek://app/_api?' + new URLSearchParams({ url: base + path }), {
      headers: { 'x-freeseek-network': '1' },
    })
    const result = await receive('/session')
    const redirect = await receive('/redirect')
    return {
      mcp: result.headers.get('mcp-session-id'),
      retryAfter: result.headers.get('retry-after'),
      redirectStatus: redirect.status,
      transportError: redirect.headers.has('x-freeseek-transport-error'),
      preload: typeof window.freeseekDesktopDiagnostics,
      dormantGoal: typeof window.freeseekAgentGoals,
      node: typeof window.require,
    }
  }, url)
  assert.deepEqual(bridge, {
    mcp: 'local-fixture-session', retryAfter: '4', redirectStatus: 502,
    transportError: true, preload: 'function', dormantGoal: 'undefined', node: 'undefined',
  })
  assert.ok(requests.every(({ path }) => path !== '/unexpected'))
  console.log('PASS Windows renderer, streaming relay, response headers and redirect policy')
  await composer.locator('textarea').fill('检查未完成回复')
  const activeDialog = page.getByRole('dialog').last()
  if (await activeDialog.isVisible()) throw new Error('Unexpected prompt: ' + await activeDialog.innerText())
  await composer.getByRole('button', { name: '发送', exact: true }).click()
  await page.getByText('关窗前最后一段', { exact: true }).waitFor()
  const closed = app.waitForEvent('close', { timeout: 15000 })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  await closed
  app = await _electron.launch({
    executablePath: electron,
    args: [join(root, 'desktop', 'main.cjs'), '--user-data-dir=' + profile],
  })
  const reopened = await app.firstWindow()
  await reopened.getByText('关窗前最后一段', { exact: true }).waitFor({ timeout: 12000 })
  await reopened.getByText('桌面流式回复成功', { exact: true }).waitFor()
  console.log('PASS Windows close during streaming preserves both the visible partial answer and its history')
} finally {
  await app?.close()
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  const target = await realpath(profile)
  if (dirname(target) === temp && basename(target).startsWith('freeseek-desktop-transport-')) {
    await rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 })
  }
}
