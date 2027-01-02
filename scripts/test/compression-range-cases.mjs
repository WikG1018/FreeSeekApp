import assert from 'node:assert/strict'

export const runCompressionRangeCases = async (run) => {
  await run(
    'targeted compression preserves baseline groups and isolates just the declined turn',
    async (page) => {
      const report = await page.evaluate(async () => {
        const a = window.__audit,
          c = a.compression,
          f = a.fixtures
        const rounds = Array.from({ length: 865 }, (_, i) => [
          f.user('q' + i, 'Q' + (i + 1) + '#' + '春'.repeat(954), {
            createdAt: 1700000000000 + i * 2000,
          }),
          f.assistant('a' + i, '回答完毕', { createdAt: 1700000001000 + i * 2000 }),
        ])
        const original = window.fetch
        const connection = { kind: 'deepseek', model: 'deepseek-flash', apiKey: 'synthetic' }
        const plan = c.planCompression(rounds, undefined, connection)
        const results = []
        try {
          for (const mode of ['normal', 'one', 'auto', 'both', 'resume', 'merge-declined']) {
            const calls = [],
              charges = [],
              percents = []
            let checkpoint
            window.fetch = async (url, init) => {
              if (!String(url).endsWith('/messages')) return original(url, init)
              const body = JSON.parse(init.body)
              const input = a.readCompressionInput(body)
              if (input.summaries)
                return mode === 'merge-declined'
                  ? a.response('discard', undefined, 'refusal')
                  : a.response(input.summaries.join(' '))
              const ids = [...input.conversation_excerpt.matchAll(/Q(\d+)#/g)].map((m) => +m[1])
              calls.push([ids[0], ids.at(-1), body.max_tokens])
              const reject =
                mode === 'both'
                  ? ids[0] <= 224
                  : mode !== 'normal' && mode !== 'merge-declined' && ids.includes(83)
              return reject
                ? a.response('discard', undefined, 'refusal')
                : a.response('fact-' + ids[0])
            }
            const execute = async (saved, stop) => {
              const ctrl = new AbortController()
              return c.generateContextSummary(connection, rounds, undefined, plan, ctrl.signal, {
                sessionId: 'fixture-' + mode,
                retryRetained: mode !== 'auto',
                checkpoint: saved,
                progress: (n) => percents.push(n),
                record: async (charge, cp) => {
                  if (charge) charges.push(charge.requestId)
                  if (cp) checkpoint = structuredClone(cp)
                  if (stop && cp?.splitCalls === 1) ctrl.abort()
                },
              })
            }
            if (mode === 'resume') {
              await execute(undefined, true).catch((e) => {
                if (e.name !== 'AbortError') throw e
              })
              percents.length = 0
            }
            const summary = await execute(checkpoint, false)
            results.push({
              mode,
              calls,
              unique: charges.length === new Set(charges).size,
              monotone: percents.every((v, i) => !i || percents[i - 1] <= v),
              text: summary.text,
              saved: c.compressedRoundCount(summary),
              raw: c.uncompressedRounds(rounds, summary).map(([q]) => q.id),
              refusals: summary.retainedReasons,
            })
          }
        } finally {
          window.fetch = original
        }
        return results
      })
      const [normal, one, auto, both, resumed, merge] = report
      assert.deepEqual(
        normal.calls.map((r) => r.slice(0, 2)),
        [
          [1, 224],
          [225, 448],
          [449, 672],
          [673, 861],
        ]
      )
      for (const item of report) {
        assert.deepEqual(item.calls.slice(0, 4), normal.calls, item.mode)
        assert.ok(item.unique && item.monotone, item.mode)
        assert.doesNotMatch(item.text, /discard/)
        assert.ok(
          item.calls.slice(4).every(([start, end]) => start >= 1 && end <= 224 && end - start < 223)
        )
      }
      assert.equal(normal.saved, 861)
      assert.equal(one.saved, 860)
      assert.deepEqual(one.raw, ['q82', 'q861', 'q862', 'q863', 'q864'])
      assert.deepEqual(one.calls, resumed.calls)
      assert.equal(resumed.saved, 860)
      assert.ok(one.calls.length <= 20)
      assert.equal(auto.calls.length, 8)
      assert.equal(auto.saved, 805)
      assert.equal(both.calls.length, 6)
      assert.equal(both.saved, 637)
      assert.equal(both.refusals.length, 2)
      assert.equal(merge.saved, 861)
      assert.match(merge.text, /fact-1.*fact-225.*fact-449.*fact-673/s)
    }
  )

  await run(
    'targeted compression repairs a persisted 861-turn refusal without discarding successful notes',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit,
          f = a.fixtures,
          c = a.compression,
          id = 'old-all'
        const rounds = Array.from({ length: 865 }, (_, i) => [
          f.user('q' + i, 'Q' + (i + 1) + '#' + '春'.repeat(954)),
          f.assistant('a' + i, '回答完毕'),
        ])
        a.settings.setApiKey('synthetic')
        const original = window.fetch
        let stage = 0
        const calls = [[], [], [], []]
        try {
          window.fetch = async (url, init) => {
            if (!String(url).endsWith('/messages')) return original(url, init)
            const input = a.readCompressionInput(JSON.parse(init.body))
            if (input.summaries) return a.response(input.summaries.join(' '))
            const ids = [...input.conversation_excerpt.matchAll(/Q(\d+)#/g)].map((m) => +m[1])
            calls[stage].push([ids[0], ids.at(-1)])
            if (!stage || (stage === 2 && (ids[0] <= 224 || ids[0] > 672))) {
              return a.response('discard', undefined, 'refusal')
            }
            return a.response('fact-' + ids[0])
          }
          await a.seed([f.session({ id, messages: rounds.flat() })])
          await a.store.compressSession(id).catch((e) => {
            if (e.localMessage?.key !== 'compressionFailedRefused') throw e
          })
          const persisted = await a.db.loadSession(id)
          // Reconstitute the old four unsplit ranges with the exact durable identity.
          const cp = persisted.compressionCheckpoint
          cp.retainedReasons = calls[0]
            .slice(0, 4)
            .map(([first, end]) => ({ start: first - 1, end, reason: 'refusal' }))
          delete cp.splitCalls
          a.store.useChatStore.setState({ sessionCache: { [id]: persisted } })
          stage = 1
          const before = a.store.compressionPreflight(id)
          const percent = Math.round((c.estimateContextHistory(rounds).tokens / 1048576) * 100)
          stage = 2
          const first = await a.store.compressSession(id, { kind: 'repair' })
          const remain = a.store.compressionPreflight(id)
          stage = 3
          const second = await a.store.compressSession(id, { kind: 'repair' })
          const saved = await a.db.loadSession(id)
          return {
            calls,
            percent,
            pending: before.repairRounds,
            remaining: remain.repairRounds,
            first: c.compressedRoundCount(first),
            second: c.compressedRoundCount(second),
            main: second.text,
            supplement: second.supplements?.[0].text,
            count: saved.messages.length,
            remainingFinal: a.store.compressionPreflight(id).repairRounds,
          }
        } finally {
          window.fetch = original
        }
      })
      assert.equal(result.percent, 96)
      assert.equal(result.pending, 861)
      assert.equal(result.calls[1].length, 0)
      assert.equal(result.calls[2].length, 8)
      assert.equal(result.remaining, 413)
      assert.equal(result.first, 448)
      assert.ok(result.calls[3].every(([first, last]) => last <= 224 || first > 672))
      assert.equal(result.second, 861)
      assert.match(result.main, /fact-225/)
      assert.match(result.supplement, /fact-1/)
      assert.equal(result.count, 1730)
      assert.equal(result.remainingFinal, 0)
    }
  )

  await run(
    'targeted compression selects a middle span once, keeps order on send and survives a ZIP round trip',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit,
          f = a.fixtures,
          id = 'timeline',
          c = a.compression
        const messages = Array.from({ length: 16 }, (_, i) => [
          f.user('user' + i, 'TURN-' + (i + 1) + '#' + '图书信息'.repeat(120)),
          f.assistant('reply' + i, '答复' + i),
        ]).flat()
        await a.seed([f.session({ id, messages })])
        a.settings.setApiKey('fake')
        const original = window.fetch,
          calls = []
        let sent
        try {
          window.fetch = async (url, init) => {
            if (!String(url).endsWith('/messages')) return original(url, init)
            const body = JSON.parse(init.body)
            if (body.messages.length > 1) {
              sent = JSON.stringify(body.messages)
              return a.response('确认完毕')
            }
            const input = a.readCompressionInput(body)
            if (input.summaries) return a.response(input.summaries.join(' '))
            const ids = [...input.conversation_excerpt.matchAll(/TURN-(\d+)#/g)].map((m) => +m[1])
            calls.push(ids)
            return a.response('NOTE-' + ids[0] + '#')
          }
          const first = await a.store.compressSession(id, { kind: 'range', start: 3, end: 9 })
          const zip = await a.exportArchive([await a.db.loadSession(id)])
          await a.backup.clearHistory()
          await a.backup.importHistory(new File([zip], 'copy.zip'))
          const restored = await a.db.loadSession(id)
          a.store.useChatStore.setState({ activeId: id, sessionCache: { [id]: restored } })
          a.drafts.setDraftText(id, '下一轮')
          a.store.sendMessage(id)
          await a.waitIdle()
          const active = await a.db.loadSession(id)
          const next = await a.store.compressSession(id)
          return {
            calls,
            sent,
            gap: first.deferredRanges,
            restored: restored.contextSummary.deferredRanges,
            valid: !!c.applicableSummary(
              restored.contextSummary,
              c.contextRounds(restored.messages)
            ),
            raw: c
              .uncompressedRounds(c.contextRounds(active.messages), next)
              .map(([q]) => q.content.slice(0, 8)),
            count: c.compressedRoundCount(next),
            nextGap: next.deferredRanges,
          }
        } finally {
          window.fetch = original
        }
      })
      assert.deepEqual(result.gap, [{ start: 0, end: 3 }])
      assert.deepEqual(result.restored, result.gap)
      assert.ok(result.valid)
      assert.deepEqual(result.calls[0], [4, 5, 6, 7, 8, 9])
      assert.doesNotMatch(result.sent, /TURN-[4-9]#/)
      assert.match(result.sent, /TURN-1#.*TURN-3#.*NOTE-4#.*TURN-10#.*TURN-16#/s)
      assert.deepEqual(result.calls.slice(1).flat(), [1, 2, 3, 10, 11, 12, 13])
      assert.equal(result.count, 13)
      assert.equal(result.raw.length, 4)
      assert.equal(result.nextGap, undefined)
    }
  )

  await run(
    'targeted compression range sheet previews Chinese turns and validates input without a paid request',
    async (page) => {
      await page.setViewportSize({ width: 320, height: 710 })
      await page.evaluate(async () => {
        const a = window.__audit,
          f = a.fixtures,
          id = 'chosen'
        a.settings.setApiKey('fake')
        a.settings.setLocale('zh-CN')
        const messages = Array.from({ length: 24 }, (_, i) => [
          f.user('user' + i, '第' + (i + 1) + '次讨论 · 图书馆搬迁计划'),
          f.assistant('reply' + i, '请提前联系志愿者，安排搬运时间和图书分类。'.repeat(9)),
        ]).flat()
        await a.seed([f.session({ id, messages })])
        a.openContextSummary(id)
        const original = window.fetch
        window.__calls = []
        window.fetch = async (url, init) => {
          if (!String(url).endsWith('/messages')) return original(url, init)
          window.__calls.push(a.readCompressionInput(JSON.parse(init.body)).conversation_excerpt)
          return a.response('已确定图书馆搬迁计划，需联系志愿者。')
        }
      })
      const row = page.getByTestId('compression-inline')
      await row.getByRole('button', { name: /压缩范围/ }).click()
      const sheet = page.getByRole('dialog', { name: '压缩范围' })
      await sheet.getByText('指定聊天范围').click()
      const field = (name) => sheet.getByRole('textbox', { name })
      await field('从第几轮').fill('11')
      await field('到第几轮').fill('5')
      const confirm = sheet.getByRole('button', { name: '确定' })
      await sheet.getByRole('alert').waitFor()
      assert.equal(await confirm.isDisabled(), true)
      await field('到第几轮').fill('15')
      await sheet.getByText('本次将整理 5 轮聊天').waitFor()
      assert.equal(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true)
      await confirm.click()
      await sheet.waitFor({ state: 'hidden' })
      assert.deepEqual(await page.evaluate(() => window.__calls), [])
      await row.getByText('整理所选聊天').click()
      await page.evaluate(() => window.__audit.waitIdle())
      const sent = await page.evaluate(() => window.__calls)
      assert.equal(sent.length, 1)
      assert.match(sent[0], /第11次讨论.*第15次讨论/s)
      assert.doesNotMatch(sent[0], /第10次讨论|第16次讨论/)
      await row.getByText('压缩成功').waitFor()
    }
  )
  await run(
    'targeted compression keeps adjacent single declines separate and never reapplies after a model change',
    async (page) => {
      const data = await page.evaluate(async () => {
        const a = window.__audit,
          f = a.fixtures,
          id = 'two-single'
        const rounds = Array.from({ length: 10 }, (_, i) => [
          f.user('user' + i, 'TURN-' + (i + 1) + '#' + '春'.repeat(800)),
          f.assistant('reply' + i, '确认'),
        ])
        a.settings.setApiKey('fake')
        await a.seed([f.session({ id, messages: rounds.flat() })])
        const original = window.fetch,
          calls = []
        window.fetch = async (url, init) => {
          if (!String(url).endsWith('/messages')) return original(url, init)
          const input = a.readCompressionInput(JSON.parse(init.body))
          if (input.summaries) return a.response(input.summaries.join(' '))
          const ids = [...input.conversation_excerpt.matchAll(/TURN-(\d+)#/g)].map((m) => +m[1])
          calls.push(ids)
          if (ids.includes(1) || ids.includes(2)) return a.response('discard', undefined, 'refusal')
          return a.response('可用摘要')
        }
        try {
          const error = await a.store
            .compressSession(id, { kind: 'range', start: 0, end: 2 })
            .catch((e) => e.localMessage.key)
          a.providers.selectModel({ providerId: 'deepseek', model: 'deepseek-v4-pro' })
          const check = a.store.compressionPreflight(id)
          const final = await a.store.compressSession(id)
          return {
            error,
            calls,
            groups: check.declined,
            canRepair: check.repairRounds,
            final: final.retainedReasons,
          }
        } finally {
          window.fetch = original
        }
      })
      assert.equal(data.error, 'compressionFailedRefused')
      assert.deepEqual(data.calls, [[1, 2], [1], [2], [3, 4, 5, 6]])
      assert.equal(data.groups.length, 2)
      assert.equal(data.canRepair, 0)
      assert.deepEqual(data.final, data.groups)
    }
  )

  await run(
    'targeted compression repairs multiple old groups on demand only, preserving original files, edited notes and skipped turns',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit,
          f = a.fixtures,
          id = 'old-selected'
        a.settings.setApiKey('fake')
        const file = {
          name: '历史文件.txt',
          size: 2,
          id: 'old-file',
          isImage: false,
          mimeType: 'text/plain',
          serverId: null,
        }
        const rounds = Array.from({ length: 18 }, (_, i) => [
          f.user(
            'user' + i,
            'ITEM-' + (i + 1) + '#' + '参考资料'.repeat(120),
            i === 5 ? { files: [file] } : {}
          ),
          f.assistant('reply' + i, '已确认'),
        ])
        const retainedRanges = [
          { start: 2, end: 6 },
          { start: 7, end: 11 },
        ]
        const prior = {
          text: '用户手动更正的预约时间是周四。',
          coveredRounds: 12,
          retainedRanges,
          updatedAt: Date.now(),
          retainedReasons: retainedRanges.map((r) => ({ ...r, reason: 'refusal' })),
          signature: a.compression.summarySignature(rounds, 12, retainedRanges),
        }
        const calls = []
        const original = window.fetch
        window.fetch = async (url, init) => {
          if (!String(url).endsWith('/messages')) return original(url, init)
          const input = a.readCompressionInput(JSON.parse(init.body))
          if (input.summaries) return a.response(input.summaries.join(' '))
          const ids = [...input.conversation_excerpt.matchAll(/ITEM-(\d+)#/g)].map((m) => +m[1])
          calls.push(ids)
          if (ids.includes(6)) return a.response('discard', undefined, 'refusal')
          return a.response('note-' + ids[0] + '#')
        }
        await a.seed(
          [f.session({ id, messages: rounds.flat(), contextSummary: prior })],
          [{ id: file.id, blob: new Blob(['OK']) }]
        )
        window.__undo = () => {
          window.fetch = original
        }
        window.__scopeState = { id, calls }
        return { n: calls.length, plan: a.store.compressionPreflight(id).repairRounds }
      })
      assert.deepEqual(result, { n: 0, plan: 8 })
      const row = page.getByTestId('compression-inline')
      await row.getByText('还有 8 轮聊天可以重新整理').click()
      assert.equal(await page.evaluate(() => window.__scopeState.calls.length), 0)
      await row.getByRole('button', { name: '重新整理', exact: true }).click()
      await page.evaluate(() => window.__audit.waitIdle())
      const out = await page.evaluate(async () => {
        const a = window.__audit,
          { id, calls } = window.__scopeState
        window.__undo()
        const s = await a.db.loadSession(id)
        const summary = s.contextSummary
        const zip = await a.exportArchive([s])
        await a.backup.clearHistory()
        await a.backup.importHistory(new File([zip], 'selected.zip'))
        const copy = await a.db.loadSession(id)
        return {
          calls,
          raw: summary.retainedRanges,
          main: summary.text,
          notes: summary.supplements.map((x) => x.ranges),
          restored: copy.contextSummary.supplements.map((x) => x.ranges),
          file: await (await a.db.loadFile('old-file')).text(),
        }
      })
      assert.deepEqual(out.calls, [[3, 4], [5, 6], [8, 9], [10, 11], [5], [6]])
      assert.deepEqual(out.raw, [{ start: 5, end: 6 }])
      assert.equal(out.main, '用户手动更正的预约时间是周四。')
      assert.deepEqual(out.notes, [[{ start: 2, end: 5 }], [{ start: 7, end: 11 }]])
      assert.deepEqual(out.notes, out.restored)
      assert.equal(out.file, 'OK')
    }
  )

  await run(
    'targeted compression honors keep-last only once and rejects invalid boundaries',
    async (page) => {
      const data = await page.evaluate(async () => {
        const a = window.__audit,
          f = a.fixtures,
          id = 'keep-once'
        a.settings.setApiKey('fake')
        await a.seed([
          f.session({
            id,
            messages: Array.from({ length: 30 }, (_, i) => [
              f.user('q' + i, 'Q' + (i + 1) + '#' + '春'.repeat(500)),
              f.assistant('a' + i, '已确认'),
            ]).flat(),
          }),
        ])
        const original = window.fetch,
          calls = []
        window.fetch = async (url, init) => {
          if (!String(url).endsWith('/messages')) return original(url, init)
          const input = a.readCompressionInput(JSON.parse(init.body))
          if (input.summaries) return a.response(input.summaries.join(' '))
          const ids = [...input.conversation_excerpt.matchAll(/Q(\d+)#/g)].map((m) => +m[1])
          calls.push([ids[0], ids.at(-1)])
          return a.response('可用摘要' + ids[0])
        }
        try {
          const errors = []
          for (const choice of [
            { kind: 'keep', count: 31 },
            { kind: 'range', start: 2, end: 1 },
            { kind: 'range', start: 0, end: 31 },
          ])
            errors.push(await a.store.compressSession(id, choice).catch((e) => e.localMessage.key))
          const first = await a.store.compressSession(id, { kind: 'keep', count: 15 })
          const second = await a.store.compressSession(id)
          return { errors, calls, one: first.coveredRounds, two: second.coveredRounds }
        } finally {
          window.fetch = original
        }
      })
      assert.deepEqual(data.errors, Array(3).fill('compressionUnavailable'))
      assert.deepEqual(data.calls, [
        [1, 15],
        [16, 26],
      ])
      assert.equal(data.one, 15)
      assert.equal(data.two, 26)
    }
  )
  await run(
    'targeted compression sizes custom windows from 8K to 1M, and carries every turn when a group fails',
    async (page) => {
      const reports = await page.evaluate(async () => {
        const a = window.__audit,
          c = a.compression,
          f = a.fixtures
        const rounds = Array.from({ length: 84 }, (_, i) => [
          f.user('u-' + i, 'ROUND-' + i + '#' + '春'.repeat(710)),
          f.assistant('a-' + i, '回应'),
        ])
        const out = [],
          original = window.fetch
        const url = 'https://ranges.example/v1',
          model = 'qa-scope-model'
        try {
          for (const preset of [
            'auto-8k',
            8192,
            32768,
            131072,
            262144,
            524288,
            1048576,
            undefined,
          ]) {
            const windowSize = preset === 'auto-8k' ? 8192 : preset
            a.providers.saveProvider(
              {
                ...a.providers.emptyProfile(),
                model,
                models: [model],
                name: '合成验收',
                url,
                contextWindows: windowSize ? { [model]: windowSize } : {},
                stream: false,
              },
              true
            )
            const calls = []
            window.fetch = async (target, init) => {
              if (!String(target).startsWith(url + '/chat/completions'))
                return original(target, init)
              const body = JSON.parse(init.body)
              const input = a.readCompressionInput(body)
              const ids = [...(input.conversation_excerpt ?? '').matchAll(/ROUND-(\d+)#/g)].map(
                (m) => +m[1]
              )
              if (ids.length) calls.push(ids)
              return Response.json({
                model,
                choices: [
                  {
                    message: { content: input.summaries?.join(' ') ?? '记录' + ids[0] },
                    finish_reason: ids.includes(31) ? 'content_filter' : 'stop',
                  },
                ],
              })
            }
            const id = 'fixture-' + (preset || 'unknown')
            await a.seed([f.session({ id, messages: rounds.flat() })])
            // At 8K the default input reservation leaves room for only two of these
            // recent turns. An explicit selection must still keep exactly four.
            const summary = await a.store.compressSession(
              id,
              preset === 'auto-8k' ? undefined : { kind: 'keep', count: 4 }
            )
            const raw = c.uncompressedRounds(rounds, summary)
            out.push({
              windowSize: preset,
              calls: calls.length,
              raw: raw.map(([q]) => q.id),
              coverage: c.compressedRoundCount(summary) + raw.length,
              unique: new Set(calls.map((x) => x.join(','))).size,
            })
          }
        } finally {
          window.fetch = original
        }
        return out
      })
      for (const result of reports) {
        assert.equal(result.coverage, 84)
        assert.deepEqual(
          result.raw,
          result.windowSize === 'auto-8k'
            ? ['u-31', 'u-82', 'u-83']
            : ['u-31', 'u-80', 'u-81', 'u-82', 'u-83'],
          String(result.windowSize)
        )
        assert.equal(result.calls, result.unique)
      }
    }
  )

  await run(
    'custom compression supports quick entry, style presets, custom instructions, dedicated model, recompression, supplement edits and full restore',
    async (page) => {
      await page.setViewportSize({ width: 1280, height: 800 })
      await page.evaluate(async () => {
        const a = window.__audit,
          f = a.fixtures,
          id = 'custom-compress-e2e'
        a.settings.setApiKey('synthetic-official')
        a.settings.setLocale('zh-CN')
        a.providers.saveProvider(
          {
            ...a.providers.emptyProfile(),
            name: '经济压缩模型',
            model: 'cheap-mini',
            models: ['cheap-mini'],
            url: 'https://cheap-compress.example/v1',
            contextWindows: { 'cheap-mini': 65536 },
            modelSettings: { 'cheap-mini': { stream: false, maxOutputTokens: 2048 } },
          },
          false
        )
        const messages = Array.from({ length: 12 }, (_, i) => [
          f.user('cc-u' + i, `第 ${i + 1} 轮 · PostgreSQL 索引与接口字段排查：` + '详细日志与性能指标。'.repeat(55)),
          f.assistant('cc-a' + i, '已记录排查结论与优化建议。'.repeat(40)),
        ]).flat()
        await a.seed([f.session({ id, messages })])
        window.__customCalls = []
        const original = window.fetch
        window.fetch = async (url, init) => {
          const parsedUrl = new URL(String(url), location.href)
          if (parsedUrl.hostname === 'cheap-compress.example') {
            const body = JSON.parse(init.body)
            window.__customCalls.push({
              host: parsedUrl.hostname,
              model: body.model,
              system: body.messages?.[0]?.content ?? '',
            })
            return Response.json({
              model: 'cheap-mini',
              choices: [
                {
                  message: { content: '自定义技术摘要：已保留 PostgreSQL 索引和接口字段。' },
                  finish_reason: 'stop',
                },
              ],
              usage: { prompt_tokens: 400, completion_tokens: 40 },
            })
          }
          if (String(url).endsWith('/messages')) {
            const body = JSON.parse(init.body)
            window.__customCalls.push({
              host: 'deepseek',
              model: body.model,
              system: body.system ?? '',
            })
            return a.response('官方模型摘要结果。')
          }
          return original(url, init)
        }
      })

      // 1. Open ContextUsage popover and launch Custom Compression dialog
      await page.getByTestId('context-usage').click()
      const quick = page.getByTestId('context-quick-compress')
      await quick.waitFor()
      await quick.getByRole('button', { name: '自定义压缩…' }).click()

      const dialog = page.getByRole('dialog', { name: '自定义压缩' })
      await dialog.waitFor()
      await dialog.getByRole('button', { name: /代码与技术/ }).click()
      await dialog
        .getByLabel('自定义保留要求')
        .fill('务必保留 PostgreSQL 索引定义和接口字段')
      await dialog.getByRole('button', { name: '+ 存为常用模板' }).click()
      await dialog.getByLabel('模板名称').fill('项目排障模板')
      await dialog.getByRole('button', { name: '确定', exact: true }).click()
      await dialog.getByRole('button', { name: '★ 项目排障模板' }).waitFor()

      // Pick dedicated lightweight model
      await dialog.getByRole('button', { name: '压缩模型' }).click()
      await page.getByRole('option', { name: /cheap-mini/ }).click()
      await dialog.getByLabel('记住本次策略为默认').check()
      // Saving a default fails before any billed request; keep the exact form for retry.
      await page.evaluate(() => {
        const original = Storage.prototype.setItem
        Storage.prototype.setItem = function (key, value) {
          if (key === 'freeseek:compression-prefs') {
            Storage.prototype.setItem = original
            throw new DOMException('fixture', 'QuotaExceededError')
          }
          return original.call(this, key, value)
        }
      })
      await dialog.getByRole('button', { name: /开始压缩（8 轮）/ }).click()
      await dialog.getByRole('alert').filter({ hasText: '设置未保存' }).waitFor()
      assert.equal(await dialog.getByLabel('自定义保留要求').inputValue(), '务必保留 PostgreSQL 索引定义和接口字段')
      assert.equal(await page.evaluate(() => window.__customCalls.length), 0)
      await dialog.getByRole('button', { name: /开始压缩（8 轮）/ }).click()
      await dialog.waitFor({ state: 'hidden' })
      await page.evaluate(() => window.__audit.waitIdle())

      // 2. Verify dedicated model + custom instructions + default prefs persisted + recompress + supplement edit + full restore
      const verified = await page.evaluate(async () => {
        const a = window.__audit
        const id = 'custom-compress-e2e'
        const savedSession = await a.db.loadSession(id)
        const firstCalls = window.__customCalls.slice()
        const prefs = a.settings.useSettings.getState().compressionPrefs

        // Recompress covered turns with a different style & instruction (even if summary is longer than previous terse summary)
        const recompressed = await a.store.compressSession(
          id,
          { kind: 'keep', count: 4 },
          {
            style: 'story',
            density: 'detailed',
            customInstruction: '保留完整时间线',
            recompressCovered: true,
          }
        )
        const secondCall = window.__customCalls.at(-1)

        // Create a positioned supplement and edit it via editContextSummary(..., 0)
        const withSupplement = {
          ...recompressed,
          supplements: [
            {
              ranges: [{ start: 0, end: 2 }],
              text: '旧补充内容',
              firstAt: savedSession.messages[0].createdAt,
              lastAt: savedSession.messages[2].createdAt,
            },
          ],
        }
        const updatedSession = { ...a.store.useChatStore.getState().sessionCache[id], contextSummary: withSupplement }
        await a.db.saveSession(updatedSession)
        a.store.useChatStore.setState((s) => ({
          sessionCache: {
            ...s.sessionCache,
            [id]: updatedSession,
          },
        }))
        const editedSup = await a.store.editContextSummary(id, withSupplement, '已修改的补充摘要', 0)
        const afterEdit = a.store.useChatStore.getState().sessionCache[id].contextSummary

        // Restore full context from a normal (non-recentOnly) summary
        await a.store.restoreFullContext(id, afterEdit)
        const afterRestore = await a.db.loadSession(id)

        return {
          firstHost: firstCalls[0]?.host,
          firstModel: firstCalls[0]?.model,
          firstHasTech: /technical accuracy/i.test(firstCalls[0]?.system ?? ''),
          firstHasCustom: (firstCalls[0]?.system ?? '').includes('务必保留 PostgreSQL 索引定义和接口字段'),
          savedTemplateCount: prefs.templates.length,
          savedModelMode: prefs.model.mode,
          secondHasStory: /narrative continuity/i.test(secondCall?.system ?? ''),
          secondHasCustom: (secondCall?.system ?? '').includes('保留完整时间线'),
          editedSup,
          supplementText: afterEdit?.supplements?.[0]?.text,
          restoredCleared: afterRestore?.contextSummary === undefined,
        }
      })

      assert.deepEqual(verified, {
        firstHost: 'cheap-compress.example',
        firstModel: 'cheap-mini',
        firstHasTech: true,
        firstHasCustom: true,
        savedTemplateCount: 1,
        savedModelMode: 'fixed',
        secondHasStory: true,
        secondHasCustom: true,
        editedSup: true,
        supplementText: '已修改的补充摘要',
        restoredCleared: true,
      })

      // 3. Verify Settings -> 对话偏好 -> 长对话与压缩 renders upgraded controls and saved template
      await page.evaluate(() => window.__audit.settingsDialog.openSettings('chat'))
      await page.getByText('长对话与压缩', { exact: true }).waitFor()
      await page.getByRole('radio', { name: '70%' }).click()
      assert.equal(
        await page.evaluate(() => window.__audit.settings.useSettings.getState().compressionPrefs.threshold),
        0.7
      )
      await page.getByText('自定义压缩模板（1）').click()
      await page.getByText('项目排障模板', { exact: true }).waitFor()
    }
  )
}
