import assert from 'node:assert/strict'

// Both the 3.1.18 harness and the current product run these synthetic cases.
export const runAdaptiveCompressionCases = async (run) => {
  await run('adaptive compression reaches healthy groups in the same pass after repeated local failures', async page => {
    const scenarios = await page.evaluate(async () => {
      const a = window.__audit
      const f = a.fixtures
      const original = window.fetch
      const results = []
      try {
        for (const mode of ['refused', 'verbose', 'truncated', 'recovery', 'trailing', 'all', 'paused', 'paused-technical']) {
          const rounds = Array.from({ length: 11 }, (_, i) => [
            f.user('question-' + i, 'SECTION-' + i + ' ' + '甲'.repeat(3250), {
              files: i === 2 ? [{ id: 'attachment', name: '资料.txt', size: 90, isImage: false, mimeType: 'text/plain', serverId: null }] : [],
            }),
            f.assistant('answer-' + i, '答复 ' + i),
          ])
          const connection = { kind: 'deepseek', model: 'deepseek-flash', apiKey: 'synthetic' }
          const plan = mode === 'recovery'
            ? { start: 0, end: 1, limit: 8192, requiredSavings: 2000 }
            : { start: 0, end: 7, limit: 8192 }
          const visits = [], charges = []
          let checkpoint
          window.fetch = async (url, init) => {
            if (!String(url).endsWith('/messages')) return original(url, init)
            const { conversation_excerpt: excerpt, summaries } = a.readCompressionInput(JSON.parse(init.body))
            if (summaries) return a.response(summaries.join(' '))
            const ids = [...excerpt.matchAll(/SECTION-(\d+)/g)].map(m => Number(m[1]))
            visits.push(ids)
            const id = ids[0]
            if (mode === 'truncated' && id < 5) return a.response('DO_NOT_INCLUDE', undefined, 'max_tokens')
            if ((mode === 'verbose' || mode === 'paused-technical') && id < 5) return a.response('长'.repeat(4800))
            if (mode === 'all' || (mode === 'trailing' ? id > 0 : id < 5)) {
              return a.response('DO_NOT_INCLUDE', undefined, 'refusal')
            }
            return a.response('FACT-' + id)
          }
          const run = async (saved, cancelAtFour = false) => {
            const controller = new AbortController()
            return a.compression.generateContextSummary(connection, rounds, undefined, plan, controller.signal, {
              sessionId: 'consecutive-' + mode,
              checkpoint: saved,
              retryRetained: false,
              progress: () => {},
              record: async (charge, next) => {
                if (charge) charges.push(charge.requestId)
                if (next) checkpoint = structuredClone(next)
                if (cancelAtFour && next?.processedRounds === 4) controller.abort()
              },
            })
          }
          if (mode.startsWith('paused')) {
            await run(undefined, true).catch(e => { if (e.name !== 'AbortError') throw e })
            checkpoint = { ...checkpoint, failedGroups: 4, phase: 'merge', retryRetained: mode === 'paused-technical' }
          }
          let error
          const summary = await run(checkpoint).catch(e => { error = e.localMessage?.key || String(e) })
          const raw = summary ? a.compression.uncompressedRounds(rounds, summary) : rounds
          results.push({
            mode, visits, error, text: summary?.text, end: summary?.coveredRounds,
            retained: summary?.retainedRanges, raw: raw.map(([q]) => q.id),
            file: raw.some(([q]) => q.files[0]?.id === 'attachment'),
            charged: charges.length, unique: new Set(charges).size,
          })
        }
      } finally {
        window.fetch = original
      }
      return results
    })
    for (const s of scenarios) {
      const count = s.mode === 'recovery' ? 6 : 7
      if (s.mode === 'truncated') {
        // Only the first failed group may need the full set of budget adjustments.
        assert.ok(s.visits.length <= count + 3)
        assert.deepEqual([...new Set(s.visits.flat())], [0, 1, 2, 3, 4, 5, 6])
      } else {
        assert.deepEqual(s.visits, Array.from({ length: count }, (_, i) => [i]), s.mode)
      }
      assert.ok(s.file)
      assert.equal(s.charged, s.unique)
      assert.equal(s.charged, s.visits.length + (count === 7 && !['all', 'trailing'].includes(s.mode) ? 1 : 0))
      if (s.mode === 'all') {
        assert.equal(s.error, 'compressionFailedRefused')
        assert.equal(s.raw.length, 11)
        continue
      }
      assert.equal(s.error, undefined, s.mode)
      assert.equal(s.end, count)
      const span = s.mode === 'trailing' ? { start: 1, end: 7 } : { start: 0, end: 5 }
      assert.deepEqual(s.retained, [span])
      const raw = Array.from({ length: 11 }, (_, i) => i).filter(i => i >= count || (i >= span.start && i < span.end))
      assert.deepEqual(s.raw, raw.map(i => 'question-' + i))
      assert.doesNotMatch(s.text, /DO_NOT_INCLUDE/)
      assert.match(s.text, s.mode === 'trailing' ? /FACT-0/ : /FACT-5/)
      if (count === 7 && s.mode !== 'trailing') assert.match(s.text, /FACT-6/)
    }
  })
  await run('one manual compression keeps five rejected groups, saves later facts and sends both on the next turn', async page => {
    const result = await page.evaluate(async () => {
      const a = window.__audit
      const f = a.fixtures
      const id = 'one-compression-pass'
      const model = 'small-window'
      const url = 'https://single-pass.example/v1'
      a.providers.saveProvider({
        ...a.providers.emptyProfile(), model, models: [model], name: '连续分组验收',
        url, contextWindows: { [model]: 8192 }, maxOutputTokens: 1024, stream: false,
      }, true)
      const messages = Array.from({ length: 12 }, (_, i) => [
        f.user('q-' + i, 'SOURCE-' + i + '#' + (i < 8 ? '甲'.repeat(3250) : '最近的问题')),
        f.assistant('a-' + i, 'ANSWER-' + i + '#'),
      ]).flat()
      await a.seed([f.session({ id, messages })])
      const original = window.fetch
      const visits = []
      const sent = []
      try {
        window.fetch = async (target, init) => {
          if (String(target).startsWith(url + '/chat/completions')) {
            const input = a.readCompressionInput(JSON.parse(init.body))
            const item = input?.conversation_excerpt?.match(/SOURCE-(\d+)#/)
            const index = item ? Number(item[1]) : undefined
            if (item) visits.push(index)
            const refused = index >= 1 && index <= 5
            return Response.json({
              model,
              choices: [{
                message: { content: input?.summaries?.join(' ') ?? (refused ? 'REJECTED' : 'NOTE-' + index + '#') },
                finish_reason: refused ? 'content_filter' : 'stop',
              }],
            })
          }
          if (!String(target).endsWith('/messages')) return original(target, init)
          sent.push(JSON.stringify(JSON.parse(init.body).messages))
          return a.response('已核对')
        }
        await a.store.compressSession(id)
        const saved = await a.db.loadSession(id)
        a.settings.setApiKey('fixture-only')
        a.providers.selectModel({ providerId: 'deepseek', model: 'deepseek-v4-pro' })
        a.drafts.setDraftText(id, 'NEXT_QUESTION')
        a.store.sendMessage(id)
        await a.waitIdle()
        return {
          visits, sent, retained: saved.contextSummary?.retainedRanges,
          covered: saved.contextSummary?.coveredRounds, count: saved.messages.length,
        }
      } finally {
        window.fetch = original
      }
    })
    assert.deepEqual(result.visits, [0, 1, 2, 3, 4, 5, 6, 7])
    assert.deepEqual(result.retained, [{ start: 1, end: 6 }])
    assert.equal(result.covered, 8)
    assert.equal(result.count, 24)
    assert.equal(result.sent.length, 1)
    const [sent] = result.sent
    assert.match(sent, /NEXT_QUESTION/)
    assert.doesNotMatch(sent, /REJECTED/)
    for (let i = 0; i < 12; i++) {
      const summarized = [0, 6, 7].includes(i)
      assert.equal(sent.includes('NOTE-' + i + '#'), summarized)
      assert.equal(sent.includes('SOURCE-' + i + '#'), !summarized)
      assert.equal(sent.includes('ANSWER-' + i + '#'), !summarized)
    }
  })
  await run(
    'adaptive compression finishes 743061 characters after five minutes of continued progress',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        const anchors = [
          [2, '人物: 林澄与林诺是姐妹。'],
          [37, '更正: 阿若是林诺的别名，地点改为成都。'],
          [81, '日期和单位: 灯塔在六月十二日 18:30 关闭，钥匙重 2.4 kg，浮标离岸 60 m。'],
          [129, '先后关系: 因为钥匙落海，所以两人改从北门进入。'],
          [165, '未确认: 北门看守的姓名没有记录。'],
        ]
        const facts = new Map(anchors)
        const count = 168
        const targetChars = 743_061
        const baseChars = Math.floor(targetChars / count)
        const rounds = Array.from({ length: count }, (_, index) => {
          const id = String(index).padStart(3, '0')
          const length = baseChars + Number(index < targetChars % count)
          const content = ('SOURCE[' + id + '] ' + (facts.get(index) ?? '合成情节')).padEnd(
            length,
            '情节填充。'
          )
          return [
            a.fixtures.user('large-u-' + id, content),
            a.fixtures.assistant('large-a-' + id, '已记录第 ' + id + ' 段。'),
          ]
        })
        const original = JSON.stringify(rounds)
        const originalFetch = window.fetch
        const clock = Object.getOwnPropertyDescriptor(performance, 'now')
        const realNow = performance.now.bind(performance)
        let elapsed = 0
        const requests = []
        const acceptedProgress = []
        const charges = []
        let summary, error
        try {
          Object.defineProperty(performance, 'now', {
            configurable: true,
            value: () => realNow() + elapsed,
          })
          window.fetch = async (url, init) => {
            if (!String(url).endsWith('/messages')) return originalFetch(url, init)
            const body = JSON.parse(init.body)
            const payload = JSON.parse(body.messages[0].content)
            const excerpt = payload.conversation_excerpt ?? ''
            const input = [excerpt, payload.previous_summary, ...(payload.summaries ?? [])].join(
              '\n'
            )
            requests.push({
              sources: [...excerpt.matchAll(/SOURCE\[(\d{3})\]/g)].map((match) => Number(match[1])),
              leafCarriesPrior: Boolean(excerpt && payload.previous_summary),
            })
            elapsed += 110_000 // A productive but slow simulated API, with no wall-clock wait.
            const presentFacts = anchors
              .map(([, fact]) => fact)
              .filter((fact) => input.includes(fact))
            return a.response(presentFacts.join('\n') || '合成情节已整理。', {
              input_tokens: 100 + requests.length,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 0,
              output_tokens: 21,
            })
          }
          try {
            summary = await a.compression.generateContextSummary(
              { kind: 'deepseek', model: 'deepseek-flash', apiKey: 'synthetic-only' },
              rounds,
              undefined,
              { start: 0, end: count, limit: 65_536 },
              new AbortController().signal,
              {
                sessionId: 'synthetic-168-rounds',
                record: async (charge, checkpoint) => {
                  if (charge) charges.push(charge.usage.input_tokens)
                  if (checkpoint) acceptedProgress.push(checkpoint.offset)
                },
                progress: () => {},
              }
            )
          } catch (failure) {
            error = failure?.localMessage?.key ?? String(failure)
          }
        } finally {
          window.fetch = originalFetch
          if (clock) Object.defineProperty(performance, 'now', clock)
          else delete performance.now
        }
        return {
          sourceChars: rounds.reduce((sum, [user]) => sum + user.content.length, 0),
          originalUnchanged: JSON.stringify(rounds) === original,
          elapsed,
          requests,
          acceptedProgress,
          charges,
          summary,
          facts: anchors.map(([, fact]) => fact),
          error,
        }
      })
      assert.equal(result.sourceChars, 743_061)
      assert.equal(
        result.error,
        undefined,
        'stopped after ' +
          result.elapsed +
          ' ms with checkpoint offsets ' +
          result.acceptedProgress.join(', ')
      )
      assert.ok(result.elapsed > 300_000)
      assert.ok(result.requests.length >= 4)
      assert.equal(result.originalUnchanged, true)
      assert.ok(result.requests.every(({ leafCarriesPrior }) => !leafCarriesPrior))
      assert.deepEqual(
        result.requests.flatMap(({ sources }) => sources),
        Array.from({ length: 168 }, (_, i) => i)
      )
      assert.deepEqual(
        result.charges,
        result.requests.map((_, i) => 101 + i)
      )
      assert.ok(result.acceptedProgress.filter((offset) => offset > 0).length >= 2)
      assert.equal(result.summary.coveredRounds, 168)
      assert.ok(result.summary.historyEstimate.after < result.summary.historyEstimate.before)
      for (const fact of result.facts) assert.ok(result.summary.text.includes(fact), fact)
    }
  )

  await run(
    'adaptive compression changes strategy after a truncated response and completes when the model recovers',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        const f = a.fixtures
        const originals = ['甲', '乙', '丙']
        const rounds = originals.map((symbol, index) => [
          f.user('recover-u-' + index, ('SOURCE ' + symbol.repeat(17_000) + '\n').repeat(2)),
          f.assistant('recover-a-' + index, '答复 ' + index),
        ])
        const before = JSON.stringify(rounds)
        const originalFetch = window.fetch
        let truncation = true,
          summary,
          error
        const requests = []
        const charges = []
        const usage = {
          input_tokens: 20,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
          output_tokens: 8,
        }
        try {
          window.fetch = async (url, init) => {
            if (!String(url).endsWith('/messages')) return originalFetch(url, init)
            const body = JSON.parse(init.body)
            const {
              conversation_excerpt: excerpt,
              previous_summary: previous,
              summaries,
            } = JSON.parse(body.messages[0].content)
            const relevant = originals.filter((symbol) => excerpt?.includes(symbol.repeat(16)))
            const cut = truncation && relevant.includes('乙')
            requests.push({ excerpt, budget: body.max_tokens, cut })
            if (cut) {
              truncation = false
              return a.response('UNSAFE_TRUNCATED_TEXT', usage, 'max_tokens')
            }
            const facts = relevant.map((symbol) => symbol + '段证据')
            return a.response(
              [...(summaries ?? []), previous, ...facts].filter(Boolean).join('\n') || '补充经过',
              usage
            )
          }
          try {
            summary = await a.compression.generateContextSummary(
              { kind: 'deepseek', model: 'deepseek-flash', apiKey: 'synthetic-only' },
              rounds,
              undefined,
              { start: 0, end: 3, limit: 65_536 },
              new AbortController().signal,
              {
                sessionId: 'synthetic-output-recovery',
                record: async (charge) => {
                  if (charge) charges.push(charge.usage.output_tokens)
                },
                progress: () => {},
              }
            )
          } catch (failure) {
            error = failure?.localMessage?.key ?? String(failure)
          }
        } finally {
          window.fetch = originalFetch
        }
        const cut = requests.find((request) => request.cut)
        return {
          error,
          summary,
          cut: Boolean(cut),
          identicalRetries: requests.filter(
            (request) => request.excerpt === cut?.excerpt && request.budget === cut?.budget
          ).length,
          requests: requests.length,
          charges: charges.length,
          originalUnchanged: JSON.stringify(rounds) === before,
        }
      })
      assert.equal(result.error, undefined)
      assert.equal(result.cut, true)
      assert.equal(result.identicalRetries, 1)
      assert.equal(result.charges, result.requests)
      assert.ok(result.requests >= 2 && result.requests <= 12)
      assert.equal(result.summary.coveredRounds, 3)
      assert.deepEqual(result.summary.retainedRanges ?? [], [])
      for (const fact of ['甲段证据', '乙段证据', '丙段证据'])
        assert.ok(result.summary.text.includes(fact))
      assert.doesNotMatch(result.summary.text, /UNSAFE_TRUNCATED_TEXT/)
      assert.equal(result.originalUnchanged, true)
    }
  )

  await run(
    'adaptive compression stops a permanently truncated pass without accepting partial output',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        const f = a.fixtures
        const rounds = Array.from({ length: 12 }, (_, i) => [
          f.user('cut-u-' + i, ('第 ' + i + ' 段 ').padEnd(7_000, '仍需保留的原话。')),
          f.assistant('cut-a-' + i, '依然保留的答复。'),
        ])
        const original = JSON.stringify(rounds)
        const ordinary = window.fetch
        const requests = new Set()
        const saved = []
        let calls = 0,
          charges = 0,
          error,
          applied
        try {
          window.fetch = async (url, init) => {
            if (!String(url).endsWith('/messages')) return ordinary(url, init)
            const body = JSON.parse(init.body)
            calls++
            requests.add(JSON.stringify([body.max_tokens, body.messages]))
            return a.response(
              'PERMANENT_TRUNCATION_MUST_NOT_BE_SAVED',
              {
                input_tokens: 20,
                cache_creation_input_tokens: 0,
                cache_read_input_tokens: 0,
                output_tokens: 8,
              },
              'max_tokens'
            )
          }
          try {
            applied = await a.compression.generateContextSummary(
              { kind: 'deepseek', model: 'deepseek-flash', apiKey: 'synthetic-only' },
              rounds,
              undefined,
              { start: 0, end: rounds.length, limit: 65_536 },
              new AbortController().signal,
              {
                sessionId: 'synthetic-permanent-output-limit',
                record: async (charge, checkpoint) => {
                  if (charge) charges++
                  if (checkpoint) saved.push(checkpoint)
                },
                progress: () => {},
              }
            )
          } catch (failure) {
            error = failure?.localMessage?.key ?? String(failure)
          }
        } finally {
          window.fetch = ordinary
        }
        return {
          error,
          applied,
          calls,
          unique: requests.size,
          charges,
          processed: saved.at(-1)?.processedRounds,
          contaminated: JSON.stringify(saved).includes('PERMANENT_TRUNCATION_MUST_NOT_BE_SAVED'),
          originalUnchanged: JSON.stringify(rounds) === original,
        }
      })
      assert.equal(result.error, 'compressionFailedOutput')
      assert.equal(result.applied, undefined)
      assert.equal(result.processed, 12)
      assert.ok(result.calls >= 2 && result.calls <= 16, 'unexpected request count ' + result.calls)
      assert.equal(result.unique, result.calls)
      assert.equal(result.charges, result.calls)
      assert.equal(result.contaminated, false)
      assert.equal(result.originalUnchanged, true)
    }
  )

  await run(
    'adaptive compression keeps a repeatedly truncated middle round and still completes later material',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        const f = a.fixtures
        const parts = ['甲', '乙', '丙']
        const rounds = parts.map((part, i) => [
          f.user('middle-u-' + i, part.repeat(45_000)),
          f.assistant('middle-a-' + i, '保持原始记录 ' + i),
        ])
        const original = JSON.stringify(rounds)
        const ordinary = window.fetch
        const calls = []
        const charges = []
        try {
          window.fetch = async (url, init) => {
            if (!String(url).endsWith('/messages')) return ordinary(url, init)
            const body = JSON.parse(init.body)
            const input = JSON.parse(body.messages[0].content)
            const sources = parts.filter((part) =>
              input.conversation_excerpt?.includes(part.repeat(16))
            )
            calls.push(sources)
            if (sources.includes('乙')) {
              return a.response('CUT_MIDDLE_RESULT', undefined, 'max_tokens')
            }
            return a.response(
              [
                input.previous_summary,
                ...(input.summaries ?? []),
                ...sources.map((part) => part + '段可用'),
              ]
                .filter(Boolean)
                .join('\n') || '原件补充。'
            )
          }
          const summary = await a.compression.generateContextSummary(
            { kind: 'deepseek', model: 'deepseek-flash', apiKey: 'synthetic-only' },
            rounds,
            undefined,
            { start: 0, end: 3, limit: 65_536 },
            new AbortController().signal,
            {
              sessionId: 'synthetic-middle-output-limit',
              record: async (charge) => {
                if (charge) charges.push(charge)
              },
              progress: () => {},
            }
          )
          return {
            summary,
            calls: calls.length,
            charges: charges.length,
            cutCalls: calls.filter((sources) => sources.includes('乙')).length,
            laterLeaf:
              calls.findIndex((sources) => sources.includes('丙')) >
              calls.findIndex((sources) => sources.includes('乙')),
            fullOriginalKept:
              JSON.stringify(a.compression.uncompressedRounds(rounds, summary)) ===
              JSON.stringify([rounds[1]]),
            sourceUnchanged: JSON.stringify(rounds) === original,
          }
        } finally {
          window.fetch = ordinary
        }
      })
      assert.ok(result.cutCalls >= 2 && result.cutCalls <= 8)
      assert.equal(result.calls, result.charges)
      assert.equal(result.laterLeaf, true)
      assert.equal(result.summary.coveredRounds, 3)
      assert.deepEqual(result.summary.retainedRanges, [{ start: 1, end: 2 }])
      assert.equal(result.fullOriginalKept, true)
      assert.equal(result.sourceUnchanged, true)
      assert.match(result.summary.text, /甲段可用[\s\S]*丙段可用/)
      assert.doesNotMatch(result.summary.text, /CUT_MIDDLE_RESULT/)
    }
  )

  await run(
    'adaptive compression falls back to complete children when every merge truncates',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        const f = a.fixtures
        const facts = ['先确认成都。', '钥匙重 2.4 kg。', '后来从北门进入。']
        const rounds = facts.map((fact, i) => [
          f.user('merge-u-' + i, fact + '完整的合成原文。'.repeat(4_200)),
          f.assistant('merge-a-' + i, '核对记录。'),
        ])
        const ordinary = window.fetch
        const merges = []
        const children = []
        const charges = []
        try {
          window.fetch = async (url, init) => {
            if (!String(url).endsWith('/messages')) return ordinary(url, init)
            const body = JSON.parse(init.body)
            const payload = JSON.parse(body.messages[0].content)
            if (payload.summaries) {
              merges.push(JSON.stringify([body.max_tokens, payload.summaries]))
              return a.response('PARTIAL_MERGE_CANNOT_BE_USED', undefined, 'max_tokens')
            }
            const selected = facts.filter((fact) => payload.conversation_excerpt.includes(fact))
            const child = selected.join('\n') || '原文补充记录。'
            children.push(child)
            return a.response(child)
          }
          const summary = await a.compression.generateContextSummary(
            { kind: 'deepseek', model: 'deepseek-flash', apiKey: 'synthetic-only' },
            rounds,
            undefined,
            { start: 0, end: 3, limit: 65_536 },
            new AbortController().signal,
            {
              sessionId: 'sustained-merge-truncation',
              record: async (charge) => {
                if (charge) charges.push(charge)
              },
              progress: () => {},
            }
          )
          return { facts, merges, children, charges: charges.length, summary }
        } finally {
          window.fetch = ordinary
        }
      })
      assert.ok(result.children.length >= 2)
      assert.ok(result.merges.length >= 1 && result.merges.length <= 8)
      assert.equal(new Set(result.merges).size, result.merges.length)
      assert.equal(result.charges, result.children.length + result.merges.length)
      assert.equal(result.summary.coveredRounds, 3)
      assert.deepEqual(result.summary.retainedRanges ?? [], [])
      assert.ok(result.summary.historyEstimate.after < result.summary.historyEstimate.before)
      assert.doesNotMatch(result.summary.text, /PARTIAL_MERGE_CANNOT_BE_USED/)
      for (const fact of result.facts) assert.ok(result.summary.text.includes(fact), fact)
    }
  )

  await run(
    'adaptive compression accepts a complete English summary over 65 KiB within the output budget',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        const f = a.fixtures
        const rounds = [
          [
            f.user('maintenance-record', 'Routine maintenance source records. '.repeat(12_000)),
            f.assistant('maintenance-reply', 'Maintenance checklist validated.'),
          ],
        ]
        const original = JSON.stringify(rounds)
        const full = 'Maintain verified details from original notes. '.repeat(1700).trim()
        const ordinary = window.fetch
        const budgets = []
        const charges = []
        try {
          window.fetch = async (url, init) => {
            if (!String(url).endsWith('/messages')) return ordinary(url, init)
            const body = JSON.parse(init.body)
            budgets.push(body.max_tokens)
            const truncated = budgets.length === 1
            return a.response(
              truncated ? 'Omit this truncated fragment.' : full,
              {
                input_tokens: 108_000,
                cache_creation_input_tokens: 0,
                cache_read_input_tokens: 21_000,
                output_tokens: truncated ? body.max_tokens : Math.ceil(full.length / 4),
              },
              truncated ? 'max_tokens' : 'end_turn'
            )
          }
          const summary = await a.compression.generateContextSummary(
            { kind: 'deepseek', model: 'deepseek-flash', apiKey: 'synthetic-only' },
            rounds,
            undefined,
            { start: 0, end: 1 },
            new AbortController().signal,
            {
              sessionId: 'synthetic-long-summary',
              record: async (charge) => {
                if (charge) charges.push(charge.usage.output_tokens)
              },
              progress: () => {},
            }
          )
          return {
            budgets,
            charges,
            bytes: new TextEncoder().encode(summary.text).byteLength,
            coverage: summary.coveredRounds,
            exact: summary.text === full,
            savedSpace: summary.historyEstimate.before - summary.historyEstimate.after,
            originalUnchanged: JSON.stringify(rounds) === original,
          }
        } finally {
          window.fetch = ordinary
        }
      })
      assert.equal(result.budgets.length, 2)
      assert.ok(result.budgets[1] > result.budgets[0])
      assert.equal(result.charges[0], result.budgets[0])
      assert.ok(result.charges[1] <= result.budgets[1])
      assert.ok(result.bytes > 65 * 1024)
      assert.equal(result.coverage, 1)
      assert.equal(result.exact, true)
      assert.ok(result.savedSpace > 0)
      assert.equal(result.originalUnchanged, true)
    }
  )

  await run(
    'adaptive compression rejects a placeholder and still accepts a short factual summary',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        const f = a.fixtures
        const rounds = [
          [
            f.user('placeholder-u', '合成的第一段资料。'.repeat(8_000)),
            f.assistant('placeholder-a', '先照原件记录。'),
          ],
          [
            f.user('fact-u', '后续确定值改为 31。' + '试验记录。'.repeat(15_000)),
            f.assistant('fact-a', '已确认。'),
          ],
        ]
        const before = JSON.stringify(rounds)
        const ordinary = window.fetch
        const requests = []
        const charges = []
        let savedPlaceholder = false
        try {
          window.fetch = async (url, init) => {
            if (!String(url).endsWith('/messages')) return ordinary(url, init)
            const body = JSON.parse(init.body)
            const payload = JSON.parse(body.messages[0].content)
            const placeholder = payload.conversation_excerpt?.includes('第一段资料')
            requests.push(placeholder ? 'placeholder' : 'fact')
            return a.response(placeholder ? '[Summarizer]' : '已改为 31', {
              input_tokens: 20,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 0,
              output_tokens: 8,
            })
          }
          const summary = await a.compression.generateContextSummary(
            { kind: 'deepseek', model: 'deepseek-flash', apiKey: 'synthetic-only' },
            rounds,
            undefined,
            { start: 0, end: 2, limit: 180_000 },
            new AbortController().signal,
            {
              sessionId: 'synthetic-placeholder',
              record: async (charge, checkpoint) => {
                if (charge) charges.push(charge.usage.output_tokens)
                if (checkpoint && JSON.stringify(checkpoint).includes('[Summarizer]')) {
                  savedPlaceholder = true
                }
              },
              progress: () => {},
            }
          )
          const effective = a.compression.uncompressedRounds(rounds, summary)
          return {
            requests,
            charges,
            summary,
            savedPlaceholder,
            placeholderPreserved: JSON.stringify(effective) === JSON.stringify([rounds[0]]),
            sourceUnchanged: JSON.stringify(rounds) === before,
          }
        } finally {
          window.fetch = ordinary
        }
      })
      assert.ok(result.requests.includes('placeholder'))
      assert.ok(result.requests.lastIndexOf('fact') > result.requests.indexOf('placeholder'))
      assert.ok(result.requests.length <= 16)
      assert.equal(result.charges.length, result.requests.length)
      assert.equal(result.savedPlaceholder, false)
      assert.equal(result.summary.coveredRounds, 2)
      assert.equal(result.summary.text, '已改为 31')
      assert.deepEqual(result.summary.retainedRanges, [{ start: 0, end: 1 }])
      assert.equal(result.placeholderPreserved, true)
      assert.equal(result.sourceUnchanged, true)
    }
  )

  await run(
    'adaptive compression keeps the entire refused round and its original attachment while later turns finish',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        const f = a.fixtures
        const attachment = {
          id: 'retained-original',
          serverId: 'file-api-retained',
          name: '原记录.docx',
          size: 32,
          isImage: false,
          mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        }
        const rounds = [
          ['甲', 70_000],
          ['乙', 180_000],
          ['丙', 70_000],
        ].map(([symbol, size], index) => [
          f.user(
            'refusal-u-' + index,
            [symbol.repeat(size / 2), symbol.repeat(size / 2)].join('\n'),
            {
              files: index === 1 ? [attachment] : [],
            }
          ),
          f.assistant('refusal-a-' + index, '答复 ' + index),
        ])
        const before = JSON.stringify(rounds)
        const ordinary = window.fetch
        let bCalls = 0
        const requests = []
        const charges = []
        try {
          window.fetch = async (url, init) => {
            if (!String(url).endsWith('/messages')) return ordinary(url, init)
            const body = JSON.parse(init.body)
            const {
              conversation_excerpt: excerpt,
              previous_summary: previous,
              summaries,
            } = JSON.parse(body.messages[0].content)
            const relevant = ['甲', '乙', '丙'].filter((symbol) =>
              excerpt?.includes(symbol.repeat(16))
            )
            requests.push(relevant)
            const usage = {
              input_tokens: 20,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 0,
              output_tokens: 8,
            }
            if (relevant.includes('乙')) {
              bCalls++
              return bCalls === 1
                ? a.response('B_PARTIAL_MUST_BE_ROLLED_BACK', usage)
                : a.response('REFUSED_B', usage, 'refusal')
            }
            const facts = relevant.map((symbol) => symbol + '段已完成')
            return a.response(
              [...(summaries ?? []), previous, ...facts].filter(Boolean).join('\n') || '补充经过',
              usage
            )
          }
          const summary = await a.compression.generateContextSummary(
            { kind: 'deepseek', model: 'deepseek-flash', apiKey: 'synthetic-only' },
            rounds,
            undefined,
            { start: 0, end: 3, limit: 65_536 },
            new AbortController().signal,
            {
              sessionId: 'synthetic-refusal',
              record: async (charge) => {
                if (charge) charges.push(charge)
              },
              progress: () => {},
            }
          )
          const effective = a.compression.uncompressedRounds(rounds, summary)
          return {
            bCalls,
            laterContinued:
              requests.at(-1)?.includes('丙') ||
              requests.findIndex((request) => request.includes('丙')) >
                requests.findIndex((request) => request.includes('乙')),
            charges: charges.length,
            requests: requests.length,
            summary,
            effectiveIds: effective.map(([user]) => user.id),
            originalAndFileRetained: JSON.stringify(effective) === JSON.stringify([rounds[1]]),
            sourceUnchanged: JSON.stringify(rounds) === before,
          }
        } finally {
          window.fetch = ordinary
        }
      })
      assert.ok(result.bCalls >= 2)
      assert.equal(result.laterContinued, true)
      assert.equal(result.charges, result.requests)
      assert.equal(result.summary.coveredRounds, 3)
      assert.deepEqual(result.summary.retainedRanges, [{ start: 1, end: 2 }])
      assert.deepEqual(result.effectiveIds, ['refusal-u-1'])
      assert.equal(result.originalAndFileRetained, true)
      assert.match(result.summary.text, /甲段已完成/)
      assert.match(result.summary.text, /丙段已完成/)
      assert.doesNotMatch(result.summary.text, /B_PARTIAL|REFUSED_B/)
      assert.equal(result.sourceUnchanged, true)
    }
  )

  await run(
    'adaptive compression migrates a 3.1.18 half-round checkpoint and preserves legacy refused ranges',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        const f = a.fixtures
        const labels = ['ACTIVE_PRIOR', 'COMPLETE_ROUND', 'HALF_ROUND', 'FOLLOWING_ROUND']
        const rounds = labels.map((label, index) => [
          f.user('legacy-u-' + index, label + '_START ' + '以原始资料为准。'.repeat(440)),
          f.assistant('legacy-a-' + index, label + '_END'),
        ])
        const prefix = a.compression.recentChatContext(rounds, undefined, 0)
        const prior = {
          ...a.compression.recentChatContext(rounds, undefined, 3),
          text: 'VERIFIED_PRIOR',
          recentOnly: undefined,
        }
        const legacyDigest = (parts) => {
          let hash = 2166136261
          let extra = 5381
          for (const part of parts) {
            hash = Math.imul(hash ^ part.length, 16777619)
            for (let i = 0; i < part.length; i++) {
              const code = part.charCodeAt(i)
              hash = Math.imul(hash ^ code, 16777619)
              extra = Math.imul(extra, 33) ^ code
            }
          }
          return (hash >>> 0).toString(36) + '-' + (extra >>> 0).toString(36)
        }
        const [completeUser, completeReply] = rounds[1]
        const roundLength = (
          '\n[User · ' +
          new Date(completeUser.createdAt).toJSON() +
          ']\n' +
          completeUser.content +
          '\n[Assistant]\n' +
          a.reply.getReplyText(completeReply)
        ).length
        const checkpoint = {
          scope: legacyDigest([
            'compression-1',
            'deepseek',
            'deepseek-flash',
            '',
            '',
            '1',
            '4',
            prefix.signature,
            prior.text,
          ]),
          text: 'VERIFIED_PRIOR VERIFIED_COMPLETE AMBIGUOUS_HALF',
          completedText: 'VERIFIED_PRIOR VERIFIED_COMPLETE',
          offset: roundLength + 140,
          segmentLimit: 32_768,
          outputTokens: 6144,
          windowTokens: 65_536,
          targetRounds: 4,
        }
        const connection = { kind: 'deepseek', model: 'deepseek-flash', apiKey: 'synthetic-only' }
        const runWith = (source, progress) =>
          a.compression.generateContextSummary(
            connection,
            source,
            prior,
            { start: 1, end: 4, limit: 64_000 },
            new AbortController().signal,
            {
              sessionId: 'legacy-checkpoint-fixture',
              checkpoint: progress,
              record: async () => {},
              progress: () => {},
            }
          )
        const requests = []
        const ordinary = window.fetch
        try {
          window.fetch = async (url, init) => {
            if (!String(url).endsWith('/messages')) return ordinary(url, init)
            const body = JSON.parse(init.body)
            const payload = JSON.parse(body.messages[0].content)
            requests.push({ ...payload, max: body.max_tokens })
            const excerpt = payload.conversation_excerpt ?? ''
            const text = labels.filter((label) => excerpt.includes(label + '_START')).join(' ')
            return a.response(payload.summaries?.join('\n') || text || '这段材料未包含完整段首。')
          }
          const migrated = await runWith(rounds, checkpoint)
          const resumed = requests.splice(0)
          const refusedCheckpoint = { ...checkpoint, refused: true }
          const refusals = a.compression.compressionRefusals(
            connection,
            rounds,
            prior,
            refusedCheckpoint
          )
          const refusedResult = await runWith(rounds, refusedCheckpoint).then(
            (summary) => ({ summary }),
            (error) => ({ error: error.localMessage?.key })
          )
          const refusedRequests = requests.splice(0)
          const revised = rounds.map(([user, reply], index) => [
            user,
            index === 1 ? f.assistant('edited-version', 'CORRECTED_BRANCH_END') : reply,
          ])
          const corrected = await runWith(revised, checkpoint)
          return {
            migrated,
            refusals,
            refusedResult,
            refusedRequests,
            corrected,
            firstLeaf: resumed.find(({ conversation_excerpt }) => conversation_excerpt),
            correctedSawNewReply: requests.some(({ conversation_excerpt }) =>
              conversation_excerpt?.includes('CORRECTED_BRANCH_END')
            ),
          }
        } finally {
          window.fetch = ordinary
        }
      })
      assert.ok(result.firstLeaf.max > 0 && result.firstLeaf.max !== 6144)
      assert.match(result.firstLeaf.conversation_excerpt, /HALF_ROUND_START/)
      assert.doesNotMatch(result.firstLeaf.conversation_excerpt, /ACTIVE_PRIOR|COMPLETE_ROUND/)
      assert.equal(result.migrated.coveredRounds, 4)
      assert.match(
        result.migrated.text,
        /VERIFIED_PRIOR[\s\S]*VERIFIED_COMPLETE[\s\S]*HALF_ROUND[\s\S]*FOLLOWING_ROUND/
      )
      assert.doesNotMatch(result.migrated.text, /AMBIGUOUS_HALF/)
      assert.deepEqual(result.refusals, [{ start: 2, end: 4 }])
      assert.ok(result.refusedRequests.every(({ conversation_excerpt }) => !conversation_excerpt))
      if (result.refusedResult.summary) {
        assert.deepEqual(result.refusedResult.summary.retainedRanges, [{ start: 2, end: 4 }])
        assert.match(result.refusedResult.summary.text, /VERIFIED_COMPLETE/)
      } else {
        assert.equal(result.refusedResult.error, 'compressionFailedRefused')
      }
      assert.equal(result.correctedSawNewReply, true)
      assert.doesNotMatch(result.corrected.text, /AMBIGUOUS_HALF|VERIFIED_COMPLETE/)
    }
  )

  await run(
    'adaptive compression carries a 7600-character summary and 41-character correction into a single attachment retry',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        const f = a.fixtures
        a.settings.setApiKey('synthetic-only')
        const correction = '更正：阿若=林诺；地点成都；6月12日18:30；2.4kg'.padEnd(41, '。')
        const acceptedFacts = '阿若=林诺 成都 6月12日18:30 2.4kg'
        const oldFacts =
          '故事开头：林澄与林诺是姐妹。故事中段：林诺保管钥匙。故事末段：为救林诺她去了灯塔。看守姓名未记录。'
        const oldSummary = (
          oldFacts + '旧别名:阿若=林澄；旧地点:广州；旧日期:6月21日；旧重量:24kg。'
        ).padEnd(7600, '旧')
        const firstRound = [
          f.user('old-u', 'OLD_ORIGINAL_HEAD ' + 'history '.repeat(13_000)),
          f.assistant('old-a', 'OLD_ORIGINAL_TAIL'),
        ]
        const originalFetch = window.fetch
        let bootstrapping = true
        const calls = []
        try {
          window.fetch = async (url, init) => {
            if (!String(url).endsWith('/messages')) return originalFetch(url, init)
            const body = JSON.parse(init.body)
            if (!body.max_tokens) {
              const input = JSON.stringify(body.messages)
              const hasEvidence = [
                '故事开头',
                '故事中段',
                '故事末段',
                '看守姓名未记录',
                '阿若=林诺',
                '成都',
                '6月12日18:30',
                '2.4kg',
              ].every((fact) => input.includes(fact))
              const latestWins = [
                ['阿若=林澄', '阿若=林诺'],
                ['广州', '成都'],
                ['6月21日', '6月12日18:30'],
                ['24kg', '2.4kg'],
              ].every(([old, latest]) => input.lastIndexOf(latest) > input.lastIndexOf(old))
              calls.push({ kind: 'answer', input })
              return a.response(
                hasEvidence && latestWins
                  ? '阿若是林诺。地点成都。灯塔于六月十二日 18:30 关闭，钥匙重 2.4 kg。看守姓名未记录。'
                  : '模拟回答收到的材料不全。'
              )
            }
            if (bootstrapping) return a.response('BASE')
            const {
              previous_summary: prior,
              conversation_excerpt: excerpt,
              summaries,
            } = JSON.parse(body.messages[0].content)
            const oldInLeaf = Boolean(prior?.length >= 7600 && excerpt)
            calls.push({
              kind: 'summary',
              stage: summaries ? 'merge' : 'leaf',
              oldInLeaf,
              previousChars: prior?.length ?? 0,
              budget: body.max_tokens,
              input: excerpt ?? summaries.join('\n'),
            })
            const usage = {
              input_tokens: 500,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 0,
              output_tokens: 100,
            }
            if (oldInLeaf) return a.response('TRUNCATED_MERGE_NOT_A_SUMMARY', usage, 'max_tokens')
            if (summaries) {
              const input = summaries.join('\n')
              return a.response(
                input.includes(oldFacts) && input.includes(acceptedFacts)
                  ? oldFacts + acceptedFacts
                  : input,
                usage
              )
            }
            return a.response(
              excerpt.includes('更正：') ? acceptedFacts : '近期情节已确认。',
              usage
            )
          }
          const base = await a.compression.generateContextSummary(
            { kind: 'deepseek', model: 'deepseek-flash', apiKey: 'synthetic-only' },
            [firstRound],
            undefined,
            { start: 0, end: 1, limit: 65_536 },
            new AbortController().signal,
            { sessionId: 'synthetic-old-summary', record: async () => {}, progress: () => {} }
          )
          bootstrapping = false
          const file = {
            id: 'current-document',
            serverId: 'file-api-current-document',
            name: 'current.docx',
            size: 64,
            isImage: false,
            mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          }
          const id = 'tiny-correction'
          await a.seed([
            f.session({
              id,
              contextSummary: { ...base, text: oldSummary },
              messages: [
                firstRound[0],
                firstRound[1],
                f.user('correction-u', correction),
                f.assistant('correction-a', '确认，以更正为准。'),
                ...Array.from({ length: 4 }, (_, i) => [
                  f.user('recent-u-' + i, '最近情节 ' + i),
                  f.assistant('recent-a-' + i, '最近答复 ' + i),
                ]).flat(),
                f.user('current-u', 'CURRENT_QUESTION 请按更正后的人物与日期续写。', {
                  files: [file],
                }),
                f.assistant('current-a', '', {
                  status: 'error',
                  error: {
                    kind: 'http',
                    status: 400,
                    message: '',
                    localMessage: { key: 'replyContextTooLong' },
                  },
                }),
              ],
            }),
          ])
          a.store.retryContextReply(id, 'current-a', 'compress')
          await a.waitIdle()
          const saved = await a.db.loadSession(id)
          const answers = calls.filter((call) => call.kind === 'answer')
          return {
            correctionChars: correction.length,
            oldSummaryChars: oldSummary.length,
            summaryCalls: calls
              .filter((call) => call.kind === 'summary')
              .map(({ input, ...call }) => ({
                ...call,
                currentLeaked: /CURRENT_QUESTION|current\.docx|file-api-current-document/.test(
                  input
                ),
              })),
            answerCalls: answers.length,
            answerFileMentions: answers[0]?.input.match(/file-api-current-document/g)?.length,
            answerQuestionMentions: answers[0]?.input.match(/CURRENT_QUESTION/g)?.length,
            status: saved.messages.at(-1).status,
            error: saved.messages.at(-1).error?.localMessage?.key,
            answer: a.reply.getReplyText(saved.messages.at(-1)),
            finalSummary: saved.contextSummary?.text,
            originalPreserved:
              saved.messages[0].content === firstRound[0].content &&
              saved.messages[2].content === correction &&
              saved.messages.at(-2).files[0].id === file.id,
          }
        } finally {
          window.fetch = originalFetch
        }
      })
      assert.equal(result.correctionChars, 41)
      assert.equal(result.oldSummaryChars, 7600)
      assert.ok(result.summaryCalls.some(({ stage }) => stage === 'leaf'))
      assert.equal(
        result.status,
        'done',
        'stopped with ' +
          result.error +
          ' after summary requests ' +
          JSON.stringify(result.summaryCalls)
      )
      assert.ok(
        result.summaryCalls.every(({ oldInLeaf, currentLeaked }) => !oldInLeaf && !currentLeaked)
      )
      assert.equal(result.answerCalls, 1)
      assert.equal(result.answerFileMentions, 1)
      assert.equal(result.answerQuestionMentions, 1)
      for (const fact of ['故事开头', '故事中段', '故事末段', '看守姓名未记录']) {
        assert.ok(result.finalSummary.includes(fact), fact)
      }
      assert.doesNotMatch(result.finalSummary, /TRUNCATED_MERGE_NOT_A_SUMMARY/)
      assert.match(result.answer, /阿若是林诺.*成都.*六月十二日 18:30.*2\.4 kg.*看守姓名未记录/)
      assert.doesNotMatch(result.answer, /阿若是林澄|广州|六月二十一日|24 kg/)
      assert.equal(result.originalPreserved, true)
    }
  )
}
