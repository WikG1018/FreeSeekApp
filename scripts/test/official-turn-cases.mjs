import assert from 'node:assert/strict'

export const pdfRetryFixture = (kind) => {
  const text = 'BT /F1 12 Tf 15 66 Td (Expected PDF text 830152) Tj ET'
  const content =
    kind === 'scan'
      ? 'q 80 0 0 52 10 8 cm BI /W 1 /H 1 /BPC 8 /CS /G /F /AHx ID 80> EI Q'
      : (kind === 'rich' ? '0.2 0.5 0.8 rg 12 14 76 30 re f 0 0 0 rg ' : '') + text
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 180 100] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  // Reproduce the 2.1 MB upload without using a real user's PDF.
  let file = '%PDF-1.4\n' + (kind === 'plain' ? ('%' + ' '.repeat(1022) + '\n').repeat(2050) : '')
  const xref = ['0000000000 65535 f \n']
  for (const [index, object] of objects.entries()) {
    xref.push(String(file.length).padStart(10, '0') + ' 00000 n \n')
    file += `${index + 1} 0 obj\n${object}\nendobj\n`
  }
  return Buffer.from(
    file +
      `xref\n0 ${xref.length}\n` +
      xref.join('') +
      `trailer\n<< /Root 1 0 R /Size ${xref.length} >>\nstartxref\n${file.length}\n%%EOF\n`
  )
}

