import assert from 'node:assert/strict'

export const runCompressionOutputCases = async (run) => {
  for (const mode of [
    'official Flash',
    'large custom window',
    'small custom window',
    'unknown custom window',
    'reported output cap',
    'unquantified output rejection',
    'reported context rejection',
    'all output truncated',
  ]) {
    await run('compression headroom handles six mixed Chinese turns with ' + mode, async (page) => {
      const result = await page.evaluate(async (mode) => {
        const a = window.__audit
        const f = a.fixtures
        const id = crypto.randomUUID()
        const custom = mode.includes('custom window')
        const small = mode === 'small custom window'
        const unknown = mode === 'unknown custom window'
        const userCap = small ? 512 : 4096
        const host = 'https://compression-fixture.invalid/v1'
        const model = custom ? 'capacity-fixture' : 'deepseek-flash'
        a.settings.setThinking(false)
        a.settings.setSearch(false)
        a.settings.setAutoCompress(false)
        if (custom) {
          a.providers.saveProvider(
            {
              ...a.providers.emptyProfile(),
              name: 'Synthetic capacity test',
              url: host,
              model,
              models: [model],
              protocol: 'openai',
              stream: false,
              contextWindows: unknown ? undefined : { [model]: small ? 8192 : 32768 },
              modelSettings: { [model]: { maxOutputTokens: userCap } },
            },
            true
          )
        } else {
          a.settings.setApiKey('fixture-only')
        }
        const facts = [
          ['X101', 1289, '交接件 QS-281，负责人姓杨，原定旧北仓。'],
          ['X102', 968, '压差为 16.5 kPa，首批 14 箱。'],
          ['X103', 290, '初填日期 2026-12-04。'],
          ['X104', 2105, '修正地点为新东仓，旧北仓作废。'],
          ['X105', 2283, '最终日期为 2026-12-11。'],
          ['X106', 1462, '签字人没有确定。'],
        ]
        const rounds = facts.map(([tag, chars, fact], index) => {
          const createdAt = Date.UTC(2026, 10, 26, 12, index)
          const begin = tag + '。' + fact + '\n'
          const reply = tag + '。确认按变更记录执行。'
          const length =
            (small ? Math.floor(chars * 0.49) : chars) -
            begin.length -
            reply.length -
            ('\n[User · ' + new Date(createdAt).toJSON() + ']\n\n[Assistant]\n').length
          const zh = '所列结果均已审核。\n'
          const mixed = '    ' + tag + ' [Checked inventory or routing code] 核对登记资料。\n'
          const chinese = Math.floor(length * 0.25)
          const filler =
            zh.repeat(Math.ceil(chinese / zh.length)).slice(0, chinese) +
            mixed.repeat(Math.ceil((length - chinese) / mixed.length)).slice(0, length - chinese)
          return [
            f.user('old-u-' + index, begin + filler, { createdAt }),
            f.assistant('old-a-' + index, reply),
          ]
        })
        const recent = Array.from({ length: 4 }, (_, index) => [
          f.user('recent-u-' + index, 'RECENT_ORIGINAL_' + index),
          f.assistant('recent-a-' + index, '保留最近原话 ' + index),
        ])
        const expectedQuestion = '待发问题：请核对新的前往地点、日期及单位。'
        const stagePending = mode === 'official Flash'
        const messages = [...rounds, ...recent].flat()
        if (stagePending) {
          messages.push(
            f.user('now-q', expectedQuestion),
            f.assistant('now-a', '', {
              status: 'error',
              error: {
                kind: 'http',
                status: 400,
                message: '',
                localMessage: { key: 'replyContextTooLong' },
              },
            })
          )
        }
        await a.seed([f.session({ id, messages })])
        const wrong = 'TRUNCATED_TEXT_MUST_NOT_BE_APPLIED'
        const ordinary = window.fetch
        const calls = []
        const answers = []
        const make = (content, usage, stop) =>
          custom
            ? Response.json({
                model,
                usage: {
                  prompt_tokens: usage.input_tokens,
                  completion_tokens: usage.output_tokens,
                },
                choices: [
                  {
                    message: { content },
                    finish_reason: stop === 'max_tokens' ? 'length' : 'stop',
                  },
                ],
              })
            : a.response(content, usage, stop)
        try {
          window.fetch = async (url, init) => {
            if (!String(url).startsWith(host) && !String(url).endsWith('/messages')) {
              return ordinary(url, init)
            }
            const body = JSON.parse(init.body)
            const input = a.readCompressionInput(body)
            const outputTokens = body.max_completion_tokens ?? body.max_tokens
            if (!input) {
              answers.push({
                budget: outputTokens,
                stored: Boolean((await a.db.loadSession(id)).contextSummary),
                messages: JSON.stringify(body.messages),
              })
              return make(
                '可继续核查。新东仓，日期 2026-12-11，压差 16.5 kPa。',
                {
                  input_tokens: 250,
                  output_tokens: 40,
                  cache_creation_input_tokens: 0,
                  cache_read_input_tokens: 0,
                },
                'end_turn'
              )
            }
            const phase = input.summaries ? 'merge' : 'leaf'
            const text = input.conversation_excerpt ?? input.summaries.join('\n')
            const system =
              body.system ?? body.messages.find(({ role }) => role === 'system')?.content
            const target = Number(/Aim for (\d+) tokens\./.exec(String(system))?.[1])
            const matching = facts.filter(([tag]) => text.includes(tag))
            const inputTokens =
              phase === 'leaf' && text.length === 8397
                ? 4735
                : Math.ceil(a.compression.estimatedTokens(JSON.stringify(input)) * 0.9 + 260)
            const call = {
              phase,
              chars: text.length,
              outputTokens,
              target,
              inputTokens,
              result: '',
            }
            calls.push(call)
            if (mode === 'reported output cap' && outputTokens > 1024) {
              call.result = 'output parameter'
              return Response.json(
                {
                  error: {
                    message: "'max_tokens' cannot exceed 1024; context window is 32768 tokens",
                  },
                },
                { status: 400 }
              )
            }
            if (mode === 'unquantified output rejection' && outputTokens > 2048) {
              call.result = 'output parameter'
              return Response.json(
                { error: { message: 'Invalid max_tokens parameter' } },
                { status: 400 }
              )
            }
            if (mode === 'reported context rejection' && inputTokens + outputTokens > 8192) {
              call.result = 'input'
              return Response.json(
                {
                  error: {
                    message:
                      'Maximum context length is 8192 tokens. You requested ' +
                      (inputTokens + outputTokens) +
                      ' tokens.',
                  },
                },
                { status: 400 }
              )
            }
            const hardTurn = matching.some(([tag]) =>
              ['X101', 'X102', 'X104', 'X105'].includes(tag)
            )
            const required =
              mode === 'all output truncated'
                ? Infinity
                : mode === 'reported output cap'
                  ? 650
                  : small
                    ? 330
                    : unknown
                      ? 720
                      : hardTurn
                        ? 1200
                        : 190
            const usable = outputTokens >= (phase === 'merge' ? Math.min(required, 530) : required)
            call.result = usable ? 'end_turn' : 'max_tokens'
            const content = usable
              ? matching.map(([tag, , fact]) => tag + '。' + fact).join('\n') || '记录已经核对。'
              : wrong
            return make(
              content,
              {
                input_tokens: inputTokens,
                output_tokens: usable ? Math.ceil(content.length * 0.6) : outputTokens,
                cache_creation_input_tokens: 0,
                cache_read_input_tokens: 0,
              },
              call.result
            )
          }
          let error
          if (stagePending) {
            a.store.retryContextReply(id, 'now-a', 'compress')
            await a.waitIdle()
          } else {
            error = await a.store.compressSession(id).then(
              () => null,
              (failure) => failure.localMessage?.key
            )
          }
          const saved = await a.db.loadSession(id)
          if (!stagePending && !error) {
            a.drafts.setDraftText(id, expectedQuestion)
            a.store.sendMessage(id)
            await a.waitIdle()
          }
          const final = await a.db.loadSession(id)
          const last = final.messages.at(-1)
          const { events } = await a.diagnostics.readDiagnosticLogs()
          return {
            error,
            calls,
            answers,
            expectedQuestion,
            wrong,
            facts: facts.map(([tag]) => tag),
            userCap,
            summary: final.contextSummary,
            originalUnchanged: final.messages.slice(0, 12).every((message, index) => {
              const original = messages[index]
              return (
                original.id === message.id &&
                original.createdAt === message.createdAt &&
                (original.role === 'user'
                  ? original.content === message.content &&
                    JSON.stringify(original.files) === JSON.stringify(message.files)
                  : JSON.stringify(original.blocks) === JSON.stringify(message.blocks))
              )
            }),
            charges: final.compressionUsage?.length,
            status: last.status,
            failure: last.error?.localMessage?.key,
            strategies: events
              .filter(({ event }) => event === 'compression.strategy')
              .map(({ details }) => details),
            checkpoint: saved.compressionCheckpoint && {
              learnedOutputLimit: saved.compressionCheckpoint.learnedOutputLimit,
              outputHeadroom: saved.compressionCheckpoint.outputHeadroom,
            },
          }
        } finally {
          window.fetch = ordinary
        }
      }, mode)
      assert.equal(result.originalUnchanged, true)
      const paid = result.calls.filter(
        ({ result }) => result === 'end_turn' || result === 'max_tokens'
      )
      assert.equal(result.charges, paid.length)
      assert.equal(result.calls[0].phase, 'leaf')
      if (mode === 'all output truncated') {
        assert.equal(result.error, 'compressionFailedOutput')
        assert.ok(result.calls.length <= 16)
        assert.ok(result.calls.every(({ outputTokens }) => outputTokens >= 1024))
        assert.equal(result.summary, undefined)
        assert.equal(result.answers.length, 0)
        assert.equal(result.checkpoint.learnedOutputLimit, undefined)
        assert.ok(result.checkpoint.outputHeadroom.leaf >= result.calls[0].outputTokens)
        return
      }
      assert.equal(result.failure, undefined)
      assert.equal(result.summary.coveredRounds, 6)
      assert.deepEqual(result.summary.retainedRanges ?? [], [])
      assert.ok(result.summary.historyEstimate.after < result.summary.historyEstimate.before)
      assert.equal(result.status, 'done')
      assert.equal(result.answers.length, 1)
      assert.equal(result.answers[0].stored, true)
      assert.equal(result.answers[0].messages.split(result.expectedQuestion).length - 1, 1)
      assert.match(result.answers[0].messages, /RECENT_ORIGINAL_0/)
      assert.ok(
        result.facts.every(
          (tag) => result.summary.text.includes(tag) && result.answers[0].messages.includes(tag)
        )
      )
      assert.ok(
        !result.summary.text.includes(result.wrong) &&
          !result.answers[0].messages.includes(result.wrong)
      )
      if (mode === 'official Flash' || mode === 'large custom window') {
        assert.equal(result.calls.length, 1, 'six turns fit a single useful request')
        assert.equal(result.calls[0].chars, 8397)
        assert.equal(result.calls[0].inputTokens, 4735)
        assert.ok(result.calls[0].outputTokens >= 2048)
        assert.ok(result.calls[0].target < result.calls[0].outputTokens / 2)
      }
      if (mode.includes('custom')) {
        assert.equal(result.answers[0].budget, result.userCap)
        assert.ok(result.calls.every(({ outputTokens }) => outputTokens <= result.userCap))
      } else {
        assert.equal(result.answers[0].budget, undefined)
      }
      if (mode.endsWith('output cap') || mode.includes('output rejection')) {
        const reported = mode === 'reported output cap'
        assert.equal(result.calls[0].result, 'output parameter')
        assert.equal(result.calls[1].chars, result.calls[0].chars)
        assert.equal(
          result.calls[1].outputTokens,
          reported ? 1024 : Math.floor(result.calls[0].outputTokens / 2)
        )
        assert.equal(
          result.strategies[0].strategy,
          reported ? 'reported-output-cap' : 'output-parameter-probe'
        )
        assert.equal(result.strategies[0].reportedOutputLimit, reported ? 1024 : undefined)
      }
      if (mode === 'reported context rejection') {
        assert.equal(result.calls[0].result, 'input')
        assert.ok(result.calls[1].chars < result.calls[0].chars)
        assert.ok(
          result.calls
            .slice(1)
            .every(({ inputTokens, outputTokens }) => inputTokens + outputTokens <= 8192)
        )
        assert.ok(
          result.strategies.some(
            ({ strategy, failureKey }) =>
              strategy === 'reduce-material' && failureKey === 'compressionFailedContext'
          )
        )
      }
    })
  }

  await run(
    'compression headroom increases at most twice with a stable writing target and carries across similar inputs',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        const f = a.fixtures
        const model = 'fixed-input-cap'
        const profile = {
          ...a.providers.emptyProfile(),
          id: 'custom-fixture',
          revision: 'synthetic-revision',
          url: 'https://headroom-fixture.invalid/v1',
          model,
          models: [model],
          protocol: 'openai',
          stream: false,
          modelSettings: { [model]: { advertisedInputLimit: 9000, maxOutputTokens: 32000 } },
        }
        const connection = { kind: 'custom', profile, model }
        const rounds = ['FIRST', 'SECOND'].map((marker, index) => [
          f.user('u-' + index, marker + ' 逐项核对工程交付记录。'.repeat(420)),
          f.assistant('a-' + index, '确认记录。'),
        ])
        const requests = []
        const checkpoints = []
        const ordinary = window.fetch
        try {
          window.fetch = async (url, init) => {
            if (!String(url).startsWith(profile.url)) {
              return ordinary(url, init)
            }
            const body = JSON.parse(init.body)
            const input = a.readCompressionInput(body)
            const system = body.messages.find(({ role }) => role === 'system').content
            const output = body.max_tokens
            const phase = input.summaries ? 'merge' : 'leaf'
            const target = Number(/Aim for (\d+) tokens\./.exec(system)?.[1])
            const marker = input.conversation_excerpt?.includes('FIRST') ? 'FIRST' : 'SECOND'
            requests.push({ phase, target, output, marker })
            const stop = phase === 'leaf' && output < 10_000 ? 'length' : 'stop'
            return Response.json({
              model,
              usage: {
                prompt_tokens: phase === 'leaf' ? 5650 : 288,
                completion_tokens: stop === 'stop' ? 44 : output,
              },
              choices: [
                {
                  finish_reason: stop,
                  message: {
                    content: phase === 'merge' ? 'FIRST 与 SECOND 已核对。' : marker + ' 已核对。',
                  },
                },
              ],
            })
          }
          const summary = await a.compression.generateContextSummary(
            connection,
            rounds,
            undefined,
            { start: 0, end: 2 },
            new AbortController().signal,
            {
              sessionId: crypto.randomUUID(),
              progress: () => {},
              record: async (_, checkpoint) => {
                if (checkpoint) checkpoints.push(checkpoint)
              },
            }
          )
          const short = a.compressionBudget.planCompressionBudget(connection, {
            materialTokens: 130,
            previousTokens: 0,
            systemTokens: 320,
            outputHeadroom: 65_536,
            fitMaterial: true,
            stage: 'leaf',
          })
          const exact = a.compressionBudget.planCompressionBudget(
            { kind: 'deepseek', model: 'deepseek-flash', apiKey: 'unused' },
            {
              materialTokens: 4500,
              previousTokens: 0,
              systemTokens: 300,
              learnedContextLimit: 8192,
              reportedInputTokens: 5200,
              fitMaterial: true,
              stage: 'leaf',
              desiredOutputTokens: 4096,
            }
          )
          return { requests, short, exact, summary, checkpoint: checkpoints.at(-1) }
        } finally {
          window.fetch = ordinary
        }
      })
      const leaves = result.requests.filter(({ phase }) => phase === 'leaf')
      const first = leaves.filter(({ marker }) => marker === 'FIRST')
      const second = leaves.filter(({ marker }) => marker === 'SECOND')
      assert.deepEqual(
        first.map(({ output }) => output),
        [4096, 8192, 16384]
      )
      assert.equal(new Set(first.map(({ target }) => target)).size, 1)
      assert.ok(first[0].target < first[0].output / 2)
      assert.equal(second.length, 1)
      assert.ok(second[0].output >= 10_000 && second[0].output <= 16384)
      assert.equal(result.short.outputTokens, 4096)
      assert.ok(result.short.targetTokens <= 104)
      assert.ok(result.exact.outputTokens + 5200 + result.exact.safetyTokens <= 8192)
      assert.equal(result.checkpoint.outputHeadroom.leaf, 16384)
      assert.equal(result.checkpoint.outputHeadroom.merge, undefined)
      assert.equal(result.checkpoint.learnedOutputLimit, undefined)
      assert.equal(result.summary.coveredRounds, 2)
      assert.match(result.summary.text, /FIRST.*SECOND/)
    }
  )

  await run(
    'compression headroom stops after repeated paid disconnections and resumes only on explicit retry',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        const f = a.fixtures
        const rounds = [
          [
            f.user('older-q', 'Earlier maintenance details should remain available. '.repeat(36)),
            f.assistant('older-a', 'Read the original record after any interruption.'),
          ],
        ]
        const connection = { kind: 'deepseek', model: 'deepseek-flash', apiKey: 'fixture-only' }
        const ordinary = window.fetch
        const charges = []
        const calls = []
        let checkpoint
        let healthy = false
        const generate = (retryRetained) =>
          a.compression.generateContextSummary(
            connection,
            rounds,
            undefined,
            { start: 0, end: 1 },
            new AbortController().signal,
            {
              sessionId: 'synthetic-paid-read-failure',
              checkpoint,
              retryRetained,
              progress: () => {},
              record: async (charge, progress) => {
                if (charge) charges.push(charge.requestId)
                if (progress) checkpoint = progress
              },
            }
          )
        try {
          window.fetch = async (url, init) => {
            if (!String(url).endsWith('/messages')) return ordinary(url, init)
            calls.push(healthy ? 'complete' : 'disconnect')
            if (healthy) return a.response('The original maintenance record was checked.')
            const frame = new TextEncoder().encode(
              'data: ' +
                JSON.stringify({
                  type: 'message_start',
                  message: {
                    model: connection.model,
                    usage: { input_tokens: 403, output_tokens: 0, cache_read_input_tokens: 0 },
                  },
                }) +
                '\n\n'
            )
            const body = new ReadableStream({
              start(controller) {
                controller.enqueue(frame)
                setTimeout(() => controller.error(new TypeError('fixture read reset')), 25)
              },
            })
            return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
          }
          const interruption = await generate(true).then(
            () => null,
            (error) => error.localMessage?.key
          )
          const paused = { ...checkpoint }
          const automatic = await generate(false).then(
            () => null,
            (error) => error.localMessage?.key
          )
          healthy = true
          const summary = await generate(true)
          // A connection that repeatedly drops after reporting usage is a
          // transport failure, not a reason to pay for a probe of every group.
          const firstCalls = calls.slice()
          healthy = false
          const multi = Array.from({ length: 7 }, (_, i) => [
            f.user('u' + i, '记录'.repeat(1600)), f.assistant('a' + i, '答复'),
          ])
          const multiError = await a.compression.generateContextSummary(
            connection, multi, undefined, { start: 0, end: 7, limit: 8192 },
            new AbortController().signal,
            { sessionId: 'paid-connection-lost', progress: () => {}, record: async () => {} }
          ).then(() => null, error => error.localMessage?.key)
          return { interruption, automatic, paused, calls: firstCalls, charges, summary, multiError, extra: calls.length - firstCalls.length }
        } finally {
          window.fetch = ordinary
        }
      })
      assert.equal(result.interruption, 'compressionFailedIncomplete')
      assert.equal(result.automatic, 'compressionFailedIncomplete')
      assert.equal(result.multiError, 'compressionFailedIncomplete')
      assert.equal(result.extra, 2)
      assert.deepEqual(result.calls, ['disconnect', 'disconnect', 'complete'])
      assert.equal(new Set(result.charges).size, 3)
      assert.equal(result.paused.retryRetained, true)
      assert.deepEqual(result.paused.retainedReasons, [{ start: 0, end: 1, reason: 'incomplete' }])
      assert.match(result.summary.text, /original maintenance record was checked/)
    }
  )

  await run(
    'compression headroom upgrades old pending retry budgets while preserving completed checkpoint nodes',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        const f = a.fixtures
        const model = 'checkpoint-input-cap'
        const profile = {
          ...a.providers.emptyProfile(),
          id: 'custom-legacy-checkpoint',
          revision: 'unchanged',
          url: 'https://checkpoint-fixture.invalid/v1',
          model,
          models: [model],
          protocol: 'openai',
          stream: false,
          modelSettings: { [model]: { advertisedInputLimit: 9000, maxOutputTokens: 32000 } },
        }
        const rounds = ['FIRST', 'SECOND'].map((marker, index) => [
          f.user('u-' + index, marker + ' 已按记录逐项确认。'.repeat(420)),
          f.assistant('a-' + index, '原始记录已登记。'),
        ])
        const connection = { kind: 'custom', model, profile }
        const controller = new AbortController()
        const calls = []
        const original = window.fetch
        let upgraded = false
        let checkpoint
        const generate = (signal) =>
          a.compression.generateContextSummary(
            connection,
            rounds,
            undefined,
            { start: 0, end: 2 },
            signal,
            {
              sessionId: 'synthetic-old-output-policy',
              checkpoint,
              progress: () => {},
              record: async (_, saved) => {
                if (saved) {
                  checkpoint = saved
                  if (!upgraded && saved.leafWork?.desiredOutputTokens) controller.abort()
                }
              },
            }
          )
        try {
          window.fetch = async (url, init) => {
            if (!String(url).startsWith(profile.url)) return original(url, init)
            const body = JSON.parse(init.body)
            const input = a.readCompressionInput(body)
            const phase = input.summaries ? 'merge' : 'leaf'
            const first = input.conversation_excerpt?.includes('FIRST')
            const stop =
              phase === 'leaf' && !first && (!upgraded || body.max_tokens < 10_000)
                ? 'length'
                : 'stop'
            calls.push({ phase, first, max: body.max_tokens, upgraded })
            return Response.json({
              model,
              usage: {
                prompt_tokens: 5000,
                completion_tokens: stop === 'length' ? body.max_tokens : 32,
              },
              choices: [
                {
                  finish_reason: stop,
                  message: {
                    content:
                      phase === 'merge'
                        ? 'FIRST 与 SECOND 已确认。'
                        : first
                          ? 'FIRST 已确认。'
                          : 'SECOND 已确认。',
                  },
                },
              ],
            })
          }
          const stopped = await generate(controller.signal).then(
            () => null,
            (error) => error.name
          )
          checkpoint = {
            ...checkpoint,
            outputPolicyVersion: undefined,
            outputHeadroom: undefined,
            leafWork: {
              end: checkpoint.leafWork.end,
              reductions: 0,
              desiredOutputTokens: 256,
              retriedOutput: true,
            },
          }
          const retainedFirst = checkpoint.nodes[0].text
          upgraded = true
          const summary = await generate(new AbortController().signal)
          return { stopped, retainedFirst, calls, summary }
        } finally {
          window.fetch = original
        }
      })
      assert.equal(result.stopped, 'AbortError')
      assert.match(result.retainedFirst, /FIRST/)
      const resumed = result.calls.filter(({ upgraded, phase }) => upgraded && phase === 'leaf')
      assert.deepEqual(resumed.map(({ max }) => max), [4096, 8192, 16384])
      assert.ok(resumed.every(({ first }) => first === false))
      assert.match(result.summary.text, /FIRST.*SECOND/)
      assert.equal(result.summary.coveredRounds, 2)
    }
  )
}
