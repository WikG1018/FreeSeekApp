import assert from 'node:assert/strict'
import { resolve } from 'node:path'

const sessionId = 'pending-send-test'
const details = (page) => page.getByRole('dialog', { name: '压缩与待发送详情', exact: true })
const composer = (page) => page.getByTestId('chat-composer')
const draft = (page) => composer(page).locator('textarea')
const rail = (page) => page.getByTestId('compression-send-dock').getByRole('button')
const enqueue = (page) => composer(page).getByRole('button', { name: '加入待发送', exact: true })
const queued = (page, count) => page.waitForFunction(({ id, count }) => {
  const queue = window.__audit.store.useChatStore.getState().sendQueues.get(id)
  return !queue?.working && (queue?.saved?.items.length ?? 0) === count
}, { id: sessionId, count })

const prepare = async (page, { pressure = false, holdSummary = true, apiKey = 'synthetic-only' } = {}) => {
  await page.locator('#fs-startup').waitFor({ state: 'hidden' })
  return page.evaluate(async ({ id, pressure, holdSummary, apiKey }) => {
    const a = window.__audit
    const f = a.fixtures
    a.settings.setAutoCompress(false)
    a.settings.setShowModelSwitcher(true)
    a.settings.setStartupPage('last-chat')
    a.settings.setComposerEnter('send')
    for (const model of ['reply-b', 'reply-a']) {
      a.providers.saveProvider({
        ...a.providers.emptyProfile(), name: model, model, url: `https://${model}.invalid/v1`,
        apiKey, contextWindows: { [model]: pressure ? 8192 : 262144 },
        modelSettings: { [model]: { stream: false, maxOutputTokens: 512 } },
      }, model === 'reply-a')
    }
    const messages = Array.from({ length: 12 }, (_, index) => [
      f.user('history-' + index, index >= 10 ? '请把确认过的交接事项和剩下的待办分开整理。'
        : `历史-${index}。` + '核实交接条件并记录设备状态。'.repeat(pressure ? 190 : 55)),
      f.assistant('answer-' + index, index >= 10 ? '已确认在西七码头交接。签收人和补交清单还待复核，收到材料后我会一起核对。' : '原有交接记录已经核对。'),
    ]).flat()
    await a.seed([f.session({ id, title: '交接记录', messages }), f.session({ id: 'another-chat', title: '另一个对话' })])
    a.store.selectSession(id)
    window.__queueTest = { calls: [], holdSummary, holdReply: false, failSummary: false }
    const original = window.fetch
    window.fetch = async (address, init) => {
      if (!/https:\/\/reply-[ab]\.invalid\/v1/.test(String(address))) return original(address, init)
      const fixture = window.__queueTest
      const request = JSON.parse(init.body)
      const input = a.readCompressionInput(request)
      const last = request.messages.at(-1)?.content
      fixture.calls.push({ model: request.model, input, last: JSON.stringify(last), request: JSON.stringify(request.messages) })
      if (input && fixture.holdSummary) {
        fixture.holdSummary = false
        await new Promise((resolve, reject) => {
          fixture.releaseSummary = resolve
          init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true })
        })
      }
      if (input && fixture.failSummary) {
        return Response.json({ error: { message: 'Synthetic compression outage' } }, { status: 503 })
      }
      if (!input && fixture.holdReply) {
        fixture.holdReply = false
        await new Promise((resolve, reject) => {
          fixture.releaseReply = resolve
          init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true })
        })
      }
      return Response.json({
        choices: [{ finish_reason: 'stop', message: { content: input ? '交接条件和设备状态均已登记。' : '已收到，交接条件已核对。' } }],
        usage: { prompt_tokens: 900, completion_tokens: 17 },
      })
    }
  }, { id: sessionId, pressure, holdSummary, apiKey })
}

const manualCompression = async (page) => {
  await page.evaluate((id) => {
    void window.__audit.store.compressSession(id).catch(() => {})
  }, sessionId)
  await page.waitForFunction(() => window.__queueTest.releaseSummary)
}

const fillAndQueue = async (page, text, count) => {
  await draft(page).fill(text)
  await enqueue(page).click()
  await queued(page, count)
  assert.equal(await draft(page).inputValue(), '')
}

