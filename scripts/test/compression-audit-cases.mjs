import assert from 'node:assert/strict'

export const runCompressionAuditCases = async (run) => {
  await run('unknown custom model suggests long-history compression without inventing a context window', async (page) => {
    const result = await page.evaluate(() => {
      const a = window.__audit
      const model = 'unknown-context-fixture'
      const profile = { ...a.providers.emptyProfile(), model, url: 'https://unknown.example.test/v1' }
      const connection = { kind: 'custom', profile, model }
      const text = '这一段是要保留的聊天背景。'
      const rounds = a.compression.contextRounds(Array.from({ length: 5 }, (_, index) => [
        a.fixtures.user('u' + index, text.repeat(12_000)),
        a.fixtures.assistant('a' + index, '已经记录。'),
      ]).flat())
      const short = a.compression.planCompression(rounds.slice(0, 1), undefined, connection)
      const long = a.compression.planCompression(rounds, undefined, connection)
      return { short: short.near, long: long.near, unknown: long.limit === undefined, tooLarge: long.currentTooLarge }
    })
    assert.deepEqual(result, { short: false, long: true, unknown: true, tooLarge: false })
  })

  await run('compression retries transient transport failures and honors the service retry delay', async (page) => {
    const result = await page.evaluate(async () => {
      const a = window.__audit
      const mock = Symbol('compression-fixture')
      const url = 'https://retry-fixture.invalid/v1'
      const model = 'summary-test'
      const profile = { ...a.providers.emptyProfile(), url, model, protocol: 'anthropic' }
      const note = '地点改为东仓，明天交货。'
      const rounds = [[a.fixtures.user('u', '明天在东仓交货。'.repeat(600)), a.fixtures.assistant('a', '收到')]]
      const delays = []
      let calls = 0
      let balanceCalls = 0
      const originalFetch = window.fetch
      const originalTimeout = window.setTimeout
      window.setTimeout = (callback, duration, ...args) => {
        if (duration === 7000 || duration === 6000) {
          delays.push(duration)
          return originalTimeout(callback, 0, ...args)
        }
        return originalTimeout(callback, duration, ...args)
      }
      const generate = () => a.compression.generateContextSummary(
        { kind: 'custom', profile, model }, rounds, undefined, { start: 0, end: 1 },
        new AbortController().signal, { sessionId: 'retry-summary', progress() {}, async record() {} },
      )
      let summary, balance
      try {
        window.fetch = async (address, init) => {
          if (!String(address).startsWith(url)) return originalFetch(address, init)
          calls++
          if (calls === 1) return Response.json({}, { status: 429, headers: { 'Retry-After': '7' } })
          if (calls === 2) return Response.json({}, { status: 503 })
          return a.response(note)
        }
        summary = (await generate()).text
        window.fetch = async (address, init) => {
          if (!String(address).startsWith(url)) return originalFetch(address, init)
          balanceCalls++
          return Response.json({ error: { code: 'insufficient_quota', message: String(mock) } }, { status: 429 })
        }
        try {
          await generate()
        } catch (error) {
          balance = a.compression.describeCompressionFailure(error).key
        }
      } finally {
        window.fetch = originalFetch
        window.setTimeout = originalTimeout
      }
      return { summary, calls, delays, balance, balanceCalls }
    })
    assert.match(result.summary, /东仓/)
    assert.equal(result.calls, 3)
    assert.deepEqual(result.delays, [7000, 6000])
    assert.equal(result.balanceCalls, 1)
    assert.equal(result.balance, 'compressionFailedBalance')
  })

  await run(
    'compression uses the official GLM-5.3 reasoning controls for its selected protocol',
    async (page) => {
      const scenarios = await page.evaluate(async () => {
        const a = window.__audit
        const original = window.fetch
        const results = []
        for (const [model, url, protocol] of [
          ['glm-5.3', 'https://open.bigmodel.cn/api/paas/v4', 'openai'],
          ['glm-5.3-flash', 'https://open.bigmodel.cn/api/coding/paas/v4', 'openai'],
          ['glm-5.3-flashx', 'https://api.z.ai/api/paas/v4', 'openai'],
          ['glm-5.3', 'https://open.bigmodel.cn/api/v1', 'responses'],
          ['glm-5.3', 'https://open.bigmodel.cn/api/anthropic/v1', 'anthropic'],
          ['glm-5.3', 'https://proxy-glm-fixture.invalid/v1', 'openai'],
        ]) {
          const profile = {
            ...a.providers.emptyProfile(),
            url,
            model,
            models: [model],
            protocol,
            apiKey: 'test-glm-summary-fixture',
            stream: false,
            modelSettings: {
              [model]: { reasoningAdapter: protocol === 'anthropic' ? 'anthropic' : 'thinking' },
            },
          }
          const rounds = [
            [
              a.fixtures.user('user', '地点已改为新东仓。'.padEnd(2200, '核')),
              a.fixtures.assistant('assistant', '已通知发货人员。'),
            ],
          ]
          const payloads = []
          const note = '地点改为新东仓，已通知发货人员。'
          let summary, failure
          window.fetch = async (address, init) => {
            if (!String(address).startsWith(url)) {
              return original(address, init)
            }
            const body = JSON.parse(init.body)
            payloads.push({
              thinking: body.thinking?.type,
              effort: body.reasoning_effort,
              responseEffort: body.reasoning?.effort,
              protocolEffort: body.output_config?.effort,
            })
            if (protocol === 'anthropic') {
              return a.response(note)
            }
            if (protocol === 'responses') {
              return Response.json({
                status: 'completed',
                output: [{ type: 'message', content: [{ type: 'output_text', text: note }] }],
              })
            }
            return Response.json({
              choices: [{ message: { content: note }, finish_reason: 'stop' }],
            })
          }
          try {
            summary = await a.compression.generateContextSummary(
              { kind: 'custom', profile, model },
              rounds,
              undefined,
              { start: 0, end: 1 },
              new AbortController().signal,
              { sessionId: crypto.randomUUID(), progress: () => {}, record: async () => {} }
            )
          } catch (error) {
            failure = error.localMessage?.key ?? error.message
          } finally {
            window.fetch = original
          }
          results.push({ model, protocol, url, payloads, failure, text: summary?.text })
        }
        return results
      })
      for (const scenario of scenarios) {
        assert.equal(scenario.failure, undefined, JSON.stringify(scenario))
        assert.match(scenario.text, /新东仓/)
        assert.equal(scenario.payloads.length, 1)
      }
      assert.deepEqual(
        scenarios.map(({ payloads: [payload] }) => payload),
        [
          {
            thinking: 'enabled',
            effort: 'low',
            responseEffort: undefined,
            protocolEffort: undefined,
          },
          {
            thinking: 'enabled',
            effort: 'low',
            responseEffort: undefined,
            protocolEffort: undefined,
          },
          {
            thinking: 'enabled',
            effort: 'low',
            responseEffort: undefined,
            protocolEffort: undefined,
          },
          {
            thinking: undefined,
            effort: undefined,
            responseEffort: 'low',
            protocolEffort: undefined,
          },
          {
            thinking: undefined,
            effort: undefined,
            responseEffort: undefined,
            protocolEffort: undefined,
          },
          {
            thinking: 'disabled',
            effort: undefined,
            responseEffort: undefined,
            protocolEffort: undefined,
          },
        ]
      )
    }
  )

  await run(
    'compression uses verified large windows while respecting the selected output cap',
    async (page) => {
      const scenarios = await page.evaluate(async () => {
        const a = window.__audit
        const f = a.fixtures
        const original = window.fetch
        const facts = {
          0: '记录编号 QS-281，最初地点为旧北仓。',
          38: '试验压差为 16.5 kPa。',
          77: '地点修正为新东仓，旧北仓作废。',
          119: '交付日期为 2026-12-11，签字人仍未定。',
        }
        const question = '请复核地点、压差和交付日期。'
        const results = []
        for (const scenario of [
          { name: 'DeepSeek Flash', model: 'deepseek-flash', total: 1_048_576, size: 120 },
          { name: 'MiMo Flash', model: 'mimo-v2.6-flash', total: 1_000_000, size: 120 },
          { name: 'declared 500K input', model: 'test-model', input: 500_000, size: 120 },
          { name: 'capped output', model: 'test-model', input: 500_000, size: 25, output: 4096 },
          { name: 'smaller gateway', model: 'test-model', input: 500_000, total: 8192, size: 9 },
        ]) {
          const { name, model, size, total, input, output = 32_768 } = scenario
          const official = name === 'DeepSeek Flash'
          const url =
            name === 'MiMo Flash'
              ? 'https://token-plan-cn.xiaomimimo.com/v1'
              : 'https://large-window-fixture.invalid/v1'
          a.settings.setAutoCompress(false)
          a.settings.setThinking(false)
          a.settings.setSearch(false)
          if (official) {
            a.settings.setApiKey('test-large-window-fixture')
          } else {
            a.providers.saveProvider(
              {
                ...a.providers.emptyProfile(),
                name,
                url,
                model,
                models: [model],
                apiKey: 'test-large-window-fixture',
                protocol: 'openai',
                stream: false,
                ...(input && { contextWindows: { [model]: input } }),
                modelSettings: {
                  [model]: {
                    stream: false,
                    maxOutputTokens: output,
                    ...(input && { contextWindowKind: 'input' }),
                  },
                },
              },
              true
            )
          }
          const id = crypto.randomUUID()
          const file = {
            id: id + '-file',
            serverId: null,
            name: '原件.txt',
            mimeType: 'text/plain',
            size: 8,
          }
          const filler = '本段记录待交接资料的工作过程，按既定步骤检查。'.repeat(220)
          const messages = Array.from({ length: size + 4 }, (_, index) => {
            const reference = 'WIDE-' + index.toString().padStart(3, '0')
            const content =
              index < size
                ? `${reference}|${facts[index] ?? '该项材料已核对。'}\n` +
                  filler.slice(0, total === 8192 ? 3000 : 4200)
                : `RECENT-ORIGINAL-${index}`
            return [
              f.user(id + '-u-' + index, content, { files: index === 0 ? [file] : [] }),
              f.assistant(id + '-a-' + index, '留存交接记录。'),
            ]
          }).flat()
          await a.seed(
            [f.session({ id, messages })],
            [{ id: file.id, blob: new Blob(['original']) }]
          )
          const requests = []
          const replies = []
          window.fetch = async (address, init) => {
            if (
              official ? !String(address).endsWith('/messages') : !String(address).startsWith(url)
            ) {
              return original(address, init)
            }
            const body = JSON.parse(init.body)
            const material = a.readCompressionInput(body)
            if (!material) {
              replies.push(JSON.stringify(body.messages))
            }
            const excerpt = material?.conversation_excerpt
            const source = excerpt ?? material?.summaries.join('\n') ?? ''
            const notes = source.match(/WIDE-\d{3}\|[^\n]+/g)?.join('\n') ?? '可以继续核对。'
            const inputTokens =
              a.compression.estimatedTokens(JSON.stringify(material ?? body.messages)) + 320
            const outputTokens = a.compression.estimatedTokens(notes)
            const cap = body.max_tokens ?? body.max_completion_tokens
            const rejected = Boolean(total && inputTokens + cap > total)
            if (material) {
              const system =
                body.system ?? body.messages.find(({ role }) => role === 'system')?.content
              requests.push({
                phase: excerpt ? 'leaf' : 'merge',
                chars: excerpt?.length ?? 0,
                inputTokens,
                cap,
                target: Number(/Aim for (\d+) tokens\./.exec(String(system))?.[1]),
                rejected,
              })
            }
            if (rejected) {
              return Response.json(
                { error: { message: `Maximum context length is ${total} tokens.` } },
                { status: 400 }
              )
            }
            return official
              ? a.response(notes, {
                  input_tokens: inputTokens,
                  output_tokens: outputTokens,
                  cache_creation_input_tokens: 0,
                  cache_read_input_tokens: 0,
                })
              : Response.json({
                  choices: [{ message: { content: notes }, finish_reason: 'stop' }],
                  usage: { prompt_tokens: inputTokens, completion_tokens: outputTokens },
                })
          }
          try {
            const failure = await a.store.compressSession(id).then(
              () => undefined,
              (error) => error.localMessage?.key ?? error.message
            )
            const saved = await a.db.loadSession(id)
            if (!failure && name !== 'smaller gateway') {
              a.drafts.setDraftText(id, question)
              a.store.sendMessage(id)
              await a.waitIdle()
            }
            const final = await a.db.loadSession(id)
            results.push({
              ...scenario,
              failure,
              requests,
              replies: replies.length,
              replyReady: final.messages.at(-1)?.status === 'done',
              factsSaved: Object.values(facts)
                .slice(0, size < 39 ? 1 : 4)
                .every((fact) => saved.contextSummary?.text.includes(fact)),
              originalsSaved: messages.every((message, index) => {
                const current = final.messages[index]
                return (
                  message.id === current.id &&
                  (message.role === 'user'
                    ? message.content === current.content &&
                      JSON.stringify(message.files) === JSON.stringify(current.files)
                    : JSON.stringify(message.blocks) === JSON.stringify(current.blocks))
                )
              }),
              fileSaved: (await (await a.db.loadFile(file.id)).text()) === 'original',
              factsSent: Object.values(facts)
                .slice(0, size < 39 ? 1 : 4)
                .every((fact) => replies[0]?.includes(fact)),
              recentSent: [0, 1, 2, 3].every((index) =>
                replies[0]?.includes(`RECENT-ORIGINAL-${size + index}`)
              ),
              covered: saved.contextSummary?.coveredRounds,
              retained: saved.contextSummary?.retainedRanges ?? [],
              history: saved.contextSummary?.historyEstimate,
              charges: saved.compressionUsage?.length,
            })
          } finally {
            window.fetch = original
          }
        }
        return results
      })
      const metrics = []
      for (const result of scenarios) {
        const { name, size, requests } = result
        const leaves = requests.filter(({ phase, rejected }) => phase === 'leaf' && !rejected)
        const biggest = Math.max(...leaves.map(({ inputTokens }) => inputTokens))
        metrics.push({ name, biggest, leaves: leaves.length, calls: requests.length })
        assert.equal(result.failure, undefined, JSON.stringify(result))
        assert.equal(result.covered, size, JSON.stringify(result))
        assert.deepEqual(result.retained, [])
        assert.equal(result.charges, requests.filter(({ rejected }) => !rejected).length)
        assert.ok(result.factsSaved && result.originalsSaved && result.fileSaved, name)
        assert.ok(result.history.after < result.history.before, name)
        if (name !== 'smaller gateway') {
          assert.ok(result.replyReady && result.factsSent && result.recentSent, name)
          assert.equal(result.replies, 1, name)
        }
        assert.ok(
          requests.every(({ cap, target }) => cap <= (result.output ?? 32_768) && target < cap),
          name
        )
        assert.ok(
          leaves.every(({ chars }) => chars <= 1024 * 1024),
          name
        )
        if (result.input)
          assert.ok(
            leaves.every(({ inputTokens }) => inputTokens < result.input),
            name
          )
        if (result.total)
          assert.ok(
            leaves.every(({ inputTokens, cap }) => inputTokens + cap <= result.total),
            name
          )
        if (name === 'smaller gateway') {
          assert.equal(requests.filter(({ rejected }) => rejected).length, 1)
        } else if (name === 'capped output') {
          assert.ok(biggest < 42_000, JSON.stringify(metrics))
        } else {
          assert.ok(result.history.before > 500_000)
        }
      }
      assert.ok(
        metrics.slice(0, 3).every(({ biggest, leaves }) => biggest >= 220_000 && leaves === 3),
        JSON.stringify(metrics)
      )
    }
  )

  await run(
    'compression audit verifies missing SSE endings through one non-streaming retry',
    async (page) => {
      const observations = await page.evaluate(async () => {
        const a = window.__audit
        const f = a.fixtures
        const model = 'audit-fixture'
        const profile = {
          ...a.providers.emptyProfile(),
          id: 'custom-audit-fixture',
          revision: 'fixture-revision',
          url: 'https://compression-audit-fixture.invalid/v1',
          model,
          models: [model],
          protocol: 'openai',
          apiKey: 'synthetic-credentials',
          stream: true,
          contextWindows: { [model]: 8192 },
          modelSettings: { [model]: { stream: true, maxOutputTokens: 1400 } },
          headers: { accept: 'text/event-stream' },
          extraBody: { stream: true, stream_options: { include_usage: true }, stop: ['early'] },
        }
        const connection = { kind: 'custom', model, profile }
        const bad = 'UNVERIFIED_FRAGMENT'
        const makeSSE = (frames, tail = '') =>
          new Response(
            frames
              .map(
                (frame) =>
                  'data: ' + (typeof frame === 'string' ? frame : JSON.stringify(frame)) + '\n\n'
              )
              .join('') + tail,
            { headers: { 'content-type': 'text/event-stream' } }
          )
        const original = window.fetch
        const results = []
        for (const mode of [
          'compatible',
          'unsupported',
          'partial',
          'malformed',
          'trailing',
          'refusal',
          'length',
          'cancel',
        ]) {
          const controller = new AbortController()
          const rounds = ['SOURCE-A', 'SOURCE-B', 'SOURCE-C']
            .map((label, index) => [
              f.user('u-' + index, (label + ' 复核原始登记资料。').padEnd(3500, '核')),
              f.assistant('a-' + index, '完成后按交接清单执行。'),
            ])
            .slice(
              0,
              ['malformed', 'trailing', 'refusal', 'length', 'cancel'].includes(mode) ? 1 : 3
            )
          const calls = []
          const charges = []
          const checkpoints = []
          const usage = { prompt_tokens: 4200, completion_tokens: 30 }
          let summary, failure
          window.fetch = async (url, init) => {
            if (!String(url).startsWith(profile.url)) return original(url, init)
            const body = JSON.parse(init.body)
            const input = a.readCompressionInput(body)
            const material = input.conversation_excerpt ?? input.summaries.join('\n')
            const note =
              Array.from(new Set(material.match(/SOURCE-[ABC]/g) ?? [])).join(' ') + ' 已核对。'
            const headers = new Headers(init.headers)
            calls.push({
              stream: body.stream,
              options: Object.hasOwn(body, 'stream_options'),
              accept: headers.get('accept'),
              authSame: headers.get('authorization') === 'Bearer synthetic-credentials',
              model: body.model,
              budget: body.max_tokens,
              system: body.messages[0].content,
              serialized: JSON.stringify(input),
              source: material.match(/SOURCE-[ABC]/g) ?? [],
            })
            if (!body.stream) {
              if (mode === 'cancel') {
                return new Promise((_, reject) =>
                  init.signal.addEventListener('abort', () => reject(init.signal.reason), {
                    once: true,
                  })
                )
              }
              if (mode === 'unsupported') {
                return makeSSE([{ choices: [{ delta: { content: bad } }], usage }])
              }
              if (mode === 'partial') {
                return Response.json(
                  { error: { message: 'This route only supports streaming' } },
                  { status: 400 }
                )
              }
              return Response.json({
                choices: [{ message: { content: note }, finish_reason: 'stop' }],
                usage,
              })
            }
            if (mode === 'malformed')
              return makeSSE([{ choices: [{ delta: { content: bad } }] }, '{invalid json'])
            if (mode === 'trailing')
              return makeSSE(
                [{ choices: [{ delta: { content: bad } }], usage }],
                'data: {"choices"'
              )
            if (
              mode === 'length' ||
              mode === 'refusal' ||
              (mode === 'partial' &&
                material.startsWith('\n[User') &&
                material.includes('SOURCE-A'))
            ) {
              return makeSSE([
                {
                  choices: [
                    {
                      delta: { content: mode === 'partial' ? note : bad },
                      finish_reason:
                        mode === 'length'
                          ? 'length'
                          : mode === 'refusal'
                            ? 'content_filter'
                            : 'stop',
                    },
                  ],
                  usage,
                },
              ])
            }
            return makeSSE([{ choices: [{ delta: { content: bad } }], usage }])
          }
          try {
            let pending
            if (mode === 'cancel') {
              const mocked = window.fetch
              window.fetch = async (url, init) => {
                if (String(url).startsWith(profile.url) && JSON.parse(init.body).stream === false) {
                  const promise = mocked(url, init)
                  queueMicrotask(() => controller.abort())
                  return promise
                }
                return mocked(url, init)
              }
            }
            pending = a.compression.generateContextSummary(
              connection,
              rounds,
              undefined,
              { start: 0, end: rounds.length },
              controller.signal,
              {
                sessionId: crypto.randomUUID(),
                progress: () => {},
                record: async (charge, checkpoint) => {
                  if (charge) charges.push(charge.requestId)
                  if (checkpoint) checkpoints.push(checkpoint)
                },
              }
            )
            summary = await pending
          } catch (error) {
            failure = error.localMessage?.key ?? error.name
          } finally {
            window.fetch = original
          }
          const final = checkpoints.at(-1)
          results.push({
            mode,
            failure,
            calls,
            charges: charges.length,
            uniqueCharges: new Set(charges).size,
            summary,
            retained:
              summary && a.compression.uncompressedRounds(rounds, summary).map(([user]) => user.id),
            contaminated:
              JSON.stringify(checkpoints).includes(bad) || (summary?.text.includes(bad) ?? false),
            preference: final?.summaryTransport,
          })
        }
        return results
      })
      for (const result of observations) {
        assert.equal(result.contaminated, false, result.mode)
        assert.equal(result.uniqueCharges, result.charges, result.mode)
      }
      const byMode = Object.fromEntries(observations.map((result) => [result.mode, result]))
      const compatible = byMode.compatible
      assert.equal(compatible.summary.coveredRounds, 3)
      assert.equal(compatible.preference, 'non-streaming')
      assert.equal(compatible.calls[0].stream, true)
      assert.equal(compatible.calls[0].accept, 'text/event-stream')
      assert.ok(
        compatible.calls
          .slice(1)
          .every((call) => !call.stream && !call.options && call.accept === 'application/json')
      )
      assert.ok(compatible.calls.every((call) => call.model === 'audit-fixture' && call.authSame))
      for (const field of ['budget', 'serialized', 'system']) {
        assert.equal(compatible.calls[0][field], compatible.calls[1][field])
      }
      assert.equal(compatible.charges, compatible.calls.length)
      assert.deepEqual(
        byMode.unsupported.calls.map(({ stream }) => stream),
        [true, false]
      )
      assert.equal(byMode.unsupported.failure, 'compressionFailedMissingTerminal')
      assert.equal(byMode.unsupported.preference, 'unavailable')
      assert.equal(byMode.unsupported.charges, 2)
      assert.equal(byMode.unsupported.summary, undefined)
      assert.deepEqual(
        byMode.partial.calls.map(({ stream }) => stream),
        [true, true, false]
      )
      assert.match(byMode.partial.summary.text, /SOURCE-A/)
      assert.deepEqual(byMode.partial.retained, ['u-1', 'u-2'])
      assert.equal(byMode.partial.charges, 2)
      assert.equal(byMode.refusal.failure, 'compressionFailedRefused')
      assert.equal(byMode.length.failure, 'compressionFailedOutput')
      for (const mode of ['malformed', 'trailing', 'refusal', 'length']) {
        assert.ok(
          byMode[mode].calls.every(({ stream }) => stream),
          mode
        )
        assert.equal(byMode[mode].summary, undefined, mode)
      }
      assert.equal(byMode.cancel.failure, 'AbortError')
      assert.deepEqual(
        byMode.cancel.calls.map(({ stream }) => stream),
        [true, false]
      )
      assert.equal(byMode.cancel.charges, 1)
      assert.equal(byMode.cancel.summary, undefined)
    }
  )

  await run(
    'compression manual retry rechecks a recovered transport without paying for saved leaves again',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        const f = a.fixtures
        const model = 'transport-retry-fixture'
        const profile = {
          ...a.providers.emptyProfile(), id: 'retry-transport', revision: 'same-route', model,
          url: 'https://retry-transport.invalid/v1', protocol: 'openai', stream: true,
          contextWindows: { [model]: 8192 },
          modelSettings: { [model]: { stream: true, maxOutputTokens: 1400 } },
        }
        const connection = { kind: 'custom', model, profile }
        const rounds = ['ORIGINAL-A', 'ORIGINAL-B', 'ORIGINAL-C'].map((tag, index) => [
          f.user('retry-source-' + index, `${tag} 原交接事项。`.padEnd(3900, '核')),
          f.assistant('retry-reply-' + index, '交接事项已记录。'),
        ])
        const calls = []
        const original = window.fetch
        let recovered = false
        let checkpoint
        const usage = { prompt_tokens: 4000, completion_tokens: 22 }
        window.fetch = async (url, init) => {
          if (!String(url).startsWith(profile.url)) return original(url, init)
          const body = JSON.parse(init.body)
          const input = a.readCompressionInput(body)
          const material = input.conversation_excerpt ?? input.summaries.join('\n')
          const tags = material.match(/ORIGINAL-[ABC]/g) ?? []
          calls.push({ leaf: Boolean(input.conversation_excerpt), stream: body.stream, tags })
          const verified = recovered || (tags.length === 1 && tags[0] === 'ORIGINAL-A')
          const text = verified ? tags.join(' ') + ' 已确认交接。' : '不应该采用的半段摘要'
          if (!body.stream) {
            return Response.json({ choices: [{ message: { content: text }, ...(verified && { finish_reason: 'stop' }) }], usage })
          }
          const frame = { choices: [{ delta: { content: text }, ...(verified && { finish_reason: 'stop' }) }], usage }
          return new Response('data: ' + JSON.stringify(frame) + '\n\n', { headers: { 'content-type': 'text/event-stream' } })
        }
        const run = (checkpoint, retryRetained, record) => a.compression.generateContextSummary(
          connection, rounds, undefined, { start: 0, end: rounds.length }, new AbortController().signal,
          { sessionId: 'transport-retry-fixture', checkpoint, retryRetained, progress: () => {}, record }
        )
        try {
          const partial = await run(undefined, true, async (_, state) => { if (state) checkpoint = state })
          const stoppedAt = calls.length
          recovered = true
          await run(checkpoint, false, async () => {})
          const autoCalls = calls.length - stoppedAt
          const complete = await run(checkpoint, true, async () => {})
          return { partial, complete, autoCalls, manual: calls.slice(stoppedAt + autoCalls), preference: checkpoint.summaryTransport }
        } finally {
          window.fetch = original
        }
      })
      assert.equal(result.preference, 'unavailable')
      assert.match(result.partial.text, /ORIGINAL-A/)
      assert.doesNotMatch(result.partial.text, /不应该采用/)
      assert.equal(result.autoCalls, 0)
      assert.equal(result.complete.coveredRounds, 3)
      assert.deepEqual(result.complete.retainedRanges ?? [], [])
      assert.ok(result.manual[0].stream)
      assert.deepEqual(result.manual.filter(({ leaf }) => leaf).flatMap(({ tags }) => tags), ['ORIGINAL-B', 'ORIGINAL-C'])
    }
  )

  await run(
    'compression audit sizes unknown windows sensibly and adapts to smaller gateways',
    async (page) => {
      const results = await page.evaluate(async () => {
        const a = window.__audit
        const f = a.fixtures
        const model = 'unknown-model'
        const profile = {
          ...a.providers.emptyProfile(),
          id: 'custom-unknown-audit',
          revision: 'fixture-revision',
          url: 'https://unknown-audit-fixture.invalid/v1',
          model,
          models: [model],
          protocol: 'openai',
          stream: false,
          modelSettings: { [model]: { stream: false, maxOutputTokens: 4096 } },
        }
        const connection = { kind: 'custom', profile, model }
        const fixtures = [
          { size: 100, usage: 'none' },
          { size: 200, usage: 'none' },
          { size: 100, usage: 'low' },
          { size: 200, usage: 'credible' },
          { size: 12, usage: 'credible', limit: 8192, numeric: true },
          { size: 8, usage: 'credible', limit: 4096, numeric: false },
        ]
        const outcomes = []
        const original = window.fetch
        for (const scenario of fixtures) {
          const rounds = Array.from({ length: scenario.size }, (_, index) => {
            const label = 'TURN-' + index.toString().padStart(3, '0')
            const content = (label + ' 材料记录。\n' + '已检查。'.repeat(575)).padEnd(
              4000,
              ' Data '
            )
            return [f.user('u-' + index, content), f.assistant('a-' + index, '已保存交接记录。')]
          })
          const calls = []
          let last, summary, failure
          window.fetch = async (url, init) => {
            if (!String(url).startsWith(profile.url)) return original(url, init)
            const body = JSON.parse(init.body)
            const input = a.readCompressionInput(body)
            const material = input.conversation_excerpt ?? input.summaries.join('\n')
            const inputTokens = a.compression.estimatedTokens(JSON.stringify(input)) + 320
            const exceed = Boolean(scenario.limit && inputTokens + body.max_tokens > scenario.limit)
            calls.push({
              phase: input.summaries ? 'merge' : 'leaf',
              inputTokens,
              output: body.max_tokens,
              exceed,
            })
            if (exceed) {
              return Response.json(
                {
                  error: {
                    message: scenario.numeric
                      ? 'Maximum context length is 8192 tokens.'
                      : 'Input is too long for this model.',
                  },
                },
                { status: 400 }
              )
            }
            const tags = Array.from(new Set(material.match(/TURN-\d+/g) ?? []))
            const note = tags.join(' ') || '早期材料已核对。'
            const usage =
              scenario.usage === 'none'
                ? undefined
                : {
                    prompt_tokens: scenario.usage === 'low' ? 20 : inputTokens,
                    completion_tokens: a.compression.estimatedTokens(note),
                  }
            return Response.json({
              choices: [{ message: { content: note }, finish_reason: 'stop' }],
              usage,
            })
          }
          try {
            summary = await a.compression.generateContextSummary(
              connection,
              rounds,
              undefined,
              { start: 0, end: rounds.length },
              new AbortController().signal,
              {
                sessionId: crypto.randomUUID(),
                progress: () => {},
                record: async (_, checkpoint) => {
                  if (checkpoint) last = checkpoint
                },
              }
            )
          } catch (error) {
            failure = error.localMessage?.key
          } finally {
            window.fetch = original
          }
          outcomes.push({
            ...scenario,
            calls,
            failure,
            summary,
            window: last?.windowTokens,
            inferred: last?.inferredContextLimit,
            reported: last?.learnedContextLimit,
          })
        }
        return { estimate: a.compressionBudget.compressionWindowEstimate(connection), outcomes }
      })
      assert.deepEqual(results.estimate, { estimated: true, windowTokens: 32768 })
      for (const scenario of results.outcomes) {
        assert.equal(
          scenario.failure,
          undefined,
          JSON.stringify({ ...scenario, summary: undefined })
        )
        assert.equal(scenario.summary.coveredRounds, scenario.size)
        assert.deepEqual(scenario.summary.retainedRanges ?? [], [])
        assert.ok(scenario.calls.every(({ output }) => output <= 4096))
        assert.match(scenario.summary.text, /TURN-000/)
        assert.ok(
          scenario.summary.text.includes('TURN-' + (scenario.size - 1).toString().padStart(3, '0'))
        )
        if (scenario.limit) {
          const rejected = scenario.calls.filter(({ exceed }) => exceed)
          assert.ok(rejected.length >= 1 && rejected.length <= 4, JSON.stringify(scenario.calls))
          assert.equal(scenario.reported, scenario.numeric ? scenario.limit : undefined)
          assert.equal(scenario.inferred === undefined, scenario.numeric)
          const good = scenario.calls.filter(({ exceed }) => !exceed)
          assert.ok(good.every(({ inputTokens, output }) => inputTokens + output <= scenario.limit))
        } else {
          assert.ok(
            scenario.calls.length < scenario.size / 5,
            scenario.size + '/' + scenario.usage + ': ' + scenario.calls.length
          )
          assert.ok(
            scenario.calls[0].inputTokens >= 16_000 && scenario.calls[0].inputTokens < 32_768
          )
          assert.ok(scenario.calls[0].output < 4096)
        }
      }
    }
  )
}
