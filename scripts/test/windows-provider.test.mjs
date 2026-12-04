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
  requests.push({ body: JSON.parse(Buffer.concat(parts).toString()), headers: request.headers })
  response.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const delta = (content) => 'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n'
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
  await page.evaluate((base) => {
    localStorage.setItem('freeseek:locale', 'zh-CN')
    localStorage.setItem('freeseek:notice-version', '1')
    localStorage.setItem('freeseek:onboarded', '1')
    const model = 'local-desktop-fixture'
    const id = 'custom-desktop-fixture'
    localStorage.setItem('freeseek:providers', JSON.stringify({
      profiles: [{ id, revision: 'fixture', name: '本地测试', model, protocol: 'openai', url: base + '/v1', apiKey: 'fixture-key' }],
      selection: { providerId: id, model },
    }))
  }, url)
  await page.reload()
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
} finally {
  await app?.close()
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  const target = await realpath(profile)
  if (dirname(target) === temp && basename(target).startsWith('freeseek-desktop-transport-')) {
    await rm(target, { recursive: true, force: true })
  }
}
