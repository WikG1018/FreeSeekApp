// Isolated production UI replay, with the same photo-only question throughout.
// The iPhone profile emulates layout and input. It does not stand in for iOS hardware.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { chromium, webkit, devices } from 'playwright'

const dist = new URL('../../dist/', import.meta.url)
const origin = 'http://127.0.0.1:18917'
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
  '.png': 'image/png',
  '.webp': 'image/webp',
}
const success = (text) =>
  [
    { type: 'message_start', message: { usage: { input_tokens: 3, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text } },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn' },
      usage: { input_tokens: 3, output_tokens: 2 },
    },
    { type: 'message_stop' },
  ]
    .map((item) => 'data: ' + JSON.stringify(item) + '\n\n')
    .join('')

async function test(engine) {
  const b = await engine.launch()
  const ctx = await b.newContext({
    ...devices['iPhone 14'],
    locale: 'zh-CN',
    serviceWorkers: 'block',
  })
  const headers = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'POST,GET,OPTIONS',
    'access-control-allow-headers': '*',
  }
  let uploads = 0,
    expired = false,
    denied = false,
    answers = 0
  const requests = [],
    errors = []
  try {
    await ctx.addInitScript(() => {
      for (const item of [
        'notice-version',
        'onboarded',
        'author-note-seen',
        'role-voice-intro-seen',
        'theme-intro-seen',
      ])
        localStorage.setItem('freeseek:' + item, '1')
      localStorage.setItem('freeseek:api-key', 'offline-test')
      localStorage.setItem('freeseek:search', 'false')
      localStorage.setItem('freeseek:fs-theme', 'dusk')
      localStorage.setItem('freeseek:install-hint', 'seen')
    })
    await ctx.route('**/*', async (route) => {
      const req = route.request(),
        url = new URL(req.url())
      if (url.origin === origin) {
        const path = url.pathname.match(/^\/app\/([\w./-]*)$/)?.[1]
        if (path === undefined || path.includes('..')) return route.abort()
        const name = path || 'index.html'
        try {
          const content = await readFile(new URL(name, dist))
          return route.fulfill({
            body: content,
            contentType: types[extname(name)] || 'application/octet-stream',
          })
        } catch {
          return route.fulfill({ status: 404, body: '' })
        }
      }
      if (req.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 })
      if (url.pathname === '/anthropic/v1/files') {
        uploads++
        if (denied)
          return route.fulfill({
            headers,
            status: 403,
            json: { error: { message: 'permission denied' } },
          })
        return route.fulfill({ headers, json: { id: 'file-api-demo' + uploads } })
      }
      if (url.pathname === '/anthropic/v1/messages') {
        const { messages } = req.postDataJSON()
        const row = messages.findIndex(
          (m) =>
            m.role === 'user' &&
            Array.isArray(m.content) &&
            m.content.some((c) => c.source?.file_id)
        )
        if (row < 0) {
          if (
            messages.some(
              (m) => m.role === 'user' && JSON.stringify(m.content).includes('补充一句')
            )
          )
            errors.push('edited caption sent without photo')
          return route.fulfill({
            headers,
            contentType: 'text/event-stream',
            body: success('测试图片'),
          })
        }
        const blocks = messages[row].content
        const index = blocks.findIndex((c) => c.source?.file_id)
        requests.push({
          file: blocks[index].source.file_id,
          edited: blocks.some((c) => c.text?.includes('补充一句')),
        })
        if (expired) {
          expired = false
          const message =
            'messages.' + row + '.content.' + index + '.source.file_id: invalid file_id'
          return route.fulfill({ headers, status: 400, json: { error: { message } } })
        }
        return route.fulfill({
          headers,
          contentType: 'text/event-stream',
          body: success('已看到图片' + ++answers),
        })
      }
      return route.fulfill({ headers, status: 503, json: {} })
    })
    const page = await ctx.newPage()
    page.setDefaultTimeout(15000)
    page.on('pageerror', (e) => errors.push(e.message))
    const composer = page.getByTestId('chat-composer')
    const button = (scope, name) => scope.getByRole('button', { name, exact: true })
    const send = button(composer, '发送')
    const retry = button(page, '重新生成')
    const wait = async (n) => {
      await page.getByText('已看到图片' + n, { exact: true }).waitFor()
      await retry.waitFor()
    }
    try {
      await page.goto(origin + '/app/')
      await composer.waitFor()
      const jpeg = await page.evaluate(() => {
        const canvas = document.createElement('canvas')
        canvas.width = 240
        canvas.height = 180
        const brush = canvas.getContext('2d')
        brush.fillStyle = '#fbfbfb'
        brush.fillRect(0, 0, 240, 180)
        brush.fillStyle = '#3158d4'
        brush.fillRect(32, 44, 176, 8)
        brush.fillRect(32, 64, 120, 6)
        return canvas.toDataURL('image/jpeg').split(',')[1]
      })
      await page.locator('input[accept="image/*"]:not([capture])').setInputFiles({
        name: 'photo.jpg',
        mimeType: 'image/jpeg',
        buffer: Buffer.from(jpeg, 'base64'),
      })
      await send.click()
      await wait(1)
      await retry.click()
      await wait(2)
      await page.locator('[data-message-version]').filter({ hasText: '2 / 2' }).waitFor()
      assert.deepEqual(
        requests.map((v) => v.edited),
        [false, false]
      )
      assert.equal(uploads, 1)
      await button(page, '编辑消息').click()
      await page.getByRole('textbox', { name: '编辑消息', exact: true }).fill('补充一句')
      await button(
        page
          .locator('[data-message-id]')
          .filter({ has: page.getByRole('textbox', { name: '编辑消息', exact: true }) }),
        '发送'
      ).click()
      await wait(3)
      assert.deepEqual(
        requests.slice(0, 3).map((v) => v.file),
        Array(3).fill('file-api-demo1')
      )
      assert.equal(requests[2].edited, true)
      assert.equal(uploads, 1)
      // Re-open from local storage and expire the reference, just as a gateway can.
      await page.reload()
      await wait(3)
      expired = true
      await retry.click()
      await wait(4)
      assert.equal(uploads, 2)
      assert.deepEqual(
        requests.slice(-2).map((v) => v.file),
        ['file-api-demo1', 'file-api-demo2']
      )
      expired = true
      denied = true
      await retry.click()
      await page.getByText(/服务商拒绝了上传/).waitFor()
      assert.equal(uploads, 3)
      assert.equal(answers, 4)
      assert.equal(requests.length, 6)
      // A later retry should still be able to send the edited caption with its original.
      denied = false
      await retry.click()
      await wait(5)
      assert.equal(uploads, 4)
      assert.deepEqual(requests.at(-1), { file: 'file-api-demo4', edited: true })
      await page.evaluate(async () => {
        const footer = document.querySelector('[data-testid="reply-footer"]')?.parentElement
        if (footer) {
          await Promise.allSettled(
            footer
              .getAnimations({ subtree: true })
              .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
              .map((animation) => animation.finished)
          )
        }
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
      })
      assert.deepEqual(errors, [])
      console.log(
        'PASS',
        engine.name(),
        'photo-only send, regenerate, edit, reload, targeted refresh and provider refusal'
      )
    } catch (err) {
      console.error(
        engine.name(),
        { uploads, answers, requests, errors },
        await page.evaluate(() => document.body.innerText.slice(-460))
      )
      throw err
    }
  } finally {
    await ctx.close()
    await b.close()
  }
}
for (const engine of [webkit, chromium]) await test(engine)
