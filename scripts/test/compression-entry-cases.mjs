import assert from 'node:assert/strict'
import { resolve } from 'node:path'

const inlineRow = (page) => page.getByTestId('message-scroll').getByTestId('compression-inline')

export const runCompressionEntryCases = async (run) => {
  await run('manual compression stays pinned while composing and settles before the next send', async (page) => {
    await page.locator('#fs-startup').waitFor({ state: 'hidden' })
    await page.setViewportSize({ width: 320, height: 645 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.evaluate(async () => {
      const a = window.__audit
      const f = a.fixtures
      const modelA = 'manual-history-model'
      const modelB = 'next-reply-model'
      for (const model of [modelB, modelA]) {
        a.providers.saveProvider({
          ...a.providers.emptyProfile(),
          name: model === modelA ? '历史整理服务' : '新回复服务',
          model,
          url: 'https://' + model + '.example/v1',
          ...(model === modelB && { contextWindows: { [model]: 16384 } }),
          modelSettings: { [model]: { stream: false, maxOutputTokens: 256 } },
        }, model === modelA)
      }
      a.settings.setAutoCompress(true)
      a.settings.setShowModelSwitcher(true)
      const main = a.branches.normalizeSession(f.session({
        id: 'manual-stop-main',
        title: '手动压缩验收',
        messages: Array.from({ length: 20 }, (_, index) => [
          f.user('wait-q' + index, 'SOURCE_' + index + ' ' + '施工核对与设备检查结果保留。'.repeat(440)),
          f.assistant('wait-a' + index, '按现场材料审核。'),
        ]).flat(),
      }))
      main.messages.push(f.assistant('alternate-a', '可切换的历史回答。', { parentId: 'wait-q0' }))
      await a.seed([main, f.session({ id: 'independent-chat', title: '独立会话' })])

      const run = { calls: [], waiting: false, aborted: false }
      window.__compressionWait = run
      const originalFetch = window.fetch
      window.fetch = async (url, init) => {
        const host = new URL(String(url), location.href).hostname
        if (host !== modelA + '.example' && host !== modelB + '.example') {
          return originalFetch(url, init)
        }
        if (init.method === 'GET') {
          run.catalog = { url, body: init.body }
          return Response.json({ data: [{ id: modelA, context_length: 500000 }] })
        }
        const body = JSON.parse(init.body)
        const summary = Boolean(a.readCompressionInput(body))
        const lastText = body.messages.at(-1)?.content
        run.calls.push({ host, model: body.model, summary, text: summary ? undefined : lastText })
        if (host === modelA + '.example' && summary &&
          run.calls.filter(({ model }) => model === modelA).length === 2) {
          await new Promise((resolve) => {
            run.release = resolve
            run.waiting = true
            init.signal.addEventListener('abort', () => { run.aborted = true }, { once: true })
          })
          init.signal.throwIfAborted()
        }
        return Response.json({
          choices: [{
            message: { content: summary ? '已概括施工检查结果与已核对的设备。' : '已收到新问题。' },
            finish_reason: 'stop',
          }],
          usage: { prompt_tokens: 240, completion_tokens: 22 },
        })
      }
      a.openContextSummary(main.id)
    })

    const row = inlineRow(page)
    await row.getByText('整理并压缩上下文', { exact: true }).waitFor()
    await row.locator('summary').click()
    await row.getByText(/压缩模型 · manual-history-model/).waitFor()
    await row.getByText('模型上限暂估为 32,768 tokens，开始压缩时会再核对。', { exact: true }).waitFor()
    await row.getByRole('button', { name: '模型设置', exact: true }).click()
    await page.getByText('上下文上限', { exact: true }).waitFor()
    await page.getByRole('dialog').getByRole('button', { name: '返回', exact: true }).click()
    await page.waitForFunction(() => !window.__audit.settingsDialog.useSettingsDialog.getState().open)
    await page.evaluate(() => window.__audit.openContextSummary('manual-stop-main'))
    await row.getByRole('button', { name: '开始压缩', exact: true }).click()
    await page.waitForFunction(() => window.__compressionWait?.waiting)
    assert.equal(await page.evaluate(() => window.__audit.store.useChatStore.getState().manualCompression['manual-stop-main'].model.windowTokens), 500000)
    await row.getByRole('progressbar').waitFor()
    assert.deepEqual(await page.evaluate(() => window.__compressionWait.catalog), {
      url: 'https://manual-history-model.example/v1/models', body: undefined,
    })

    const screenshotDir = process.env.FREESEEK_UX_EVIDENCE
    if (screenshotDir) {
      await page.screenshot({ path: resolve(screenshotDir, 'compression-running-panel-zh.png') })
    }
    assert.equal(await page.getByRole('dialog').count(), 0)
    const composer = page.getByTestId('chat-composer')
    const editor = composer.locator('textarea')
    const dock = composer.getByTestId('compression-send-dock')
    const controls = page.getByRole('dialog', { name: '压缩与待发送详情', exact: true })
    const stop = row.getByRole('button', { name: '停止压缩', exact: true })
    const send = composer.getByRole('button', { name: '发送', exact: true })
    assert.equal(await dock.count(), 0)
    await stop.waitFor()
    assert.equal(await composer.getByRole('button', { name: '停止回复', exact: true }).count(), 0)
    await editor.fill('FIRST_AFTER_STOP')
    assert.ok(await composer.getByRole('button', { name: '加入待发送', exact: true }).isEnabled())
    const picker = composer.getByTestId('composer-model')
    await picker.click()
    await page.getByRole('option', { name: /next-reply-model/ }).click()
    const model = await page.evaluate(() =>
      window.__audit.store.useChatStore.getState().manualCompression['manual-stop-main'].model.name)
    assert.match(model, /manual-history-model/)
    assert.doesNotMatch(model, /next-reply-model/)
    const bounds = await stop.boundingBox()
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 320)
    if (screenshotDir) {
      await page.screenshot({ path: resolve(screenshotDir, 'compression-drafting-zh.png') })
    }

    await page.evaluate(() => window.__audit.store.selectSession('independent-chat'))
    await editor.fill('OTHER_CHAT_REPLY')
    await send.click()
    await page.waitForFunction(() => {
      const { store } = window.__audit
      return store.useChatStore.getState().sessionCache['independent-chat']?.messages.at(-1)?.status === 'done'
    })
    await page.evaluate(() => window.__audit.store.selectSession('manual-stop-main'))
    assert.equal(await editor.inputValue(), 'FIRST_AFTER_STOP')
    await stop.click()
    await page.waitForFunction(() => window.__compressionWait.aborted)
    await row.getByText('正在停止压缩…', { exact: true }).waitFor()
    assert.ok(await stop.isDisabled())
    assert.ok(await send.isDisabled())
    const held = await page.evaluate(async () => {
      const { db, store } = window.__audit
      const id = 'manual-stop-main'
      const sent = store.sendMessage(id)
      const edited = store.editMessage(id, 'wait-q0', 'Blocked edit')
      store.selectMessageVersion(id, 'alternate-a')
      const stored = await db.loadSession(id)
      return {
        sent, edited, selected: stored.messages[0].selectedChildId,
        checkpoint: stored.compressionCheckpoint?.offset,
        charges: stored.compressionUsage?.length,
      }
    })
    assert.deepEqual({ ...held, checkpoint: Boolean(held.checkpoint) }, {
      sent: false, edited: false, selected: 'wait-a0', checkpoint: true, charges: 1,
    })
    await page.evaluate(() => window.__compressionWait.release())
    await row.getByText('已停止压缩', { exact: true }).waitFor()
    await page.evaluate(() => window.__audit.openContextSummary('manual-stop-main'))
    await row.getByText('已停止压缩', { exact: true }).waitFor()
    await controls.waitFor({ state: 'hidden' })
    await row.getByText(/进度已保存，已处理/).waitFor()
    await row.locator('summary').click()
    await row.getByText('模型最多可处理 16,384 tokens。', { exact: true }).waitFor()
    await row.getByRole('button', { name: /已停止压缩/ }).click()
    await row.getByText(/进度已保存/).waitFor({ state: 'hidden' })

    await send.click()
    await page.evaluate(() => window.__audit.waitIdle())
    const callsAfterFirstSend = await page.evaluate(() => window.__compressionWait.calls)
    assert.deepEqual(callsAfterFirstSend.map(({ model, summary }) => [model, summary]), [
      ['manual-history-model', true], ['manual-history-model', true],
      ['next-reply-model', false], ['next-reply-model', false],
    ])
    assert.match(JSON.stringify(callsAfterFirstSend.at(-1).text), /FIRST_AFTER_STOP/)

    await editor.fill('SECOND_AFTER_STOP')
    await send.click()
    await page.evaluate(() => window.__audit.waitIdle())
    const completed = await page.evaluate(async () => {
      const { db, store } = window.__audit
      const id = 'manual-stop-main'
      store.selectMessageVersion(id, 'alternate-a')
      const stored = await db.loadSession(id)
      const live = store.useChatStore.getState().sessionCache[id]
      return {
        calls: window.__compressionWait.calls.slice(4),
        selected: live.messages[0].selectedChildId,
        originals: stored.messages.filter(({ role }) => role === 'user').length,
        oldCharge: stored.compressionUsage.filter(({ model }) => model === 'manual-history-model').length,
      }
    })
    assert.ok(completed.calls.some(({ summary }) => summary))
    assert.equal(completed.calls.filter(({ summary }) => !summary).length, 1)
    assert.ok(completed.calls.every(({ model }) => model === 'next-reply-model'))
    assert.equal(completed.selected, 'alternate-a')
    assert.equal(completed.originals, 22)
    assert.equal(completed.oldCharge, 1)
  })

  await run('long chats reuse published limits and use completed input as an estimate when the catalog has none', async (page) => {
    const result = await page.evaluate(async () => {
      const a = window.__audit
      const f = a.fixtures
      const model = 'shared-model-id'
      const reply = () => a.providers.activeConnection()
      const addProvider = (host) => a.providers.saveProvider({
        ...a.providers.emptyProfile(), model, url: `https://${host}.example/v1`,
        modelSettings: { [model]: { stream: false, maxOutputTokens: 8192 } },
      }, true)
      const addLongChat = (id) => f.session({
        id,
        messages: Array.from({ length: 20 }, (_, index) => [
          f.user(`${id}-q${index}`, `${id} ${index} ` + '复核施工记录和保留的证据。'.repeat(360)),
          f.assistant(`${id}-a${index}`, '已读。'),
        ]).flat(),
      })
      const send = async (id) => {
        a.drafts.setDraftText(id, '再读一下。')
        const sent = a.store.sendMessage(id)
        await a.waitIdle()
        return [sent, a.store.useChatStore.getState().sessionCache[id]?.messages.at(-1)?.status]
      }
      await a.seed([
        f.session({ id: 'capacity-short' }), addLongChat('capacity-known'),
        addLongChat('capacity-measured'), addLongChat('capacity-timeout'),
      ])
      a.settings.setAutoCompress(true)
      const originalFetch = window.fetch
      const requests = []
      let cancelled = false
      window.fetch = async (url, init) => {
        const { hostname } = new URL(url, location.href)
        const host = hostname.split('.')[0]
        if (!host.startsWith('capacity-')) return originalFetch(url, init)
        if (init.method === 'GET') {
          requests.push([host, 'catalog', init.body])
          if (host === 'capacity-timeout') {
            return new Promise((_, reject) => {
              init.signal.addEventListener('abort', () => {
                cancelled = true
                reject(init.signal.reason)
              }, { once: true })
            })
          }
          return Response.json({ data: [{ id: model,
            ...(host === 'capacity-known' && { context_length: 500000 }),
          }] })
        }
        const body = JSON.parse(init.body)
        const compressed = Boolean(a.readCompressionInput(body))
        requests.push([host, compressed ? 'compress' : 'reply', body.max_tokens])
        return Response.json({
          choices: [{ message: { content: '已核对施工结果。' }, finish_reason: 'stop' }],
          usage: host === 'capacity-measured' && !compressed
            ? { prompt_tokens: 90000, prompt_tokens_details: { cached_tokens: 60000 }, completion_tokens: 12 }
            : { prompt_tokens: 200, completion_tokens: 12 },
        })
      }
      try {
        const knownProfile = addProvider('capacity-known')
        const short = await send('capacity-short')
        const shortRequests = requests.splice(0)
        const known = await send('capacity-known')
        const again = await send('capacity-known')
        const knownRequests = requests.splice(0)
        const knownLimits = a.compressionBudget.compressionWindowEstimate(reply())
        const savedProfile = reply().profile
        addProvider('capacity-measured')
        const beforeMeasured = a.compressionBudget.compressionWindowEstimate(reply())
        const measured = await send('capacity-measured')
        const measuredLimits = a.compressionBudget.compressionWindowEstimate(reply())
        const measuredBudget = a.compressionBudget.planCompressionBudget(reply(), {
          materialTokens: 96000, previousTokens: 0, systemTokens: 300, stage: 'leaf',
        })
        const measuredRequests = requests.splice(0)
        addProvider('capacity-timeout')
        const timeout = await send('capacity-timeout')
        const timeoutLimits = a.compressionBudget.compressionWindowEstimate(reply())
        return {
          short, shortRequests, known, again, knownRequests, knownLimits, beforeMeasured, measured,
          measuredLimits, measuredBudget, measuredRequests, timeout, timeoutLimits, timeoutRequests: requests,
          cancelled, unchanged: savedProfile.revision === knownProfile.revision && !savedProfile.contextWindows,
        }
      } finally {
        window.fetch = originalFetch
      }
    })
    for (const status of [result.short, result.known, result.again, result.measured, result.timeout]) {
      assert.deepEqual(status, [true, 'done'])
    }
    assert.deepEqual(result.shortRequests, [['capacity-known', 'reply', 8192]])
    assert.deepEqual(result.knownRequests, [
      ['capacity-known', 'catalog', undefined], ['capacity-known', 'reply', 8192], ['capacity-known', 'reply', 8192],
    ])
    assert.deepEqual(result.knownLimits, { windowTokens: 500000, estimated: false })
    assert.deepEqual(result.beforeMeasured, { windowTokens: 32768, estimated: true })
    assert.deepEqual(result.measuredLimits, { windowTokens: 90000, estimated: true })
    assert.equal(result.measuredBudget.windowTokens, 90000)
    assert.ok(result.measuredBudget.segmentTokens > 32768)
    assert.deepEqual(result.measuredRequests, [['capacity-measured', 'catalog', undefined], ['capacity-measured', 'reply', 8192]])
    assert.deepEqual(result.timeoutLimits, { windowTokens: 32768, estimated: true })
    assert.deepEqual(result.timeoutRequests, [['capacity-timeout', 'catalog', undefined], ['capacity-timeout', 'reply', 8192]])
    assert.ok(result.cancelled)
    assert.ok(result.unchanged)
  })

  await run('automatic compression failure lets fresh questions use the saved context without repaying the failed group', async (page) => {
    const result = await page.evaluate(async () => {
      const a = window.__audit
      const id = 'automatic-failed-context'
      const model = 'fixture-small'
      a.providers.saveProvider({
        ...a.providers.emptyProfile(), model, url: 'https://automatic-compression.example/v1',
        contextWindows: { [model]: 8192 },
        modelSettings: { [model]: { stream: false, maxOutputTokens: 128 } },
      }, true)
      a.settings.setAutoCompress(true)
      const f = a.fixtures
      await a.seed([f.session({
        id,
        messages: [
          f.user('first-q', 'EARLIEST_HISTORY_MARKER ' + '复核原始施工记录。'.repeat(1100)),
          f.assistant('first-a', '旧内容留存。'),
          ...Array.from({ length: 6 }, (_, index) => [
            f.user('recent-q' + index, '近期问题 ' + index),
            f.assistant('recent-a' + index, '近期回复 ' + index),
          ]).flat(),
        ],
      })])
      const calls = []
      const originalFetch = window.fetch
      window.fetch = async (url, init) => {
        if (!String(url).includes('automatic-compression.example/')) return originalFetch(url, init)
        const body = JSON.parse(init.body)
        const text = JSON.stringify(body.messages)
        const compression = Boolean(a.readCompressionInput(body))
        const hasOldHistory = text.includes('EARLIEST_HISTORY_MARKER')
        calls.push({ compression, hasOldHistory, hard: text.includes('ACTUAL_CONTEXT_REJECTION') })
        if (!compression && hasOldHistory && text.includes('ACTUAL_CONTEXT_REJECTION')) {
          return Response.json({ error: {
            message: 'user input too long, 16384 tokens exceeds max 8192 tokens',
          } }, { status: 400 })
        }
        return Response.json({
          choices: [{
            message: { content: compression ? '截断的摘要片段' : '普通问题已回复。' },
            finish_reason: compression ? 'length' : 'stop',
          }],
          usage: { prompt_tokens: 180, completion_tokens: compression ? body.max_tokens : 12 },
        })
      }
      const session = () => a.store.useChatStore.getState().sessionCache[id]
      const send = async (text) => {
        a.drafts.setDraftText(id, text)
        a.store.sendMessage(id)
        await a.waitIdle()
        return {
          status: session().messages.at(-1).status,
          chat: calls.filter(({ compression }) => !compression).length,
          compression: calls.filter(({ compression }) => compression).length,
        }
      }
      try {
        const first = await send('FIRST_FRESH_QUESTION')
        const second = await send('SECOND_FRESH_QUESTION')
        const hard = await send('ACTUAL_CONTEXT_REJECTION')
        const reply = session().messages.at(-1)
        a.store.retryContextReply(id, reply.id, 'send')
        await a.waitIdle()
        const sentBeforeRecent = calls.filter(({ compression }) => !compression).length
        a.store.retryContextReply(id, reply.id, 'recent')
        await a.waitIdle()
        return {
          first, second, hard, sentBeforeRecent,
          status: session().messages.at(-1).status,
          recent: session().contextSummary?.recentOnly,
          hardCalls: calls.filter(({ hard, compression }) => hard && !compression),
          original: session().messages[0].content.startsWith('EARLIEST_HISTORY_MARKER'),
        }
      } finally {
        window.fetch = originalFetch
      }
    })
    assert.ok(result.first.compression > 0)
    assert.deepEqual(result.first, { status: 'done', chat: 1, compression: result.first.compression })
    assert.deepEqual(result.second, { status: 'done', chat: 2, compression: result.first.compression })
    assert.deepEqual(result.hard, { status: 'error', chat: 3, compression: result.first.compression })
    assert.equal(result.sentBeforeRecent, 3)
    assert.equal(result.status, 'done')
    assert.equal(result.recent, true)
    assert.equal(result.original, true)
    assert.deepEqual(result.hardCalls.map(({ hasOldHistory }) => hasOldHistory), [true, false])
  })

  await run('recent-only context keeps its skipped turns and requires restoring before compression', async (page) => {
    const result = await page.evaluate(async () => {
      const a = window.__audit
      const id = 'restore-before-compression'
      const model = 'fixture-recent'
      a.providers.saveProvider({
        ...a.providers.emptyProfile(), model, url: 'https://recent-compression.example/v1',
        contextWindows: { [model]: 8192 },
        modelSettings: { [model]: { stream: false, maxOutputTokens: 128 } },
      }, true)
      a.settings.setAutoCompress(true)
      const f = a.fixtures
      const messages = Array.from({ length: 7 }, (_, index) => [
        f.user('q' + index, `ORIGINAL_ROUND_${index} ` + '保留近期记录。'.repeat(470)),
        f.assistant('a' + index, '近期原始答复。'),
      ]).flat()
      const rounds = a.compression.contextRounds(messages)
      const recent = a.compression.recentChatContext(rounds, undefined, 3)
      await a.seed([f.session({ id, messages, contextSummary: recent })])
      const calls = []
      const originalFetch = window.fetch
      window.fetch = async (url, init) => {
        if (!String(url).includes('recent-compression.example/')) return originalFetch(url, init)
        const body = JSON.parse(init.body)
        const text = JSON.stringify(body.messages)
        calls.push({
          summary: Boolean(a.readCompressionInput(body)),
          skipped: text.includes('ORIGINAL_ROUND_0'),
          kept: text.includes('ORIGINAL_ROUND_6'),
        })
        return Response.json({ choices: [{ message: { content: '简洁的记录。' }, finish_reason: 'stop' }] })
      }
      try {
        const preflight = a.store.compressionPreflight(id)
        const failure = await a.store.compressSession(id).then(
          () => undefined, (error) => error.localMessage?.key
        )
        a.drafts.setDraftText(id, '暂时只用近期聊天。')
        a.store.sendMessage(id)
        await a.waitIdle()
        const session = await a.db.loadSession(id)
        a.openContextSummary(id)
        return {
          available: preflight.available, failure, calls, before: recent.coveredRounds,
          after: session.contextSummary?.coveredRounds, stillRecent: session.contextSummary?.recentOnly,
        }
      } finally {
        window.fetch = originalFetch
      }
    })
    assert.deepEqual(result, {
      available: false, failure: 'compressionFailedRestoreRequired',
      calls: [{ summary: false, skipped: false, kept: true }],
      before: 4, after: 4, stillRecent: true,
    })
    const row = inlineRow(page)
    await row.getByText('当前只使用近期聊天。要压缩较早的聊天，请先恢复完整上下文。').waitFor()
    assert.equal(await row.getByRole('button', { name: '继续压缩', exact: true }).count(), 0)
    await row.getByRole('button', { name: '恢复完整上下文', exact: true }).click()
    await row.waitFor({ state: 'hidden' })
    const restored = await page.evaluate(async () => {
      const a = window.__audit
      const session = await a.db.loadSession('restore-before-compression')
      return {
        summary: session.contextSummary,
        firstOriginal: session.messages[0].content.startsWith('ORIGINAL_ROUND_0'),
        canCompress: a.store.compressionPreflight(session.id).available,
      }
    })
    assert.deepEqual(restored, { summary: undefined, firstOriginal: true, canCompress: true })
  })

  await run('manual compression uses the conversation assistant service and accounts only to that model', async (page) => {
    const result = await page.evaluate(async () => {
      const a = window.__audit
      const id = 'assistant-compression'
      const save = (name, host, limit, activate) => a.providers.saveProvider({
        ...a.providers.emptyProfile(), name, model: name, url: 'https://' + host + '/v1',
        contextWindows: { [name]: limit * 64 },
        modelSettings: { [name]: { stream: false, maxOutputTokens: limit } },
      }, activate)
      const global = save('global-model', 'compression-global.example', 32, true)
      const selected = save('assistant-model', 'compression-assistant.example', 512, false)
      const assistant = await a.assistantLibrary.saveAgent({
        name: '独立连接的助手', prompt: '格式清晰。', attachments: true, search: false, memory: 'off',
        model: { providerId: selected.id, model: selected.model },
      })
      const f = a.fixtures
      await a.seed([f.session({
        id, agent: assistant,
        messages: Array.from({ length: 6 }, (_, index) => [
          f.user('q' + index, 'CHAT_ASSISTANT_SOURCE ' + '保存重要历史信息。'.repeat(140)),
          f.assistant('a' + index, '已经确认。'),
        ]).flat(),
      })])
      const calls = []
      const fetch = window.fetch
      window.fetch = async (url, init) => {
        const host = new URL(String(url), location.href).hostname
        if (!host.startsWith('compression-')) return fetch(url, init)
        const body = JSON.parse(init.body)
        calls.push({ host, model: body.model, maxTokens: body.max_tokens })
        return Response.json({
          choices: [{ message: { content: '已确认对话的关键历史。' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 100, completion_tokens: 13 },
        })
      }
      try {
        const summary = await a.store.compressSession(id)
        const saved = await a.db.loadSession(id)
        const openedWithAssistant = a.store.compressionPreflight(id)
        a.openContextSummary(id)
        window.__removeBoundCompressionProvider = () => a.providers.removeProvider(selected.id)
        return {
          summary: summary.text, calls, account: saved.compressionUsage.map(({ connection, model }) => ({
            provider: connection.providerId, model,
          })),
          global: a.providers.useProviders.getState().selection.providerId === global.id,
          boundId: selected.id, openedWithAssistant: !openedWithAssistant.failure,
        }
      } finally {
        window.fetch = fetch
      }
    })
    assert.ok(result.calls.length > 0)
    assert.deepEqual([...new Set(result.calls.map(({ host, model }) => host + '/' + model))],
      ['compression-assistant.example/assistant-model'])
    assert.equal(result.summary, '已确认对话的关键历史。')
    assert.ok(Math.max(...result.calls.map(({ maxTokens }) => maxTokens)) > 32)
    assert.deepEqual(result.account, result.calls.map(() => ({ provider: result.boundId, model: 'assistant-model' })))
    assert.equal(result.global, true)
    assert.equal(result.openedWithAssistant, true)
    const row = inlineRow(page)
    await row.getByText('压缩成功', { exact: true }).waitFor()
    await row.locator('summary').click()
    await row.getByText(/下次压缩使用 assistant-model/).waitFor()
    await page.evaluate(() => window.__removeBoundCompressionProvider())
    await row.getByText('此会话绑定的助手模型不可用。请检查该助手的模型设置。').waitFor()
    await row.getByRole('button', { name: /压缩成功/ }).click()
    assert.ok(await page.getByTestId('chat-composer').locator('textarea').isEditable())
  })

  await run('compression result shows saved status and retry scope before a long summary at narrow widths', async (page) => {
    await page.locator('#fs-startup').waitFor({ state: 'hidden' })
    await page.setViewportSize({ width: 320, height: 626 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.evaluate(async () => {
      const a = window.__audit
      const f = a.fixtures
      const id = 'narrow-compression-result'
      a.settings.setApiKey('fixture')
      const messages = Array.from({ length: 8 }, (_, index) => [
        f.user('q' + index, '狭窄屏幕的历史原文。'.repeat(100)),
        f.assistant('a' + index, '按原文查证。'),
      ]).flat()
      const ranges = [{ start: 2, end: 6 }]
      const rounds = a.compression.contextRounds(messages)
      const contextSummary = {
        text: '合成的保存摘要。'.repeat(300),
        coveredRounds: 6, signature: a.compression.summarySignature(rounds, 6, ranges),
        retainedRanges: ranges,
        retainedReasons: [
          { start: 2, end: 5, reason: 'output-limit' },
          { start: 5, end: 6, reason: 'refusal' },
        ],
        historyEstimate: { before: 9440, after: 7160 },
        updatedAt: Date.now(),
      }
      await a.seed([f.session({ id, messages, contextSummary })])
      a.openContextSummary(id)
    })
    const row = inlineRow(page)
    const status = row.getByText('部分压缩成功', { exact: true })
    const preview = row.getByText(/^合成的保存摘要。/)
    await status.waitFor()
    assert.doesNotMatch(await row.innerText(), /保留原文|摘要太长|模型拒绝|tokens/)
    await row.getByText('可以直接继续聊。重试会消耗模型额度。').waitFor()
    assert.equal(await preview.count(), 0)
    assert.equal(await row.getByText(/tokens/).first().isVisible(), false)
    await row.getByRole('button', { name: '重试 3 轮', exact: true }).waitFor()
    assert.equal(await row.getByRole('button', { name: '关闭', exact: true }).count(), 0)
    assert.equal(await row.getByRole('button', { name: '继续聊天' }).count(), 0)
    assert.equal(await page.getByRole('dialog').count(), 0)
    const screenshotDir = process.env.FREESEEK_UX_EVIDENCE
    if (screenshotDir) {
      await page.screenshot({ path: resolve(screenshotDir, 'compression-partial-narrow-zh.png') })
    }
    const details = row.locator('summary')
    await details.click()
    await row.getByText(/3 轮 · 摘要太长/).waitFor()
    await row.getByText('1 轮 · 模型拒绝生成摘要。').waitFor()
    await row.getByText('下次只重试第 3–5 轮。').waitFor()
    await row.getByText('当前摘要和原文一样长或更长').waitFor()
    await row.getByText('压缩前的 2 轮原文').waitFor()
    await row.getByText('另保留的 4 轮原文').waitFor()
    assert.equal(await row.getByText(/9,440|7,160/).count(), 0)
    await details.click()
    await row.getByRole('button', { name: '查看摘要' }).click()
    await preview.waitFor()
    await row.getByRole('button', { name: '编辑摘要' }).click()
    const editor = row.getByRole('textbox')
    await editor.fill('这是取消的修改。')
    await page.keyboard.press('Escape')
    await preview.waitFor()
    await row.getByRole('button', { name: '返回', exact: true }).click()
    await status.waitFor()
    await page.evaluate(() => {
      window.__audit.settings.setLocale('en-US')
      window.__audit.settings.setThemePreference('dark')
      window.__audit.settings.setFontScale(1.25)
    })
    const english = inlineRow(page)
    await english.getByText('Partially compressed', { exact: true }).waitFor()
    assert.doesNotMatch(await english.innerText(), /Kept 4 turns|summary exceeded|tokens/)
    const retry = english.getByRole('button', { name: 'Retry 3 turns', exact: true })
    const proceed = english.getByRole('button', { name: 'View summary', exact: true })
    const panel = await english.boundingBox()
    for (const action of [retry, proceed]) {
      const bounds = await action.boundingBox()
      assert.ok(bounds.x >= panel.x && bounds.x + bounds.width <= panel.x + panel.width)
      assert.ok(bounds.y >= panel.y && bounds.y + bounds.height <= panel.y + panel.height)
    }
    await english.getByRole('button', { name: /Partially compressed/ }).click()
    await english.waitFor({ state: 'hidden' })
    assert.ok(await page.getByTestId('chat-composer').locator('textarea').isEditable())
  })

  await run('compression failed retry preserves a readable summary without a second success message', async (page) => {
    await page.locator('#fs-startup').waitFor({ state: 'hidden' })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.evaluate(async () => {
      const a = window.__audit
      const f = a.fixtures
      a.settings.setApiKey('fixture')
      const id = 'compression-retry-overview'
      const messages = Array.from({ length: 38 }, (_, index) => [
        f.user('q' + index, '周末骑行路线和沿途休息点。'.repeat(65)),
        f.assistant('a' + index, '先沿河骑行，到公园后休息。'),
      ]).flat()
      const ranges = [{ start: 2, end: 5 }, { start: 11, end: 14 }]
      const rounds = a.compression.contextRounds(messages)
      const contextSummary = {
        text: '周末沿河骑行，午后返回。', coveredRounds: 36, updatedAt: Date.now(),
        signature: a.compression.summarySignature(rounds, 36, ranges),
        retainedRanges: ranges,
        retainedReasons: ranges.map(r => ({ ...r, reason: 'output-limit' })),
        historyEstimate: { before: 19650, after: 19200 },
      }
      await a.seed([f.session({ id, title: '周末骑行路线', messages, contextSummary })])
      const original = window.fetch
      window.__attempts = 0
      window.fetch = async (url, init) => {
        if (!String(url).endsWith('/messages')) return original(url, init)
        window.__attempts++
        return Response.json({ error: { type: 'authentication_error', message: 'Invalid key' } }, { status: 401 })
      }
      a.openContextSummary(id)
    })
    const row = inlineRow(page)
    const capture = async (file) => {
      if (process.env.FREESEEK_UX_EVIDENCE) {
        await page.screenshot({ path: resolve(process.env.FREESEEK_UX_EVIDENCE, file + '.png') })
      }
    }
    await row.getByText('部分压缩成功', { exact: true }).waitFor()
    await capture('compression-result-zh')
    const details = row.locator('summary')
    await details.click()
    await row.getByText('下次只重试第 3–5 轮。').waitFor()
    // A last-operation estimate must not stand in for cumulative savings.
    const expected = await page.evaluate(() => {
      const { compression: c, store } = window.__audit
      const session = store.useChatStore.getState().sessionCache['compression-retry-overview']
      const rounds = c.contextRounds(session.messages)
      const active = c.estimateContextHistory(rounds, session.contextSummary)
      const full = c.estimateContextHistory(rounds)
      const summary = c.estimatedTokens(c.contextSummaryNote(session.contextSummary))
      const recent = c.estimateContextHistory(rounds.slice(36)).tokens
      const original = full.tokens - active.retainedTokens - recent
      return {
        savings: (full.tokens - active.tokens).toLocaleString(),
        values: [original, summary, active.retainedTokens, recent, active.tokens].map(n => n.toLocaleString()),
      }
    })
    await row.getByText('累计节省约 ' + expected.savings + ' tokens').waitFor()
    assert.deepEqual(await row.locator('dl dd').allTextContents(), expected.values)
    assert.equal(await row.getByText(/19,650|19,200/).count(), 0)
    await capture('compression-details-zh')
    await details.click()
    await row.getByRole('button', { name: '查看摘要' }).click()
    await row.getByText('周末沿河骑行，午后返回。').waitFor()
    await row.getByRole('button', { name: '编辑摘要' }).click()
    await row.getByRole('textbox').fill('早上九点沿河骑行，中午到公园。')
    await row.getByRole('button', { name: '保存摘要' }).click()
    await row.getByRole('button', { name: '编辑摘要' }).waitFor()
    await row.getByText('早上九点沿河骑行，中午到公园。').waitFor()
    await row.getByText('摘要已保存', { exact: true }).waitFor()
    await row.getByRole('button', { name: '返回', exact: true }).click()
    await row.getByText('部分压缩成功', { exact: true }).waitFor()
    await details.click()
    await row.getByText(/累计节省约/).waitFor()
    const edited = await row.locator('dl dd').allTextContents()
    assert.equal(edited[0], expected.values[0])
    assert.notEqual(edited[1], expected.values[1])
    assert.notEqual(edited.at(-1), expected.values.at(-1))
    await details.click()
    assert.equal(await page.evaluate(() => window.__attempts), 0)
    await row.getByRole('button', { name: '重试 3 轮' }).click()
    await row.getByText('这次压缩失败了', { exact: true }).waitFor()
    await capture('compression-failed-zh')
    await row.getByRole('button', { name: /这次压缩失败了/ }).click()
    assert.equal(await row.getByText(/压缩成功|摘要已保存/).count(), 0)
    assert.equal(await page.evaluate(() => window.__attempts), 1)
    await row.getByText(/已保存的摘要仍然有效/).waitFor()
    await row.getByRole('button', { name: '查看摘要' }).click()
    await row.getByText('早上九点沿河骑行，中午到公园。').waitFor()
    await row.getByRole('button', { name: '返回', exact: true }).click()
    await row.getByText('这次压缩失败了', { exact: true }).waitFor()
    assert.equal(await page.getByRole('dialog').count(), 0)
    assert.ok(await page.getByTestId('chat-composer').locator('textarea').isEditable())
    assert.equal(await page.evaluate(() => window.__attempts), 1)
  })
}