export const runOfficialTurnCases = async (run) => {
  for (const kind of ['plain', 'scan']) {
    await run('DeepSeek preset reads a local PDF without leaking a file ID: ' + kind, async (page) => {
      await page.evaluate(() => {
        const a = window.__audit
        const model = 'deepseek-flash'
        const profile = a.providers.saveProvider({
          ...a.providers.emptyProfile(), name: '独立连接', url: 'https://api.deepseek.com',
          apiKey: 'fixture', protocol: 'openai', preset: { id: 'deepseek', access: 'api' },
          model, models: [model],
        }, true)
        a.providers.selectModel({ providerId: profile.id, model })
        a.settings.setSearch(false)
        const ordinary = window.fetch
        window.__presetPdf = []
        window.fetch = async (url, init) => {
          if (String(url) !== 'https://api.deepseek.com/chat/completions') return ordinary(url, init)
          const body = JSON.parse(init.body)
          const input = JSON.stringify(body.messages)
          window.__presetPdf.push({
            text: input.includes('Expected PDF text 830152'),
            image: input.includes('data:image/jpeg;base64,'),
            foreignId: /local:pdf:|"file_id"|"file_data"/.test(input),
          })
          return new Response('data: {"choices":[{"delta":{"content":"附件已读"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
            {headers: {'Content-Type':'text/event-stream'}})
        }
      })
      const composer = page.getByTestId('chat-composer')
      await composer.locator('input[type="file"][accept*=".pdf"]').setInputFiles({
        name:'测试资料.pdf', mimeType:'application/pdf', buffer:pdfRetryFixture(kind),
      })
      await composer.locator('textarea').fill('请读这份资料')
      await composer.getByRole('button', {name:'发送',exact:true}).click()
      await page.getByText('附件已读', {exact:true}).waitFor()
      const stats = await page.evaluate(() => window.__presetPdf)
      assert.equal(stats.length, 1)
      assert.equal(stats[0].foreignId,false)
      assert.equal(kind === 'plain' ? stats[0].text : stats[0].image,true)
    })
  }
  await run('DeepSeek preset repairs a single-turn rejection with the original input', async (page) => {
    const result = await page.evaluate(async () => {
      const a = window.__audit
      const model = 'deepseek-flash'
      const connection = a.providers.saveProvider({
        ...a.providers.emptyProfile(), name: '独立 DeepSeek', url: 'https://api.deepseek.com',
        apiKey: 'fixture', protocol: 'openai', preset: { id: 'deepseek', access: 'api' },
        model, models: [model],
      }, true)
      a.providers.selectModel({ providerId: connection.id, model })
      const text = '开始 A42\n' + '文档段落 内容🌊\n'.repeat(6500) + '结束 Z89'
      const calls = []
      const ordinary = window.fetch
      window.fetch = (url, init) => {
        if (String(url) !== 'https://api.deepseek.com/chat/completions') return ordinary(url, init)
        calls.push(JSON.parse(init.body))
        if (calls.length === 1) {
          return Promise.resolve(Response.json({
            error: { message: 'user input too long, 60000 tokens exceeds max 32768 tokens' },
          }, { status: 400 }))
        }
        return Promise.resolve(new Response(
          'data: {"choices":[{"delta":{"content":"已完整读取"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
          { headers: { 'Content-Type': 'text/event-stream' } }
        ))
      }
      a.drafts.setDraftText(null, text)
      a.store.sendMessage(null)
      await a.waitIdle()
      window.fetch = ordinary
      const chat = a.store.useChatStore.getState()
      const reply = chat.sessionCache[chat.activeId]?.messages.at(-1)
      const describe = (message) => typeof message.content === 'string'
        ? message.content : message.content.map((part) => part.text).join('')
      return {
        requests: calls.length,
        parts: calls.at(-1)?.messages.filter((message) => message.role === 'user').length,
        preserved: calls.at(-1)?.messages.filter((message) => message.role === 'user').map(describe).join('') === text,
        receipt: calls.at(-1)?.messages.filter((message) => message.role === 'assistant').every((message) => describe(message) === 'OK'),
        status: reply?.status,
        error: reply?.error,
      }
    })
    assert.equal(result.requests, 2, JSON.stringify(result))
    assert.ok(result.parts > 1)
    assert.equal(result.preserved, true)
    assert.equal(result.receipt, true)
    assert.equal(result.status, 'done')
  })

  for (const kind of ['plain', 'rich', 'scan', 'native-scan']) {
    await run(
      `official PDF recovery from 33270/32768 tokens (${kind})`,
      async (page) => {
        const id = await page.evaluate(async (withHistory) => {
          const a = window.__audit
          const f = a.fixtures
          const file = {
            id: 'pdf-test-sheet',
            serverId: 'file-api-recent-sheet',
            name: '测试表格.xls',
            size: 71_000,
            isImage: false,
            mimeType: 'application/vnd.ms-excel',
          }
          const session = f.session({
            title: '读取附件测试',
            messages: withHistory
              ? [f.user('sheet', '读取表格', { files: [file] }), f.assistant('ok', '表格已读')]
              : [],
          })
          a.settings.setApiKey('fixture')
          await a.seed([session])
          const fetch = window.fetch
          window.pdfRetryRequests = []
          window.fetch = async (url, init) => {
            if (!String(url).endsWith('/messages')) return fetch(url, init)
            const payload = JSON.parse(init.body)
            window.pdfRetryRequests.push(payload)
            const question = payload.messages.findLast((message) => message.role === 'user')
            if (question?.content.some((part) => part.type === 'document')) {
              return Response.json(
                {
                  error: { message: 'user input too long, 33270 tokens exceeds max 32768 tokens' },
                },
                { status: 400 }
              )
            }
            const read = question?.content.some(
              (part) =>
                part.text?.includes('Expected PDF text 830152') ||
                (part.type === 'image' &&
                  part.source.type === 'base64' &&
                  /^(\/9j\/|iVBOR)/.test(part.source.data))
            )
            return a.response(read ? '读到编号 830152' : '未读到 PDF 正文')
          }
          return session.id
        }, kind === 'plain')
        const composer = page.getByTestId('chat-composer')
        const buffer = pdfRetryFixture(kind === 'native-scan' ? 'scan' : kind)
        await composer.locator('input[type="file"][accept*=".pdf"]').setInputFiles({
          name: '附件测试.pdf',
          mimeType: 'application/pdf',
          buffer,
        })
        await composer.locator('textarea').fill('读取 PDF 上的编号')
        await composer.getByRole('button', { name: '发送', exact: true }).click()
        await page.getByText('读到编号 830152', { exact: true }).waitFor()
        const result = await page.evaluate(async (sessionId) => {
          const a = window.__audit
          await a.waitIdle()
          const session = a.store.useChatStore.getState().sessionCache[sessionId]
          const file = session.messages.at(-2).files[0]
          return {
            requests: window.pdfRetryRequests,
            status: session.messages.at(-1).status,
            summary: Boolean(session.contextSummary),
            reference: file.serverId,
            original: (await a.db.loadFile(file.id))?.size,
          }
        }, id)
        assert.equal(result.reference, 'file-api-new')
        assert.equal(result.original, buffer.length)
        assert.equal(result.summary, false)
        assert.equal(result.requests.length, 2)
        assert.equal(result.status, 'done')
        const question = result.requests[1].messages.findLast((message) => message.role === 'user')
        assert.ok(question.content.some((part) => part.text === '读取 PDF 上的编号'))
        assert.equal(
          question.content.filter((part) => part.type === 'image').length,
          kind === 'plain' ? 0 : 1
        )
        assert.ok(result.requests.every((call) => call.safety_check?.level === 'high'))
        if (kind === 'plain') {
          assert.ok(
            result.requests[1].messages[0].content.some(
              (part) => part.source?.file_id === 'file-api-recent-sheet'
            )
          )
        }
      },
      kind === 'native-scan'
        ? async (context) => {
            await context.route('**/static/pdfjs/runtime.mjs', (route) => route.abort())
            await context.addInitScript(() => {
              window.CapacitorCustomPlatform = { name: 'android' }
              window.Capacitor = {
                PluginHeaders: [
                  {
                    name: 'PdfPreview',
                    methods: ['create', 'write', 'open', 'page', 'close'].map((name) => ({
                      name,
                      rtype: 'promise',
                    })),
                  },
                ],
                convertFileSrc: (url) => url,
                nativePromise: async (plugin, method) => {
                  if (plugin !== 'PdfPreview') return {}
                  if (method === 'create') return { id: 'pdf' }
                  if (method === 'open') return { pages: 1, searchable: false }
                  if (method === 'page')
                    return {
                      url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/G0sAAAAASUVORK5CYII=',
                      width: 1,
                      height: 1,
                    }
                  return {}
                },
              }
            })
          }
        : undefined
    )
  }
  for (const outcome of ['accept', 'refuse', 'cancel']) {
    await run(
      'official long user input preserves original content and respects ' + outcome,
      async (page) => {
        const result = await page.evaluate(async (outcome) => {
          const a = window.__audit,
            f = a.fixtures
          const id = 'long-user-' + outcome
          const prompt = '开头编号 A42\n' + '段落内容🌊\n'.repeat(6500) + '\n结尾编号 Z89'
          await a.seed([
            f.session({
              id,
              title: '完整保留资料',
              messages: [
                f.user('earlier', '前一轮内容'),
                f.assistant('earlier-reply', '前一轮回答'),
                f.user('long', prompt),
                f.assistant('failed', '', { status: 'error' }),
              ],
            }),
          ])
          a.settings.setApiKey('fixture')
          const calls = []
          const ordinary = window.fetch
          window.fetch = (url, init) => {
            if (!String(url).endsWith('/messages')) return ordinary(url, init)
            const body = JSON.parse(init.body)
            calls.push(body)
            if (calls.length === 1)
              return Promise.resolve(
                Response.json(
                  {
                    error: {
                      message: 'user input too long, 34026 tokens exceeds max 32768 tokens',
                    },
                  },
                  { status: 400 }
                )
              )
            if (outcome === 'cancel') {
              return new Promise((resolve, reject) => {
                init.signal.addEventListener(
                  'abort',
                  () => reject(new DOMException('Stopped', 'AbortError')),
                  { once: true }
                )
                setTimeout(() => a.store.stopReply(id), 0)
              })
            }
            return Promise.resolve(
              a.response(
                outcome === 'refuse' ? '' : '已读 A42 和 Z89',
                undefined,
                outcome === 'refuse' ? 'refusal' : 'end_turn'
              )
            )
          }
          a.store.regenerateReply(id, 'failed')
          await a.waitIdle()
          window.fetch = ordinary
          const session = a.store.useChatStore.getState().sessionCache[id],
            reply = session.messages.at(-1)
          const final = calls.at(-1)
          const text = (message) =>
            typeof message.content === 'string'
              ? message.content
              : message.content
                  .filter((p) => p.type === 'text')
                  .map((p) => p.text)
                  .join('')
          const users = final.messages.filter((m) => m.role === 'user')
          return {
            status: reply.status,
            stopReason: reply.stopReason,
            key: reply.error?.localMessage?.key,
            summary: Boolean(session.contextSummary),
            original: session.messages.find((m) => m.id === 'long').content === prompt,
            before: text(users[0]),
            exact: users.slice(1).map(text).join('') === prompt,
            checked: calls.every((p) => p.safety_check?.level === 'high'),
            requests: calls.length,
            parts: users.length - 1,
            receipts: final.messages.filter((m) => m.role === 'assistant' && text(m) === 'OK').length,
            final: final.system.includes('placeholder OK'),
            usage: reply.usageHistory?.length ?? 0,
          }
        }, outcome)
        assert.ok(result.checked && result.original && !result.summary)
        assert.equal(result.requests, 2)
        assert.equal(result.final, true)
        assert.ok(result.parts >= 2)
        assert.equal(result.receipts, result.parts - 1)
        assert.equal(result.before, '前一轮内容')
        assert.equal(result.exact, true)
        if (outcome === 'accept') {
          assert.equal(result.status, 'done')
          assert.equal(result.usage, 1)
        } else if (outcome === 'refuse') {
          assert.equal(result.stopReason, 'refusal')
        } else {
          assert.equal(result.status, 'stopped')
        }
      }
    )
  }
  await run(
    'a PDF gateway failure sends the original from local storage and still works after reopening',
    async (page) => {
      const id = await page.evaluate(async () => {
        const a = window.__audit
        a.settings.setApiKey('fixture')
        const s = a.fixtures.session({ title: '本机文件读取验收' })
        await a.seed([s])
        return s.id
      })
      let uploadCount = 0
      const messages = []
      await page.route('**/anthropic/v1/files', (route) => {
        if (route.request().method() === 'POST') uploadCount++
        return route.fulfill({
          status: 502,
          contentType: 'application/json',
          body: '{"error":{"message":"Bad Gateway"}}',
          headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' },
        })
      })
      const handleChat = () =>
        page.evaluate(() => {
          const a = window.__audit,
            fetch = window.fetch
          window.localPdfWire = []
          window.fetch = (url, init) => {
            if (!String(url).endsWith('/messages')) return fetch(url, init)
            window.localPdfWire.push(JSON.parse(init.body))
            return Promise.resolve(a.response('文件读取成功'))
          }
        })
      const composer = page.getByTestId('chat-composer')
      await handleChat()
      const buffer = pdfRetryFixture('rich')
      await composer
        .locator('input[type="file"][accept*=".pdf"]')
        .setInputFiles({ name: '图文.pdf', mimeType: 'application/pdf', buffer })
      for (const prompt of ['读取附件', '继续讨论']) {
        if (prompt === '继续讨论') {
          await page.reload()
          await page.evaluate(async (id) => {
            const a = window.__audit
            await a.store.selectSession(id)
          }, id)
          await handleChat()
        }
        await composer.locator('textarea').fill(prompt)
        await composer.getByRole('button', { name: '发送', exact: true }).click()
        await page.waitForFunction(() => window.localPdfWire?.length === 1)
        messages.push(
          await page.evaluate(async (id) => {
            const a = window.__audit
            await a.waitIdle()
            const session = a.store.useChatStore.getState().sessionCache[id]
            const file = session.messages[0].files[0]
            return {
              body: window.localPdfWire[0],
              size: (await a.db.loadFile(file.id)).size,
              status: session.messages.at(-1).status,
            }
          }, id)
        )
      }
      assert.equal(uploadCount, 1)
      for (const { body, size, status } of messages) {
        const parts = body.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : []))
        assert.ok(parts.some((p) => p.text?.includes('Expected PDF text 830152')))
        assert.ok(parts.some((p) => p.type === 'image' && p.source.type === 'base64'))
        assert.ok(!JSON.stringify(body).includes('local:pdf:'))
        assert.equal(size, buffer.length)
        assert.equal(status, 'done')
      }
    }
  )
  await run(
    'official file-size boundaries and stored single-turn errors match their actual scope',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit,
          f = a.fixtures
        const max = (name, bytes) => {
          const file = new File([], name)
          Object.defineProperty(file, 'size', { value: bytes })
          return a.uploads.validateFiles([file], 0)?.params?.size ?? null
        }
        const sizes = []
        for (const [ext, limit] of [
          ['pdf', 100],
          ['docx', 100],
          ['pptx', 100],
          ['png', 64],
          ['xls', 32],
          ['txt', 32],
        ]) {
          sizes.push([max('f.' + ext, limit * 2 ** 20), max('f.' + ext, limit * 2 ** 20 + 1)])
        }
        const session = f.session({
          messages: [
            f.user('first', '早期内容'),
            f.assistant('first-reply', '保留前文'),
            f.user('again', '继续'),
            f.assistant('old-error', '', {
              status: 'error',
              error: {
                kind: 'protocol',
                message: '',
                localMessage: {
                  key: 'compressionStillTooLong',
                  params: {
                    recoverContext: 1,
                    rejectionKey: 'replyContextTooLong',
                    requestedTokens: 33270,
                    contextLimitTokens: 32768,
                  },
                },
              },
            }),
          ],
        })
        a.settings.setApiKey('fixture')
        await a.seed([session])
        return { sizes, id: session.id }
      })
      assert.deepEqual(result.sizes, [
        [null, 100],
        [null, 100],
        [null, 100],
        [null, 64],
        [null, 32],
        [null, 32],
      ])
      await page.getByText(/上次发送的这一条超过了单次读取上限/).waitFor()
      assert.equal(await page.getByRole('button', { name: '用最近的聊天继续' }).count(), 0)
      const retried = await page.evaluate(async (id) => {
        const a = window.__audit,
          fetch = window.fetch
        let calls = 0,
          retained = false
        window.fetch = (url, init) => {
          if (!String(url).endsWith('/messages')) return fetch(url, init)
          calls++
          retained = JSON.stringify(JSON.parse(init.body).messages).includes('早期内容')
          return Promise.resolve(a.response('已继续'))
        }
        a.store.retryContextReply(id, 'old-error', 'compress')
        await a.waitIdle()
        return {
          calls,
          retained,
          summary: Boolean(a.store.useChatStore.getState().sessionCache[id].contextSummary),
        }
      }, result.id)
      assert.deepEqual(retried, { calls: 1, retained: true, summary: false })
    }
  )
}
