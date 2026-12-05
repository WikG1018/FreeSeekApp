import assert from 'node:assert/strict'

export const runCompressionStorageCases = async (run) => {
  await run('compression progress saves without rewriting a long chat and commits atomically', async (page) => {
    const result = await page.evaluate(async () => {
      const { db, fixtures, usage } = window.__audit
      const id = 'compression-storage'
      const blob = new Blob(['synthetic original'])
      const file = {
        id: 'fixture-original', name: 'fixture.txt', mimeType: 'text/plain',
        size: blob.size, isImage: false, serverId: null, kind: 'file',
      }
      const base = fixtures.session({
        id,
        messages: [
          fixtures.user('compression-q', '原始记录'.repeat(175_000), { files: [file] }),
          fixtures.assistant('compression-a', '已确认原始记录。'),
        ],
      })
      await db.saveSession(base, [{ id: file.id, blob }])
      const snapshot = await db.loadSession(id)
      const competing = await db.loadSession(id)
      const checkpoint = {
        scope: 'fixture-progress', text: '', offset: 120, version: 2,
        segmentLimit: 4096, outputTokens: 512, windowTokens: 8192, targetRounds: 1,
      }
      const charge = (requestId) => ({
        requestId,
        createdAt: Date.now(),
        model: 'deepseek-flash',
        connection: { providerId: 'deepseek' },
        usage: {
          input_tokens: 11, output_tokens: 7,
          cache_read_input_tokens: 1, cache_creation_input_tokens: 0,
        },
      })
      const changes = []
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (value, ...options) {
        // Screen time persists on its own schedule in a separate database.
        if (this.transaction.db.name === 'freeseek') changes.push(this.name)
        return put.call(this, value, ...options)
      }
      let otherWindowConflict
      try {
        await db.recordCompressionProgress(snapshot, charge('req-1'), checkpoint)
        await db.recordCompressionProgress(snapshot, charge('req-1'))
        try {
          await db.recordCompressionProgress(competing, charge('req-2'), { ...checkpoint, offset: 60 })
        } catch (error) {
          otherWindowConflict = error.name
        }
      } finally {
        IDBObjectStore.prototype.put = put
      }
      await db.renameSession(id, '改过的标题')
      let renameConflict
      try {
        await db.recordCompressionProgress(snapshot, charge('req-3'), { ...checkpoint, offset: 300 })
      } catch (error) {
        renameConflict = error.name
      }
      const resumed = await db.loadSession(id)
      const vault = await db.vaultSession(id, false)
      const applied = {
        ...resumed,
        contextSummary: { text: '已整理原始记录。', coveredRounds: 1, updatedAt: Date.now(), signature: 'fixture' },
        compressionCheckpoint: undefined,
      }
      db.continueSessionEdit(resumed, applied)
      let failedSave
      IDBObjectStore.prototype.put = function (value, ...options) {
        if (['sessions', 'sessionsStaging'].includes(this.name) && value.id === id) {
          throw new DOMException('fixture write failed', 'QuotaExceededError')
        }
        return put.call(this, value, ...options)
      }
      try {
        await db.saveEditedSession(applied, undefined, true)
      } catch (error) {
        failedSave = error.name
      } finally {
        IDBObjectStore.prototype.put = put
      }
      const afterFailedCommit = await db.loadSession(id)
      await db.saveEditedSession(applied, undefined, true)
      const final = await db.loadSession(id)
      const stats = await usage.collectUsage()
      const progressKey = await new Promise((resolve, reject) => {
        const open = indexedDB.open('freeseek')
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const raw = open.result
          const request = raw.transaction('historyState').objectStore('historyState').get('compression:' + id)
          request.onerror = () => { raw.close(); reject(request.error) }
          request.onsuccess = () => { raw.close(); resolve(request.result !== undefined) }
        }
      })
      return {
        changes, otherWindowConflict, renameConflict, failedSave,
        original: await (await db.loadFile(file.id)).text(),
        resumed: {
          title: resumed.title, offset: resumed.compressionCheckpoint?.offset,
          requestIds: resumed.compressionUsage.map(({ requestId }) => requestId),
        },
        vaultOffset: vault.session.compressionCheckpoint?.offset,
        failed: {
          title: afterFailedCommit.title, offset: afterFailedCommit.compressionCheckpoint?.offset,
          summary: afterFailedCommit.contextSummary?.text,
          charges: afterFailedCommit.compressionUsage.length,
        },
        final: {
          summary: final.contextSummary?.text, title: final.title, checkpoint: Boolean(final.compressionCheckpoint),
          historyLength: final.messages[0].content.length, fileId: final.messages[0].files[0].id,
          requestIds: final.compressionUsage.map(({ requestId }) => requestId),
        },
        stats: {
          requests: stats.total.requests,
          tokens: stats.total.cacheReadTokens + stats.total.cacheMissTokens + stats.total.outputTokens,
        },
        progressKey,
      }
    })
    assert.deepEqual(result, {
      changes: ['historyState', 'sessionSummaries', 'historyState', 'sessionSummaries'],
      otherWindowConflict: 'ChangedSessionError',
      renameConflict: 'ChangedSessionError',
      failedSave: 'QuotaExceededError',
      original: 'synthetic original',
      resumed: { title: '改过的标题', offset: 120, requestIds: ['req-1', 'req-2', 'req-3'] },
      vaultOffset: 120,
      failed: { title: '改过的标题', offset: 120, summary: undefined, charges: 3 },
      final: {
        summary: '已整理原始记录。', title: '改过的标题', checkpoint: false, historyLength: 700_000,
        fileId: 'fixture-original', requestIds: ['req-1', 'req-2', 'req-3'],
      },
      stats: { requests: 3, tokens: 57 },
      progressKey: false,
    })
  })

  await run('compression progress follows only the original conversation through delete and imports', async (page) => {
    const result = await page.evaluate(async () => {
      const { db, fixtures } = window.__audit
      const checkpoint = {
        scope: 'fixture-progress', text: '', offset: 120,
        segmentLimit: 4096, outputTokens: 512, windowTokens: 8192,
      }
      const sessions = [
        fixtures.session({ id: 'keep', title: '保留本机' }),
        fixtures.session({ id: 'replace', title: '稍后替换' }),
        fixtures.session({ id: 'delete', title: '稍后删除' }),
        fixtures.session({ id: '\uffff-tail', title: '使用特殊编号的会话' }),
      ]
      const initial = new Map()
      for (const session of sessions) {
        await db.saveSession(session)
        const snapshot = await db.loadSession(session.id)
        initial.set(session.id, snapshot)
        await db.recordCompressionProgress(snapshot, undefined, checkpoint)
      }
      await db.deleteSession('delete')
      const afterDelete = await db.loadSession('delete')
      await db.addStagingSession({ ...sessions[0], title: '未选择的备份' })
      await db.addStagingSession({ ...sessions[1], title: '选中的备份' })
      await db.commitHistoryMerge(await db.previewHistoryMerge(), new Set(['replace']))
      const kept = await db.loadSession('keep')
      const replaced = await db.loadSession('replace')
      const oldSnapshotsRejected = []
      for (const id of ['delete', 'replace']) {
        try {
          await db.recordCompressionProgress(initial.get(id), undefined, checkpoint)
        } catch (error) {
          oldSnapshotsRejected.push(error.name)
        }
      }
      await db.addStagingSession({ ...sessions[0], title: '整库恢复后同编号' })
      await db.commitStaging()
      const reloaded = await db.loadSession('keep')
      try {
        await db.recordCompressionProgress(kept, undefined, checkpoint)
      } catch (error) {
        oldSnapshotsRejected.push(error.name)
      }
      const lingering = await new Promise((resolve, reject) => {
        const open = indexedDB.open('freeseek')
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const raw = open.result
          const keys = raw.transaction('historyState').objectStore('historyState').getAllKeys()
          keys.onerror = () => { raw.close(); reject(keys.error) }
          keys.onsuccess = () => {
            raw.close()
            resolve(keys.result.filter((key) => String(key).startsWith('compression:')))
          }
        }
      })
      return {
        afterDelete: Boolean(afterDelete), kept: [kept.title, kept.compressionCheckpoint?.offset],
        replaced: [replaced.title, Boolean(replaced.compressionCheckpoint)],
        reloaded: [reloaded.title, Boolean(reloaded.compressionCheckpoint)],
        oldSnapshotsRejected, lingering,
      }
    })
    assert.deepEqual(result, {
      afterDelete: false, kept: ['保留本机', 120], replaced: ['选中的备份', false],
      reloaded: ['整库恢复后同编号', false],
      oldSnapshotsRejected: Array(3).fill('ChangedSessionError'), lingering: [],
    })
  })

  await run('context retry waits for a saved summary and reuses it after a failed main write', async (page) => {
    const result = await page.evaluate(async () => {
      const a = window.__audit
      a.settings.setApiKey('synthetic-key')
      const { db, fixtures, store } = a
      const id = 'retry-storage'
      const history = Array.from({ length: 6 }, (_, index) => [
        fixtures.user('old-q-' + index, '保留原来的施工确认记录。'.repeat(180)),
        fixtures.assistant('old-a-' + index, '完成后复核桥架型号。'.repeat(100)),
      ]).flat()
      await a.seed([fixtures.session({
        id,
        messages: [
          ...history,
          fixtures.user('pending-q', '本轮问题保留在原处。'),
          fixtures.assistant('failed-a', '', {
            prefix: false,
            status: 'error',
            error: {
              kind: 'http', status: 400, message: '',
              localMessage: { key: 'replyContextTooLong' },
            },
          }),
        ],
      })])
      const calls = []
      const ordinary = window.fetch
      const put = IDBObjectStore.prototype.put
      let denySummaryWrite = true
      let blocked = 0
      let publishedBeforeCommit = false
      IDBObjectStore.prototype.put = function (value, ...options) {
        if (['sessions', 'sessionsStaging'].includes(this.name) && value.id === id && value.contextSummary) {
          const current = store.useChatStore.getState().sessionCache[id]
          if (denySummaryWrite) {
            publishedBeforeCommit ||= Boolean(current.contextSummary)
            blocked++
            store.renameSession(id, '保存时重命名')
            throw new DOMException('fixture main write rejected', 'QuotaExceededError')
          }
        }
        return put.call(this, value, ...options)
      }
      window.fetch = async (url, init) => {
        if (!String(url).endsWith('/messages')) return ordinary(url, init)
        const body = JSON.parse(init.body)
        calls.push({ summary: Boolean(body.max_tokens), messages: body.messages })
        return a.response(body.max_tokens
          ? '已确认原施工记录。桥架型号在施工后复核，最终状态尚未确认。'
          : '本轮正式回复。')
      }
      try {
        store.retryContextReply(id, 'failed-a', 'compress')
        await a.waitIdle()
        const first = await db.loadSession(id)
        const withFailedSave = {
          key: first.messages.at(-1).error?.localMessage?.key,
          summary: first.contextSummary?.text,
          checkpoint: Boolean(first.compressionCheckpoint),
          charges: first.compressionUsage?.length,
          summaryRequests: calls.filter((call) => call.summary).length,
          chatRequests: calls.filter((call) => !call.summary).length,
        }
        denySummaryWrite = false
        store.retryContextReply(id, 'failed-a', 'compress')
        await a.waitIdle()
        const second = await db.loadSession(id)
        const answers = calls.filter((call) => !call.summary)
        return {
          withFailedSave, blocked, publishedBeforeCommit,
          done: second.messages.at(-1).status,
          title: second.title,
          savedText: second.contextSummary?.text,
          summaryRequests: calls.filter((call) => call.summary).length,
          chatRequests: answers.length,
          sentQuestion: answers[0]?.messages.at(-1)?.content,
          finalCharges: second.compressionUsage?.length,
          pendingText: second.messages.at(-2).content,
        }
      } finally {
        IDBObjectStore.prototype.put = put
        window.fetch = ordinary
      }
    })
    assert.equal(result.blocked, 1)
    assert.equal(result.publishedBeforeCommit, false)
    assert.deepEqual(result.withFailedSave, {
      key: 'compressionFailedSave', summary: undefined, checkpoint: true, charges: 1,
      summaryRequests: 1, chatRequests: 0,
    })
    assert.equal(result.done, 'done')
    assert.equal(result.title, '保存时重命名')
    assert.match(result.savedText, /桥架型号/)
    assert.equal(result.summaryRequests, 1)
    assert.equal(result.chatRequests, 1)
    assert.equal(result.finalCharges, 1)
    assert.equal(result.pendingText, '本轮问题保留在原处。')
    assert.equal(result.sentQuestion, '本轮问题保留在原处。')
  })

  await run('compression keeps one legacy charge through the live view, ordinary save and restart', async (page) => {
    const beforeRestart = await page.evaluate(async () => {
      const { db, fixtures, settings, store, response, seed, usage } = window.__audit
      const id = 'legacy-charge-storage'
      const counts = (input, read, output) => ({
        input_tokens: input, cache_read_input_tokens: read, cache_creation_input_tokens: 0,
        output_tokens: output,
      })
      const legacy = {
        createdAt: Date.now(), model: 'deepseek-flash',
        connection: { providerId: 'deepseek' }, usage: counts(200, 10, 26),
      }
      const messages = Array.from({ length: 6 }, (_, index) => [
        fixtures.user('ledger-q' + index, '保留完整施工试压记录。'.repeat(120)),
        fixtures.assistant('ledger-a' + index, '施工人员按照图纸复核桥架型号。'.repeat(80),
          index === 5 ? { usage: counts(50, 5, 12) } : {}),
      ]).flat()
      settings.setApiKey('synthetic-key')
      await seed([fixtures.session({ id, messages, compressionUsage: [legacy] })])
      const concurrent = await db.loadSession(id)
      const original = window.fetch
      let requests = 0
      window.fetch = async (url) => {
        if (!String(url).endsWith('/messages')) return original(url)
        requests++
        await db.recordCompressionProgress(concurrent, {
          ...legacy, requestId: 'other-window-charge', usage: counts(17, 0, 3),
        })
        return response('桥架型号已复核。试压资料原件保留。', counts(171, 9, 30))
      }
      try {
        await store.compressSession(id)
      } finally {
        window.fetch = original
      }
      const cached = store.useChatStore.getState().sessionCache[id]
      store.renameSession(id, '完成压缩后重命名')
      let saved
      for (let attempt = 0; attempt < 150; attempt++) {
        saved = await db.loadSession(id)
        if (saved?.title === '完成压缩后重命名') break
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      const totals = (record) => ({
        requests: record.requests, tokens: usage.usageTokenCount(record),
      })
      return {
        requests,
        live: totals(usage.summarizeSessionUsage(cached)),
        saved: totals(usage.summarizeSessionUsage(saved)),
        all: totals((await usage.collectUsage()).total),
        backup: totals(usage.summarizeSessionUsage((await db.vaultSession(id, false)).session)),
        title: saved.title,
        legacyCharges: saved.compressionUsage.filter(({ requestId }) => !requestId).length,
        otherCharges: saved.compressionUsage.filter(({ requestId }) => requestId === 'other-window-charge').length,
      }
    })
    const correct = { requests: 4, tokens: 533 }
    assert.deepEqual(beforeRestart, {
      requests: 1, live: correct, saved: correct, all: correct, backup: correct,
      title: '完成压缩后重命名', legacyCharges: 1, otherCharges: 1,
    })
    await page.reload()
    await page.waitForFunction(() => window.__audit?.store.useChatStore.getState().ready)
    const restored = await page.evaluate(async () => {
      const { db, usage } = window.__audit
      const saved = await db.loadSession('legacy-charge-storage')
      const tally = usage.summarizeSessionUsage(saved)
      return {
        title: saved.title, requests: tally.requests, tokens: usage.usageTokenCount(tally),
        summary: saved.contextSummary?.text,
      }
    })
    assert.deepEqual(restored, {
      title: '完成压缩后重命名', ...correct, summary: '桥架型号已复核。试压资料原件保留。',
    })
  })
}