export const runCompressionQueueCases = async (run) => {
  for (const withFile of [false, true]) {
    await run('compression queue restores unfinished changes without sending or changing the saved item ' + withFile, async page => {
      await prepare(page)
      await manualCompression(page)
      if (withFile) {
        await page.locator('input[type=file][multiple]').first().setInputFiles({
          name: '方案.txt', mimeType: 'text/plain', buffer: Buffer.from('ORIGINAL'),
        })
      }
      await fillAndQueue(page, '原来的方案', 1)
      await rail(page).click()
      await details(page).getByRole('button', { name: /^编辑：原来的方案/ }).click()
      await composer(page).getByRole('button', { name: '保存待发送消息', exact: true }).waitFor()
      await draft(page).fill('')
      await draft(page).fill('修订后的方案')
      await page.reload()
      await page.waitForFunction(() => window.__audit?.store.useChatStore.getState().ready)
      const result = await page.evaluate(async id => {
        const a = window.__audit
        const queue = a.store.useChatStore.getState().sendQueues.get(id)
        const edit = a.drafts.getDraft(id)
        const item = (await a.db.loadPendingSends()).find(row => row.sessionId === id).items[0]
        const file = await edit.attachments[0]?.file.text()
        const editing = queue.editing === item.id
        a.store.cancelPendingEdit(id)
        return [item.text, edit.text, file, editing, queue.pause.kind, a.drafts.getDraft(id).text]
      }, sessionId)
      assert.deepEqual(result, ['原来的方案','修订后的方案',withFile ? 'ORIGINAL' : undefined,true,'restored',''])
    })
  }
  await run('compression queue defers originals, supports edits, and sends in order on a keyless pinned model', async (page) => {
    await prepare(page, { apiKey: '' })
    await page.setViewportSize({ width: 320, height: 645 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await manualCompression(page)
    await page.locator('input[type=file][multiple]').first().setInputFiles({ name: '交接清单.txt', mimeType: 'text/plain', buffer: Buffer.from('ATTACHMENT-ORIGINAL') })
    await fillAndQueue(page, '第一条待发。', 1)
    await draft(page).fill('第二条等待。')
    await draft(page).evaluate((input) => input.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter', bubbles: true, cancelable: true, isComposing: true,
    })))
    await queued(page, 1)
    await draft(page).press('Enter')
    await queued(page, 2)
    await fillAndQueue(page, '这条取消。', 3)
    await rail(page).click()
    await details(page).getByRole('button', { name: /^取消：这条取消/ }).click()
    await queued(page, 2)
    await details(page).getByRole('button', { name: /^编辑：第一条待发/ }).click()
    await composer(page).getByRole('button', { name: '保存待发送消息', exact: true }).waitFor()
    await draft(page).fill('编辑后的第一条。')
    await composer(page).getByRole('button', { name: '保存待发送消息', exact: true }).click()
    await queued(page, 2)
    const stored = await page.evaluate(async (id) => {
      const a = window.__audit
      const pending = (await a.db.loadPendingSends()).find((row) => row.sessionId === id)
      const originals = await a.db.readPendingOriginals(id, pending.items[0])
      const history = await a.db.loadSession(id)
      const calls = window.__queueTest.calls
      const next = a.providers.useProviders.getState().profiles.find((profile) => profile.model === 'reply-b')
      a.providers.selectModel({ providerId: next.id, model: 'reply-b' })
      window.__queueTest.holdReply = true
      return {
        pending: pending.items.map(({ text }) => text), original: await originals[0].blob.text(),
        historyMessages: history.messages.length, calls: calls.map(({ input }) => JSON.stringify(input)),
      }
    }, sessionId)
    assert.deepEqual(stored.pending, ['编辑后的第一条。', '第二条等待。'])
    assert.equal(stored.original, 'ATTACHMENT-ORIGINAL')
    assert.equal(stored.historyMessages, 24)
    assert.ok(stored.calls.every((input) => !/ATTACHMENT-ORIGINAL|交接清单|第一条|第二条/.test(input)))

    await rail(page).click()
    const panel = details(page)
    await panel.getByText('交接清单.txt', { exact: true }).waitFor()
    const viewport = page.viewportSize()
    const anchor = await rail(page).boundingBox()
    const popup = await panel.boundingBox()
    assert.ok(popup && popup.x >= 0 && popup.x + popup.width <= viewport.width && popup.y + popup.height <= anchor.y + 1)
    const evidence = process.env.FREESEEK_UX_EVIDENCE
    if (evidence) {
      await page.evaluate(() => document.fonts.ready)
      await page.screenshot({ path: resolve(evidence, '待发送-320浅色.png') })
      await page.evaluate(() => window.__audit.settings.setThemePreference('dark'))
      await page.screenshot({ path: resolve(evidence, '待发送-320深色.png') })
    }
    await page.keyboard.press('Escape')
    await panel.waitFor({ state: 'hidden' })
    await page.evaluate(() => window.__queueTest.releaseSummary())
    await page.waitForFunction(() => window.__queueTest.releaseReply)
    assert.equal(await page.evaluate(() => window.__queueTest.calls.filter(({ input }) => !input).length), 1)
    await queued(page, 1)
    const receipt = await page.evaluate(async (id) => {
      const a = window.__audit
      const active = await a.db.loadSession(id)
      const pending = (await a.db.loadPendingSends()).find((row) => row.sessionId === id)
      const first = a.branches.getVisibleMessages(active).at(-2)
      return { id: first.id, text: first.content, pending: pending.items.map(({ id }) => id), summary: Boolean(active.contextSummary) }
    }, sessionId)
    assert.equal(receipt.text, '编辑后的第一条。')
    assert.equal(receipt.summary, true)
    assert.ok(!receipt.pending.includes(receipt.id))
    await page.evaluate(() => {
      const a = window.__audit
      a.store.selectSession('another-chat')
      window.__queueTest.releaseReply()
    })
    await queued(page, 0)
    await page.evaluate(() => window.__audit.waitIdle())
    const final = await page.evaluate(async (id) => {
      const a = window.__audit
      const saved = await a.db.loadSession(id)
      return { calls: window.__queueTest.calls.filter(({ input }) => !input), count: saved.messages.length, active: a.store.useChatStore.getState().activeId }
    }, sessionId)
    assert.deepEqual(final.calls.map(({ model }) => model), ['reply-a', 'reply-a'])
    assert.match(final.calls[0].last, /编辑后的第一条/)
    assert.match(final.calls[0].request, /ATTACHMENT-ORIGINAL/)
    assert.match(final.calls[1].last, /第二条等待/)
    assert.equal(final.count, 28)
    assert.equal(final.active, 'another-chat')
  })

  await run('compression queue restores file originals and only releases unsent messages on confirmation', async (page) => {
    await prepare(page)
    await manualCompression(page)
    await page.locator('input[type=file][multiple]').first().setInputFiles({ name: '附件原件.txt', mimeType: 'text/plain', buffer: Buffer.from('LOCAL-SAVED-BLOB') })
    await fillAndQueue(page, '重开后确认第一条。', 1)
    await fillAndQueue(page, '重开后确认第二条。', 2)
    const requests = []
    let release
    const firstReply = new Promise((done) => { release = done })
    await page.route('https://reply-a.invalid/**', async (route) => {
      const body = route.request().postDataJSON()
      requests.push(JSON.stringify(body.messages))
      if (requests.length === 1) await firstReply
      await route.fulfill({ status: 200, json: { choices: [{ message: { content: '已接收。' }, finish_reason: 'stop' }] } }).catch(() => {})
    })
    const reopen = async () => {
      await page.reload()
      await page.waitForFunction(() => window.__audit?.store.useChatStore.getState().ready)
      await page.evaluate((id) => window.__audit.store.selectSession(id), sessionId)
      await rail(page).filter({ hasText: '等待确认' }).waitFor()
    }
    await reopen()
    assert.equal(requests.length, 0)
    await rail(page).click()
    await details(page).getByText('附件原件.txt', { exact: true }).waitFor()
    const firstRequest = page.waitForRequest((req) => req.url().startsWith('https://reply-a.invalid/'))
    await details(page).getByRole('button', { name: '继续发送', exact: true }).click()
    await queued(page, 1)
    const rows = await page.evaluate(async (id) => {
      const a = window.__audit
      const saved = await a.db.loadSession(id)
      const message = saved.messages.find((entry) => entry.content === '重开后确认第一条。')
      const file = await a.db.loadFile(message.files[0].id)
      return { text: await file.text(), questionId: message.id }
    }, sessionId)
    assert.equal(rows.text, 'LOCAL-SAVED-BLOB')
    await firstRequest
    try {
      await reopen()
    } finally {
      release()
    }
    assert.equal(requests.length, 1)
    await queued(page, 1)
    await rail(page).click()
    await details(page).getByRole('button', { name: /^编辑：重开后确认第二条/ }).waitFor()
    await details(page).getByRole('button', { name: '继续发送', exact: true }).click()
    await queued(page, 0)
    await page.evaluate(() => window.__audit.waitIdle())
    assert.equal(requests.length, 2)
    const duplicates = await page.evaluate(async ({ id, messageId }) =>
      (await window.__audit.db.loadSession(id)).messages.filter(({ id }) => id === messageId).length,
    { id: sessionId, messageId: rows.questionId })
    assert.equal(duplicates, 1)
  })

  await run('compression queue leaves the draft on a write failure and holds the queue on stop', async (page) => {
    await prepare(page)
    await manualCompression(page)
    await page.evaluate(() => {
      const original = IDBObjectStore.prototype.put
      window.__restoreQueuePut = () => { IDBObjectStore.prototype.put = original }
      IDBObjectStore.prototype.put = function (value, key) {
        if (this.name === 'historyState' && String(key).startsWith('pendingSend:')) {
          throw new DOMException('Synthetic write failure', 'QuotaExceededError')
        }
        return original.call(this, value, key)
      }
    })
    await draft(page).fill('保留输入，再试一次。')
    await enqueue(page).click()
    await composer(page).getByRole('alert').filter({ hasText: '待发送消息保存失败' }).waitFor()
    assert.equal(await draft(page).inputValue(), '保留输入，再试一次。')
    await queued(page, 0)
    assert.equal(await page.evaluate(() => window.__audit.db.loadPendingSends().then((items) => items.length)), 0)
    await page.evaluate(() => window.__restoreQueuePut())
    await enqueue(page).click()
    await queued(page, 1)
    await rail(page).click()
    await details(page).getByRole('button', { name: '停止压缩', exact: true }).click()
    await details(page).getByText('压缩暂停', { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => window.__queueTest.calls.filter(({ input }) => !input).length), 0)
    await queued(page, 1)
    const evidence = process.env.FREESEEK_UX_EVIDENCE
    if (evidence) {
      await page.evaluate(() => document.fonts.ready)
      await page.screenshot({ path: resolve(evidence, '压缩暂停-保留待发.png') })
    }
    await page.evaluate(() => {
      const original = IDBObjectStore.prototype.delete
      window.__restoreQueueDelete = () => { IDBObjectStore.prototype.delete = original }
      IDBObjectStore.prototype.delete = function (key) {
        if (this.name === 'historyState' && typeof key === 'string' && key.startsWith('pendingSend:')) {
          throw new DOMException('Synthetic admission failure', 'QuotaExceededError')
        }
        return original.call(this, key)
      }
    })
    await details(page).getByRole('button', { name: '用现有上下文发送', exact: true }).click()
    await rail(page).filter({ hasText: '发送暂停' }).waitFor()
    await queued(page, 1)
    const stalled = await page.evaluate(async (id) => {
      const a = window.__audit
      const record = (await a.db.loadPendingSends()).find((item) => item.sessionId === id)
      const chat = await a.db.loadSession(id)
      return { count: record.items.length, inChat: chat.messages.some(({ id }) => id === record.items[0].id),
        requestCount: window.__queueTest.calls.filter(({ input }) => !input).length }
    }, sessionId)
    assert.deepEqual(stalled, { count: 1, inChat: false, requestCount: 0 })
    await page.evaluate(() => window.__restoreQueueDelete())
    await rail(page).click()
    await details(page).getByRole('button', { name: '继续发送', exact: true }).click()
    await queued(page, 0)
    await page.evaluate(() => window.__audit.waitIdle())
    assert.equal(await page.evaluate(() => window.__queueTest.calls.filter(({ input }) => !input).length), 1)
  })

  await run('automatic compression stays in the conversation and answers without another tap', async (page) => {
    await prepare(page, { pressure: true, holdSummary: true })
    await page.evaluate(() => window.__audit.settings.setAutoCompress(true))
    await draft(page).fill('请再核对一次设备交接情况。')
    await composer(page).getByRole('button', { name: '发送', exact: true }).click()
    await page.waitForFunction(() => window.__queueTest.releaseSummary)
    const row = page.getByTestId('message-scroll').getByTestId('compression-inline')
    await row.getByRole('progressbar', { name: '正在整理之前的聊天…' }).waitFor()
    assert.doesNotMatch(await row.innerText(), /轮/)
    assert.match(await row.innerText(), /\d+%/)
    assert.equal(await page.getByRole('dialog').count(), 0)
    assert.equal(await rail(page).count(), 0)
    const dir = process.env.FREESEEK_UX_EVIDENCE
    if (dir) {
      await row.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)))
      await page.screenshot({ path: resolve(dir, 'inline-running.png') })
    }
    await page.evaluate(() => window.__queueTest.releaseSummary())
    await page.evaluate(() => window.__audit.waitIdle())
    await row.getByText('压缩成功', { exact: true }).waitFor()
    assert.match((await row.innerText()).trim(), /^压缩成功\s+\d+% → \d+%$/)
    assert.equal(await row.getByRole('button', { expanded: false }).count(), 1)
    assert.equal(await page.getByRole('button', { name: '继续聊天', exact: true }).count(), 0)
    assert.equal(await page.getByRole('dialog').count(), 0)
    assert.ok(await draft(page).isEditable())
    const next = await row.evaluate(el => el.nextElementSibling?.getAttribute('data-message-id'))
    const result = await page.evaluate(id => {
      const a = window.__audit
      const session = a.store.useChatStore.getState().sessionCache[id]
      return { reply: session.messages.at(-1).id, calls: window.__queueTest.calls.filter(c => !c.input).length }
    }, sessionId)
    assert.equal(result.calls, 1)
    assert.equal(next, result.reply, 'the notice belongs between the question and its reply')
    if (dir) {
      await row.locator('..').locator('[data-reply-reveal]').first().waitFor({ state: 'hidden' })
      await page.screenshot({ path: resolve(dir, 'inline-complete.png') })
    }
    const summariesBeforeFollowup = await page.evaluate(() => {
      const a = window.__audit
      const next = a.providers.useProviders.getState().profiles.find(p => p.model === 'reply-b')
      a.providers.saveProvider({ ...next, contextWindows: { 'reply-b': 262144 } }, true)
      return window.__queueTest.calls.filter(c => c.input).length
    })
    await draft(page).fill('还有其他建议吗？')
    await composer(page).getByRole('button', { name: '发送', exact: true }).click()
    await page.evaluate(() => window.__audit.waitIdle())
    assert.equal(await page.evaluate(() => window.__queueTest.calls.filter(c => c.input).length), summariesBeforeFollowup)
    assert.equal(await row.evaluate(el => el.nextElementSibling?.getAttribute('data-message-id')), result.reply,
      'a follow-up without another compression must leave the notice on the original turn')
    assert.equal(await page.evaluate(() => window.__queueTest.calls.filter(c => !c.input).length), 2)
  })

  await run('compression queue expands the once-only warning and waits behind its original reply', async (page) => {
    await prepare(page, { pressure: true, holdSummary: true })
    await draft(page).fill('等待确认的第一条。')
    await composer(page).getByRole('button', { name: '发送', exact: true }).click()
    const transcript = page.getByTestId('message-scroll')
    await transcript.getByRole('button', { name: '压缩后发送', exact: true }).waitFor()
    assert.equal(await rail(page).count(), 0)
    await page.evaluate(id => window.__audit.openContextSummary(id), sessionId)
    assert.equal(await transcript.getByRole('button', { name: '开始压缩', exact: true }).count(), 0)
    assert.equal(await page.evaluate(() => window.__queueTest.calls.length), 0)
    const evidence = process.env.FREESEEK_UX_EVIDENCE
    if (evidence) await page.screenshot({ path: resolve(evidence, 'inline-choice.png') })
    await fillAndQueue(page, '压缩时排的第二条。', 1)
    await transcript.getByRole('button', { name: '压缩后发送', exact: true }).click()
    await page.waitForFunction(() => window.__queueTest.releaseSummary)
    await transcript.getByTestId('compression-inline').getByRole('progressbar').waitFor()
    const before = await page.evaluate(() => {
      const fixture = window.__queueTest
      fixture.failSummary = true
      fixture.releaseSummary()
      return JSON.stringify(fixture.calls)
    })
    assert.ok(!/等待确认的第一条|压缩时排的第二条/.test(before))
    await rail(page).filter({ hasText: '压缩暂停' }).waitFor()
    assert.equal(await page.evaluate(() => window.__queueTest.calls.filter(({ input }) => !input).length), 0)
    await queued(page, 1)
    await page.evaluate(() => { window.__queueTest.failSummary = false })
    await rail(page).click()
    await details(page).getByText('模型服务暂时无法完成压缩。请稍后重试。', { exact: true }).waitFor()
    await details(page).getByRole('button', { name: '继续压缩', exact: true }).click()
    await queued(page, 0)
    await page.evaluate(() => window.__audit.waitIdle())
    const order = await page.evaluate(() => window.__queueTest.calls.filter(({ input }) => !input).map(({ last }) => last))
    assert.equal(order.length, 2)
    assert.match(order[0], /等待确认的第一条/)
    assert.match(order[1], /压缩时排的第二条/)
  })
}
