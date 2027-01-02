import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { runPersonaCases } from './persona-cases.mjs'
import { runReplyAvailabilityCases } from './reply-availability-cases.mjs'

const dialog = (page) => page.getByRole('dialog').last()
const back = (page) => dialog(page).getByRole('button', { name: '返回', exact: true }).click()

const setScreenTimeHours = (page, hours) =>
  page.evaluate(async (value) => {
    // Seed the same foreground-time counter that is used by the dashboard.
    await window.__audit.screenTime.readScreenTime(false)
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('freeseek-screen-time')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction('counters', 'readwrite')
        tx.oncomplete = resolve
        tx.onabort = () => reject(tx.error)
        tx.objectStore('counters').put(
          { totalMs: value * 3_600_000, days: {}, lastUsedAt: Date.now() },
          'app'
        )
      })
    } finally {
      db.close()
    }
  }, hours)

const mockMilestoneForeground = (context) =>
  context.addInitScript(() => {
    let visible = true
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => (visible ? 'visible' : 'hidden'),
    })
    document.hasFocus = () => visible
    window.__milestoneForeground = (value) => {
      visible = value
      document.dispatchEvent(new Event('visibilitychange'))
    }
  })

export const runInterfaceCases = async ({ run }) => {
  await run('continuing preserves only temporarily interrupted questions, answer text and the latest prompt', async page => {
    const outcomes = await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures
      a.settings.setApiKey('test-fixture')
      a.settings.setSearch(false)
      const results = []
      const old = window.fetch
      for (const [n, status] of [408,429,500,504,401,400,'stream','refusal'].entries()) {
        const id = 'followup-' + n
        await a.seed([f.session({id, title:'接着聊', messages:[f.user(id+'q','说说周末'), f.assistant(id+'a','周末可以看展览。')]})])
        const calls = []
        window.fetch = async (url, init) => {
          if (!String(url).endsWith('/anthropic/v1/messages')) { return old(url, init) }
          calls.push(JSON.parse(init.body).messages)
          if (calls.length > 1) { return a.response('收到') }
          if (status === 'refusal') { return a.response('REJECT',undefined,'refusal') }
          if (status !== 'stream') { return new Response('gateway',{status}) }
          const events = [
            {type:'content_block_start', index:0, content_block:{type:'text', text:'金沙专题摄影展'}},
            {type:'error',error:{type:'overloaded_error',message:'overloaded'}},
          ]
          return new Response(events.map(o => 'data: '+JSON.stringify(o)+'\n\n').join(''),{headers:{'Content-Type':'text/event-stream'}})
        }
        for (const text of ['只推荐成都的摄影展。','继续']) {
          a.drafts.setDraftText(id,text)
          await a.store.sendMessage(id)
          await a.waitIdle()
        }
        const sent = JSON.stringify(calls.at(-1))
        results.push([calls.length, sent.includes('只推荐成都'), sent.includes('金沙专题'), sent.includes('继续')])
      }
      return results
    })
    assert.deepEqual(outcomes, [true,true,true,true,false,false,true,false].map((accepted,i) => [2,accepted,i === 6,true]))
  })
  await run(
    'custom peak pricing uses each request time across midnight, weekends, holidays and providers',
    async (page) => {
      const results = await page.evaluate(async () => {
        const a = window.__audit,
          u = a.usage,
          f = a.fixtures
        const price = {
          offPeakHit: 1,
          offPeakMiss: 2,
          offPeakOut: 3,
          peakHit: 4,
          peakMiss: 5,
          peakOut: 6,
          searchPer1k: 0,
          peakSchedule: {
            days: 'weekdays',
            periods: [
              { start: 1320, end: 120 },
              { start: 600, end: 660 },
            ],
          },
        }
        const usage = {
          input_tokens: 900000,
          cache_creation_input_tokens: 100000,
          cache_read_input_tokens: 1000000,
          output_tokens: 1000000,
        }
        const model = 'example-model'
        const key = u.modelPriceKey('first', model)
        const at = (day, hour, min = 0) => Date.UTC(2026, 10, day, hour - 8, min)
        const moments = [
          at(20, 9, 59),
          at(20, 10),
          at(20, 11),
          at(20, 22),
          at(21, 1, 59),
          at(21, 2),
          at(21, 22),
          at(23, 1),
        ]
        const cost = (stamp, rate = price) => u.computeMessageUsage(usage, stamp, rate).costCny
        const holiday = Date.UTC(2026, 9, 1, 2)
        const flat = { ...price, peakHit: 1, peakMiss: 2, peakOut: 3, peakSchedule: undefined }
        u.savePrice(key, price)
        u.savePrice(u.modelPriceKey('second', model), flat)
        const reply = f.assistant('m', '计价结果', {
          model,
          connection: { providerId: 'first' },
          createdAt: at(20, 21),
          usage,
          usageHistory: [
            { createdAt: at(20, 21), usage },
            { createdAt: at(20, 22), usage },
          ],
        })
        const other = f.assistant('other', '另一连接', {
          model,
          connection: { providerId: 'second' },
          createdAt: at(20, 22),
          usage,
        })
        const session = f.session({
          id: 'rates',
          title: '不同计费时段',
          messages: [f.user('u', '问题'), reply, f.user('v', '继续'), other],
        })
        await a.seed([session])
        const stats = await u.collectUsage()
        const byModel = await u.collectModelUsage()
        const invalid = {
          ...price,
          peakSchedule: {
            days: 'daily',
            periods: [
              { start: 1320, end: 120 },
              { start: 60, end: 180 },
            ],
          },
        }
        return {
          costs: moments.map((v) => cost(v)),
          holiday: cost(holiday),
          weekends: [at(20, 10), at(21, 10), at(23, 1)].map((stamp) =>
            cost(stamp, {
              ...price,
              peakSchedule: { ...price.peakSchedule, days: 'weekends' },
            })
          ),
          officialHoliday: cost(holiday, u.DEFAULT_PRICING),
          officialNormal: cost(at(20, 10), u.DEFAULT_PRICING),
          reply: u.computeReplyUsage(reply).costCny,
          other: u.computeReplyUsage(other).costCny,
          session: u.summarizeSessionUsage(session).costCny,
          total: stats.total.costCny,
          models: byModel
            .map((group) => group.days.reduce((sum, day) => sum + day.costCny, 0))
            .sort((a, b) => a - b),
          rejected: u.savePrice(key, invalid),
          officialRejected: [u.savePrice('flash', price), u.savePrice(u.proPriceKey, price)],
          badRead: u.readModelPrices({ [key]: invalid }),
          schedulePreserved: u.readModelPrices({
            [key]: { ...flat, peakSchedule: price.peakSchedule },
          })[key].peakSchedule.days,
        }
      })
      assert.deepEqual(results, {
        costs: [6, 15, 6, 15, 15, 6, 6, 6],
        holiday: 15,
        weekends: [6, 15, 15],
        officialHoliday: 5.02,
        officialNormal: 10.04,
        reply: 21,
        other: 6,
        session: 27,
        total: 27,
        models: [6, 21],
        rejected: false,
        officialRejected: [false, false],
        badRead: {},
        schedulePreserved: 'weekdays',
      })
    }
  )

  await run(
    'custom peak pricing edits, validates, confirms and restores a per-model schedule',
    async (page) => {
      const evidence = process.env.FREESEEK_UX_EVIDENCE
      const capture = async (name) => {
        if (evidence) {
          await page.waitForTimeout(280)
          await page.screenshot({ path: resolve(evidence, 'peak-' + name + '.png') })
        }
      }
      const key = await page.evaluate(async () => {
        const a = window.__audit
        const provider = a.providers.saveProvider({
          ...a.providers.emptyProfile(),
          name: '自定义服务',
          url: 'https://example.invalid/v1',
          model: 'example-model',
          models: ['second-model'],
        })
        const key = a.usage.modelPriceKey(provider.id, 'example-model')
        a.usage.savePrice(key, {
          offPeakHit: 0.2,
          offPeakMiss: 1,
          offPeakOut: 3,
          peakHit: 0.2,
          peakMiss: 1,
          peakOut: 3,
          searchPer1k: 0,
        })
        await a.seed([
          a.fixtures.session({
            id: 'test',
            title: '测试',
            messages: [a.fixtures.user('q', '你好'), a.fixtures.assistant('a', '你好')],
          }),
        ])
        a.settingsDialog.openSettings('usagePricing')
        return key
      })
      const button = (name) => page.getByRole('button', { name, exact: true })
      const choose = async (name) => {
        await button('计价模型').click()
        await page.getByRole('option', { name: new RegExp(name) }).click()
      }
      const read = () =>
        page.evaluate((k) => JSON.parse(localStorage.getItem('freeseek:model-prices'))?.[k], key)
      const save = button('保存估算单价')
      const toggle = page.getByRole('switch', { name: '分时计价' })
      const rate = (name) => page.getByRole('spinbutton', { name, exact: true })
      const times = button('高峰时段（北京时间）')
      const start = page.getByLabel('第 1 段开始时间', { exact: true })
      const end = page.getByLabel('第 1 段结束时间', { exact: true })
      await choose('example-model')
      assert.equal(await toggle.isChecked(), false)
      await toggle.click()
      await rate('缓存未命中 高峰时段').fill('2')
      await rate('输出 高峰时段').fill('6')
      await rate('缓存命中 高峰时段').fill('0.4')
      await capture('prices')
      await times.click()
      await start.waitFor()
      await capture('hours')
      await end.fill('15:00')
      assert.ok(await save.isDisabled())
      await page.getByText('高峰时段有重叠，请调整时间。').last().waitFor()
      await button('删除第 2 个时段').click()
      await start.fill('22:00')
      await end.fill('22:00')
      assert.ok(await save.isDisabled())
      await end.fill('02:00')
      await button('重复日期').click()
      await page.getByRole('option', { name: '每天', exact: true }).click()
      await button('添加时段').click()
      assert.ok(await save.isDisabled())
      await button('删除第 2 个时段').click()
      await choose('second-model')
      assert.equal(await toggle.isChecked(), false)
      await choose('example-model')
      assert.equal(await toggle.isChecked(), true)
      assert.equal(await rate('输出 高峰时段').inputValue(), '6')
      await page.clock.install()
      const confirm = async (action) => {
        const dialog = page.getByRole('dialog', {
          name: action === 'clear' ? '确认清除估算单价' : '确认保存估算单价',
          exact: true,
        })
        const submit = dialog.getByRole('button', {
          name: action === 'clear' ? /^确认清除/ : /^确认保存/,
        })
        assert.ok(await submit.isDisabled())
        await page.clock.fastForward(5100)
        await submit.click()
        await dialog.waitFor({ state: 'detached' })
      }
      await save.click()
      const changes = page.getByTestId('pricing-changes')
      assert.match(await changes.innerText(), /每天.*22:00.*次日 02:00/)
      assert.equal((await read()).peakMiss, 1)
      await capture('confirm')
      await confirm('save')
      assert.deepEqual((await read()).peakSchedule, {
        days: 'daily',
        periods: [{ start: 1320, end: 120 }],
      })
      await page.evaluate(async () => {
        const a = window.__audit
        const pack = await a.backup.exportHistory()
        a.usage.saveModelPrices({})
        await a.backup.clearHistory()
        await a.backup.importHistory(new File([pack.blob], 'model-price.zip'))
      })
      await page.reload()
      await page.waitForFunction(() => window.__audit?.store.useChatStore.getState().ready)
      await page.evaluate(() => window.__audit.settingsDialog.openSettings('usagePricing'))
      await choose('example-model')
      await times.click()
      assert.equal(await start.inputValue(), '22:00')
      assert.equal(await end.inputValue(), '02:00')
      await start.fill('21:00')
      await save.click()
      assert.match(await changes.innerText(), /21:00/)
      await confirm('save')
      assert.equal((await read()).peakSchedule.periods[0].start, 1260)
      await toggle.click()
      await save.click()
      assert.match(await changes.innerText(), /全天同价/)
      await confirm('save')
      assert.equal((await read()).peakSchedule, undefined)
      assert.equal((await read()).peakMiss, 1)
      await button('清除单价').click()
      await confirm('clear')
      assert.equal(await read(), undefined)
    }
  )
  await run(
    'custom peak pricing fits small dark phones and English desktop with distinct drafts',
    async (page) => {
      const evidence = process.env.FREESEEK_UX_EVIDENCE
      await page.setViewportSize({ width: 320, height: 700 })
      await page.evaluate(() => {
        const a = window.__audit
        a.providers.saveProvider({
          ...a.providers.emptyProfile(),
          name: '自定义服务',
          model: 'example-model',
          url: 'https://example.invalid/v1',
        })
        a.settings.setFsTheme('dusk')
        a.settings.setFontScale(1.2)
        a.settingsDialog.openSettings('usagePricing')
      })
      const button = (name) => page.getByRole('button', { name, exact: true })
      await button('计价模型').click()
      await page.getByRole('option', { name: /example-model/ }).click()
      await page.getByRole('switch', { name: '分时计价' }).click()
      await button('高峰时段（北京时间）').click()
      const field = page.locator('input[type="time"]').first()
      const check = async (name) => {
        await page.waitForTimeout(240)
        await field.evaluate((el) => el.scrollIntoView({ block: 'center' }))
        await page.waitForTimeout(180)
        const layout = await page
          .locator('input[type=time],form input[type=number],form table')
          .evaluateAll((nodes) =>
            nodes.every((node) => {
              const box = node.getBoundingClientRect()
              return box.left >= 0 && box.right <= innerWidth + 1 && box.width >= 50
            })
          )
        assert.equal(layout, true, name)
        const box = await field.boundingBox()
        assert.ok(box.y > 0 && box.y + box.height <= page.viewportSize().height)
        if (evidence) await page.screenshot({ path: resolve(evidence, 'peak-' + name + '.png') })
      }
      await check('small')
      await page.evaluate(() => window.__audit.settings.setLocale('en-US'))
      await button('Peak hours (Beijing time)').waitFor()
      await check('small-en')
      await page.setViewportSize({ width: 1280, height: 900 })
      await check('desktop')
      assert.equal(
        await page.getByLabel('Start of time slot 1', { exact: true }).inputValue(),
        '09:00'
      )
    }
  )
  await run('model prices survive reload beyond 400 entries, including replacement and removal', async page => {
    await page.evaluate(() => {
      const u = window.__audit.usage
      const key = n => u.modelPriceKey('test', 'demo-' + n)
      const base = u.DEFAULT_PRICING
      const prices = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [key(i), base]))
      if (!u.saveModelPrices(prices) || !u.savePrice(key(400), base) ||
        !u.savePrice(key(0), { ...base, peakOut: 99 }) || !u.savePrice(key(1)) ||
        !u.savePrice(key(401), base)) throw new Error('Failed to save prices')
    })
    await page.reload()
    await page.waitForFunction(() => !!window.__audit?.usage)
    assert.deepEqual(await page.evaluate(() => {
      const u = window.__audit.usage
      const prices = u.usePricing.getState().modelPrices
      const price = n => prices[u.modelPriceKey('test', 'demo-' + n)]
      return [Object.keys(prices).length, price(0).peakOut, !!price(1), !!price(400), !!price(401)]
    }), [401, 99, false, true, true])
  })

  await run('preference write failures keep the old setting and allow retry after storage recovers', async page => {
    await page.evaluate(() => {
      const a = window.__audit
      a.settings.setLocale('zh-CN')
      a.settings.setFontScale(1)
      a.settings.setShowUsage(true)
      a.settings.setAutoCompress(true)
      window.restorePreferenceStorage = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (/^freeseek:(locale|font-scale|show-usage|auto-compress)$/.test(key)) {
          throw new DOMException('full', 'QuotaExceededError')
        }
        return window.restorePreferenceStorage.call(this, key, value)
      }
      a.settingsDialog.openSettings('appearance')
    })
    const radio = name => page.getByRole('radio', { name, exact: true })
    const toggle = name => page.getByRole('switch', { name, exact: true })
    const size = radio('特大')
    const chooseEnglish = async () => {
      await page.getByRole('button',{name:'界面语言',exact:true}).click()
      await page.getByRole('option',{name:/^English/}).click()
    }
    await size.click()
    await chooseEnglish()
    assert.equal(await size.isChecked(), false)
    assert.equal(await page.evaluate(()=>window.__audit.settings.useSettings.getState().locale), 'zh-CN')
    assert.equal(await page.getByText(/设置未保存，已保留原值/).count(), 2)
    await page.evaluate(() => window.__audit.settingsDialog.openSettings('chat'))
    const switches = [toggle('显示用量与费用'), toggle('自动生成聊天摘要')]
    for (const item of switches) {
      await item.click()
      assert.equal(await item.getAttribute('aria-checked'), 'true')
    }
    await page.evaluate(() => { Storage.prototype.setItem = window.restorePreferenceStorage })
    for (const item of switches) {
      await item.click()
      assert.equal(await item.getAttribute('aria-checked'), 'false')
    }
    await page.evaluate(() => window.__audit.settingsDialog.openSettings('appearance'))
    await size.click()
    await chooseEnglish()
    await page.reload()
    await page.waitForFunction(() => !!window.__audit?.settings)
    assert.deepEqual(await page.evaluate(() => {
      const s = window.__audit.settings.useSettings.getState()
      return [s.showUsage, s.autoCompress, s.fontScale, s.locale]
    }), [false, false, 1.2, 'en-US'])
  })

  await runPersonaCases(run)
  await runReplyAvailabilityCases(run)
  for (const protocol of ['deepseek', 'openai']) {
    await run('follow-up sends the original question after a timeout (' + protocol + ')', async (page) => {
      await page.evaluate(async (protocol) => {
        const a = window.__audit
        const official = protocol === 'deepseek'
        a.settings.setSearch(false)
        a.settings.setAutoCompress(false)
        Object.assign(a.sse.streamIdle, { timeoutMs: 400, progressTimeoutMs: 650 })
        if (official) {
          a.settings.setApiKey('follow-up-fixture')
        } else {
          a.providers.saveProvider({
            ...a.providers.emptyProfile(),
            name: '续聊验收连接',
            url: 'https://follow-up-fixture.invalid/v1',
            apiKey: 'follow-up-fixture',
            model: 'follow-up-test-model',
          }, true)
        }
        const f = a.fixtures
        const messages = [
          f.user('news-question', '今天有什么大事？'),
          f.assistant('news-answer', '这是全天概况。'),
          f.user('invalid-question', '这条请求服务已经拒绝。'),
          f.assistant('invalid-answer', '', {
            status: 'error', error: { kind: 'http', message: 'Invalid request', status: 400 },
          }),
        ]
        await a.seed([f.session({
          id: 'timed-out-follow-up',
          title: '时间范围验收',
          messages,
          // This route must also preserve the unanswered question with an existing summary.
          contextSummary: official ? {
            text: '已经讨论了全天概况。',
            coveredRounds: 1,
            signature: a.compression.prefixSignature(a.compression.contextRounds(messages), 1),
            updatedAt: Date.now(),
          } : undefined,
        })])
        const fetcher = window.fetch
        const requests = window.__followUpRequests = []
        const endpoint = official ? '/anthropic/v1/messages' : '/chat/completions'
        window.fetch = async (url, init) => {
          if (!String(url).endsWith(endpoint)) return fetcher(url, init)
          requests.push(JSON.parse(init.body).messages)
          const success = requests.length > (official ? 1 : 3)
          const encoder = new TextEncoder()
          let heartbeat
          return new Response(new ReadableStream({
            start(controller) {
              const emit = (event) => controller.enqueue(encoder.encode('data: ' + JSON.stringify(event) + '\n\n'))
              if (!success) {
                emit(official
                  ? { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '正在核对时间范围。' } }
                  : { choices: [{ delta: { reasoning_content: '正在核对时间范围。' } }] })
                if (official) {
                  emit({ type: 'content_block_stop', index: 0 })
                  emit({ type: 'content_block_start', index: 1, content_block: {
                    type: 'server_tool_use', id: 'prior-search', name: 'deepseek_web_search',
                    kind: 'search', input: { action: 'search', queries: ['小时新闻'] },
                  } })
                  emit({ type: 'content_block_start', index: 2, content_block: {
                    type: 'web_search_tool_result', tool_use_id: 'prior-search', kind: 'search',
                    content: [{ type: 'web_search_result', url: 'https://example.test/previous',
                      title: '已读来源', snippet: '此前检索已收到的摘要。', encrypted_content: 'private-tool-payload' }],
                  } })
                  emit({ type: 'content_block_start', index: 3, content_block: {
                    type: 'text', text: '已收到但没写完的第一条。',
                  } })
                }
                heartbeat = setInterval(() => controller.enqueue(encoder.encode(': ping\n\n')), 30)
                return
              }
              const text = '已按用户指定的时间范围作答。'
              if (official) {
                emit({ type: 'content_block_start', index: 0, content_block: { type: 'text', text } })
                emit({ type: 'content_block_stop', index: 0 })
                emit({ type: 'message_delta', delta: { stop_reason: 'end_turn' } })
                emit({ type: 'message_stop' })
              } else {
                emit({ choices: [{ delta: { content: text }, finish_reason: 'stop' }] })
                controller.enqueue(encoder.encode('data: [DONE]\n\n'))
              }
              controller.close()
            },
            cancel() { clearInterval(heartbeat) },
          }), { headers: { 'Content-Type': 'text/event-stream' } })
        }
      }, protocol)
      const send = async (text) => {
        await page.getByTestId('chat-composer').locator('textarea').fill(text)
        await page.locator('[data-chat-mode-send]').click()
      }
      const timeout = page.getByText('长时间没有收到模型的新内容。已收到的部分会保留，可以重试。', { exact: true })
      await send('最近 2 小时的呢？')
      await timeout.first().waitFor()
      if (protocol === 'openai') {
        await send('最近 2 小时的呢？')
        await timeout.nth(1).waitFor()
        await send('只列出已经核实的消息。')
        await timeout.nth(2).waitFor()
      }
      await send('继续')
      await page.getByText('已按用户指定的时间范围作答。', { exact: true }).waitFor()
      const requests = await page.evaluate(() => window.__followUpRequests)
      const sent = requests.at(-1).filter(({ role }) => ['assistant', 'user'].includes(role))
      const text = (message) => typeof message.content === 'string' ? message.content :
        message.content.filter(({ type }) => type === 'text').map((part) => part.text).join('\n\n')
      assert.deepEqual(sent.map(({ role }) => role), ['user', 'assistant', 'user'])
      assert.ok(!sent.some((message) => text(message).includes('这条请求服务已经拒绝。')))
      const question = text(sent.at(-1))
      if (protocol === 'deepseek') {
        assert.match(text(sent[0]), /最近 2 小时的呢？/)
        assert.match(text(sent[0]), /已经讨论了全天概况。/)
        assert.match(text(sent[1]), /已收到但没写完的第一条。/)
        assert.match(text(sent[1]), /此前检索已收到的摘要。/)
        assert.match(text(sent[1]), /https:\/\/example\.test\/previous/)
        assert.doesNotMatch(JSON.stringify(sent), /正在核对时间范围|private-tool-payload|prior-search/)
      } else {
        assert.ok(question.includes('最近 2 小时的呢？'), 'the final request must carry the timed-out question')
        const repeated = requests[1].filter(({ role }) => role === 'user').at(-1)
        assert.equal(text(repeated), '最近 2 小时的呢？')
        assert.equal(question.split('最近 2 小时的呢？').length, 2)
        assert.ok(question.includes('只列出已经核实的消息。'))
        assert.ok(question.indexOf('最近 2 小时的呢？') < question.indexOf('只列出已经核实的消息。'))
      }
      assert.ok(question.endsWith('继续'))
      const saved = await page.evaluate(async () => {
        const a = window.__audit
        await a.waitIdle()
        const session = await a.db.loadSession('timed-out-follow-up')
        return a.branches.getVisibleMessages(session).at(-2).content
      })
      assert.equal(saved, '继续')
    })
  }

  for (const scenario of ['stale', 'stale-large-input', 'broken', 'still-online', 'second-failure', 'live', 'stop']) {
    await run('ordinary chat handles a short network outage (' + scenario + ')', async (page) => {
      const official = scenario.startsWith('stale')
      const largeInput = scenario === 'stale-large-input'
      const question = '只看最近两小时。' + (largeInput ? '\n' + '原始记录 继续阅读🏙\n'.repeat(6500) + '末尾' : '')
      await page.evaluate(async ({ official, scenario }) => {
        const a = window.__audit
        a.settings.setSearch(official)
        a.settings.setAutoCompress(false)
        Object.assign(a.sse.streamIdle, {
          timeoutMs: 30_000, longTimeoutMs: 30_000, progressTimeoutMs: 30_000,
          reconnectGraceMs: 220, reconnectWaitMs: 2_000,
        })
        if (official) {
          a.settings.setApiKey('reconnect-fixture')
        } else {
          a.providers.saveProvider({
            ...a.providers.emptyProfile(),
            name: '短时断网验收',
            url: 'https://reconnect-fixture.invalid/v1',
            apiKey: 'reconnect-fixture',
            model: 'mimo-v2.6-flash',
          }, true)
        }
        await a.seed([a.fixtures.session({ id: 'network-recovery', title: '短时断网验收', messages: [] })])
        if (scenario === 'broken') {
          a.drafts.addDraftFiles('network-recovery', [
            new File(['原附件里的时刻表。'], '时刻表.txt', { type: 'text/plain' }),
          ], '')
        }
        const originalFetch = window.fetch
        const fixture = window.__replyRecovery = { requests: [], cancelled: [], ready: false, rejections: 0 }
        const endpoint = official ? '/anthropic/v1/messages' : '/chat/completions'
        window.fetch = async (url, init) => {
          if (!String(url).endsWith(endpoint)) return originalFetch(url, init)
          const messages = JSON.parse(init.body).messages
          if (scenario === 'stale-large-input' && messages.some(({ role, content }) =>
            role === 'user' && JSON.stringify(content).length > 36000)) {
            fixture.rejections++
            return Response.json({ error: { message: 'user input too long, 60000 tokens exceeds max 32768 tokens' } }, { status: 400 })
          }
          const attempt = fixture.requests.push(messages)
          const encoder = new TextEncoder()
          return new Response(new ReadableStream({
            start(controller) {
              const write = (event) => controller.enqueue(encoder.encode('data: ' + JSON.stringify(event) + '\n\n'))
              const answer = (text) => write(official
                ? { type: 'content_block_start', index: 0, content_block: { type: 'text', text } }
                : { choices: [{ delta: { content: text } }] })
              const finish = () => {
                answer('网络恢复后的回答。')
                if (official) {
                  write({ type: 'content_block_stop', index: 0 })
                  write({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { input_tokens: 7, output_tokens: 10 } })
                  write({ type: 'message_stop' })
                } else {
                  write({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 7, completion_tokens: 10 } })
                  controller.enqueue(encoder.encode('data: [DONE]\n\n'))
                }
                controller.close()
              }
              if (attempt > 1 && scenario === 'second-failure') {
                controller.error(new TypeError('Simulated failure on the recovery request'))
              } else if (attempt > 1) {
                finish()
              } else {
                if (official) {
                  write({ type: 'message_start', message: {
                    id: 'first-elevator-stream', model: 'deepseek-flash', usage: { input_tokens: 3 },
                  } })
                  write({ type: 'content_block_start', index: 0, content_block: {
                    type: 'server_tool_use', id: 'elevator-search', name: 'deepseek_web_search',
                    kind: 'search', input: { action: 'search', queries: ['两小时新闻'] },
                  } })
                  write({ type: 'content_block_start', index: 1, content_block: {
                    type: 'web_search_tool_result', tool_use_id: 'elevator-search', kind: 'search',
                    content: [{ type: 'web_search_result', url: 'https://example.test/elevator',
                      title: '原来找到的网页', snippet: '原来已经搜到的内容。' }],
                  } })
                } else {
                  answer('已收到的开头。')
                }
                fixture.ready = true
                fixture.breakConnection = () => controller.error(new TypeError('Simulated network loss'))
                fixture.finish = finish
              }
            },
            cancel() { fixture.cancelled.push(attempt) },
          }), { headers: { 'Content-Type': 'text/event-stream' } })
        }
      }, { official, scenario })
      if (largeInput) {
        await page.evaluate((text) => {
          const a = window.__audit
          a.drafts.setDraftText('network-recovery', text)
          a.store.sendMessage('network-recovery')
        }, question)
      } else {
        await page.getByTestId('chat-composer').locator('textarea').fill(question)
        await page.locator('[data-chat-mode-send]').click()
      }
      await page.waitForFunction(() => window.__replyRecovery.ready)
      if (official) {
        await page.getByText('已阅读 1 个网页', { exact: true }).waitFor()
      } else {
        await page.getByText('已收到的开头。', { exact: true }).waitFor()
      }
      if (scenario === 'still-online' || scenario === 'second-failure') {
        assert.equal(await page.evaluate(() => navigator.onLine), true)
        await page.evaluate(() => window.__replyRecovery.breakConnection())
      } else {
        try {
          await page.context().setOffline(true)
          await page.waitForFunction(() => navigator.onLine === false)
          if (scenario === 'broken' || scenario === 'stop') {
            await page.evaluate(() => window.__replyRecovery.breakConnection())
          }
          if (scenario === 'stop') {
            await page.getByRole('button', { name: '停止生成', exact: true }).click()
          }
          assert.equal(await page.evaluate(() => window.__replyRecovery.requests.length), 1)
        } finally {
          await page.context().setOffline(false)
        }
      }
      if (scenario === 'live') {
        await page.evaluate(() => window.__replyRecovery.finish())
      }
      if (scenario === 'second-failure') {
        await page.getByText('接收回答时连接断开了，请重试。', { exact: true }).waitFor()
      } else if (scenario !== 'stop') {
        await page.getByTestId('message-scroll').getByText(/网络恢复后的回答。/).waitFor({ timeout: 5_000 })
      }
      const result = await page.evaluate(async () => {
        const a = window.__audit
        await a.waitIdle()
        const stored = a.branches.getVisibleMessages(await a.db.loadSession('network-recovery'))
        const fixture = window.__replyRecovery
        return {
          requests: fixture.requests, cancelled: fixture.cancelled,
          rejections: fixture.rejections,
          savedQuestion: stored[0].content, count: stored.length, status: stored[1].status,
          answer: a.reply.getReplyText(stored[1]), usageEntries: stored[1].usageHistory?.length,
        }
      })
      assert.equal(result.savedQuestion, question)
      assert.equal(result.count, 2, 'recovery must not create another user turn or reply version')
      const restarted = scenario !== 'stop' && scenario !== 'live'
      assert.equal(result.requests.length, restarted ? 2 : 1)
      assert.equal(result.status, scenario === 'stop' ? 'stopped' : scenario === 'second-failure' ? 'error' : 'done')
      if (restarted) {
        const latest = result.requests.at(-1).filter(({ role }) => role === 'user' || role === 'assistant')
        if (largeInput) {
          assert.equal(result.rejections, 2)
          assert.equal(latest.slice(0, -2).filter(({ role }) => role === 'user')
            .map(({ content }) => content.map(({ text }) => text).join('')).join(''), question)
        } else {
          assert.deepEqual(latest.map(({ role }) => role), ['user', 'assistant', 'user'])
        }
        assert.match(JSON.stringify(latest[0]), /只看最近两小时/)
        assert.match(JSON.stringify(latest.at(-2)), official ? /原来已经搜到的内容/ : /已收到的开头/)
        if (scenario === 'broken') {
          assert.match(JSON.stringify(latest[0]), /原附件里的时刻表/)
        }
        assert.match(result.answer, scenario === 'second-failure' ? /已收到的开头/ : /网络恢复后的回答/)
      }
      if (official) {
        assert.deepEqual(result.cancelled, [1])
        assert.equal(result.usageEntries, 2)
      }
    })
  }

  await run(
    'Android About shares the installer once per tap and shows a retryable error on the same page',
    async (page) => {
      await page.evaluate(() => window.__audit.settingsDialog.openSettings('about'))
      const about = page.locator('[data-settings-page="about"]')
      const share = about.getByRole('button', { name: /分享安装包/ })
      await share.dblclick()
      assert.equal(await page.evaluate(() => window.__installerCalls), 1)
      await page.evaluate(() => window.__finishInstaller('SPLIT_INSTALL'))
      await about.getByRole('alert').getByText(/多个安装文件/).waitFor()
      await share.click()
      await page.evaluate(() => window.__finishInstaller('UNAVAILABLE'))
      await about.getByRole('alert').getByText(/分享面板未能打开/).waitFor()
      await share.click()
      await page.evaluate(() => window.__finishInstaller())
      await about.getByRole('alert').waitFor({ state: 'hidden' })
      assert.equal(await page.evaluate(() => window.__installerCalls), 3)
    },
    (context) => context.addInitScript(() => {
      window.__installerCalls = 0
      window.CapacitorCustomPlatform = { name: 'android' }
      window.Capacitor = {
        PluginHeaders: [{ name: 'DiagnosticShare', methods: [{ name: 'shareInstalledApk', rtype: 'promise' }] }],
        nativePromise: (plugin, method) => {
          if (plugin !== 'DiagnosticShare' || method !== 'shareInstalledApk') return Promise.resolve({})
          window.__installerCalls++
          return new Promise((resolve, reject) => {
            window.__finishInstaller = (code) => code
              ? reject(Object.assign(new Error('share unavailable'), { code }))
              : resolve({ launched: true })
          })
        },
      }
    })
  )
  await run('screen reader announces each completed reply once after streaming', async (page) => {
    await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures
      await a.seed([
        f.session({
          id: 'speech-status-chat', title: '播报测试',
          messages: [f.user('status-q', '你好'), f.assistant('status-a', '以前的回答')],
        }),
        f.session({ id: 'other-status-chat', title: '另一个对话' }),
      ])
      window.__announceStatus = (status, text) => {
        const state = a.store.useChatStore.getState()
        const original = state.sessionCache['speech-status-chat']
        const next = f.assistant('status-reply', text, { status })
        a.store.useChatStore.setState({
          streaming: status === 'done' ? {} : { [original.id]: true },
          sessionCache: { ...state.sessionCache, [original.id]: {
            ...original, messages: [...original.messages.slice(0, 2), next],
          } },
        })
      }
    })
    const status = page.getByTestId('reply-announcement')
    await status.waitFor({ state: 'attached' })
    assert.equal(await status.textContent(), '')
    await page.evaluate(() => window.__announceStatus('streaming', '第一段'))
    await page.locator('[data-message-id="status-reply"]').getByText('第一段', { exact: true }).waitFor()
    assert.equal(await status.textContent(), '')
    await page.evaluate(() => window.__announceStatus('done', '第一段。完整回答。'))
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="reply-announcement"]').textContent === '回复已完成。第一段。完整回答。')
    await page.evaluate(() => window.__audit.store.selectSession('other-status-chat'))
    await page.getByRole('heading', { level: 1, name: /另一个对话/ }).waitFor()
    await page.evaluate(() => window.__audit.store.selectSession('speech-status-chat'))
    await page.getByRole('heading', { level: 1, name: /播报测试/ }).waitFor()
    assert.equal(await status.textContent(), '')
  })

  await run(
    'cache hit rates use only measured prompt tokens in the reply and settings',
    async (page) => {
      const measured = await page.evaluate(async () => {
        const a = window.__audit
        const provider = a.normalizeProviderUsage
        const first = provider(
          {
            prompt_tokens: 1000,
            prompt_cache_hit_tokens: 200,
            prompt_cache_miss_tokens: 800,
            completion_tokens: 5,
          },
          'openai'
        )
        const second = provider(
          { input_tokens: 1, cache_read_input_tokens: 9, output_tokens: 3 },
          'anthropic'
        )
        const unknown = provider({ prompt_tokens: 2000, completion_tokens: 1 }, 'openai')
        const reply = a.fixtures.assistant('cache-reply', '这里可以查看缓存命中率。', {
          model: 'synthetic-cache-model',
          timing: { elapsedMs: 78_000, generation: { elapsedMs: 44_000, tokens: 2_101 } },
          usage: first,
          usageHistory: [first, second, unknown].map((usage) => ({ createdAt: Date.now(), usage })),
        })
        await a.seed([
          a.fixtures.session({
            id: 'cache-fixture',
            messages: [a.fixtures.user('q', '统计缓存'), reply],
          }),
        ])
        const models = await a.usage.collectModelUsage()
        return [
          a.usage.formatCacheHitRate(a.usage.replyCacheCounts(reply), 'zh-CN'),
          a.usage.formatCacheHitRate(unknown.cache_counts, 'zh-CN'),
          a.usage.formatCacheHitRate(
            a.usage.totalCacheCounts(a.usage.sumUsage(models[0].days)),
            'zh-CN'
          ),
        ]
      })
      assert.deepEqual(measured, ['20.7%', '—', '20.7%'])
      await page.setViewportSize({ width: 320, height: 720 })
      await page.getByRole('button', { name: /tok/ }).first().click()
      await page.getByText('缓存命中率', { exact: true }).waitFor()
      await page.getByText('20.7%', { exact: true }).waitFor()
      const detail = page.getByRole('region', { name: '本轮回复详情' })
      await detail.getByText('1分18秒', { exact: true }).waitFor()
      await detail.getByText(/47\.8.*token\/s/).waitFor()
      assert.match(await page.getByRole('button', { name: /本轮回复详情/ }).innerText(), /^1分18秒/)
      await page.evaluate(() => window.__audit.settingsDialog.openSettings('usage'))
      const totals = page.locator('[data-settings-page="usage"]')
      await totals.getByText('缓存命中率').waitFor()
      await totals.getByText('20.7%', { exact: true }).waitFor()
      // Unreported input still contributes to total usage, but is not a measured miss.
      await totals.getByText('209', { exact: true }).waitFor()
      await totals.getByText('801', { exact: true }).waitFor()
      await totals.getByText('3.0k', { exact: true }).waitFor()
      await page.evaluate(() => window.__audit.settings.setLocale('en-US'))
      await totals.getByText('Cache hit rate').waitFor()
    }
  )
  for (const protocol of ['deepseek', 'openai']) {
    await run(`regeneration recovers from a heartbeat-only stall and keeps trailing usage (${protocol})`, async (page) => {
      await page.setViewportSize({ width: 360, height: 800 })
      await page.evaluate(async (protocol) => {
        const a = window.__audit
        const official = protocol === 'deepseek'
        a.settings.setSearch(false)
        a.settings.setAutoCompress(false)
        Object.assign(a.sse.streamIdle, { timeoutMs: 400, progressTimeoutMs: 750, finishGraceMs: 350 })
        if (official) {
          a.settings.setApiKey('regeneration-fixture')
        } else {
          a.providers.saveProvider({
            ...a.providers.emptyProfile(),
            name: '重生成验收连接',
            url: 'https://regeneration-fixture.invalid/v1',
            apiKey: 'regeneration-fixture',
            model: 'regeneration-test-model',
          }, true)
        }
        const f = a.fixtures
        await a.seed([f.session({
          id: 'regenerate-stall',
          messages: [f.user('regenerate-question', '请讲一个故事。'), f.assistant('old-reply', '旧版回答。')],
        })])

        const fetcher = window.fetch
        const endpoint = official ? '/messages' : '/chat/completions'
        const frame = (event) => `data: ${JSON.stringify(event)}\n\n`
        const headers = { 'Content-Type': 'text/event-stream' }
        const canceled = window.__regenerationCanceled = []
        let requests = 0
        window.fetch = async (url, init) => {
          if (!String(url).endsWith(endpoint)) return fetcher(url, init)
          const request = ++requests
          const encoder = new TextEncoder()
          const timers = []
          let heartbeat
          const visible = (text, index = 0) => official
            ? { type: 'content_block_start', index, content_block: { type: 'text', text } }
            : { choices: [{ delta: { content: text } }] }
          return new Response(new ReadableStream({
            start(controller) {
              const enqueue = (value) => controller.enqueue(encoder.encode(value))
              const emit = (event) => enqueue(frame(event))
              heartbeat = setInterval(() => {
                enqueue(': keep-alive\n\n')
                emit({ type: 'ping' })
                emit(official
                  ? { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '' } }
                  : { choices: [{ delta: { content: '' } }] })
              }, 30)
              if (request === 1) {
                emit(visible('这段文字已经收到。'))
                return
              }
              if (official) {
                emit({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } })
              }
              for (let index = 1; index <= 5; index++) {
                timers.push(setTimeout(() => emit(official
                  ? { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '整理故事线索。' } }
                  : { choices: [{ delta: { reasoning_content: '整理故事线索。' } }] }
                ), index * 200))
              }
              timers.push(setTimeout(() => {
                if (official) emit({ type: 'content_block_stop', index: 0 })
                emit(visible('重新生成后收到了完整回答。', 1))
                emit(official
                  ? { type: 'message_delta', delta: { stop_reason: 'end_turn' } }
                  : { choices: [{ delta: {}, finish_reason: 'stop' }] })
              }, 1_100))
              timers.push(setTimeout(() => emit(official
                ? { type: 'message_delta', delta: { stop_reason: null }, usage: {
                  input_tokens: 40, cache_read_input_tokens: 60, output_tokens: 25,
                } }
                : { choices: [], usage: {
                  prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 60 }, completion_tokens: 25,
                } }
              ), 1_240))
              // Both requests leave the socket open. The retry has a terminal reason but no final marker.
            },
            cancel() {
              clearInterval(heartbeat)
              timers.forEach(clearTimeout)
              canceled.push(request)
            },
          }), { headers })
        }
      }, protocol)

      const regenerate = page.getByRole('button', { name: '重新生成', exact: true })
      await regenerate.click()
      const partial = page.getByText('这段文字已经收到。', { exact: true })
      await partial.waitFor()
      await page.getByText('长时间没有收到模型的新内容。已收到的部分会保留，可以重试。', { exact: true })
        .waitFor({ timeout: 5_000 })
      const readReply = () => page.evaluate(async () => {
        const a = window.__audit
        await a.waitIdle()
        const reply = a.branches.getVisibleMessages(await a.db.loadSession('regenerate-stall')).at(-1)
        return { status: reply.status, error: reply.error?.localMessage?.key, usage: reply.usage, text: a.reply.getReplyText(reply) }
      })
      assert.deepEqual(await readReply(), {
        status: 'error', error: 'streamProgressTimeout', usage: undefined, text: '这段文字已经收到。',
      })
      await regenerate.click()
      await page.getByText('重新生成后收到了完整回答。', { exact: true }).waitFor()
      const finished = await readReply()
      assert.equal(finished.status, 'done')
      assert.equal(finished.error, undefined)
      assert.equal(finished.usage.output_tokens, 25)
      assert.equal(finished.usage.cache_read_input_tokens, 60)
      assert.deepEqual(await page.evaluate(() => window.__regenerationCanceled), [1, 2])
      const previous = page.getByRole('button', { name: '上一个版本', exact: true })
      await previous.click()
      await partial.waitFor()
      await previous.click()
      await page.getByText('旧版回答。', { exact: true }).waitFor()
    })

    await run(`regeneration keeps each reply's reported cache stats (${protocol})`, async (page) => {
      const versions = [
        { text: '第一版回答。', rate: '25%', input: 1000, hit: 250, output: 32 },
        { text: '重新生成的回答。', rate: '80%', input: 1000, hit: 800, output: 70 },
        { text: '缓存未命中的回答。', rate: '0%', input: 1000, hit: 0, output: 22 },
        { text: '没有缓存数据的回答。', rate: '—', input: 2000, output: 10 },
      ]
      await page.evaluate(({ protocol, versions }) => {
        const a = window.__audit
        const official = protocol === 'deepseek'
        a.settings.setSearch(false)
        a.settings.setShowUsage(true)
        if (official) {
          a.settings.setApiKey('cache-test-key')
        } else {
          a.providers.saveProvider({
            ...a.providers.emptyProfile(),
            name: '用量验收连接',
            url: 'https://cache-fixture.invalid/v1',
            apiKey: 'cache-test-key',
            model: 'cache-test-model',
          }, true)
        }
        const fetcher = window.fetch
        const endpoint = official ? '/anthropic/v1/messages' : '/chat/completions'
        let requests = 0
        window.fetch = async (url, init) => {
          if (!String(url).endsWith(endpoint)) return fetcher(url, init)
          const { text, input, hit, output } = versions[requests++]
          const initialHit = hit === 0 ? 500 : hit
          if (official && requests === 1) {
            return a.response(text, {
              input_tokens: input - hit,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: hit,
              output_tokens: output,
            })
          }
          const events = []
          if (official) {
            events.push(
              {
                type: 'message_start',
                message: { usage: {
                  input_tokens: input - (initialHit ?? 0),
                  cache_read_input_tokens: initialHit,
                } },
              },
              { type: 'content_block_start', index: 0, content_block: { type: 'text', text } },
              { type: 'content_block_stop', index: 0 },
              {
                type: 'message_delta',
                delta: { stop_reason: 'end_turn' },
                usage: {
                  output_tokens: requests === 2 ? 30 : output,
                  ...(hit === 0 && { input_tokens: input, cache_read_input_tokens: 0 }),
                },
              }
            )
            if (requests === 2) {
              events.push({
                type: 'message_delta', delta: { stop_reason: null }, usage: { output_tokens: output },
              })
            }
            events.push({ type: 'message_stop' })
          } else {
            events.push({
              choices: [{ delta: { content: text }, finish_reason: 'stop' }],
              usage: {
                prompt_tokens: input,
                prompt_tokens_details: { cached_tokens: initialHit },
                ...(requests === 1 && { completion_tokens: output }),
              },
            })
            if (requests > 1) {
              events.push({
                choices: [],
                usage: {
                  completion_tokens: output,
                  prompt_tokens_details: hit === 0 ? { cached_tokens: 0 } : { audio_tokens: 0 },
                },
              })
            }
            events.push('[DONE]')
          }
          if (requests === 2) {
            if (official) {
              const index = events.findIndex((event) => event.type === 'content_block_start')
              events[index].content_block.text = text[0]
              events.splice(index + 1, 0, {
                type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text.slice(1) },
              })
            } else {
              const first = events[0].choices[0]
              first.delta.content = text[0]
              delete first.finish_reason
              events.splice(1, 0, { choices: [{ delta: { content: text.slice(1) }, finish_reason: 'stop' }] })
            }
            const encoder = new TextEncoder()
            return new Response(new ReadableStream({
              async start(controller) {
                for (const event of events) {
                  controller.enqueue(encoder.encode('data: ' +
                    (typeof event === 'string' ? event : JSON.stringify(event)) + '\n\n'))
                  await new Promise((resolve) => setTimeout(resolve, 30))
                }
                controller.close()
              },
            }), { headers: { 'Content-Type': 'text/event-stream' } })
          }
          return new Response(
            events.map((event) => `data: ${typeof event === 'string' ? event : JSON.stringify(event)}\n\n`).join(''),
            { headers: { 'Content-Type': 'text/event-stream' } }
          )
        }
        a.drafts.setDraftText(null, '请为同一个问题给出另一种回答。')
        a.store.sendMessage(null)
      }, { protocol, versions })

      const usage = page.getByTestId('message-scroll').getByRole('button', { name: /tok/ })
      const recordedTimings = new Map()
      const verifyReply = async ({ text, rate, input, output }) => {
        await page.evaluate(() => window.__audit.waitIdle())
        await page.getByText(text, { exact: true }).waitFor()
        await usage.waitFor()
        assert.equal(await usage.count(), 1)
        assert.match(await usage.getAttribute('title'), new RegExp(`缓存命中率 ${rate}`))
        assert.ok((await usage.innerText()).includes((input + output).toLocaleString('zh-CN') + ' tok'))
        if (protocol === 'deepseek') assert.match(await usage.innerText(), /¥\d+\.\d{5}$/)
        const timing = await page.evaluate(async () => {
          const a = window.__audit
          const session = await a.db.loadSession(a.store.useChatStore.getState().activeId)
          return a.branches.getVisibleMessages(session).at(-1).timing
        })
        assert.ok(timing && timing.elapsedMs >= 0)
        if (text === versions[1].text) {
          assert.ok(timing.generation?.elapsedMs > 0)
          assert.equal(timing.generation.tokens, output)
        }
        if (recordedTimings.has(text)) assert.deepEqual(timing, recordedTimings.get(text))
        recordedTimings.set(text, timing)
      }
      await verifyReply(versions[0])
      const regenerate = page.getByRole('button', { name: '重新生成', exact: true })
      await regenerate.click()
      await verifyReply(versions[1])
      await page.getByRole('button', { name: '上一个版本', exact: true }).click()
      await verifyReply(versions[0])
      await page.getByRole('button', { name: '下一个版本', exact: true }).click()
      await verifyReply(versions[1])
      for (const version of versions.slice(2)) {
        await regenerate.click()
        await verifyReply(version)
      }

      const totals = await page.evaluate(async () => {
        const a = window.__audit
        const state = a.store.useChatStore.getState()
        const session = await a.db.loadSession(state.activeId)
        const models = await a.usage.collectModelUsage()
        const snapshots = [
          a.usage.summarizeSessionUsage(session),
          (await a.usage.collectUsage()).total,
          a.usage.sumUsage(models[0].days),
        ]
        return snapshots.map((total) => [
          total.requests, total.outputTokens, total.measuredCacheHits, total.measuredCacheInput,
          a.usage.formatCacheHitRate(a.usage.totalCacheCounts(total), 'zh-CN'),
        ])
      })
      assert.deepEqual(totals, Array.from({ length: 3 }, () => [4, 134, 1050, 3000, '35%']))
      await page.reload()
      await page.getByRole('button', { name: '上一个版本', exact: true }).click()
      await verifyReply(versions[2])
      await page.evaluate(() => window.__audit.settingsDialog.openSettings('usage'))
      await page.locator('[data-settings-page="usage"]').getByText('35%', { exact: true }).waitFor()
    })
  }
  await run(
    'chat Enter preference applies to the composer, keeps IME selection safe and leaves search submitting',
    async (page) => {
      await page.setViewportSize({ width: 360, height: 780 })
      await page.evaluate(async () => {
        const a = window.__audit
        a.settings.setApiKey('composer-fixture-key')
        a.settings.setSearch(false)
        await a.seed([a.fixtures.session({ id: 'composer-enter-test', title: '回车验收对话' })])
        const fetcher = window.fetch
        window.__composerRequests = 0
        window.fetch = (url, init) => {
          if (!new URL(url).pathname.endsWith('/anthropic/v1/messages')) return fetcher(url, init)
          window.__composerRequests++
          return Promise.resolve(a.response('发送成功。'))
        }
        a.settingsDialog.openSettings('chat')
      })
      const enterSetting = page.getByRole('button', { name: '回车键', exact: true })
      const choose = async (value) => {
        await enterSetting.click()
        const menu = page.getByRole('dialog', { name: '回车键', exact: true })
        const option = menu.getByRole('option', { name: value, exact: true })
        await option.waitFor()
        const [panel, row] = await Promise.all([menu.boundingBox(), enterSetting.boundingBox()])
        assert.ok(panel.width <= 145 && panel.width < row.width / 2)
        assert.ok(Math.abs(panel.x + panel.width - row.x - row.width) <= 2)
        await option.click()
        await page.evaluate(() => window.__audit.settingsDialog.closeSettings())
      }
      const input = page.getByTestId('chat-composer').locator('textarea')
      await choose('换行')
      assert.equal(await input.getAttribute('enterkeyhint'), 'enter')
      await input.fill('第一行')
      await input.press('Enter')
      assert.equal(await input.inputValue(), '第一行\n')
      assert.equal(await page.evaluate(() => window.__composerRequests), 0)
      assert.equal(
        await page.evaluate(() => localStorage.getItem('freeseek:composer-enter')),
        'newline'
      )

      await page.getByTestId('chat-header').getByRole('button').first().click()
      const search = page.getByTestId('sider-quick-actions').getByRole('searchbox')
      await search.fill('回车验收')
      assert.equal(await search.getAttribute('enterkeyhint'), 'search')
      await search.press('Enter')
      await page.getByTestId('sider-list').getByText('回车验收对话', { exact: true }).waitFor()
      assert.equal(await search.evaluate((element) => document.activeElement === element), false)
      await page.keyboard.press('Escape')

      await page.evaluate(() => window.__audit.settingsDialog.openSettings('chat'))
      await choose('发送消息')
      assert.equal(await input.getAttribute('enterkeyhint'), 'send')
      await input.fill('中文输入')
      await input.evaluate((element) => {
        element.dispatchEvent(
          new CompositionEvent('compositionstart', { bubbles: true, data: 'zhong' })
        )
        element.dispatchEvent(
          new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', isComposing: true })
        )
        element.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '中' }))
      })
      assert.equal(await page.evaluate(() => window.__composerRequests), 0)
      await input.press('Shift+Enter')
      assert.equal(await input.inputValue(), '中文输入\n')
      await input.press('Enter')
      await page.waitForFunction(() => window.__composerRequests === 1)
      await page.evaluate(() => window.__audit.waitIdle())
      await input.fill('软件键盘回车')
      const cancelled = await input.evaluate(
        (element) =>
          !element.dispatchEvent(
            new InputEvent('beforeinput', {
              bubbles: true,
              cancelable: true,
              inputType: 'insertLineBreak',
            })
          )
      )
      assert.equal(cancelled, true)
      await page.waitForFunction(() => window.__composerRequests === 2)
      await page.evaluate(() => window.__audit.waitIdle())
      assert.equal(await input.inputValue(), '')
    }
  )

  await run(
    'a returning user sees the character voice introduction once and can open speech settings',
    async (page) => {
      const intro = page.getByRole('dialog', { name: '让故事里的角色开口', exact: true })
      await intro.waitFor()
      await intro.getByRole('heading', { name: '小米 MiMo 语音合成限时免费' }).waitFor()
      assert.match(await intro.innerText(), /站台只剩一盏灯/)
      assert.equal(
        await intro.getByRole('link', { name: 'MiMo 官方定价' }).getAttribute('href'),
        'https://mimo.mi.com/docs/zh-CN/price/pay-as-you-go'
      )
      assert.equal(
        await page.evaluate(() => localStorage.getItem('freeseek:role-voice-intro-seen')),
        null
      )
      await page.setViewportSize({ width: 320, height: 568 })
      await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
      await page.evaluate(() => window.__audit.settings.setLocale('en-US'))
      const english = page.getByRole('dialog', { name: 'Give your story a voice', exact: true })
      const settings = english.getByRole('button', { name: 'Open Settings', exact: true })
      const bounds = await settings.boundingBox()
      assert.ok(bounds && bounds.y >= 0 && bounds.y + bounds.height <= 568 && bounds.height >= 44)
      await page.evaluate(() => window.__audit.settings.setLocale('zh-CN'))
      await intro.getByRole('button', { name: '去设置', exact: true }).click()
      const speech = page.locator('[data-settings-page="chatSpeech"]')
      await speech.getByRole('button', { name: '如何配置角色配音', exact: true }).waitFor()
      assert.equal(await page.evaluate(() => localStorage.getItem('freeseek:role-voice-intro-seen')), '1')
      await back(page)
      await page.locator('[data-settings-page="chat"]').waitFor()
      await page.reload()
      await page.locator('#fs-startup').waitFor({ state: 'hidden' })
      assert.equal(await intro.count(), 0)
    },
    (context) =>
      context.addInitScript(() => {
        localStorage.setItem('freeseek:author-note-seen', '1')
        localStorage.setItem('freeseek:theme-intro-seen', '1')
        localStorage.setItem('freeseek:notice-version', '1')
        localStorage.setItem('freeseek:onboarded', '1')
      })
  )

  await run(
    'a new installation never shows the update-only character voice introduction',
    async (page) => {
      await page.evaluate(() => localStorage.removeItem('freeseek:role-voice-intro-seen'))
      const clean = new URL(page.url())
      clean.search = ''
      await page.goto(clean.href)
      await page.getByRole('button', { name: '我已阅读，继续', exact: true }).click()
      await page.getByRole('button', { name: '先进去看看', exact: true }).click()
      const intro = page.getByRole('dialog', { name: '让故事里的角色开口', exact: true })
      assert.equal(await intro.count(), 0)
      await page.reload()
      await page.locator('#fs-startup').waitFor({ state: 'hidden' })
      assert.equal(await intro.count(), 0)
    }
  )

  await run(
    'onboarding, About and Settings share the same key-free import screen',
    async (page) => {
      const clean = new URL(page.url())
      clean.search = ''
      await page.goto(clean.href)
      const button = (name) => page.getByRole('button', { name, exact: true })
      const tutorial = button('如何从 DeepSeek 导出聊天记录')
      const data = page.locator('[data-settings-page="data"]')
      const importButton = data.getByRole('button', { name: '导入历史对话', exact: true })
      await button('我已阅读，继续').click()
      await page.getByRole('button', { name: /^把以前的聊天搬过来/ }).click()
      await data.waitFor()
      assert.equal(await tutorial.getAttribute('aria-expanded'), 'true')
      assert.equal(await importButton.count(), 1)
      assert.equal(await button('删除所有对话').count(), 0)
      const picker = page.waitForEvent('filechooser')
      await importButton.click()
      const chooser = await picker
      await chooser.setFiles({
        name: 'example.zip',
        mimeType: 'application/zip',
        buffer: Buffer.from('fixture'),
      })
      const confirm = page.getByRole('dialog', { name: '准备导入聊天记录', exact: true })
      await confirm.getByRole('button', { name: '取消', exact: true }).click()
      await confirm.waitFor({ state: 'detached' })

      const rail = page.getByTestId('settings-rail')
      if (!(await rail.isVisible())) {
        await back(page)
      }
      await page.locator('[data-settings-target="about"]').click()
      await button('隐私与开源许可').click()
      const privacy = page.locator('[data-settings-page="aboutInfo"]')
      await privacy.getByRole('heading', { name: '哪些内容会发给外部服务' }).waitFor()
      const services = privacy.locator('dl')
      assert.deepEqual(await services.locator('dt').allTextContents(), [
        '聊天、模型测试和附件', '联网搜索', '语音转写和朗读', '多设备同步', '检查更新',
      ])
      assert.match(await services.innerText(), /你选定的 API 服务/)
      assert.match(await services.innerText(), /加密的聊天和附件/)
      assert.equal(await services.locator('dd').count(), 5)
      await back(page)
      await button('使用指南').click()
      await page.getByRole('button', { name: /^把以前的聊天搬过来/ }).click()
      await data.waitFor()
      assert.equal(await tutorial.getAttribute('aria-expanded'), 'true')
      if (await rail.isVisible()) {
        await rail.locator('[data-settings-target="about"]').click()
      } else {
        await back(page)
      }
      await page.locator('[data-settings-target="data"]').click()
      await data.waitFor()
      assert.equal(await tutorial.getAttribute('aria-expanded'), 'false')
      assert.equal(await importButton.count(), 1)
      assert.equal(
        await page.evaluate(() => window.__audit.settings.useSettings.getState().apiKey),
        null
      )
    }
  )

  await run(
    'API tutorial leads the page, all official links stay accessible, and a verified key and model survive reopening',
    async (page) => {
      await page.evaluate(() => window.__audit.settingsDialog.openSettings('home'))
      await page.getByRole('button', { name: /API 服务/ }).click()
      const area = page.locator('[data-settings-page="account"]')
      assert.equal(
        await area.locator(':scope > :first-child').getAttribute('data-testid'),
        'api-tutorial'
      )
      assert.equal(
        await area.locator(':scope > :last-child button').getAttribute('data-settings-target'),
        'providers'
      )
      const guide = page.getByTestId('api-tutorial')
      assert.equal(await guide.getByRole('listitem').count(), 4)
      for (const name of ['打开「创建 API Key」页面', '打开「充值」页面', '打开「余额」页面'])
        assert.ok(await guide.getByRole('button', { name, exact: true }).isVisible())
      const billing = guide.getByRole('complementary', { name: 'DeepSeek API 充值与扣费说明' })
      const warning = billing.getByText('充值与 API 费用由 DeepSeek 官方收取。', { exact: true })
      assert.equal(await warning.evaluate((el) => getComputedStyle(el).color), 'rgb(224, 0, 0)')
      assert.equal(await warning.evaluate((el) => getComputedStyle(el).fontWeight), '700')
      assert.ok(await billing.getByText('FreeSeek 和作者仅提供客户端。', { exact: true }).isVisible())
      const disclosure = guide.getByRole('button', { name: /如何获取 DeepSeek API Key/ })
      await disclosure.click()
      await page.getByLabel('API Key', { exact: true }).fill('synthetic-ui-verified-key')
      await page.evaluate(() => {
        const original = window.fetch
        window.fetch = (url, ...args) =>
          String(url).endsWith('/models')
            ? Promise.resolve(new Response('{"data":[]}', { status: 200 }))
            : original(url, ...args)
      })
      await page.getByRole('button', { name: '验证并保存', exact: true }).click()
      const success = page.getByRole('dialog', { name: 'DeepSeek 已就绪', exact: true })
      await success.waitFor()
      assert.match(await success.textContent(), /接入其他模型服务或自建网关/)
      assert.doesNotMatch(await success.textContent(), /synthetic-ui-verified-key/)
      await success.getByRole('button', { name: '返回设置', exact: true }).click()
      await page.getByText('已配置', { exact: true }).waitFor()
      await page.getByRole('radio', { name: /DeepSeek V4 Pro/ }).check()
      await page.getByRole('button', { name: '高级自定义配置', exact: true }).click()
      await back(page)
      assert.equal(await disclosure.getAttribute('aria-expanded'), 'false')
      assert.equal(await page.getByRole('radio', { name: /DeepSeek V4 Pro/ }).isChecked(), true)
      assert.equal(
        await page.evaluate(() => document.activeElement.dataset.settingsTarget),
        'providers'
      )
    }
  )

  await run(
    'settings navigation restores scroll, protects third-party edits and returns one level per Back',
    async (page) => {
      await page.setViewportSize({ width: 320, height: 520 })
      await page.evaluate(() => window.__audit.settingsDialog.openSettings('account'))
      const scroll = page.getByTestId('settings-scroll')
      const advanced = page.getByRole('button', { name: '高级自定义配置', exact: true })
      await advanced.waitFor()
      await page.evaluate(async () => { await document.fonts.ready })
      await scroll.evaluate((el) => {
        el.scrollTop = el.scrollHeight
        // Record the actual departure position if the browser scrolls the row into view.
        el.addEventListener('click', () => { el.dataset.auditScrollBefore = String(el.scrollTop) }, {
          capture: true,
          once: true,
        })
      })
      await advanced.click()
      const from = Number(await scroll.getAttribute('data-audit-scroll-before'))
      assert.ok(from > 20)
      assert.equal(await scroll.evaluate((el) => el.scrollTop), 0)
      await page.getByRole('button', { name: '添加连接', exact: true }).click()
      await page.getByRole('button', { name: '手动配置', exact: true }).click()
      await page.getByLabel('连接名称', { exact: true }).fill('未保存配置')
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: '继续编辑', exact: true }).click()
      assert.equal(await page.getByLabel('连接名称', { exact: true }).inputValue(), '未保存配置')
      await back(page)
      await page.getByRole('button', { name: '放弃修改', exact: true }).click()
      await page.locator('[data-settings-page="providerCatalog"]').waitFor()
      await back(page)
      await page.locator('[data-settings-page="providers"]').waitFor()
      await back(page)
      await page.locator('[data-settings-page="account"]').waitFor()
      const restored = await scroll.evaluate((el, previous) => ({
        top: el.scrollTop,
        expected: Math.min(previous, el.scrollHeight - el.clientHeight),
      }), from)
      assert.ok(Math.abs(restored.top - restored.expected) <= 2, JSON.stringify({ from, ...restored }))
      await page.keyboard.press('Escape')
      await page.getByTestId('settings-directory').waitFor()
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => !window.__audit.settingsDialog.hasSettingsOpen())
    }
  )

  await run('keeping edits never redirects input from a newly focused field to the previous one', async page => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.evaluate(() => window.__audit.settingsDialog.openSettings('personas'))
    await page.getByRole('button', { name: /新建人设/ }).click()
    const name = page.locator('#persona-name')
    const prompt = page.locator('#persona-prompt')
    await name.fill('写作伙伴')
    await page.keyboard.press('Escape')
    const keep = page.getByRole('button', { name: '继续编辑', exact: true })
    // Select the next input after unmount but before the browser's next paint.
    await keep.evaluate(button => new Promise(resolve => {
      const observer = new MutationObserver(() => {
        if (button.isConnected) return
        observer.disconnect()
        document.querySelector('#persona-prompt').focus()
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      })
      observer.observe(document.body, { childList: true, subtree: true })
      button.click()
    }))
    await page.keyboard.insertText('分成两段。')
    assert.equal(await name.inputValue(), '写作伙伴')
    assert.equal(await prompt.inputValue(), '分成两段。')
    assert.equal(await page.getByRole('button', { name: '保存', exact: true }).isEnabled(), true)
    await page.keyboard.press('Escape')
    await keep.click()
    await page.waitForFunction(() => document.activeElement?.id === 'persona-prompt')
  })

  await run(
    'wide settings retains the same editor on resize and appearance controls, empty pricing and persona navigation are reachable',
    async (page) => {
      await page.setViewportSize({ width: 1080, height: 780 })
      await page.evaluate(() => window.__audit.settingsDialog.openSettings())
      await page.getByTestId('settings-rail').waitFor()
      await dialog(page).getByRole('button', { name: '返回对话', exact: true }).click()
      await dialog(page).waitFor({ state: 'detached' })
      await page.evaluate(() => window.__audit.settingsDialog.openSettings())
      await page.getByLabel('API Key', { exact: true }).fill('not-yet-saved')
      await page.setViewportSize({ width: 390, height: 844 })
      await page.getByTestId('settings-rail').waitFor({ state: 'detached' })
      assert.equal(await page.getByLabel('API Key', { exact: true }).inputValue(), 'not-yet-saved')
      await page.getByLabel('API Key', { exact: true }).fill('')
      await back(page)
      await page.getByRole('button', { name: /外观与语言/ }).click()
      await page.getByRole('radio', { name: '深色', exact: true }).check()
      assert.ok(await page.locator('body').evaluate((el) => el.classList.contains('dark')))
      await back(page)
      await page.getByRole('button', { name: '用量与费用', exact: true }).click()
      const pricing = page.locator('[data-settings-target="usagePricing"]')
      await pricing.click()
      await back(page)
      await back(page)
      await page.getByRole('button', { name: /人设与提示词/ }).click()
      await page.getByRole('button', { name: /新建人设/ }).click()
      const field = page.locator('#persona-name')
      await field.fill('写作伙伴')
      await page.keyboard.press('Escape')
      const keepEditing = page.getByRole('button', { name: '继续编辑', exact: true })
      await keepEditing.click()
      await keepEditing.waitFor({ state: 'detached' })
      assert.equal(await field.inputValue(), '写作伙伴')
      await page.locator('#persona-prompt').fill('将说明改成两段短文。')
      await page.getByRole('button', { name: '保存', exact: true }).click()
      await page.locator('[data-settings-page="personas"]').waitFor()
      const custom = await page.evaluate(() =>
        window.__audit.personas.usePersonas
          .getState()
          .personas.filter(({ id }) => !id.startsWith('builtin-'))
          .map(({ name, prompt }) => ({ name, prompt }))
      )
      assert.deepEqual(custom, [{ name: '写作伙伴', prompt: '将说明改成两段短文。' }])
      const search = page.locator('[data-settings-page="personas"] input[type="search"]')
      await search.fill('写作伙伴')
      await page.getByText('写作伙伴', { exact: true }).waitFor()
    }
  )

  await run(
    'safe-area drawer and dock extend to both screen edges while controls respect cutouts and system navigation',
    async (page) => {
      await page.evaluate(async () => {
        Object.entries({ top: '41px', bottom: '33px', left: '9px', right: '13px' }).forEach(
          ([side, value]) =>
            document.documentElement.style.setProperty('--fs-native-' + side, value)
        )
        document.documentElement.setAttribute('data-android-window', '')
        const a = window.__audit,
          f = a.fixtures
        await a.seed([
          f.session({
            messages: [f.user('u', '保留全文'), f.assistant('a', '可滚动的内容。'.repeat(512))],
          }),
        ])
      })
      const menu = page.getByRole('button', { name: '打开边栏', exact: true })
      await page.waitForTimeout(240)
      const top = await menu.boundingBox(),
        composer = await page.getByTestId('chat-composer').boundingBox(),
        view = await page.getByTestId('message-scroll').boundingBox()
      assert.ok(top.y >= 41 && top.x >= 9)
      assert.ok(composer.y + composer.height <= 844 - 33)
      assert.equal(view.y, 0)
      assert.equal(Math.round(view.height), 844)
      await menu.click()
      const drawer = page.getByTestId('mobile-sider')
      await page.waitForTimeout(310)
      const rect = await drawer.boundingBox()
      assert.equal(rect.y, 0)
      assert.equal(rect.height, 844)
      const first = await drawer.getByRole('searchbox').boundingBox(),
        last = await drawer.getByRole('button', { name: '感谢开发者' }).boundingBox()
      assert.ok(first.y >= 41 && last.y + last.height <= 811)
      await drawer.getByRole('button', { name: '更多', exact: true }).first().click()
      const options = page.getByRole('menuitem')
      await page.keyboard.press('End')
      assert.equal(await options.last().evaluate((el) => el === document.activeElement), true)
      await page.keyboard.press('Escape')
      await drawer.getByRole('button', { name: '设置', exact: true }).click()
      const heading = await dialog(page)
        .getByRole('heading', { name: '设置', exact: true })
        .boundingBox()
      assert.ok(heading.y >= 41)
    }
  )

  await run(
    'settings stays opaque throughout mobile enter and exit, including a quick reversal and reduced motion',
    async (page) => {
      const frames = await page.evaluate(async () => {
        const state = window.__audit.settingsDialog
        const capture = async (n) => {
          const result = []
          for (let i = 0; i < n; i++) {
            await new Promise(requestAnimationFrame)
            const body = document.querySelector('[data-settings-page]')
            if (body) {
              const shell = body.closest('[role=dialog]')
              result.push({
                x: shell.getBoundingClientRect().x,
                alpha: [shell, body, shell.parentElement].map((el) => getComputedStyle(el).opacity),
                scrim: getComputedStyle(shell.previousElementSibling).display,
              })
            }
          }
          return result
        }
        state.openSettings('home')
        const enter = await capture(18)
        state.closeSettings()
        const exit = await capture(3)
        state.openSettings('home')
        const reverse = await capture(20)
        return { enter, exit, reverse, open: state.hasSettingsOpen() }
      })
      for (const samples of [frames.enter, frames.exit, frames.reverse]) {
        assert.ok(samples.length > 0)
        for (const f of samples) {
          assert.deepEqual(f.alpha, ['1', '1', '1'])
          assert.equal(f.scrim, 'none')
        }
      }
      assert.ok(frames.open)
      assert.ok(Math.abs(frames.reverse.at(-1).x) < 1)
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.keyboard.press('Escape')
      await page.locator('[data-settings-page]').waitFor({ state: 'detached' })
    }
  )

  await run(
    'settings options fit their field, support keyboard selection and close one layer at a time',
    async (page) => {
      await page.evaluate(() => window.__audit.settingsDialog.openSettings('providers'))
      await page.getByRole('button', { name: '添加连接', exact: true }).click()
      await page.getByRole('button', { name: '手动配置', exact: true }).click()
      const field = page
        .locator('[data-settings-page=providerConnection]')
        .getByRole('button', { name: '接口协议', exact: true })
      // Open during the settings slide, then finish it without scrolling or resizing.
      await field.evaluate((el) => {
        const layer = el.closest('[data-settings-page]')
        const slide = layer.getAnimations()[0] ?? layer.animate(
          [{ transform: 'translateX(12px)' }, { transform: 'none' }], { duration: 180 }
        )
        slide.pause()
        slide.currentTime = 0
        window.__settingsSlide = slide
      })
      await field.click()
      const panel = page.getByTestId('option-panel')
      assert.equal(await panel.getByRole('option').count(), 4)
      const verifyBounds = async () => {
        const rects = await field.evaluate((el) => {
          const menu = document.querySelector('[data-testid="option-panel"]')
          const a = el.getBoundingClientRect(), b = menu.getBoundingClientRect()
          return {
            x: a.x, menuX: b.x, width: a.width, menuWidth: b.width, height: b.height,
            shadow: getComputedStyle(menu).boxShadow,
          }
        })
        assert.ok(rects.height < 265)
        assert.notEqual(rects.shadow, 'none')
        assert.ok(Math.abs(rects.menuWidth - rects.width) < 2 && Math.abs(rects.menuX - rects.x) < 2,
          'field and popup should align: ' + JSON.stringify(rects))
      }
      await verifyBounds()
      await page.evaluate(async () => {
        window.__settingsSlide.play()
        await window.__settingsSlide.finished
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      })
      await verifyBounds()
      assert.ok(await panel.getByText('/chat/completions', { exact: true }).isVisible())
      await page.keyboard.press('End')
      await page.keyboard.press('Enter')
      assert.match(await field.textContent(), /Gemini/)
      await field.click()
      await page.keyboard.press('Escape')
      await panel.waitFor({ state: 'detached' })
      assert.equal(await field.evaluate((el) => document.activeElement === el), true)
      assert.equal(await page.locator('[data-settings-page=providerConnection]').isVisible(), true)
    }
  )

  await run(
    'donation switches QR in place, waits for explicit action and reports only system handoff',
    async (page) => {
      await page.evaluate(() => {
        window.__payLaunches = []
        let visible = true
        Object.defineProperty(document, 'visibilityState', {
          configurable: true,
          get: () => (visible ? 'visible' : 'hidden'),
        })
        window.__setDonationVisible = (state) => {
          visible = state
          document.dispatchEvent(new Event('visibilitychange'))
        }
        window.open = (url) => {
          window.__payLaunches.push(String(url))
          return null
        }
      })
      await page.getByRole('button', { name: '打开边栏', exact: true }).click()
      const trigger = page.getByRole('button', { name: '感谢开发者', exact: true })
      assert.match(await trigger.textContent(), /一块也是爱/)
      assert.equal(
        await trigger.evaluate(
          (el) =>
            el
              .getAnimations({ subtree: true })
              .filter((animation) => animation.effect.getTiming().iterations === Infinity).length
        ),
        2
      )
      await trigger.click()
      const donate = page.getByRole('dialog', { name: '感谢开发者', exact: true })
      const qr = donate.getByRole('img', { name: /收款码$/ })
      const settle = () =>
        donate.evaluate((el) =>
          Promise.all(
            el
              .getAnimations({ subtree: true })
              .filter((animation) => Number.isFinite(animation.effect.getTiming().iterations))
              .map((animation) => animation.finished)
          )
        )
      await settle()
      assert.ok(
        await donate
          .getByText('如果 FreeSeek 帮到了你，可以请我喝杯咖啡。', { exact: true })
          .isVisible()
      )
      assert.ok(
        await donate.getByText('扫码后金额由你填，一块也是爱。', { exact: true }).isVisible()
      )
      assert.ok(
        await donate.getByText('有建议的话，也欢迎写在付款备注里。', { exact: true }).isVisible()
      )
      const scanInstructions = (app) =>
        donate.getByText(`打开${app}，点「扫一扫」，再从相册选择收款码。`, { exact: true })
      assert.ok(await scanInstructions('微信').isVisible())
      assert.equal(
        await donate.getByRole('button', { name: '保存收款码并打开微信' }).locator('svg').count(),
        0
      )
      const wechat = await qr.getAttribute('src'),
        box = await qr.boundingBox()
      const channelColors = () =>
        donate
          .getByRole('radio')
          .evaluateAll((radios) =>
            radios.map((r) =>
              getComputedStyle(r.nextElementSibling)
                .backgroundColor.match(/\d+/g)
                .slice(0, 3)
                .map(Number)
            )
          )
      const [green, paleBlue] = await channelColors()
      assert.ok(green[1] > green[0] && green[1] > green[2] && paleBlue[2] > paleBlue[1])
      await donate.getByRole('radio', { name: '支付宝', exact: true }).check()
      await settle()
      assert.ok(await scanInstructions('支付宝').isVisible())
      assert.equal(await scanInstructions('微信').count(), 0)
      const [paleGreen, blue] = await channelColors()
      assert.ok(paleGreen[1] > paleGreen[0] && blue[2] > blue[1] && blue[2] > blue[0])
      assert.notEqual(await qr.getAttribute('src'), wechat)
      const next = await qr.boundingBox()
      for (const k of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(box[k] - next[k]) < 1)
      assert.deepEqual(await page.evaluate(() => window.__payLaunches), [])
      await donate.getByRole('button', { name: '保存收款码并打开支付宝', exact: true }).click()
      await donate.getByRole('status').getByText('已请求打开支付应用').waitFor()
      assert.equal(await page.evaluate(() => window.__payLaunches.length), 1)
      const thanks = page.getByRole('dialog', { name: '谢谢你的心意', exact: true })
      const foreground = (visible) =>
        page.evaluate((value) => window.__setDonationVisible(value), visible)
      await foreground(true)
      assert.equal(await thanks.count(), 0, 'an active event alone cannot trigger thanks')
      await foreground(false)
      assert.equal(await thanks.count(), 0, 'thanks waits for return')
      await page.setViewportSize({ width: 960, height: 640 })
      assert.ok(await donate.isVisible(), 'the handoff survives the change from drawer to sidebar')
      await foreground(true)
      await thanks.waitFor()
      const area = await thanks.boundingBox()
      assert.ok(area.x <= 1 && area.y <= 1 && area.width >= 959 && area.height >= 639)
      assert.equal(await page.evaluate(() => document.activeElement.textContent), '谢谢你的心意')
      await donate.waitFor({ state: 'detached' })
      await thanks.getByRole('button', { name: '返回 FreeSeek', exact: true }).click()
      await thanks.waitFor({ state: 'detached' })
      await foreground(false)
      await foreground(true)
      assert.equal(await thanks.count(), 0)
      assert.ok(await trigger.isVisible())
    }
  )

  await run(
    'donation failures keep recovery controls and reduced motion remains still',
    async (page) => {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.evaluate(() => {
        window.open = () => {
          Object.defineProperty(document, 'visibilityState', {
            configurable: true,
            value: 'hidden',
          })
          document.dispatchEvent(new Event('visibilitychange'))
          Object.defineProperty(document, 'visibilityState', {
            configurable: true,
            value: 'visible',
          })
          document.dispatchEvent(new Event('visibilitychange'))
          throw new Error('external launch unavailable')
        }
      })
      await page.getByRole('button', { name: '打开边栏', exact: true }).click()
      const trigger = page.getByRole('button', { name: '感谢开发者', exact: true })
      const looping = (el) =>
        el
          .getAnimations({ subtree: true })
          .some((animation) => animation.effect.getTiming().iterations === Infinity)
      assert.equal(await trigger.evaluate(looping), false)
      await trigger.click()
      const sheet = page.getByRole('dialog', { name: '感谢开发者', exact: true })
      assert.equal(await sheet.evaluate(looping), false)
      await sheet.getByRole('button', { name: '保存收款码并打开微信', exact: true }).click()
      await sheet.getByRole('status').getByText('未能自动打开微信').waitFor()
      assert.ok(await sheet.getByText('打开微信，点「扫一扫」，再从相册选择收款码。').isVisible())
      assert.equal(await page.getByRole('dialog', { name: '谢谢你的心意', exact: true }).count(), 0)
      await page.keyboard.press('Escape')
      await sheet.waitFor({ state: 'detached' })
    }
  )

  await run(
    'screen time splits at midnight, pauses in background and ranks chats after reopening',
    async (page) => {
      const advance = (ms) => page.evaluate((value) => window.__advanceScreenTime(value), ms)
      const foreground = (visible) =>
        page.evaluate((value) => window.__screenTimeVisible(value), visible)
      const current = () =>
        page.evaluate(async () => {
          const time = await window.__audit.screenTime.readScreenTime(true)
          return { ...time, chats: Object.fromEntries(time.chats) }
        })
      await page.evaluate(async () => {
        const { fixtures, seed } = window.__audit
        await seed([
          fixtures.session({ id: 'time-a', title: '写作笔记' }),
          fixtures.session({ id: 'time-b', title: '旅行清单' }),
        ])
      })
      await page.getByTestId('chat-header').getByText('写作笔记', { exact: true }).waitFor()
      await advance(18_000)
      await page.evaluate(() => window.__audit.store.selectSession('time-b'))
      await page.getByTestId('chat-header').getByText('旅行清单', { exact: true }).waitFor()
      await advance(5_000)
      await page.evaluate(() => window.__audit.settingsDialog.openSettings('home'))
      await page
        .locator('[data-testid="settings-directory"], [data-testid="settings-rail"]')
        .waitFor()
      await advance(3_000)
      await page.getByRole('button', { name: '使用时长', exact: true }).click()
      await page.getByTestId('screen-time-today').waitFor()
      assert.equal(await page.getByTestId('screen-time-today').textContent(), '21 秒')
      assert.equal(await page.getByTestId('screen-time-total').textContent(), '26 秒')
      const ranking = page.getByTestId('screen-time-ranking')
      assert.match(await ranking.getByRole('button').nth(0).textContent(), /写作笔记.*18 秒/)
      assert.match(await ranking.getByRole('button').nth(1).textContent(), /旅行清单.*5 秒/)
      const first = await current()
      assert.equal(first.durable, true)
      assert.deepEqual(first.overall.days, { '2026-11-19': 5000, '2026-11-20': 21000 })
      assert.deepEqual(first.chats['time-a'].days, { '2026-11-19': 5000, '2026-11-20': 13000 })

      await foreground(false)
      await advance(120_000)
      assert.deepEqual(await current(), first)
      await foreground(true)
      await advance(2_000)
      const resumed = await current()
      assert.equal(resumed.overall.totalMs, 28000)
      assert.deepEqual(resumed.chats, first.chats, 'settings time belongs only to overall time')
      await page.reload()
      await page.waitForFunction(() => window.__audit?.store.useChatStore.getState().ready)
      assert.deepEqual(await current(), resumed)

      await foreground(false)
      await advance(8 * 86400 * 1000)
      await foreground(true)
      await page.evaluate(() => window.__audit.settingsDialog.openSettings('screenTime'))
      await page
        .getByText('打开对话后，停留在对话页的时长会出现在这里。', { exact: true })
        .waitFor()
      await page.getByRole('button', { name: '累计', exact: true }).click()
      await ranking.getByRole('button', { name: /写作笔记/ }).click()
      await page
        .getByRole('dialog', { name: '使用时长', exact: true })
        .waitFor({ state: 'detached' })
      assert.equal(
        await page.evaluate(() => window.__audit.store.useChatStore.getState().activeId),
        'time-a'
      )
    },
    async (context) => {
      await context.addInitScript(() => {
        const RealDate = Date
        let wall =
          Number(sessionStorage.getItem('screen-time-clock')) ||
          new RealDate(2026, 10, 19, 23, 59, 55).getTime()
        let tick = 0,
          visible = true
        window.Date = new Proxy(RealDate, {
          construct: (target, args) => new target(...(args.length ? args : [wall])),
          apply: () => new RealDate(wall).toString(),
          get: (target, key) => (key === 'now' ? () => wall : Reflect.get(target, key)),
        })
        Object.defineProperty(performance, 'now', { configurable: true, value: () => tick })
        Object.defineProperty(document, 'visibilityState', {
          configurable: true,
          get: () => (visible ? 'visible' : 'hidden'),
        })
        document.hasFocus = () => visible
        window.__screenTimeVisible = (value) => {
          visible = value
          document.dispatchEvent(new Event('visibilitychange'))
        }
        window.__advanceScreenTime = (ms) => {
          wall += ms
          tick += ms
          sessionStorage.setItem('screen-time-clock', String(wall))
        }
      })
    }
  )

  await run(
    'screen time milestones wait for idle home, loop, and replay only shown levels after restart',
    async (page) => {
      const about = page.getByRole('dialog', { name: '关于 FreeSeek', exact: true })
      const eggs = page.getByRole('dialog', { name: '彩蛋', exact: true })
      const entry = about.getByRole('button', { name: '彩蛋', exact: true })
      const reached = (hours) =>
        page.getByRole('dialog', { name: '你已使用 ' + hours + ' 小时', exact: true })
      const openAbout = async () => {
        await page.evaluate(() => window.__audit.settingsDialog.openSettings('about'))
        await about.waitFor()
      }
      const closeSettings = async () => {
        await page.evaluate(() => window.__audit.settingsDialog.closeSettings())
        await about.waitFor({ state: 'detached' })
      }

      await openAbout()
      assert.equal(await entry.count(), 0)
      await setScreenTimeHours(page, 100)
      assert.equal(await reached(100).count(), 0)
      assert.equal(await entry.count(), 0)
      await page.evaluate(() => window.__audit.drafts.setDraftText(null, '保留未发送草稿'))
      await closeSettings()
      assert.equal(await reached(100).count(), 0)
      assert.equal(await page.locator('textarea').inputValue(), '保留未发送草稿')

      await page.evaluate(() => {
        window.__audit.drafts.setDraftText(null, '')
        window.__milestoneForeground(false)
        window.__milestoneForeground(true)
      })
      const celebration = reached(100)
      await celebration.waitFor()
      assert.match(await celebration.getByRole('heading').textContent(), /^你已使用\s*100\s+小时/)
      const art = celebration.locator('[data-milestone-art]')
      const whales = art.locator('[data-milestone-swim]')
      const motion = await whales.evaluateAll((elements) =>
        elements.map((element) => {
          const [animation] = element.getAnimations()
          const frames = animation.effect.getKeyframes()
          return {
            iterations: String(animation.effect.getTiming().iterations),
            joins: frames[0].transform === frames.at(-1).transform,
          }
        })
      )
      assert.deepEqual(motion, [
        { iterations: 'Infinity', joins: true },
        { iterations: 'Infinity', joins: true },
      ])
      await celebration.getByRole('button', { name: '感谢开发者', exact: true }).click()
      const donation = page.getByRole('dialog', { name: '感谢开发者', exact: true })
      await donation.waitFor()
      const playback = () =>
        whales.first().evaluate((node) => getComputedStyle(node).animationPlayState)
      assert.equal(await playback(), 'paused')
      await page.keyboard.press('Escape')
      await donation.waitFor({ state: 'detached' })
      assert.equal(await playback(), 'running')
      await page.evaluate(() => window.__milestoneForeground(false))
      assert.equal(await playback(), 'paused')
      await page.evaluate(() => window.__milestoneForeground(true))
      assert.equal(await playback(), 'running')
      await celebration.getByRole('button', { name: '继续使用', exact: true }).click()
      await celebration.waitFor({ state: 'detached' })

      await page.reload()
      await page.waitForFunction(() => window.__audit?.store.useChatStore.getState().ready)
      await openAbout()
      assert.equal(await celebration.count(), 0)
      await entry.click()
      await eggs.waitFor()
      const replay = eggs.getByRole('button', { name: '100 小时', exact: true })
      assert.equal(await replay.count(), 1)
      assert.equal(await eggs.getByRole('button', { name: /^(500|1,000) 小时$/ }).count(), 0)
      await replay.click()
      await celebration.waitFor()
      await page.keyboard.press('Escape')
      await celebration.waitFor({ state: 'detached' })
      assert.equal(await eggs.isVisible(), true)
      await back(page)
      await about.waitFor()
      await setScreenTimeHours(page, 500)
      await closeSettings()
      await reached(500).waitFor()
      await page.keyboard.press('Escape')
      await reached(500).waitFor({ state: 'detached' })
      await openAbout()
      await entry.click()
      assert.equal(await eggs.getByRole('button', { name: '500 小时', exact: true }).count(), 1)
      assert.equal(await replay.count(), 1)
    },
    mockMilestoneForeground
  )

  await run(
    'upgrading with 1000 hours only triggers the highest milestone and supports reduced motion',
    async (page) => {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.evaluate(() => {
        window.__audit.settingsDialog.openSettings('about')
        window.__milestoneForeground(false)
      })
      await setScreenTimeHours(page, 1000)
      await page.evaluate(() => window.__audit.settingsDialog.closeSettings())
      const reached = page.getByRole('dialog', { name: '你已使用 1,000 小时', exact: true })
      assert.equal(await reached.count(), 0)
      await page.evaluate(() => window.__milestoneForeground(true))
      await reached.waitFor()
      assert.equal(
        await reached
          .locator('[data-milestone-art]')
          .evaluate((el) => el.getAnimations({ subtree: true }).length),
        0
      )
      await reached.getByRole('button', { name: '继续使用', exact: true }).click()
      await reached.waitFor({ state: 'detached' })
      await page.evaluate(() => window.__audit.settingsDialog.openSettings('about'))
      await page.getByRole('button', { name: '彩蛋', exact: true }).click()
      const eggs = page.getByRole('dialog', { name: '彩蛋', exact: true })
      assert.equal(await eggs.getByRole('button', { name: '1,000 小时', exact: true }).count(), 1)
      assert.equal(await eggs.getByRole('button', { name: /^(100|500) 小时$/ }).count(), 0)
    },
    mockMilestoneForeground
  )

  await run(
    'model usage groups recorded models and connections and keeps filters when returning from details',
    async (page) => {
      const totals = await page.evaluate(async () => {
        const a = window.__audit
        const usage = (input, output, cache = 0) => ({
          input_tokens: input,
          output_tokens: output,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: cache,
        })
        const connection = (name, host) =>
          a.providers.saveProvider({
            ...a.providers.emptyProfile(),
            name,
            url: `https://${host}.example.test/v1`,
            model: 'shared-model',
          })
        const left = connection('历史连接一', 'usage-one')
        const right = connection('历史连接二', 'usage-two')
        const today = Date.now()
        const day = new Date(today)
        day.setDate(day.getDate() - 1)
        const yesterday = day.getTime()
        day.setDate(day.getDate() - 39)
        const old = day.getTime()
        const continued = a.fixtures.assistant('continued', 'Complete', {
          responseModel: 'deepseek-v4-flash',
          usage: usage(13000, 1800, 2000),
          usageHistory: [
            { model: 'deepseek-v4-flash', createdAt: today, usage: usage(4000, 800, 2000) },
            { model: 'deepseek-v4-pro', createdAt: yesterday, usage: usage(9000, 1000) },
          ],
        })
        const session = a.fixtures.session({
          title: '用量记录',
          messages: [
            continued,
            a.fixtures.assistant('left', 'First vendor', {
              model: 'shared-model',
              connection: { providerId: left.id },
              usage: usage(3000, 500),
            }),
            a.fixtures.assistant('right', 'Second vendor', {
              model: 'shared-model',
              connection: { providerId: right.id },
              createdAt: old,
              usage: usage(1700, 300),
            }),
            a.fixtures.assistant('legacy', 'Older usage', {
              model: null,
              createdAt: old,
              usage: usage(1000, 100),
            }),
          ],
          compressionUsage: [
            {
              model: 'deepseek-v4-pro',
              connection: { providerId: 'deepseek' },
              createdAt: yesterday,
              usage: usage(2000, 500),
            },
          ],
        })
        await a.seed([
          session,
          a.fixtures.session({
            title: '继承用量记录',
            inherited: {
              fromId: session.id,
              fromTitle: session.title,
              messages: [continued],
            },
          }),
        ])
        const rows = await a.usage.collectModelUsage()
        return rows.map((row) => ({
          model: row.model,
          provider: row.providerId,
          tokens: row.days.reduce((sum, item) => sum + a.usage.usageTokenCount(item), 0),
          requests: row.days.reduce((sum, item) => sum + item.requests, 0),
          unpriced: row.days.reduce((sum, item) => sum + item.unpricedRequests, 0),
        }))
      })
      assert.equal(totals.length, 5)
      assert.deepEqual(
        totals.find((row) => row.model === 'deepseek-flash'),
        {
          model: 'deepseek-flash',
          provider: 'deepseek',
          tokens: 6800,
          requests: 1,
          unpriced: 0,
        }
      )
      assert.deepEqual(
        totals.find((row) => row.model === 'deepseek-v4-pro'),
        {
          model: 'deepseek-v4-pro',
          provider: 'deepseek',
          tokens: 12500,
          requests: 2,
          unpriced: 0,
        }
      )
      const custom = totals.filter((row) => row.model === 'shared-model')
      assert.deepEqual(
        custom.map((row) => row.tokens).sort((a, b) => a - b),
        [2000, 3500]
      )
      assert.notEqual(custom[0].provider, custom[1].provider)
      assert.equal(totals.find((row) => row.model === null).unpriced, 1)

      await page.evaluate(() => window.__audit.settingsDialog.openSettings('usage'))
      await page.getByRole('button', { name: '按模型统计', exact: true }).click()
      const ranking = page.getByTestId('model-usage-ranking')
      await ranking.waitFor()
      assert.equal(await ranking.getByRole('button').count(), 3)
      await page.getByRole('button', { name: '今天', exact: true }).click()
      assert.equal(await ranking.getByRole('button').count(), 2)
      await page.getByRole('button', { name: '服务商', exact: true }).click()
      await page.getByRole('option', { name: '历史连接一', exact: true }).click()
      await ranking.getByRole('button', { name: /shared-model.*历史连接一/ }).click()
      await page.getByRole('heading', { name: '模型用量', exact: true }).waitFor()
      assert.match(
        await page.getByTestId('model-usage-overview').textContent(),
        /3\.5k.*1.*暂无单价/
      )
      assert.match(await page.getByTestId('model-usage-trend-value').textContent(), /3,500 Token ·/)
      await page.getByRole('button', { name: '返回', exact: true }).click()
      assert.equal(
        await page.getByRole('button', { name: '今天', exact: true }).getAttribute('aria-pressed'),
        'true'
      )
      assert.match(
        await page.getByRole('button', { name: '服务商', exact: true }).textContent(),
        /历史连接一/
      )
      await page.getByRole('button', { name: '服务商', exact: true }).click()
      await page.getByRole('option', { name: '全部服务商', exact: true }).click()
      await page.getByRole('button', { name: '全部', exact: true }).click()
      assert.equal(await ranking.getByRole('button').count(), 5)
      assert.ok(await ranking.getByRole('button', { name: /未标注模型/ }).isVisible())
    }
  )

  await run(
    'usage estimates agree across replies, sessions and models with partial pricing and old branches',
    async (page) => {
      const evidence = process.env.FREESEEK_UX_EVIDENCE
      const capture = async (name) => {
        if (evidence) {
          await page.screenshot({
            path: resolve(evidence, `${page.viewportSize().width}-usage-${name}.png`),
          })
        }
      }
      const reconciliation = await page.evaluate(async () => {
        const a = window.__audit
        const f = a.fixtures
        const makeUsage = (miss, hit, written, output) => ({
          input_tokens: miss,
          cache_read_input_tokens: hit,
          cache_creation_input_tokens: written,
          output_tokens: output,
        })
        const custom = a.providers.saveProvider({
          ...a.providers.emptyProfile(),
          name: '用量测试连接',
          url: 'https://usage.example.test/v1',
          model: 'test-search-model',
        })
        const date = Date.UTC(2026, 10, 26, 2) // Thursday at 10:00 Beijing time
        const official = { providerId: 'deepseek' }
        const pro = f.assistant('previous-pro', '重试前的回复', {
          parentId: 'question',
          model: 'deepseek-v4-pro',
          connection: official,
          createdAt: Date.UTC(2026, 10, 22, 1), // Sunday at 09:00 Beijing time
          usage: makeUsage(400_000, 100_000, 0, 210_000),
        })
        const current = f.assistant('mixed-search', '已完成两次独立搜索。', {
          parentId: 'question',
          model: 'test-search-model',
          connection: { providerId: custom.id },
          createdAt: date,
          usage: { ...makeUsage(100_000, 0, 0, 20_000), standalone_search_requests: 2 },
        })
        const flash = f.assistant('flash-priced', '已完成服务端搜索。', {
          model: 'deepseek-flash',
          connection: official,
          createdAt: date,
          usage: {
            ...makeUsage(300_000, 600_000, 100_000, 200_000),
            server_tool_use: { tool_search: 2, tool_fetch: 1 },
          },
        })
        const older = f.assistant('unknown-model', '旧档案没有记录模型。', {
          model: null,
          createdAt: date,
          usage: makeUsage(100_000, 0, 0, 0),
        })
        await a.seed([
          f.session({
            id: 'search-usage',
            title: '独立搜索费用',
            rootMessageId: 'question',
            messages: [
              f.user('question', '核对用量', { selectedChildId: current.id }),
              pro,
              current,
            ],
          }),
          f.session({ title: '官方服务端搜索', messages: [flash] }),
          f.session({ title: '旧会话费用', messages: [older] }),
        ])
        const ledger = await a.usage.collectUsage()
        const models = a.usage.sumUsage(
          (await a.usage.collectModelUsage()).flatMap((row) => row.days)
        )
        const metrics = ({
          costCny,
          requests,
          unpricedRequests,
          measuredCacheHits,
          measuredCacheInput,
        }) => ({
          cost: Number(costCny.toFixed(4)),
          requests,
          unpricedRequests,
          measuredCacheHits,
          measuredCacheInput,
        })
        const holidayPrices = [
          Date.UTC(2026, 9, 1, 1), // National Day, Thursday
          Date.UTC(2026, 9, 8, 1), // First Thursday back
          Date.UTC(2026, 9, 10, 1), // Saturday makeup workday
          Date.UTC(2027, 0, 1, 1), // New Year's Day, Friday
        ].map(
          (createdAt) =>
            a.usage.computeMessageUsage(makeUsage(1_000_000, 0, 0, 0), createdAt).costCny
        )
        return { totals: [metrics(ledger.total), metrics(models)], holidayPrices }
      })
      const expected = {
        cost: 7.084,
        requests: 4,
        unpricedRequests: 2,
        measuredCacheHits: 700_000,
        measuredCacheInput: 1_500_000,
      }
      assert.deepEqual(reconciliation, {
        totals: [expected, expected],
        holidayPrices: [1, 2, 1, 1],
      })
      const replyUsage = page.getByRole('button', { name: '本轮回复详情 · 120.0k tok · ¥0.01000', exact: true })
      await replyUsage.click()
      await page.getByText(/另有 1 次请求的模型费用待计/).waitFor()
      if (page.viewportSize().width > 900) {
        await page
          .getByTestId('chat-header')
          .getByText('830.0k tok · ¥4.66', { exact: true })
          .waitFor()
      }
      await capture('reply-zh-light')
      const mobileOpener = page.getByRole('button', { name: '打开边栏', exact: true })
      if (await mobileOpener.isVisible()) {
        await mobileOpener.click()
      }
      await page
        .getByTestId('sider-footer')
        .getByRole('button', { name: '设置', exact: true })
        .click()
      await page.getByRole('button', { name: '用量与费用', exact: true }).click()
      const ledger = page.locator('[data-settings-page="usage"]')
      await ledger.getByText('¥7.08', { exact: true }).first().waitFor()
      await ledger.getByText(/另有 2 次请求的模型费用待计/).waitFor()
      await ledger.getByText('46.7%', { exact: true }).waitFor()
      await capture('total-zh-light')
      await page.evaluate(() => {
        window.__audit.settings.setThemePreference('dark')
        window.__audit.settings.setFontScale(1.25)
      })
      await capture('total-zh-dark-large')
      await page.evaluate(() => window.__audit.settings.setLocale('en-US'))
      await ledger.getByText('Cache hit rate').waitFor()
      await ledger.getByText(/Model costs for 2 requests are still unknown/).waitFor()
      assert.equal(
        await ledger.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
        true
      )
      await capture('total-en-dark-large')
      await page.evaluate(() => window.__audit.settings.setLocale('zh-CN'))
      await ledger.getByRole('button', { name: '按模型统计', exact: true }).click()
      await page.getByRole('button', { name: '全部', exact: true }).click()
      const ranking = page.getByTestId('model-usage-ranking')
      const custom = ranking.getByRole('button', { name: /test-search-model.*用量测试连接/ })
      await custom.click()
      await page.getByTestId('model-usage-overview').getByText('¥0.0100', { exact: true }).waitFor()
      await page.getByText(/另有 1 次请求的模型单价待补充/).waitFor()
      await capture('model-zh-dark-large')
    }
  )

  await run(
    'pricing separates official and custom models and recalculates usage by connection',
    async (page) => {
      await page.evaluate(async () => {
        const a = window.__audit
        const sample = a.providers.saveProvider({
          ...a.providers.emptyProfile(),
          name: '报价测试服务',
          url: 'https://sample.example.test/v1',
          model: 'example-model',
        })
        const date = Date.UTC(2026, 10, 22, 1)
        const make = (id, model, providerId) =>
          a.fixtures.assistant(id, 'sample', {
            model,
            connection: { providerId },
            createdAt: date,
            usage: {
              input_tokens: 1_000_000,
              output_tokens: 0,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 0,
            },
          })
        await a.seed([
          a.fixtures.session({
            id: 'price-demo',
            title: '模型费用示例',
            messages: [
              make('flash', 'deepseek-flash', 'deepseek'),
              make('pro', 'deepseek-v4-pro', 'deepseek'),
              make('other', 'example-model', sample.id),
            ].flatMap((reply, index, replies) => [
              a.fixtures.user('question-' + index, '成本示例', {
                parentId: index > 0 ? replies[index - 1].id : null,
                selectedChildId: reply.id,
              }),
              { ...reply, parentId: 'question-' + index },
            ]),
            rootMessageId: 'question-0',
          }),
        ])
        a.settingsDialog.openSettings('usage')
      })
      const pricing = page.getByRole('button', { name: '估算单价', exact: true })
      await pricing.waitFor()
      if (process.env.FREESEEK_TASK_PREVIEWS) {
        await page.screenshot({
          path: 'tmp/regression/task/usage-' + page.viewportSize().width + '.png',
        })
      }
      await pricing.click()
      const model = page.getByRole('button', { name: '计价模型', exact: true })
      assert.match(await model.textContent(), /DeepSeek Flash.*内置单价/)
      const estimate = page.getByText('这里设置的是估算单价', { exact: true })
      assert.equal(await estimate.evaluate((el) => getComputedStyle(el).color), 'rgb(224, 0, 0)')
      const rate = (name) => page.getByRole('spinbutton', { name, exact: true })
      assert.equal(await rate('缓存未命中 空闲时段').inputValue(), '1')
      await page.getByRole('button', { name: '高峰时段说明', exact: true }).click()
      assert.ok(await page.getByText(/北京时间周一至周五/).isVisible())
      const historyRate = page.getByRole('button', { name: '历史联网工具单价', exact: true })
      await historyRate.click()
      assert.equal(await rate('历史联网工具单价').inputValue(), '5')
      await historyRate.click()
      await model.click()
      await page.getByRole('option', { name: 'DeepSeek V4 Pro', exact: true }).click()
      const proMiss = rate('缓存未命中 空闲时段')
      assert.equal(await proMiss.inputValue(), '4.5')
      assert.equal(await rate('缓存未命中 高峰时段').inputValue(), '9')
      if (process.env.FREESEEK_TASK_PREVIEWS) {
        await page.screenshot({
          path: 'tmp/regression/task/pricing-' + page.viewportSize().width + '.png',
        })
      }
      const save = page.getByRole('button', { name: '保存估算单价', exact: true })
      const confirmation = page.getByRole('dialog', { name: '确认保存估算单价', exact: true })
      const confirmSave = confirmation.getByRole('button', { name: /^确认保存/ })
      const storedPrices = () => page.evaluate(() => localStorage.getItem('freeseek:model-prices'))
      const initialPrices = await storedPrices()
      await proMiss.fill('-1')
      assert.equal(await save.isDisabled(), true)
      await proMiss.fill('6')
      await page.clock.install()
      await save.click()
      assert.equal(await confirmSave.isDisabled(), true)
      assert.match(await confirmation.getByTestId('pricing-changes').innerText(), /DeepSeek V4 Pro[\s\S]*4\.5[\s\S]*6/)
      await confirmation.getByRole('button', { name: '返回修改', exact: true }).click()
      await confirmation.waitFor({ state: 'detached' })
      assert.equal(await proMiss.inputValue(), '6')
      assert.equal(await storedPrices(), initialPrices)
      await save.click()
      assert.equal(await confirmSave.isDisabled(), true)
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, value: true })
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await page.clock.fastForward(8000)
      assert.equal(await confirmSave.isDisabled(), true)
      await page.evaluate(() => {
        delete document.hidden
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await page.clock.fastForward(5000)
      await confirmation.getByRole('button', { name: '确认保存', exact: true }).waitFor()
      assert.equal(await storedPrices(), initialPrices)
      await confirmSave.click()
      await confirmation.waitFor({ state: 'detached' })
      await page.getByRole('status').filter({ hasText: '已保存' }).waitFor()
      await model.click()
      await page.getByRole('option', { name: /example-model.*报价测试服务/ }).click()
      assert.match(await model.textContent(), /报价测试服务.*待填写单价/)
      assert.equal(await page.getByRole('spinbutton').count(), 3)
      assert.equal(await rate('缓存未命中 单价').inputValue(), '')
      await rate('缓存命中 单价').fill('0')
      await rate('缓存未命中 单价').fill('2')
      await rate('输出 单价').fill('4')
      await save.click()
      assert.equal(await confirmSave.isDisabled(), true)
      await page.clock.fastForward(5000)
      await confirmSave.click()
      await confirmation.waitFor({ state: 'detached' })
      await page.getByRole('status').filter({ hasText: '已保存' }).waitFor()
      const values = await page.evaluate(async () => {
        const a = window.__audit
        const pack = await a.backup.exportHistory()
        localStorage.removeItem('freeseek:model-prices')
        await a.backup.clearHistory()
        await a.backup.importHistory(new File([pack.blob], 'model-price-check.zip'))
        return Object.fromEntries(
          (await a.usage.collectModelUsage()).map(({ model, days }) => [model, days[0].costCny])
        )
      })
      assert.deepEqual(values, { 'deepseek-flash': 1, 'deepseek-v4-pro': 6, 'example-model': 2 })
      await page.reload()
      await page.waitForFunction(() => window.__audit?.store.useChatStore.getState().ready)
      await page.evaluate(() => window.__audit.settingsDialog.openSettings('usagePricing'))
      await model.click()
      await page.getByRole('option', { name: 'DeepSeek V4 Pro', exact: true }).click()
      assert.equal(await proMiss.inputValue(), '6')
      await page.getByRole('button', { name: '恢复内置单价', exact: true }).click()
      assert.equal(await proMiss.inputValue(), '4.5')
      const beforeRestore = await storedPrices()
      assert.match(beforeRestore, /"offPeakMiss":6/)
      await save.click()
      assert.equal(await confirmSave.isDisabled(), true)
      await page.keyboard.press('Escape')
      await confirmation.waitFor({ state: 'detached' })
      assert.equal(await storedPrices(), beforeRestore)
      await save.click()
      await page.clock.fastForward(5000)
      await confirmSave.click()
      await confirmation.waitFor({ state: 'detached' })
      await page.getByText('已恢复内置单价。', { exact: true }).waitFor()
      assert.doesNotMatch(await storedPrices(), /deepseek-v4-pro/)
      await model.click()
      await page.getByRole('option', { name: /example-model.*报价测试服务/ }).click()
      const clear = page.getByRole('button', { name: '清除单价', exact: true })
      await clear.click()
      const clearing = page.getByRole('dialog', { name: '确认清除估算单价', exact: true })
      const confirmClear = clearing.getByRole('button', { name: /^确认清除/ })
      assert.equal(await confirmClear.isDisabled(), true)
      assert.equal(await rate('缓存未命中 单价').inputValue(), '2')
      await page.clock.fastForward(5000)
      await confirmClear.click()
      await clearing.waitFor({ state: 'detached' })
      assert.equal(await rate('缓存未命中 单价').inputValue(), '')
      assert.equal(await storedPrices(), '{}')
    }
  )

  await run(
    'welcome whales swim while responding and keep reduced-motion feedback',
    async (page) => {
      const whale = page.getByTestId('welcome-whale')
      await whale.waitFor()
      const greeting = page.locator('h1[data-startup-greeting]')
      await greeting.waitFor()
      assert.ok((await greeting.textContent())?.trim().length > 0)
      assert.equal(await page.getByTestId('welcome-mood').count(), 0)
      const trigger = page.getByTestId('welcome-greeting-trigger')
      await trigger.waitFor()
      const firstGreetingKey = await greeting.getAttribute('data-greeting-key')
      const firstGreetingText = (await greeting.textContent())?.trim()
      await trigger.click()
      await page.waitForFunction(
        (prev) => document.querySelector('h1[data-startup-greeting]')?.getAttribute('data-greeting-key') !== prev,
        firstGreetingKey
      )
      assert.notEqual((await greeting.textContent())?.trim(), firstGreetingText)
      const current = () =>
        whale
          .locator('[data-whale-ride]')
          .first()
          .evaluate((el) => el.style.transform)
      const before = await current()
      await whale.click()
      const waitForGreeting = async () => {
        for (const position of [0, 0.5, 1]) {
          await page.waitForFunction((portion) => {
            const offsets = Array.from(
              document.querySelectorAll('[data-greeting-part]'),
              (part) => new DOMMatrix(part.style.transform || 'none').m42
            )
            const part = Math.floor((offsets.length - 1) * portion)
            const otherEnd = portion === 0 ? offsets.at(-1) : offsets[0]
            return offsets[part] < -4 && otherEnd >= 0
          }, position)
        }
      }
      await waitForGreeting()
      assert.notEqual(await current(), before)

      await page.evaluate(() => window.__audit.settingsDialog.openSettings('home'))
      await page.getByTestId('settings-directory').waitFor()
      const paused = await current()
      await page.waitForTimeout(130)
      assert.equal(await current(), paused)
      await page.keyboard.press('Escape')
      await page.getByTestId('settings-directory').waitFor({ state: 'detached' })
      await page.waitForFunction(
        (value) => document.querySelector('[data-whale-ride]').style.transform !== value,
        paused
      )

      await page.waitForFunction(() =>
        Array.from(document.querySelectorAll('[data-greeting-part]')).every(
          (part) => part.style.transform === 'none'
        )
      )
      await whale.click()
      await waitForGreeting()

      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.waitForFunction(
        () => document.querySelector('[data-whale-ride]').style.transform === 'none'
      )
      await whale.focus()
      await page.keyboard.press('Enter')
      await page.locator('[data-startup-greeting][data-greeting-feedback]').waitFor()
      assert.equal(await current(), 'none')
      assert.ok(
        await greeting
          .locator('[data-greeting-part]')
          .evaluateAll((parts) => parts.every((part) => part.style.transform === 'none'))
      )
      assert.equal(
        await whale
          .locator('[data-whale-reply]')
          .first()
          .evaluate((el) => el.style.transform),
        'none'
      )
    }
  )

  await run(
    'release brand color reaches the packaged whale, the selected chat and markdown links in both themes',
    async (page) => {
      const heading = page.locator('h1[data-startup-greeting]')
      await heading.waitFor()
      assert.ok((await heading.textContent())?.trim().length > 0)
      const art = await page.evaluate(async () => {
        const img = document.querySelector('[data-whale-ride] img')
        await img.decode()
        const canvas = document.createElement('canvas')
        canvas.width = img.naturalWidth
        canvas.height = img.naturalHeight
        const brush = canvas.getContext('2d')
        brush.drawImage(img, 0, 0)
        const { data } = brush.getImageData(0, 0, canvas.width, canvas.height)
        const colors = new Set()
        let blues = 0, warm = 0, brandPixels = 0
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] < 245) continue
          blues += Number(data[i + 2] > 165 && data[i + 2] > data[i] + 50)
          warm += Number(data[i] > 220 && data[i + 2] < data[i] - 30)
          colors.add((data[i] << 16) + (data[i + 1] << 8) + data[i + 2])
        }
        const classic = new Image()
        classic.src = './startup-classic.png'
        await classic.decode()
        brush.clearRect(0, 0, canvas.width, canvas.height)
        brush.drawImage(classic, 0, 0)
        const original = brush.getImageData(0, 0, canvas.width, canvas.height).data
        for (let i = 0; i < original.length; i += 4) {
          brandPixels += Number(
            original[i] === 52 && original[i + 1] === 93 && original[i + 2] === 204 && original[i + 3] === 255
          )
        }
        return { brandPixels, blues, warm, colors: colors.size }
      })
      assert.ok(art.brandPixels > 200, 'classic whales retain the original brand blue')
      assert.ok(art.blues > 20000 && art.warm > 2000 && art.colors > 5000, 'default whales keep their blue and warm highlights')
      assert.notEqual(
        await heading.evaluate((node) => getComputedStyle(node).color),
        'rgb(52, 93, 204)'
      )
      await page.evaluate(async () => {
        const a = window.__audit
        const f = a.fixtures
        a.settings.setThemePreference('light')
        await a.seed([
          f.session({
            id: 'brand-proof',
            title: '颜色验收',
            messages: [
              f.user('q', '查看正文链接'),
              f.assistant('answer', '[验收链接](https://example.test)'),
            ],
          }),
        ])
      })
      const link = page.locator('.ds-markdown a').filter({ hasText: '验收链接' })
      await link.waitFor()
      if (page.viewportSize().width < 768) {
        await page.getByRole('button', { name: '打开边栏' }).click()
      }
      const selected = page.locator('[data-session-id="brand-proof"] [aria-current="page"]')
      await selected.waitFor()
      const color = (element) => element.evaluate((node) => getComputedStyle(node).color)
      assert.equal(await color(link), 'rgb(52, 93, 204)')
      assert.equal(await color(selected), 'rgb(52, 93, 204)')
      await page.evaluate(() => window.__audit.settings.setThemePreference('dark'))
      await page.waitForFunction(() => {
        const link = document.querySelector('.ds-markdown a')
        return link && getComputedStyle(link).color === 'rgb(173, 196, 255)'
      })
      assert.equal(await color(selected), 'rgb(173, 196, 255)')
    }
  )

  await run(
    'short mobile source lists take only their content height and long lists scroll inside the sheet',
    async (page) => {
      const open = async (count) =>
        page.evaluate(
          (n) =>
            window.__audit.searchPanel.toggleSearchPanel(
              'sources-' + n,
              Array.from({ length: n }, (_, i) => ({
                url: 'https://example.com/' + i,
                title: '参考资料 ' + i,
                siteName: 'Example',
                publishedAt: null,
                snippet: '检索到的资料摘要。',
                siteIcon: null,
                index: i + 1,
              }))
            ),
          count
        )
      await open(1)
      const sheet = page.getByRole('dialog', { name: '搜索结果', exact: true })
      await sheet.waitFor()
      assert.ok((await sheet.boundingBox()).height < 300)
      await page.keyboard.press('Escape')
      await sheet.waitFor({ state: 'hidden' })
      await open(36)
      await sheet.waitFor()
      assert.ok((await sheet.boundingBox()).height < 650)
      assert.ok(
        await sheet.evaluate((root) =>
          [...root.querySelectorAll('div')].some(
            (el) =>
              el.scrollHeight > el.clientHeight + 100 && getComputedStyle(el).overflowY === 'auto'
          )
        )
      )
    }
  )

  await run(
    'large persona lists filter without resizing the composer or trapping the mobile keyboard',
    async (page) => {
      await page.setViewportSize({ width: 320, height: 600 })
      await page.evaluate(() => {
        for (let i = 0; i < 20; i++)
          window.__audit.personas.addPersona('旅行笔记 ' + i, '记录途中看到的风景。')
      })
      const trigger = page.getByRole('button', { name: /选择新对话的人设/ })
      await trigger.click()
      const chooser = page.getByTestId('option-panel')
      const full = await chooser.boundingBox()
      assert.ok(full.height <= 355 && full.x >= 0 && full.x + full.width <= 321)
      const search = chooser.getByRole('searchbox', { name: '筛选选项' })
      await search.fill('旅行笔记 19')
      assert.equal(await chooser.getByRole('option').count(), 1)
      await search.fill('没有这个人设')
      await chooser.getByRole('status').waitFor()
      await search.fill('旅行笔记 19')
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Enter')
      await chooser.waitFor({ state: 'detached' })
      assert.match(await trigger.textContent(), /旅行笔记 19/)
    }
  )

  await run('About project and author rows copy the matching value and open the official destination', async (page) => {
    await page.evaluate(() => {
      window.__aboutClipboard = []
      window.__aboutDestinations = []
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (value) => { window.__aboutClipboard.push(value) } },
      })
      window.open = (url) => {
        window.__aboutDestinations.push(url)
        return null
      }
      window.__audit.settingsDialog.openSettings('about')
    })
    const about = page.locator('[data-settings-page="about"]')
    await about.waitFor()
    const github = about.getByRole('button', { name: 'GitHub 项目', exact: true })
    const x = about.getByRole('button', { name: 'X', exact: true })
    const xiaohongshu = about.getByRole('button', { name: '小红书', exact: true })
    for (const row of [github, x, xiaohongshu]) {
      assert.equal(await row.locator('svg path').count() > 0, true)
      await row.click()
      await row.locator('..').getByText('已复制', { exact: true }).waitFor()
      assert.equal(await about.getByText('已复制', { exact: true }).count(), 1)
    }
    assert.deepEqual(await page.evaluate(() => window.__aboutClipboard), [
      'https://github.com/WikG1018/FreeSeekApp', '@WikG1018', '677206944',
    ])
    assert.deepEqual(await page.evaluate(() => window.__aboutDestinations), [
      'https://github.com/WikG1018/FreeSeekApp', 'https://x.com/WikG1018',
      'https://www.xiaohongshu.com/search_result/?keyword=677206944&type=user',
    ])
    await page.evaluate(() => {
      navigator.clipboard.writeText = async () => { throw new Error('fixture clipboard unavailable') }
      document.execCommand = () => false
    })
    await x.click()
    await x.locator('..').getByRole('alert').getByText('复制失败，可以重试。').waitFor()
    await page.evaluate(() => {
      window.__audit.settings.setLocale('en-US')
      window.__audit.settings.setThemePreference('dark')
      window.__audit.settings.setFontScale(1.2)
    })
    await page.setViewportSize({ width: 320, height: 720 })
    await about.getByRole('heading', { name: 'About the author', exact: true }).waitFor()
    assert.equal(await about.evaluate((el) => el.scrollWidth <= el.clientWidth), true)
  })

  await run(
    'settings disclosures reverse cleanly and preserve nested values, links and keyboard access',
    async (page) => {
      await page.evaluate(() => window.__audit.settingsDialog.openSettings('account'))
      const guide = page.getByTestId('api-tutorial'),
        header = guide.getByRole('button', { name: /如何获取 DeepSeek API Key/ })
      assert.equal(await header.getAttribute('aria-expanded'), 'true')
      await header.click()
      await header.click()
      await guide.getByRole('listitem').first().waitFor()
      assert.equal(await guide.getByRole('listitem').count(), 4)
      await page.evaluate(() => window.__audit.settingsDialog.openSettings('providers'))
      await page.getByRole('button', { name: '添加连接', exact: true }).click()
      await page.getByRole('button', { name: '手动配置', exact: true }).click()
      const more = page.getByRole('button', { name: '连接高级参数', exact: true }),
        shelf = page.getByLabel('模型列表地址（可选）', { exact: true })
      await more.click()
      assert.equal(await page.getByRole('spinbutton').count(), 0)
      await shelf.fill('https://models.example.test/catalog')
      await more.click()
      const id = await more.getAttribute('aria-controls')
      await page.waitForFunction((id) => document.getElementById(id).hidden, id)
      assert.equal(
        await page.evaluate(
          (id) => document.getElementById(id).querySelector('fieldset').disabled,
          id
        ),
        true
      )
      await more.click()
      assert.equal(await shelf.inputValue(), 'https://models.example.test/catalog')
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await more.click()
      assert.ok(await page.evaluate((id) => document.getElementById(id).hidden, id))
      await page.evaluate(() => window.__audit.settingsDialog.openSettings('data'))
      const official = page.getByRole('button', {
        name: '如何从 DeepSeek 导出聊天记录',
        exact: true,
      })
      assert.equal(await official.getAttribute('aria-expanded'), 'false')
      await official.focus()
      await page.keyboard.press('Enter')
      assert.equal(await official.getAttribute('aria-expanded'), 'true')
      assert.equal(await page.locator('[data-settings-page=data]').getByRole('listitem').count(), 4)
    }
  )

  await run(
    'custom model attachment controls and badges are independent within one connection',
    async (page) => {
      await page.evaluate(() => {
        const a = window.__audit
        a.providers.saveProvider({
          ...a.providers.emptyProfile(),
          url: 'https://models.example.test/v1',
          name: '混合能力连接',
          model: 'photo-model',
          models: ['photo-model', 'plain-model'],
        })
        a.settingsDialog.openSettings('providers')
      })
      await page.getByRole('button', { name: '混合能力连接', exact: true }).click()
      const models = page.locator('[data-settings-page="providerModels"]')
      const photo = models.getByRole('button', { name: 'photo-model', exact: true })
      const plain = models.getByRole('button', { name: 'plain-model', exact: true })
      await photo.click()
      const editor = page.locator('[data-settings-page="providerModel"]')
      const vision = editor.getByRole('switch', { name: '支持图片输入', exact: true })
      const pdf = editor.getByRole('switch', { name: '支持 PDF 输入', exact: true })
      await vision.click()
      await pdf.click()
      await editor.getByRole('button', { name: '模型高级参数', exact: true }).click()
      await editor.getByRole('spinbutton', { name: /采样温度/ }).fill('0.45')
      await editor.getByRole('button', { name: '保存', exact: true }).click()
      await photo.waitFor()
      assert.match(await photo.innerText(), /图片/)
      assert.match(await photo.innerText(), /PDF/)
      assert.doesNotMatch(await plain.innerText(), /图片|PDF/)
      await plain.click()
      assert.equal(await vision.getAttribute('aria-checked'), 'false')
      assert.equal(await pdf.getAttribute('aria-checked'), 'false')
      const saved = await page.evaluate(
        () => window.__audit.providers.useProviders.getState().profiles[0].modelSettings
      )
      assert.equal(saved['photo-model'].temperature, 0.45)
      assert.equal(saved['plain-model'], undefined)

      await page.evaluate(() => window.__audit.settingsDialog.openSettings('account'))
      const account = page.locator('[data-settings-page="account"]')
      await account.getByRole('radio', { name: /DeepSeek Flash.*文本 · 图片 · PDF/ }).waitFor()
      await account.getByRole('button', { name: '选择服务', exact: true }).click()
      const panel = page.getByTestId('option-panel')
      await panel.getByRole('option', { name: '混合能力连接', exact: true }).click()
      const selector = account.getByRole('button', { name: '模型名称 / ID', exact: true })
      await selector.getByText('文本 · 图片 · PDF', { exact: true }).waitFor()
      await selector.click()
      await panel.getByRole('option', { name: /photo-model.*文本 · 图片 · PDF/ }).waitFor()
      await panel.getByRole('option', { name: /plain-model.*纯文本/ }).click()
      await selector.getByText('纯文本', { exact: true }).waitFor()
    }
  )

  await run(
    'onboarding only announces a verified and persisted official key, then returns to the existing draft',
    async (page) => {
      const u = new URL(page.url())
      u.search = ''
      await page.goto(u.href)
      await page.getByRole('button', { name: '我已阅读，继续', exact: true }).click()
      await page.getByRole('button', { name: /^和 AI 聊天/ }).click()
      const ready = page.getByRole('dialog', { name: 'DeepSeek 已就绪', exact: true }),
        key = page.getByLabel('API Key', { exact: true })
      await page.evaluate(() => window.__audit.drafts.setDraftText(null, '保留原有草稿'))
      let status = 401
      await page.route('**/models', (r) =>
        r.fulfill({
          status,
          contentType: 'application/json',
          body: status === 200 ? '{"data":[]}' : '{"error":{"message":"Unauthorized"}}',
        })
      )
      await key.fill('official-ui-fixture')
      const submit = page.getByRole('button', { name: '验证并保存', exact: true })
      await submit.click()
      await page
        .getByRole('alert')
        .filter({ hasText: /API Key 无效/ })
        .waitFor()
      assert.equal(await ready.count(), 0)
      assert.equal(await page.evaluate(() => localStorage.getItem('freeseek:api-key')), null)
      status = 200
      await page.evaluate(() => {
        const orig = Storage.prototype.setItem
        window.__restoreSettingsWrite = () => {
          Storage.prototype.setItem = orig
        }
        Storage.prototype.setItem = function (name, value) {
          if (name === 'freeseek:api-key') throw new DOMException('quota', 'QuotaExceededError')
          return orig.call(this, name, value)
        }
      })
      await submit.click()
      await page
        .getByRole('alert')
        .filter({ hasText: /未能保存到本机/ })
        .waitFor()
      assert.equal(await ready.count(), 0)
      assert.equal(await key.inputValue(), 'official-ui-fixture')
      assert.equal(
        await page.evaluate(() => window.__audit.settings.useSettings.getState().apiKey),
        null
      )
      await page.evaluate(() => window.__restoreSettingsWrite())
      await submit.click()
      await ready.waitFor()
      await ready.getByRole('button', { name: '开始聊天', exact: true }).click()
      await page.waitForFunction(() => !window.__audit.settingsDialog.hasSettingsOpen())
      assert.equal(
        await page.getByTestId('chat-composer').locator('textarea').inputValue(),
        '保留原有草稿'
      )
      await page.evaluate(() => window.__audit.settingsDialog.openSettings('account'))
      await page.getByText('已配置', { exact: true }).waitFor()
      assert.equal(await ready.count(), 0)
    }
  )

  await run(
    'advanced guidance routes back safely and changing an official key respects the selected provider',
    async (page) => {
      await page.evaluate(() => {
        const a = window.__audit
        a.providers.saveProvider(
          {
            ...a.providers.emptyProfile(),
            name: '我的服务商',
            url: 'https://private.example/v1',
            model: 'custom-choice',
          },
          true
        )
        a.settingsDialog.openSettings('providers')
      })
      const guide = page.getByTestId('advanced-provider-notice')
      assert.match(await guide.innerText(), /验证并保存官方 Key/)
      const official = guide.getByRole('button', { name: '返回官方 API 设置', exact: true })
      await official.click()
      await page.route('**/models', (r) =>
        r.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' })
      )
      const key = page.getByLabel('API Key', { exact: true }),
        ready = page.getByRole('dialog', { name: 'DeepSeek 已就绪', exact: true })
      await key.fill('replace-one')
      await page.getByRole('button', { name: '验证并保存', exact: true }).click()
      await ready.waitFor()
      assert.match(await ready.innerText(), /我的服务商/)
      await ready.getByRole('button', { name: '返回设置', exact: true }).click()
      assert.equal(
        await page.evaluate(() => window.__audit.providers.useProviders.getState().selection.model),
        'custom-choice'
      )
      await page.getByRole('button', { name: '高级自定义配置', exact: true }).click()
      assert.match(await guide.innerText(), /官方 Key 已配置/)
      await official.click()
      await page.getByRole('button', { name: 'API Key', exact: true }).click()
      await page.getByRole('button', { name: '更换 API Key', exact: true }).click()
      await key.fill('replace-two')
      await page.getByRole('button', { name: '验证并保存', exact: true }).click()
      await ready.getByRole('button', { name: '使用 DeepSeek 聊天', exact: true }).click()
      await page.waitForFunction(() => !window.__audit.settingsDialog.hasSettingsOpen())
      assert.equal(
        await page.evaluate(() => localStorage.getItem('freeseek:api-key')),
        'replace-two'
      )
      assert.deepEqual(
        await page.evaluate(() => window.__audit.providers.useProviders.getState().selection),
        { providerId: 'deepseek', model: 'deepseek-flash' }
      )
    }
  )

  await run(
    'one footer row and one scroll owner for the persona library and long prompt editor',
    async (page) => {
      await page.setViewportSize({ width: 320, height: 620 })
      await page.evaluate(() => {
        const a = window.__audit
        a.settings.setFontScale(1.25)
        for (let i = 0; i < 18; i++) a.personas.addPersona('导航回归 ' + i, '一段可以编辑的提示词')
      })
      await page.getByRole('button', { name: '打开边栏', exact: true }).click()
      const footer = page.getByTestId('sider-footer'),
        gear = footer.getByRole('button', { name: '设置', exact: true })
      // The drawer moves horizontally during entry. Read both buttons in the same frame.
      const [support, settings] = await footer.getByRole('button').evaluateAll((buttons) =>
        buttons.map((button) => {
          const { left, right, top, width } = button.getBoundingClientRect()
          return { name: button.getAttribute('aria-label'), left, right, top, width }
        })
      )
      assert.deepEqual([support.name, settings.name], ['感谢开发者', '设置'])
      assert.equal((await gear.innerText()).trim(), '')
      assert.equal(settings.top, support.top)
      assert.ok(
        settings.width >= 44 && support.right < settings.left,
        JSON.stringify({ support, settings })
      )
      await footer.getByRole('button', { name: '感谢开发者', exact: true }).focus()
      await page.keyboard.press('Tab')
      assert.ok(await gear.evaluate((el) => el === document.activeElement))
      await page.keyboard.press('Enter')
      await page.getByRole('button', { name: /人设与提示词/ }).click()
      const scroll = page.getByTestId('settings-scroll')
      const owners = () =>
        scroll.evaluate((el) =>
          [el, ...el.querySelectorAll('*')]
            .filter(
              (x) =>
                x.scrollHeight > x.clientHeight + 2 &&
                ['auto', 'scroll'].includes(getComputedStyle(x).overflowY)
            )
            .map((x) => (x === el ? 'page' : x.tagName))
        )
      assert.deepEqual(await owners(), ['page'])
      const target = page.getByRole('button', { name: '导航回归 12的更多操作', exact: true })
      await target.click()
      await page.getByRole('menuitem', { name: '编辑', exact: true }).click()
      const prompt = page.locator('#persona-prompt')
      await prompt.fill('保留换行及所有内容。\n'.repeat(350))
      assert.ok(await prompt.evaluate((el) => el.scrollHeight <= el.clientHeight + 2))
      assert.deepEqual(await owners(), ['page'])
      await page.getByRole('button', { name: '保存', exact: true }).click()
      await target.waitFor()
      await target.click()
      await page.getByRole('menuitem', { name: '删除', exact: true }).click()
      await page.getByRole('button', { name: '取消', exact: true }).click()
      await target.waitFor()
      assert.deepEqual(await owners(), ['page'])
    }
  )

  await run(
    'Android background notifications use the same title weight and can toggle live progress',
    async (page) => {
      await page.evaluate(() => window.__audit.settingsDialog.openSettings('chat'))
      const progress = page.getByRole('switch', { name: '显示实时进度', exact: true })
      const completion = page.getByRole('button', { name: '回复与任务完成通知', exact: true })
      await progress.waitFor()
      await page.getByText(/通知栏.*部分手机也会在状态栏显示/).waitFor()
      const weight = (row, title) =>
        row.getByText(title, { exact: true }).evaluate((node) => getComputedStyle(node).fontWeight)
      assert.equal(
        await weight(progress, '显示实时进度'),
        await weight(completion, '回复与任务完成通知')
      )
      assert.equal(await progress.getAttribute('aria-checked'), 'true')
      await progress.click()
      await page.waitForFunction(() =>
        document.querySelector('[aria-label="显示实时进度"]')?.getAttribute('aria-checked') === 'false'
      )
    },
    async (context) => {
      await context.addInitScript(() => {
        window.CapacitorCustomPlatform = { name: 'android' }
        let enabled = true
        window.Capacitor = {
          PluginHeaders: [{
            name: 'AgentGoals',
            methods: [
              ...['activeGoal', 'noticeStatus', 'setLiveProgress', 'removeListener']
                .map((name) => ({ name, rtype: 'promise' })),
              { name: 'addListener', rtype: 'callback' },
            ],
          }],
          nativeCallback: () => 'settings-listener',
          nativePromise: async (_plugin, method, args) => {
            if (method === 'activeGoal') return { sessionId: null }
            if (method === 'setLiveProgress') enabled = args.enabled
            return { granted: true, liveProgressEnabled: enabled, liveProgressAllowed: true }
          },
        }
      })
    }
  )

  await run(
    'Android predownloads updates without opening a dialog and still requires an install tap',
    async (page) => {
      const calls = () => page.evaluate(() => window.__updateCalls)
      const notice = page.getByTestId('sider-header').getByTestId('sidebar-update'),
        notes = page.getByRole('dialog', { name: '版本 v99.2.1 更新内容', exact: true })
      await page.waitForFunction(() => window.__updateCalls.download === 1)
      assert.equal(await notes.count(), 0)
      assert.deepEqual(await calls(), { download: 1, install: 0 })
      await page.evaluate(() => window.__audit.update.checkForUpdate({ force: true }))
      assert.deepEqual(await calls(), { download: 1, install: 0 })

      await page.getByRole('button', { name: '打开边栏', exact: true }).click()
      assert.match(await notice.innerText(), /下载中/)
      await notice.click()
      assert.equal(await notes.getByRole('listitem').count(), 2)
      assert.equal(await notes.getByRole('button', { name: '安装更新', exact: true }).count(), 0)
      await page.keyboard.press('Escape')
      await notes.waitFor({ state: 'detached' })
      await page.evaluate(() => window.__updateProgress({ received: 70, total: 123 }))
      assert.match(await notice.innerText(), /57%/)
      await notice.click()
      assert.equal(await notes.getByRole('progressbar').getAttribute('aria-valuenow'), '57')

      await page.evaluate(() => window.__failDownload())
      await notes.getByText('下载失败，可以重试', { exact: true }).waitFor()
      assert.deepEqual(await calls(), { download: 4, install: 0 })
      await page.evaluate(() => (window.__failSources = false))
      await notes.getByRole('button', { name: '下载更新', exact: true }).click()
      await page.waitForFunction(() => window.__updateCalls.download === 5)
      await page.evaluate(() => window.__finishDownload())
      await page.keyboard.press('Escape')
      await notes.waitFor({ state: 'detached' })
      await notice.click()
      assert.deepEqual(await calls(), { download: 5, install: 0 })
      await notes.getByRole('button', { name: '安装更新', exact: true }).click()
      await page.waitForFunction(() => window.__updateCalls.install === 1)
      assert.deepEqual(await calls(), { download: 5, install: 1 })
      await page.keyboard.press('Escape')
      await notes.waitFor({ state: 'detached' })
      await page.evaluate(() => {
        localStorage.removeItem('freeseek:update-cache')
        window.__audit.update.useUpdate.setState({
          release: null,
          status: 'idle',
          filePath: '',
          percent: 0,
        })
        window.__audit.settingsDialog.openSettings('about')
      })
      await page.getByRole('button', { name: /本版本更新内容/ }).click()
      const installed = page.getByTestId('release-notes')
      const version = await page.evaluate(() => window.__audit.update.currentVersion())
      const changelog = await readFile(new URL('../../CHANGELOG.md', import.meta.url), 'utf8')
      const section = changelog
        .split(/^## /m)
        .find((entry) => entry.split(/\s+/)[0] === 'v' + version)
      assert.ok(section, 'installed version has release notes')
      const bullets = section
        .split(/\r?\n/)
        .filter((line) => line.startsWith('- '))
        .map((line) => line.slice(2).trim())
      assert.ok(bullets.length > 0)
      assert.deepEqual(await installed.getByRole('listitem').allTextContents(), bullets)
      assert.equal(
        await installed
          .locator('..')
          .locator('..')
          .getByRole('button', { name: '安装更新', exact: true })
          .count(),
        0
      )
      await page.keyboard.press('Escape')
      await installed.waitFor({ state: 'detached' })
      await page.getByRole('button', { name: /检查更新/ }).click()
      await notes.waitFor()
      assert.equal(await notes.getByRole('button', { name: '安装更新', exact: true }).count(), 1)
      assert.deepEqual(await calls(), { download: 5, install: 1 })
    },
    async (context) => {
      await context.addInitScript(() => {
        window.CapacitorCustomPlatform = { name: 'android' }
        const metadata = {
          tag_name: 'v99.2.1',
          body: '- 第一项新版改进\n- 第二项新版改进',
          assets: [
            {
              name: 'freeseek-v99.2.1-release.apk',
              size: 123,
              browser_download_url:
                'https://github.com/WikG1018/FreeSeekApp/releases/download/v99.2.1/freeseek-v99.2.1-release.apk',
              digest: 'sha256:' + 'a'.repeat(64),
            },
          ],
        }
        window.__updateCalls = { download: 0, install: 0 }
        let readyFile = false
        window.Capacitor = {
          PluginHeaders: [
            {
              name: 'App',
              methods: [
                { name: 'addListener', rtype: 'callback' },
                { name: 'removeListener', rtype: 'promise' },
                { name: 'getState', rtype: 'promise' },
              ],
            },
            {
              name: 'Update',
              methods: [
                'get',
                'hasFile',
                'download',
                'install',
                'removeListener',
                'addListener',
              ].map((name) => ({
                name,
                rtype: name === 'addListener' ? 'callback' : 'promise',
              })),
            },
          ],
          nativeCallback: (plugin, method, options, callback) => {
            if (plugin === 'Update' && options.eventName === 'progress') {
              window.__updateProgress = callback
            }
            return 'fixture-listener'
          },
          nativePromise: async (plugin, method) => {
            if (plugin === 'App') return { isActive: true }
            if (plugin !== 'Update') throw new Error('Unsupported test plugin')
            if (method === 'get') return { status: 200, body: JSON.stringify(metadata) }
            if (method === 'hasFile') {
              return { exists: readyFile, path: readyFile ? '/verified.apk' : '', size: 123 }
            }
            if (method === 'download') {
              window.__updateCalls.download++
              if (window.__failSources) throw new Error('Fixture download error')
              return new Promise((resolve, reject) => {
                window.__finishDownload = () => {
                  readyFile = true
                  resolve({ path: '/verified.apk', size: 123 })
                }
                window.__failDownload = () => {
                  window.__failSources = true
                  reject(new Error('Fixture download error'))
                }
              })
            }
            if (method === 'install') {
              window.__updateCalls.install++
              return { installed: true }
            }
            if (method === 'removeListener') return {}
            throw new Error('Unsupported test method ' + method)
          },
        }
      })
    }
  )
}
