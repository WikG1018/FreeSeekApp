import assert from 'node:assert/strict'

export const runSearchTextCases = async (run) => {
  for (const mode of ['limit', 'early', 'mixed']) {
    await run('search text guard ' + mode, async (page) => {
      const result = await page.evaluate(async (mode) => {
        const a = window.__audit
        a.settings.saveThirdPartySearch({
          enabled: true,
          keySource: 'separate',
          apiKey: 'search-fixture',
        })
        a.settings.setThirdPartySearchOn(true)
        a.providers.saveProvider(
          {
            ...a.providers.emptyProfile(),
            url: 'https://text-tool.example.test/v1',
            model: 'deepseek-v4.1-flash-1017',
            protocol: 'openai',
            stream: true,
          },
          true
        )
        const models = [],
          searches = []
        const original = window.fetch
        const text =
          '<｜｜DSML｜｜calls>\n<｜｜DSML｜｜invoke name="freeseek_web_search">\n<｜｜DSML｜｜parameter name="query" string="true">NEVER_SEND_AS_QUERY</｜｜DSML｜｜parameter>\n<｜｜DSML｜｜parameter name="count" string="false">10</｜｜DSML｜｜parameter>\n</｜｜DSML｜｜invoke>\n</｜｜DSML｜｜calls>'
        const bodyText = '三份公告都给出了日期。'
        let leaked = false
        const unsubscribe = a.store.useChatStore.subscribe((state) => {
          const reply = state.sessionCache[state.activeId]?.messages.at(-1)
          if (
            reply?.role === 'assistant' &&
            /DSML|NEVER_SEND_AS_QUERY|<｜/.test(a.reply.getReplyText(reply))
          )
            leaked = true
        })
        window.fetch = async (url, init) => {
          const route = String(url)
          if (route.endsWith('/v1/tools/search')) {
            const args = JSON.parse(init.body)
            searches.push(args.query)
            return Response.json({
              results: Array.from({ length: 10 }, (_, i) => ({
                title: '公告' + i,
                url: 'https://source.example.test/' + args.query + '/' + i,
                summary: 'reference-' + searches.length + '-' + i,
              })),
            })
          }
          if (!route.includes('text-tool.example.test')) return original(url, init)
          const req = JSON.parse(init.body)
          models.push(req)
          const n = models.length
          const chunk = (delta, finish_reason = null) => ({ choices: [{ delta, finish_reason }] })
          const useTool = n <= (mode === 'limit' ? 3 : 1)
          const answer =
            mode === 'early' && n === 2
              ? text
              : mode === 'mixed'
                ? '前文。' + text + '后文。'
                : req.tools
                  ? text
                  : bodyText
          const events = useTool
            ? [
                chunk({
                  tool_calls: [
                    {
                      id: 'c-' + n,
                      index: 0,
                      type: 'function',
                      function: {
                        name: 'freeseek_web_search',
                        arguments: JSON.stringify({ query: 'source' + n, count: 10 }),
                      },
                    },
                  ],
                }),
                chunk({}, 'tool_calls'),
              ]
            : [...Array.from(answer, (c) => chunk({ content: c })), chunk({}, 'stop')]
          events.push({
            choices: [],
            usage: { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 },
          })
          return new Response(
            events.map((data) => 'data: ' + JSON.stringify(data) + '\n\n').join('') +
              'data: [DONE]\n\n',
            { headers: { 'Content-Type': 'text/event-stream' } }
          )
        }
        a.drafts.setDraftText(null, '请比较今年三家公司的假期公告。')
        a.store.sendMessage(null)
        await a.waitIdle()
        const { sessionCache, activeId } = a.store.useChatStore.getState()
        const reply = sessionCache[activeId].messages.at(-1)
        unsubscribe()
        return {
          models,
          searches,
          leaked,
          status: reply.status,
          usage: reply.usage,
          records: reply.usageHistory.length,
          text: a.reply.getReplyText(reply),
          voice: a.roleVoiceBridge.roleVoiceReplyText(reply),
          found: reply.blocks
            .filter((b) => b.type === 'web_search_tool_result')
            .flatMap((b) => b.content).length,
          events: (await a.diagnostics.readDiagnosticLogs()).events.filter((e) =>
            e.event.includes('tool-text')
          ),
        }
      }, mode)
      assert.deepEqual(
        result.searches,
        mode === 'limit' ? ['source1', 'source2', 'source3'] : ['source1']
      )
      assert.equal(result.found, result.searches.length * 10)
      assert.equal(result.status, 'done')
      assert.equal(result.leaked, false)
      assert.equal(result.text, mode === 'mixed' ? '前文。后文。' : '三份公告都给出了日期。')
      assert.equal(result.text, result.voice)
      assert.equal(result.models.length, mode === 'limit' ? 4 : mode === 'mixed' ? 2 : 3)
      assert.equal(result.usage.standalone_search_requests, result.searches.length)
      assert.equal(result.usage.output_tokens, result.models.length * 4)
      assert.equal(result.records, result.searches.length + result.models.length)
      if (mode !== 'mixed') {
        const last = result.models.at(-1)
        assert.ok(!last.tools && !last.tool_choice)
        const body = JSON.stringify(last.messages)
        assert.match(body, /请比较今年三家公司的假期公告/)
        assert.doesNotMatch(body, /DSML|freeseek_web_search|NEVER_SEND_AS_QUERY/)
        for (let i = 1; i <= result.searches.length; i++)
          assert.ok(body.includes('reference-' + i + '-9'))
      }
      if (mode !== 'limit') assert.ok(result.events.length)
      assert.doesNotMatch(
        JSON.stringify(result.events),
        /NEVER_SEND_AS_QUERY|source\.example\.test|公告/
      )
    })
  }
  await run(
    'search text guard bounds unsuccessful recovery and reuses sources on regenerate',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        a.settings.saveThirdPartySearch({
          enabled: true,
          keySource: 'separate',
          apiKey: 'search-fixture',
        })
        a.settings.setThirdPartySearchOn(true)
        a.providers.saveProvider(
          {
            ...a.providers.emptyProfile(),
            model: 'custom',
            url: 'https://tool-repeat.example.test/v1',
            stream: false,
          },
          true
        )
        const savedFetch = window.fetch
        const bodies = []
        let searches = 0
        window.fetch = async (url, init) => {
          if (String(url).endsWith('/v1/tools/search')) {
            searches++
            return Response.json({
              results: [
                {
                  title: '资料来源',
                  url: 'https://docs.example.test/index',
                  summary: '有用的资料',
                },
              ],
            })
          }
          if (!String(url).includes('tool-repeat.example.test')) return savedFetch(url, init)
          bodies.push(JSON.parse(init.body))
          const n = bodies.length
          const message =
            n === 1
              ? {
                  tool_calls: [
                    {
                      id: 'lookup',
                      type: 'function',
                      function: {
                        name: 'freeseek_web_search',
                        arguments: JSON.stringify({ query: '合法搜索', count: 1 }),
                      },
                    },
                  ],
                }
              : {
                  content:
                    n <= 3
                      ? '<|DSML|function_calls><|DSML|invoke name="freeseek_web_search">never-execute</|DSML|invoke></|DSML|function_calls>'
                      : '补答成功。',
                }
          return Response.json({
            choices: [{ message, finish_reason: n === 1 ? 'tool_calls' : 'stop' }],
            usage: { prompt_tokens: 10, completion_tokens: 2 },
          })
        }
        a.drafts.setDraftText(null, '请找一份资料')
        a.store.sendMessage(null)
        await a.waitIdle()
        const state = a.store.useChatStore.getState()
        const previous = state.sessionCache[state.activeId].messages.at(-1)
        const firstCount = bodies.length
        await a.store.regenerateReply(state.activeId, previous.id)
        await a.waitIdle()
        const session = a.store.useChatStore.getState().sessionCache[state.activeId]
        const next = a.branches.getVisibleMessages(session).at(-1)
        return { firstCount, previous, bodies, searches, next }
      })
      assert.equal(result.firstCount, 3)
      assert.equal(result.previous.status, 'error')
      assert.equal(result.previous.error?.localMessage?.key, 'providerToolText')
      assert.equal(result.previous.usage.output_tokens, 6)
      assert.equal(result.previous.usage.standalone_search_requests, 1)
      assert.equal(result.searches, 1)
      assert.equal(result.bodies.length, 4)
      assert.ok(!result.bodies.at(-1).tools)
      assert.match(JSON.stringify(result.bodies.at(-1)), /有用的资料/)
      assert.doesNotMatch(JSON.stringify(result), /never-execute|DSML/)
      assert.match(JSON.stringify(result.next.blocks), /补答成功/)
      assert.equal(result.next.status, 'done')
      assert.equal(result.next.usage.standalone_search_requests, undefined)
    }
  )
  await run(
    'search text guard leaves code and angle brackets intact on ordinary chat',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        a.providers.saveProvider(
          {
            ...a.providers.emptyProfile(),
            url: 'https://text-only.example.test/v1',
            model: 'demo',
            stream: true,
          },
          true
        )
        const savedFetch = window.fetch
        const tick = String.fromCharCode(96)
        const marker =
          '<||DSML||calls><||DSML||invoke name="freeseek_web_search">example</||DSML||invoke></||DSML||calls>'
        const sample = [
          '\n2 < 3，温度 < 20℃。<strong>粗体</strong>',
          tick + marker + tick,
          tick.repeat(3) + 'xml',
          marker,
          tick.repeat(3),
          '~~~',
          marker,
          '~~~',
          '末尾的符号 <',
        ].join('\n')
        let i = 0
        const bodies = []
        window.fetch = async (url, init) => {
          if (!String(url).includes('text-only.example.test')) return savedFetch(url, init)
          bodies.push(JSON.parse(init.body))
          const raw = [
            sample,
            '< | | DSML | | calls>\n< | | DSML | | invoke name="run_project_script">do-not-run',
            '这次正常回答。',
          ][i++]
          const events = Array.from(raw, (content) => ({ choices: [{ delta: { content } }] }))
          events.push({ choices: [{ delta: {}, finish_reason: 'stop' }] })
          return new Response(
            events.map((x) => 'data: ' + JSON.stringify(x) + '\n\n').join('') + 'data: [DONE]\n\n',
            { headers: { 'content-type': 'text/event-stream' } }
          )
        }
        const out = []
        for (const line of ['给一个代码示例', '需要新资料', '继续']) {
          const id = a.store.useChatStore.getState().activeId
          a.drafts.setDraftText(id, line)
          a.store.sendMessage(id)
          await a.waitIdle()
          const state = a.store.useChatStore.getState(),
            saved = state.sessionCache[state.activeId].messages.at(-1)
          out.push([a.reply.getReplyText(saved), saved.status, saved.error?.localMessage?.key])
        }
        return { out, sample, bodies }
      })
      assert.equal(result.bodies.length, 3)
      assert.equal(result.out[0][0], result.sample)
      assert.deepEqual(result.out[1], ['', 'error', 'providerToolText'])
      assert.equal(result.out[2][0], '这次正常回答。')
      assert.doesNotMatch(JSON.stringify(result.bodies[2]), /do-not-run|run_project_script/)
      assert.match(JSON.stringify(result.bodies[2]), /需要新资料/)
    }
  )
  await run(
    'search text guard keeps old chat originals and masks only leaked calls in reading and follow-up',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit,
          f = a.fixtures
        const tag =
          '<｜｜DSML｜｜calls>\n<｜｜DSML｜｜invoke name="freeseek_web_search">INTERNAL_ONLY</｜｜DSML｜｜invoke>\n</｜｜DSML｜｜calls>'
        const messages = [
          f.user('first', '第一问'),
          f.assistant('first-r', '保留说明。' + tag + '保留结论。'),
          f.user('q', '最后一问'),
          f.assistant('last-r', '', {
            search: true,
            blocks: [
              {
                type: 'server_tool_use',
                id: 'search-t',
                input: { action: 'search', queries: ['测试'] },
                kind: 'search',
                name: 'deepseek_web_search',
              },
              {
                type: 'web_search_tool_result',
                tool_use_id: 'search-t',
                kind: 'search',
                content: [
                  {
                    type: 'web_search_result',
                    title: '参考页面',
                    url: 'https://docs.example.org/1',
                  },
                ],
              },
              { type: 'text', text: tag.slice(0, 7) },
              { type: 'text', text: tag.slice(7) },
            ],
          }),
        ]
        const session = f.session({ id: 'older-session', messages })
        await a.seed([session])
        return [session, a.branches.normalizeSession(session)].map((s) => {
          const path = a.branches.getVisibleMessages(s)
          const wire = a.reply.toRequestMessages(path, f.user('new', '继续'))
          const last = path.at(-1)
          const raw = JSON.stringify(s.messages)
          return {
            wire,
            raw,
            text: a.roleVoiceBridge.roleVoiceReplyText(path[1]),
            source: last.blocks[1].content.length,
            error: last.error?.localMessage?.key,
          }
        })
      })
      for (const { wire, raw, text, source, error } of result) {
        assert.match(raw, /INTERNAL_ONLY/)
        assert.equal(text, '保留说明。保留结论。')
        assert.equal(source, 1)
        assert.equal(error, 'providerToolText')
        assert.doesNotMatch(JSON.stringify(wire), /INTERNAL_ONLY|DSML/)
      }
      const last = page.locator('[data-message-id="last-r"]')
      await last.getByText(/模型只返回了工具指令/).waitFor()
      assert.doesNotMatch(await last.innerText(), /INTERNAL_ONLY|DSML/)
    }
  )
  await run(
    'search text guard handles official multi-block tokens and keeps refusals intact',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        a.settings.setApiKey('fixture-official')
        const old = window.fetch
        const marker =
          '<｜DSML｜function_calls><｜DSML｜invoke name="freeseek_web_search">never-run</｜DSML｜invoke></｜DSML｜function_calls>'
        let n = 0
        window.fetch = async (url, init) => {
          if (!String(url).endsWith('/anthropic/v1/messages')) return old(url, init)
          n++
          if (n === 2) return a.response(marker, undefined, 'refusal')
          const chunks = [
            '正文<',
            marker.slice(1, 18),
            marker.slice(18, 64),
            marker.slice(64),
            '结论。',
          ]
          const events = [
            { type: 'message_start', message: {} },
            ...chunks.flatMap((text, index) => [
              { type: 'content_block_start', index, content_block: { type: 'text', text } },
              { type: 'content_block_stop', index },
            ]),
            {
              type: 'message_delta',
              delta: { stop_reason: 'end_turn' },
              usage: { input_tokens: 9, output_tokens: 12 },
            },
            { type: 'message_stop' },
          ]
          return new Response(
            events.map((event) => 'data: ' + JSON.stringify(event) + '\n\n').join(''),
            { headers: { 'Content-Type': 'text/event-stream' } }
          )
        }
        const out = []
        for (const input of ['第一问', '第二问']) {
          const id = a.store.useChatStore.getState().activeId
          a.drafts.setDraftText(id, input)
          a.store.sendMessage(id)
          await a.waitIdle()
          const state = a.store.useChatStore.getState()
          const answer = state.sessionCache[state.activeId].messages.at(-1)
          out.push([answer.status, answer.stopReason, a.reply.getReplyText(answer)])
        }
        return { out, n }
      })
      assert.equal(result.n, 2)
      assert.deepEqual(result.out, [
        ['done', 'end_turn', '正文结论。'],
        ['done', 'refusal', ''],
      ])
    }
  )
  await run(
    'search text guard never treats a fake tool finish as permission to search',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        a.settings.saveThirdPartySearch({
          enabled: true,
          keySource: 'separate',
          apiKey: 'search-fixture',
        })
        a.settings.setThirdPartySearchOn(true)
        a.providers.saveProvider(
          {
            ...a.providers.emptyProfile(),
            model: 'deepseek-custom',
            url: 'https://tool-pretend.example.test/v1',
            stream: false,
          },
          true
        )
        const old = window.fetch
        let count = 0,
          queries = 0
        window.fetch = async (url, init) => {
          if (String(url).endsWith('/v1/tools/search')) {
            queries++
            return Response.json({ results: [] })
          }
          if (!String(url).includes('tool-pretend.example.test')) return old(url, init)
          count++
          return Response.json({
            choices: [
              {
                message: {
                  content:
                    '<|DSML|invoke name="freeseek_web_search"><|DSML|parameter name="query">untrusted',
                },
                finish_reason: 'tool_calls',
              },
            ],
            usage: { prompt_tokens: 9, completion_tokens: 7 },
          })
        }
        a.drafts.setDraftText(null, '搜一下新消息')
        a.store.sendMessage(null)
        await a.waitIdle()
        const state = a.store.useChatStore.getState()
        const r = state.sessionCache[state.activeId].messages.at(-1)
        return {
          count,
          queries,
          text: a.reply.getReplyText(r),
          key: r.error?.localMessage?.key,
          output: r.usage?.output_tokens,
        }
      })
      assert.deepEqual(result, {
        count: 1,
        queries: 0,
        text: '',
        key: 'providerToolText',
        output: 7,
      })
    }
  )
}
