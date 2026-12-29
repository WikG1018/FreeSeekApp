import assert from 'node:assert/strict'

export const runPhotoResendCases = async ({ run, behavior, uploads }) => {
  await run(
    'photo resend keeps the original and reuses a valid ID through regeneration and edit',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        a.settings.setApiKey('synthetic-photo-key')
        const session = a.fixtures.session({ id: 'web-photo', messages: [] })
        await a.seed([session])
        const canvas = document.createElement('canvas')
        const photo = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg'))
        // A picker may export JPEG data while retaining a different name.
        const file = new File([photo], 'camera.HEIC', { type: 'image/jpeg' })
        const error = a.drafts.addDraftFiles(session.id, [file], 'synthetic-photo-key')
        if (error) throw Error(error.key)
        const calls = []
        const normal = window.fetch
        window.fetch = async (url, init) => {
          if (!String(url).endsWith('/messages')) return normal(url, init)
          const rows = JSON.parse(init.body).messages
          const input = rows.filter((m) => m.role === 'user').at(-1).content
          calls.push(input.filter((p) => p.type === 'image').map((p) => p.source.file_id))
          return a.response('已收到')
        }
        const state = () => a.store.useChatStore.getState().sessionCache[session.id]
        const list = () => a.branches.getVisibleMessages(state())
        a.store.sendMessage(session.id)
        await a.waitIdle()
        a.store.regenerateReply(session.id, list().at(-1).id)
        await a.waitIdle()
        a.store.editMessage(session.id, list()[0].id, '请读一下图片')
        await a.waitIdle()
        const original = await a.db.loadFile(list()[0].files[0].id)
        return {
          calls,
          original: original?.size === file.size && list()[0].files[0].name === file.name,
          results: state()
            .messages.filter((m) => m.role === 'assistant')
            .map((m) => m.status),
        }
      })
      assert.equal(uploads().length, 1)
      assert.match(uploads()[0].prefix.toString('utf8'), /filename="camera\.jpg"/)
      assert.deepEqual(result, {
        calls: Array(3).fill(['file-api-new']),
        original: true,
        results: Array(3).fill('done'),
      })
    }
  )

  await run(
    'photo resend recovers a failed header read and targets only the expired ID after reminder insertion',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit,
          f = a.fixtures
        a.settings.setApiKey('synthetic-photo-key')
        const canvas = document.createElement('canvas')
        const photo = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg'))
        const files = ['good', 'lost'].map((id) => ({
          id,
          serverId: 'file-api-' + id,
          name: 'private-' + id + '.jpg',
          size: photo.size,
          isImage: true,
          mimeType: 'image/jpeg',
          imageSizeChecked: true,
        }))
        const session = f.session({
          id: 'two-photos',
          messages: [f.user('q', '', { files }), f.assistant('r', '原回答')],
        })
        // Only one local original is available. Refreshing both would lose the first.
        await a.seed([session], [{ id: 'lost', blob: photo }])
        const normal = window.fetch,
          calls = []
        window.fetch = async (url, init) => {
          if (!String(url).endsWith('/messages')) return normal(url, init)
          const rows = JSON.parse(init.body).messages
          const row = rows.findIndex((m) => m.role === 'user')
          const ids = rows[row].content
            .filter((p) => p.type === 'image')
            .map((p) => p.source.file_id)
          calls.push(ids)
          if (calls.length === 1) {
            const index = rows[row].content.findIndex((p) => p.source?.file_id === 'file-api-lost')
            return new Response(
              JSON.stringify({
                error: {
                  message:
                    'messages.' + row + '.content.' + index + '.source.file_id: invalid file_id',
                },
              }),
              { status: 400 }
            )
          }
          return a.response('补传成功')
        }
        const read = Blob.prototype.arrayBuffer
        let faults = 0
        Blob.prototype.arrayBuffer = function () {
          if (!this.type && this.size === photo.size && !faults++) {
            return Promise.reject(new DOMException('unreadable', 'NotReadableError'))
          }
          return read.call(this)
        }
        try {
          a.store.regenerateReply(session.id, 'r')
          await a.waitIdle()
        } finally {
          Blob.prototype.arrayBuffer = read
        }
        const saved = await a.db.loadSession(session.id)
        const { events } = await a.diagnostics.readDiagnosticLogs()
        return {
          calls,
          status: saved.messages.at(-1).status,
          first: saved.messages[1].blocks[0].text,
          ids: saved.messages[0].files.map((f) => f.serverId),
          recovered: events.some((e) => e.event === 'image.read-recovered'),
          details: events.find((e) => e.event === 'reference.expired')?.details,
          log: JSON.stringify(
            events.filter(
              (e) => e.event === 'reference.expired' || e.event === 'image.read-recovered'
            )
          ),
        }
      })
      assert.equal(uploads().length, 1)
      assert.deepEqual(result.calls, [
        ['file-api-good', 'file-api-lost'],
        ['file-api-good', 'file-api-new'],
      ])
      assert.deepEqual(result.ids, result.calls[1])
      assert.equal(result.first, '原回答')
      assert.equal(result.status, 'done')
      assert.equal(result.recovered, true)
      assert.equal(result.details?.targetCount, 1)
      assert.doesNotMatch(result.log, /private-|synthetic-photo-key|file-api-lost|补传成功/)
    }
  )

  for (const [status, message, key] of [
    [400, 'User file count limit exceeded (limit 5000)', 'uploadCountExceeded'],
    [400, 'User storage quota exceeded (limit 10 GB)', 'uploadStorageExceeded'],
    [400, 'Unexpected body for private-source.jpg', 'uploadRejected'],
    [403, 'Upload forbidden', 'uploadDenied'],
  ]) {
    await run(
      'photo resend records ' + key + ' after retry and never sends the question alone',
      async (page) => {
        behavior({ status, body: { error: { message } } })
        const result = await page.evaluate(async () => {
          const a = window.__audit
          a.settings.setApiKey('synthetic-photo-key')
          const session = a.fixtures.session({ id: 'failed-photo', messages: [] })
          await a.seed([session])
          const canvas = document.createElement('canvas')
          const photo = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg'))
          a.drafts.addDraftFiles(
            session.id,
            [new File([photo], 'private-source.jpg', { type: 'image/jpeg' })],
            'synthetic-photo-key'
          )
          let requests = 0
          const old = window.fetch
          window.fetch = async (url, init) => {
            if (!String(url).endsWith('/messages')) return old(url, init)
            requests++
            return a.response()
          }
          a.store.sendMessage(session.id)
          await a.waitIdle()
          const q = a.store.useChatStore.getState().sessionCache[session.id].messages[0]
          a.store.regenerateReply(session.id)
          await a.waitIdle()
          const saved = await a.db.loadSession(session.id)
          const events = (await a.diagnostics.readDiagnosticLogs()).events.filter(
            (e) => e.event === 'reply.attempt.failed'
          )
          return {
            requests,
            errors: saved.messages.filter((m) => m.role === 'assistant').map((m) => m.error),
            retained: (await a.db.loadFile(q.files[0].id))?.size === photo.size,
            details: events.at(-1)?.details,
          }
        })
        assert.equal(uploads().length, 2)
        assert.equal(result.requests, 0)
        assert.equal(result.retained, true)
        assert.equal(result.errors.length, 2)
        for (const failed of result.errors) {
          assert.equal(failed.localMessage.key, key)
          assert.equal(failed.status, status)
          assert.equal(failed.message, '')
        }
        assert.equal(result.details?.noticeKey, key)
        assert.equal(result.details?.phase, 'attachments')
        assert.equal(result.details?.currentFiles, 1)
        assert.doesNotMatch(JSON.stringify(result.details), /private-source|synthetic-photo-key/)
      }
    )
  }

  await run('photo resend stops an edit when the local original is missing', async (page) => {
    const result = await page.evaluate(async () => {
      const a = window.__audit,
        f = a.fixtures
      a.settings.setApiKey('synthetic-photo-key')
      const files = [
        {
          id: 'missing',
          serverId: null,
          name: 'fixture.jpg',
          size: 800,
          isImage: true,
          mimeType: 'image/jpeg',
        },
      ]
      const s = f.session({ messages: [f.user('q', '', { files }), f.assistant('r', '上次回答')] })
      await a.seed([s])
      let requests = 0
      window.fetch = async () => {
        requests++
        return a.response()
      }
      a.store.editMessage(s.id, 'q', '上面的图里有什么？')
      await a.waitIdle()
      const saved = await a.db.loadSession(s.id)
      const last = a.branches.getVisibleMessages(saved).at(-1)
      return {
        requests,
        key: last.error?.localMessage?.key,
        original: saved.messages[1].blocks[0].text,
      }
    })
    assert.equal(uploads().length, 0)
    assert.deepEqual(result, { requests: 0, key: 'uploadLocalReadFailed', original: '上次回答' })
  })

  await run(
    'photo resend survives WebKit refusing Blob storage without losing originals or duplicating sends',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        const put = IDBObjectStore.prototype.put
        let failures = 0,
          requests = 0
        IDBObjectStore.prototype.put = function (value, ...args) {
          if (value?.blob instanceof Blob || value?.pendingOriginal instanceof Blob) {
            failures++
            throw new DOMException(
              'Error preparing Blob/File data to be stored in object store',
              'UnknownError'
            )
          }
          return put.call(this, value, ...args)
        }
        const old = window.fetch
        window.fetch = async (url, init) => {
          if (!String(url).endsWith('/messages')) return old(url, init)
          requests++
          return a.response()
        }
        a.settings.setApiKey('synthetic-photo-key')
        const s = a.fixtures.session({ id: 'webkit-byte-test', messages: [] })
        await a.seed([s])
        const canvas = document.createElement('canvas')
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg'))
        a.drafts.addDraftFiles(
          s.id,
          [new File([blob], 'photo.jpg', { type: blob.type })],
          'synthetic-photo-key'
        )
        a.store.sendMessage(s.id)
        await a.waitIdle()
        const saved = await a.db.loadSession(s.id)
        const file = saved.messages[0].files[0]
        const expected = new Uint8Array(await blob.arrayBuffer())
        const matches = async (orig) => {
          const bytes = new Uint8Array(await orig.arrayBuffer())
          return (
            orig.type === blob.type &&
            orig.size === blob.size &&
            expected.every((byte, i) => bytes[i] === byte)
          )
        }
        const item = {
          id: 'queued',
          files: [file],
          model: 'deepseek-flash',
          connection: { providerId: 'deepseek' },
          text: '',
        }
        const queue = { sessionId: s.id, revision: 'r1', items: [item] }
        await a.db.savePendingSends(s.id, undefined, queue, {
          id: item.id,
          files: [{ id: file.id, blob }],
        })
        const queued = await a.db.readPendingOriginals(s.id, item)
        await a.db.savePendingSends(s.id, queue, undefined, { id: item.id })
        // Some WebKit profiles need both the byte representation and a different
        // local reader. This must not result in a second network upload.
        const picker = new Blob([blob], { type: blob.type })
        Object.defineProperty(picker, 'arrayBuffer', {
          value: async () => {
            throw new DOMException('Photo unavailable to arrayBuffer', 'NotReadableError')
          },
        })
        await a.db.saveFiles([{ id: 'extra', blob: picker }])
        await a.db.saveStagingFiles([{ id: 'stage', blob }])
        const staged = await a.db.vaultOriginal('stage', true)
        const first = await a.db.loadFile(file.id)
        const { events } = await a.diagnostics.readDiagnosticLogs()
        return {
          failures,
          requests,
          stored: saved.messages.at(-1).status,
          valid: await Promise.all(
            [first, queued[0].blob, await a.db.loadFile('extra'), staged.blob].map(matches)
          ),
          logged: events.some((e) => e.event === 'history.original-byte-fallback'),
        }
      })
      assert.equal(uploads().length, 1)
      assert.deepEqual(result, {
        failures: 1,
        requests: 1,
        stored: 'done',
        valid: [true, true, true, true],
        logged: true,
      })
    }
  )

  await run(
    'photo resend does not reclassify a full disk or retry failed writes as WebKit Blob errors',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        let attempts = 0
        const put = IDBObjectStore.prototype.put
        IDBObjectStore.prototype.put = function (value, ...args) {
          if (value?.blob instanceof Blob) {
            attempts++
            throw new DOMException('No disk space', 'QuotaExceededError')
          }
          return put.call(this, value, ...args)
        }
        const err = await a.db.saveFiles([{ id: 'no-space', blob: new Blob(['photo']) }]).then(
          () => null,
          (e) => e.name
        )
        return { attempts, err, exists: Boolean(await a.db.loadFile('no-space')) }
      })
      assert.deepEqual(result, { attempts: 1, err: 'QuotaExceededError', exists: false })
    }
  )
}
