import assert from 'node:assert/strict'

export const runRetainedCompressionCases = async (run) => {
  await run(
    'retained compression retries technical originals inline after a model switch',
    async (page) => {
      const initial = await page.evaluate(async () => {
        const a = window.__audit
        const f = a.fixtures
        const id = 'retained-mixed'
        const model = 'compression-small'
        a.settings.setApiKey('synthetic-key')
        a.settings.setAutoCompress(false)
        a.providers.saveProvider(
          {
            ...a.providers.emptyProfile(),
            model,
            models: [model],
            name: 'Fixture small',
            url: 'https://retained-small.example/v1',
            stream: false,
            contextWindows: { [model]: 32_768 },
            maxOutputTokens: 1024,
          },
          true
        )
        const origins = ['A_FIRST', 'B_TECHNICAL', 'C_CORRECTION', 'D_DECLINED']
        const time = Date.UTC(2026, 3, 10, 6)
        const file = {
          id: 'retained-b-file',
          name: 'asset-b.txt',
          serverId: 'file-api-retained-b',
          size: 21,
          mimeType: 'text/plain',
          isImage: false,
        }
        const messages = origins.flatMap((tag, index) => [
          f.user('u-' + index, (tag + ' documented maintenance notes. ').repeat(570), {
            createdAt: time + index * 86_400_000,
            ...(index === 1 && { files: [file] }),
          }),
          f.assistant('a-' + index, tag + ' recorded', {
            createdAt: time + index * 86_400_000 + 1000,
          }),
        ])
        messages.push(
          ...Array.from({ length: 4 }, (_, i) => [
            f.user('recent-u-' + i, 'RECENT_ORIGINAL_' + i),
            f.assistant('recent-a-' + i, '保持原始答复 ' + i),
          ]).flat()
        )
        await a.seed(
          [f.session({ id, messages })],
          [
            {
              id: file.id,
              blob: new Blob(['signed original bytes']),
            },
          ]
        )
        const ordinary = window.fetch
        const calls = []
        const notes =
          'A可信手工笔记。四月十日工单号码原报 52。随后 C 把阀门压力修正为 31 kPa，旧值已作废。'
        let stage = 'normal'
        window.fetch = async (url, init) => {
          if (
            !String(url).includes('retained-small.example/') &&
            !String(url).endsWith('/messages')
          ) {
            return ordinary(url, init)
          }
          const body = JSON.parse(init.body)
          const input = a.readCompressionInput(body)
          if (!input) {
            calls.push({ stage, chat: true, content: JSON.stringify(body.messages) })
            return a.response('正式回复。')
          }
          const material = input.conversation_excerpt ?? input.summaries.join('\n')
          const markers = origins.filter((tag) => material.includes(tag))
          calls.push({ stage, markers, budget: body.max_tokens, model: body.model })
          if (stage === 'retained') {
            return a.response('B 在四月十一日曾记录旧阀门压力 24 kPa，并将工单号码更正为 77。')
          }
          const refuse = markers.includes('D_DECLINED')
          const cut = markers.includes('B_TECHNICAL')
          return Response.json({
            model,
            usage: { prompt_tokens: 6400, completion_tokens: 50 },
            choices: [
              {
                message: {
                  content: refuse
                    ? 'D refused wrapper'
                    : cut
                      ? 'B must not be committed'
                      : input.summaries
                        ? 'A 原方案检查阀门。C 把压力修正为 31 kPa。'
                        : markers.includes('C_CORRECTION')
                          ? 'C 把压力修正为 31 kPa，旧值已作废。'
                          : 'A 原方案检查阀门。',
                },
                finish_reason: refuse ? 'content_filter' : cut ? 'length' : 'stop',
              },
            ],
          })
        }
        window.__retainedFixture = {
          id,
          calls,
          notes,
          ordinary,
          setStage: (next) => {
            stage = next
          },
        }
        const summarized = await a.store.compressSession(id)
        if (
          !(await a.store.editContextSummary(
            id,
            a.store.currentContextSummary(a.store.useChatStore.getState().sessionCache[id]),
            notes
          ))
        ) {
          throw new Error('Could not edit the main summary')
        }
        const active = await a.db.loadSession(id)
        return {
          ranges: summarized.retainedRanges,
          reasons: active.contextSummary.retainedReasons,
          text: active.contextSummary.text,
          preflight: a.store.compressionPreflight(id),
        }
      })
      assert.deepEqual(initial.ranges, [
        { start: 1, end: 2 },
        { start: 3, end: 4 },
      ])
      assert.deepEqual(initial.reasons, [
        { start: 1, end: 2, reason: 'output-limit' },
        { start: 3, end: 4, reason: 'refusal' },
      ])
      assert.equal(initial.preflight.retryRounds, 1)

      await page.evaluate(async () => {
        const a = window.__audit
        const fixture = window.__retainedFixture
        a.providers.selectModel({ providerId: 'deepseek', model: 'deepseek-v4-pro' })
        fixture.setStage('chat-before')
        a.settings.setAutoCompress(true)
        a.drafts.setDraftText(fixture.id, 'SEND_BEFORE_RETRY')
        a.store.sendMessage(fixture.id)
        await a.waitIdle()
        fixture.setStage('retained')
        a.openContextSummary(fixture.id)
      })
      await page.getByTestId('compression-inline').locator('summary').click()
      await page.getByText('下次只重试第 2 轮。').waitFor()
      await page.getByRole('button', { name: '重试 1 轮', exact: true }).click()
      await page.getByText('重试成功', { exact: true }).waitFor()
      assert.equal(await page.getByRole('dialog').count(), 0)
      assert.equal(await page.getByRole('button', { name: '查看摘要' }).count(), 0)
      await page.getByRole('button', { name: /重试成功/ }).click()
      assert.doesNotMatch(await page.getByTestId('compression-inline').innerText(), /保留原文|已补充|模型拒绝/)
      const savings = await page.evaluate(() => {
        const { store, compression, branches } = window.__audit
        const session = store.useChatStore.getState().sessionCache[window.__retainedFixture.id]
        const { historyEstimate } = session.contextSummary
        const rounds = compression.contextRounds(branches.getVisibleMessages(session))
        const full = compression.estimateContextHistory(rounds).tokens
        return {
          total: full - historyEstimate.after,
          latest: historyEstimate.before - historyEstimate.after,
        }
      })
      assert.ok(savings.total > savings.latest && savings.latest > 0)
      const row = page.getByTestId('compression-inline')
      await row.locator('summary').click()
      await row.getByText('已补充 1 轮', { exact: true }).waitFor()
      await row.getByText('1 轮 · 模型拒绝生成摘要。').waitFor()
      await row.getByText('累计节省约 ' + savings.total.toLocaleString('en-US') + ' tokens').waitFor()
      await page.getByRole('button', { name: '查看摘要', exact: true }).click()
      await page.getByText(/历史补充 · 第 2 轮/).waitFor()

      const saved = await page.evaluate(async () => {
        const a = window.__audit
        const fixture = window.__retainedFixture
        const { id, calls, notes } = fixture
        const beforeChat = await a.db.loadSession(id)
        const branched = await a.store.branchConversation(id, 'a-3')
        const branch = branched?.opened
          ? await a.db.loadSession(a.store.useChatStore.getState().activeId)
          : undefined
        const zip = (await a.backup.exportHistory()).blob
        let archived
        for await (const entry of a.readArchive(new File([zip], 'retained.zip'))) {
          const data = await a.readEntry(entry)
          if (entry.path === 'freeseek/sessions/' + id + '.json') {
            archived = JSON.parse(await data.text())
          }
        }
        const legacy = structuredClone(archived)
        delete legacy.contextSummary.retainedContextDetails
        const legacySummary = a.readNativeSession(legacy).contextSummary
        const legacyRounds = a.compression.contextRounds(a.branches.getVisibleMessages(beforeChat))
        const legacyRaw = a.compression
          .uncompressedRounds(legacyRounds, legacySummary)
          .map(([q]) => q.id)
        await a.backup.importHistory(
          new File([zip], 'retained.zip'),
          undefined,
          async () => new Set([id])
        )
        a.store.selectSession(id)
        const expires = Date.now() + 3000
        while (!a.store.useChatStore.getState().sessionCache[id]) {
          if (Date.now() > expires) throw new Error('Restored chat did not load')
          await new Promise((resolve) => setTimeout(resolve, 10))
        }
        fixture.setStage('chat-after')
        a.drafts.setDraftText(id, 'SEND_AFTER_RETRY')
        a.store.sendMessage(id)
        await a.waitIdle()
        const restored = await a.db.loadSession(id)
        const base = restored.contextSummary
        const originalB = restored.messages.find(({ id }) => id === 'u-1')
        return {
          notes,
          base,
          branch: branch && a.store.currentContextSummary(branch),
          calls,
          originalBytes: await (await a.db.loadFile(originalB.files[0].id)).text(),
          originalB: originalB.content.startsWith('B_TECHNICAL'),
          finalStatus: restored.messages.at(-1).status,
          legacy: {
            valid: Boolean(a.compression.applicableSummary(legacySummary, legacyRounds)),
            raw: legacyRaw,
          },
        }
      })
      assert.equal(saved.base.text, saved.notes, 'manual edits are carried byte for byte')
      assert.deepEqual(saved.base.retainedRanges, [{ start: 3, end: 4 }])
      assert.deepEqual(saved.base.retainedReasons, [{ start: 3, end: 4, reason: 'refusal' }])
      assert.deepEqual(
        saved.base.supplements.map(({ ranges }) => ranges),
        [[{ start: 1, end: 2 }]]
      )
      assert.match(saved.base.supplements[0].text, /24 kPa/)
      assert.equal(saved.branch.text, saved.notes)
      assert.deepEqual(saved.branch.supplements, saved.base.supplements)
      assert.equal(saved.legacy.valid, true)
      assert.ok(saved.legacy.raw.includes('u-1') && saved.legacy.raw.includes('u-3'))
      assert.equal(saved.originalBytes, 'signed original bytes')
      assert.equal(saved.originalB, true)
      assert.equal(saved.finalStatus, 'done')
      assert.deepEqual(
        saved.calls
          .filter(({ stage, chat }) => stage === 'retained' && !chat)
          .map(({ markers, model }) => ({ markers, model })),
        [{ markers: ['B_TECHNICAL'], model: 'deepseek-v4-pro' }]
      )
      const replies = saved.calls.filter(({ chat }) => chat)
      assert.deepEqual(
        replies.map(({ stage }) => stage),
        ['chat-before', 'chat-after']
      )
      assert.match(replies[0].content, /B_TECHNICAL/)
      assert.doesNotMatch(replies[1].content, /B_TECHNICAL|file-api-retained-b/)
      assert.match(
        replies[1].content,
        /Recovered original turns 2.*2026-04-11.*24 kPa.*Main summary.*31 kPa/
      )
      assert.match(
        replies[1].content,
        /An explicitly later correction takes precedence wherever it appears/
      )
      assert.match(replies[1].content, /When the order cannot be determined, keep that uncertainty/)
      assert.match(replies[1].content, /工单号码更正为 77.*工单号码原报 52/)
      assert.match(replies[1].content, /D_DECLINED/)
    }
  )

  await run(
    'retained compression keeps old unknown ranges out of explicit retries and regular chat',
    async (page) => {
      const outcome = await page.evaluate(async () => {
        const a = window.__audit
        const f = a.fixtures
        const id = 'retained-unknown'
        a.settings.setApiKey('synthetic-key')
        a.settings.setAutoCompress(true)
        const messages = Array.from({ length: 4 }, (_, index) => [
          f.user('unknown-u-' + index, 'UNKNOWN_RAW_' + index + ' archived input '.repeat(60)),
          f.assistant('unknown-a-' + index, 'Archived response'),
        ]).flat()
        const rounds = a.compression.contextRounds(messages)
        const ranges = [
          { start: 1, end: 2 },
          { start: 3, end: 4 },
        ]
        const summary = {
          text: '既有摘要正文。',
          coveredRounds: 4,
          retainedRanges: ranges,
          signature: a.compression.summarySignature(rounds, 4, ranges),
          updatedAt: Date.now(),
        }
        await a.seed([f.session({ id, messages, contextSummary: summary })])
        a.openContextSummary(id)
        const ordinary = window.fetch
        const calls = []
        window.fetch = async (url, init) => {
          if (!String(url).endsWith('/messages')) return ordinary(url, init)
          const body = JSON.parse(init.body)
          calls.push({
            summary: Boolean(a.readCompressionInput(body)),
            messages: JSON.stringify(body.messages),
          })
          return a.response('正常回复。')
        }
        try {
          const state = a.store.compressionPreflight(id)
          const failure = await a.store.compressSession(id).then(
            () => null,
            (error) => error.localMessage?.key
          )
          a.drafts.setDraftText(id, 'FOLLOWUP')
          a.store.sendMessage(id)
          await a.waitIdle()
          return { state, failure, calls }
        } finally {
          window.fetch = ordinary
        }
      })
      assert.equal(outcome.state.available, false)
      assert.equal(outcome.state.retryRounds, 0)
      assert.equal(outcome.failure, 'compressionUnavailable')
      assert.equal(outcome.calls.length, 1)
      assert.equal(outcome.calls[0].summary, false)
      assert.match(outcome.calls[0].messages, /UNKNOWN_RAW_1.*UNKNOWN_RAW_3/)
      await page.evaluate(() => window.__audit.openContextSummary('retained-unknown'))
      const row = page.getByTestId('compression-inline')
      const reason = row.getByText('2 轮 · 旧版本没有记录原因。')
      await row.locator('summary').waitFor()
      assert.equal(await reason.isVisible(), false)
      await row.locator('summary').click()
      await reason.waitFor()
    }
  )

  for (const switchModel of [false, true]) {
    await run(
      'retained compression resumes after cancellation and a failed commit' +
        (switchModel ? ' with a different model' : ''),
      async (page) => {
        const first = await page.evaluate(async () => {
          const a = window.__audit
          const f = a.fixtures
          const id = 'retained-paused'
          const model = 'retained-small'
          a.settings.setApiKey('synthetic-key')
          a.providers.saveProvider(
            {
              ...a.providers.emptyProfile(),
              model,
              models: [model],
              name: 'Retained small',
              url: 'https://retained-resume.example/v1',
              stream: false,
              contextWindows: { [model]: 16_384 },
              maxOutputTokens: 256,
            },
            true
          )
          const tags = ['MAIN_A', 'RETRY_B', 'RETRY_E', 'ORIGINAL_D']
          const ranges = [{ start: 1, end: 4 }]
          const messages = tags.flatMap((tag, index) => [
            f.user('q' + index, (tag + ' scheduled inspection. ').repeat(210)),
            f.assistant('a' + index, tag + ' recorded'),
          ])
          const rounds = a.compression.contextRounds(messages)
          const prior = {
            text: '手工主摘要。项目状态仍由后来的正式签字决定。',
            coveredRounds: rounds.length,
            retainedRanges: ranges,
            retainedReasons: [
              { start: 1, end: 2, reason: 'output-limit' },
              { start: 2, end: 3, reason: 'empty' },
              { start: 3, end: 4, reason: 'refusal' },
            ],
            signature: a.compression.summarySignature(rounds, rounds.length, ranges),
            updatedAt: Date.now(),
          }
          await a.seed([f.session({ id, messages, contextSummary: prior })])
          const ordinary = window.fetch
          const calls = []
          let reached
          const waiting = new Promise((resolve) => {
            reached = resolve
          })
          window.fetch = async (url, init) => {
            if (!String(url).includes('retained-resume.example/')) return ordinary(url, init)
            const body = JSON.parse(init.body)
            const excerpt = a.readCompressionInput(body).conversation_excerpt
            calls.push(tags.filter((tag) => excerpt.includes(tag)))
            if (excerpt.includes('RETRY_E')) {
              reached()
              return new Promise((_, reject) => {
                init.signal.addEventListener('abort', () => reject(init.signal.reason), {
                  once: true,
                })
              })
            }
            return Response.json({
              model,
              usage: { prompt_tokens: 1850, completion_tokens: 16 },
              choices: [
                { message: { content: 'B补充：已经预约周二检查。' }, finish_reason: 'stop' },
              ],
            })
          }
          try {
            const job = a.store.compressSession(id).catch((error) => error.name)
            await waiting
            a.store.stopReply(id)
            const stopped = await job
            const saved = await a.db.loadSession(id)
            return {
              stopped,
              calls,
              source: saved.retainedCompressionCheckpoint?.retainedSource,
              processed: saved.retainedCompressionCheckpoint?.processedRounds,
              charges: saved.compressionUsage?.length,
              supplements: saved.contextSummary.supplements,
            }
          } finally {
            window.fetch = ordinary
          }
        })
        assert.equal(first.stopped, 'AbortError')
        assert.deepEqual(first.calls, [['RETRY_B'], ['RETRY_E']])
        assert.equal(first.source.start, 1)
        assert.equal(first.source.end, 3)
        assert.equal(first.processed, 1)
        assert.equal(first.charges, 1)
        assert.equal(first.supplements, undefined)

        await page.reload()
        await page.waitForFunction(() => window.__audit?.store.useChatStore.getState().ready)
        const result = await page.evaluate(async (switchModel) => {
          const a = window.__audit
          const id = 'retained-paused'
          const model = 'retained-small'
          await a.store.selectSession(id)
          const expires = Date.now() + 3000
          while (!a.store.useChatStore.getState().sessionCache[id]) {
            if (Date.now() > expires) throw new Error('Retained job did not load')
            await new Promise((resolve) => setTimeout(resolve, 10))
          }
          const ordinary = window.fetch
          const calls = []
          const put = IDBObjectStore.prototype.put
          let failedWrites = 0
          let blockCommit = true
          IDBObjectStore.prototype.put = function (value, ...options) {
            if (
              blockCommit &&
              ['sessions', 'sessionsStaging'].includes(this.name) &&
              value.id === id &&
              value.contextSummary?.supplements?.length
            ) {
              failedWrites++
              throw new DOMException('Simulated final-write limit', 'QuotaExceededError')
            }
            return put.call(this, value, ...options)
          }
          window.fetch = async (url, init) => {
            if (
              !String(url).includes('retained-resume.example/') &&
              !String(url).endsWith('/messages')
            ) {
              return ordinary(url, init)
            }
            const body = JSON.parse(init.body)
            const excerpt = a.readCompressionInput(body).conversation_excerpt
            calls.push({
              model: body.model,
              markers: ['MAIN_A', 'RETRY_B', 'RETRY_E', 'ORIGINAL_D'].filter((tag) =>
                excerpt.includes(tag)
              ),
            })
            if (String(url).endsWith('/messages')) return a.response('B补充：已经预约周二检查。')
            return Response.json({
              model,
              usage: { prompt_tokens: 1800, completion_tokens: 20 },
              choices: [{ message: { content: 'E实际拒绝' }, finish_reason: 'content_filter' }],
            })
          }
          try {
            const failed = await a.store.compressSession(id).then(
              () => null,
              (error) => error.localMessage?.key
            )
            const during = await a.db.loadSession(id)
            blockCommit = false
            if (switchModel)
              a.providers.selectModel({ providerId: 'deepseek', model: 'deepseek-v4-pro' })
            const applied = await a.store.compressSession(id)
            const saved = await a.db.loadSession(id)
            return {
              failed,
              calls,
              failedWrites,
              during: {
                supplements: during.contextSummary.supplements,
                reasons: during.retainedCompressionCheckpoint?.retainedReasons,
                charges: during.compressionUsage?.length,
              },
              applied,
              after: {
                charges: saved.compressionUsage?.length,
                progress: Boolean(saved.retainedCompressionCheckpoint),
                usageIds: saved.compressionUsage?.map(({ requestId }) => requestId),
              },
              retryRemaining: a.store.compressionPreflight(id).retryRounds,
            }
          } finally {
            IDBObjectStore.prototype.put = put
            window.fetch = ordinary
          }
        }, switchModel)
        assert.equal(result.failed, 'compressionFailedSave')
        assert.equal(result.failedWrites, 1)
        assert.deepEqual(result.during, {
          supplements: undefined,
          reasons: [{ start: 1, end: 2, reason: 'refusal' }],
          charges: 2,
        })
        assert.deepEqual(result.calls, [
          { model: 'retained-small', markers: ['RETRY_E'] },
          ...(switchModel ? [{ model: 'deepseek-v4-pro', markers: ['RETRY_B'] }] : []),
        ])
        assert.equal(result.applied.text, '手工主摘要。项目状态仍由后来的正式签字决定。')
        assert.deepEqual(
          result.applied.supplements.map(({ ranges }) => ranges),
          [[{ start: 1, end: 2 }]]
        )
        assert.deepEqual(result.applied.retainedReasons, [
          { start: 2, end: 3, reason: 'refusal' },
          { start: 3, end: 4, reason: 'refusal' },
        ])
        assert.equal(result.after.progress, false)
        assert.equal(result.after.charges, switchModel ? 3 : 2)
        assert.equal(new Set(result.after.usageIds).size, result.after.charges)
        assert.equal(result.retryRemaining, 0)
      }
    )
  }

  await run(
    'compression commits only while the selected source and originals still match',
    async (page) => {
      const outcomes = await page.evaluate(async () => {
        const a = window.__audit
        const f = a.fixtures
        a.settings.setApiKey('synthetic-key')
        const results = []
        const ordinary = window.fetch
        try {
          for (const mutation of ['name', 'date', 'bytes', 'answer', 'server-id', 'missing']) {
            const id = 'compression-source-' + mutation
            const file = {
              id: 'source-' + mutation,
              name: 'historical-note.txt',
              serverId: null,
              size: 14,
              mimeType: 'text/plain',
              isImage: false,
            }
            const original = f.session({
              id,
              messages: [
                f.user('q-' + mutation, 'Detailed old source records. '.repeat(500), {
                  files: [file],
                }),
                f.assistant('a-' + mutation, 'Recorded at its original time.'),
              ],
            })
            const session =
              mutation === 'answer'
                ? a.branches.appendBranch(original, original.messages[0].id, [
                    f.assistant(
                      'other-answer',
                      'Same or distinct selected answer is a different source.'
                    ),
                  ])
                : original
            await a.seed(
              [session],
              mutation === 'missing' ? [] : [{ id: file.id, blob: new Blob(['original bytes']) }]
            )
            let request
            const awaiting = new Promise((resolve) => {
              request = resolve
            })
            let answer
            const held = new Promise((resolve) => {
              answer = resolve
            })
            let calls = 0
            window.fetch = async (url, init) => {
              if (!String(url).endsWith('/messages')) return ordinary(url, init)
              calls++
              request()
              return held
            }
            const job = a.store.compressSession(id).then(
              () => null,
              (error) => error.localMessage?.key
            )
            await awaiting
            const current = a.store.useChatStore.getState().sessionCache[id]
            let edited = current
            if (mutation === 'bytes') {
              await a.db.saveFiles([{ id: file.id, blob: new Blob(['changed! bytes']) }])
            } else if (mutation === 'answer') {
              // The owning window's controls are disabled. Simulate a competing window's cached edit.
              edited = a.branches.selectVersion(current, 'a-' + mutation)
            } else if (mutation !== 'missing') {
              const question = current.messages[0]
              const modified =
                mutation === 'date'
                  ? { ...question, createdAt: question.createdAt + 1000 }
                  : {
                      ...question,
                      files: [
                        {
                          ...file,
                          ...(mutation === 'name' && { name: 'new-selection.txt' }),
                          ...(mutation === 'server-id' && {
                            serverId: 'file-api-new-upload-reference',
                          }),
                        },
                      ],
                    }
              edited = { ...current, messages: [modified, ...current.messages.slice(1)] }
            }
            if (edited !== current) {
              a.db.continueSessionEdit(current, edited)
              a.store.useChatStore.setState((state) => ({
                sessionCache: { ...state.sessionCache, [id]: edited },
              }))
            }
            answer(a.response('A compact complete note about the checked source.'))
            const failure = await job
            const beforeRetry = await a.db.loadSession(id)
            const changedRaw = a.store.useChatStore.getState().sessionCache[id]
            let retried, consumed
            if (mutation === 'bytes') {
              // The old generated text existed in progress. The new original must invalidate it.
              window.fetch = async (url, init) => {
                if (!String(url).endsWith('/messages')) return ordinary(url, init)
                calls++
                return a.response('A fresh note after the original was replaced.')
              }
              retried = (await a.store.compressSession(id)).text
            }
            const blob = await a.db.loadFile(file.id)
            if (blob) consumed = await blob.text()
            results.push({
              mutation,
              failure,
              retried,
              calls,
              consumed,
              saved: Boolean(beforeRetry.contextSummary),
              pending: Boolean(beforeRetry.compressionCheckpoint),
              selected: a.branches.getVisibleMessages(changedRaw)[1].id,
              name: changedRaw.messages[0].files[0].name,
              newDate: changedRaw.messages[0].createdAt !== session.messages[0].createdAt,
              serverId: beforeRetry.messages[0].files[0].serverId,
            })
          }
        } finally {
          window.fetch = ordinary
        }
        return results
      })
      const expectedConflict = ['name', 'date', 'bytes', 'answer']
      for (const outcome of outcomes) {
        assert.equal(
          outcome.failure,
          expectedConflict.includes(outcome.mutation) ? 'compressionFailedConflict' : null
        )
        assert.equal(outcome.saved, !expectedConflict.includes(outcome.mutation))
      }
      assert.equal(outcomes[0].name, 'new-selection.txt')
      assert.equal(outcomes[1].newDate, true)
      assert.equal(outcomes[2].consumed, 'changed! bytes')
      assert.equal(outcomes[2].pending, true)
      assert.equal(outcomes[2].calls, 2)
      assert.match(outcomes[2].retried, /fresh note/)
      assert.equal(outcomes[3].selected, 'a-answer')
      assert.equal(outcomes[4].serverId, 'file-api-new-upload-reference')
      assert.equal(outcomes[5].consumed, undefined)
    }
  )

  await run(
    'compression diagnostics correlate concurrent operations without including conversation text',
    async (page) => {
      const results = await page.evaluate(async () => {
        const a = window.__audit
        const f = a.fixtures
        a.settings.setApiKey('fixture-secret-do-not-record')
        const ids = [crypto.randomUUID(), crypto.randomUUID()]
        await a.seed(
          ['first', 'second'].map((kind, index) =>
            f.session({
              id: ids[index],
              messages: [
                f.user('q-' + kind, ('synthetic-private-source-' + kind + '. ').repeat(500)),
                f.assistant('a-' + kind, 'Historical response.'),
              ],
            })
          )
        )
        const ordinary = window.fetch
        window.fetch = async (url, init) => {
          if (!String(url).endsWith('/messages')) return ordinary(url, init)
          return a.response('A verified summary for the report.')
        }
        try {
          await Promise.all(ids.map((id) => a.store.compressSession(id)))
          const { events } = await a.diagnostics.readDiagnosticLogs()
          return events.filter(({ event }) =>
            [
              'compression.started',
              'compression.segment.finished',
              'compression.segment.input-tokens',
              'compression.completed',
            ].includes(event)
          )
        } finally {
          window.fetch = ordinary
        }
      })
      const operations = new Map()
      for (const { event, details } of results) {
        assert.equal(details.model, 'deepseek-flash')
        assert.equal(details.purpose, 'ordinary')
        assert.ok(details.sessionId && details.operationId)
        const operation = operations.get(details.operationId) ?? {
          session: details.sessionId,
          events: [],
        }
        assert.equal(details.sessionId, operation.session)
        operation.events.push(event)
        operations.set(details.operationId, operation)
      }
      assert.equal(operations.size, 2)
      assert.equal(new Set([...operations.values()].map(({ session }) => session)).size, 2)
      for (const { events } of operations.values()) {
        assert.deepEqual([...events].sort(), [
          'compression.completed',
          'compression.segment.finished',
          'compression.segment.input-tokens',
          'compression.started',
        ])
      }
      assert.doesNotMatch(
        JSON.stringify(results),
        /fixture-secret-do-not-record|synthetic-private-source/
      )
    }
  )

  await run(
    'retained compression moves to a different group after a wholly unproductive retry',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        const f = a.fixtures
        const id = 'retained-groups'
        a.settings.setApiKey('synthetic-key')
        const tags = ['MAIN_A', 'TECH_B', 'MAIN_C', 'TECH_E']
        const messages = tags.flatMap((tag, index) => [
          f.user('q' + index, (tag + ' inspection. ').repeat(450)),
          f.assistant('a' + index, tag + ' seen.'),
        ])
        const ranges = [
          { start: 1, end: 2 },
          { start: 3, end: 4 },
        ]
        const rounds = a.compression.contextRounds(messages)
        const prior = {
          text: '已经审核过的主摘要。',
          coveredRounds: 4,
          updatedAt: Date.now(),
          retainedRanges: ranges,
          retainedReasons: [
            { start: 1, end: 2, reason: 'output-limit' },
            { start: 3, end: 4, reason: 'empty' },
          ],
          signature: a.compression.summarySignature(rounds, 4, ranges),
        }
        await a.seed([f.session({ id, messages, contextSummary: prior })])
        let stage = 1
        const calls = []
        const ordinary = window.fetch
        window.fetch = async (url, init) => {
          if (!String(url).endsWith('/messages')) return ordinary(url, init)
          const body = JSON.parse(init.body)
          const excerpt = a.readCompressionInput(body).conversation_excerpt
          const markers = tags.filter((tag) => excerpt.includes(tag))
          calls.push({ stage, markers })
          return stage === 1
            ? a.response('Partial response only', undefined, 'max_tokens')
            : a.response(stage === 2 ? 'E 已收到报告。' : 'B 新增闸阀说明。')
        }
        try {
          const first = await a.store.compressSession(id).then(
            () => null,
            (error) => error.localMessage?.key
          )
          stage++
          const second = await a.store.compressSession(id)
          const remaining = a.store.compressionPreflight(id).retryRounds
          stage++
          const third = await a.store.compressSession(id)
          return { first, second, third, remaining, calls }
        } finally {
          window.fetch = ordinary
        }
      })
      assert.equal(result.first, 'compressionFailedOutput')
      assert.deepEqual(
        result.second.supplements.map(({ ranges }) => ranges),
        [[{ start: 3, end: 4 }]]
      )
      assert.equal(result.remaining, 1)
      assert.deepEqual(
        result.third.supplements.map(({ ranges }) => ranges),
        [[{ start: 1, end: 2 }], [{ start: 3, end: 4 }]]
      )
      assert.equal(result.third.text, '已经审核过的主摘要。')
      assert.equal(result.third.retainedRanges, undefined)
      assert.ok(
        result.calls
          .filter(({ stage }) => stage === 1)
          .every(({ markers }) => markers.length === 1 && markers[0] === 'TECH_B')
      )
      assert.deepEqual(
        result.calls.filter(({ stage }) => stage > 1),
        [
          { stage: 2, markers: ['TECH_E'] },
          { stage: 3, markers: ['TECH_B'] },
        ]
      )
    }
  )
}
