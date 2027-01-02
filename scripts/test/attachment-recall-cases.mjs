import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pdfRetryFixture } from './official-turn-cases.mjs'

const mockConnection = async (page, official = false) =>
  page.evaluate((official) => {
    const a = window.__audit
    if (official) a.settings.setApiKey('synthetic-api-key')
    else {
      const model = 'fixture-model'
      a.providers.saveProvider(
        {
          ...a.providers.emptyProfile(),
          model,
          name: '测试服务',
          url: 'https://attachments.invalid/v1',
          apiKey: 'synthetic-api-key',
          contextWindows: { [model]: 1048576 },
          modelSettings: { [model]: { vision: true, pdf: true } },
        },
        true
      )
    }
    window.calls = []
    const fetch = window.fetch
    window.fetch = async (url, init) => {
      if (
        !(official
          ? String(url).includes('/messages')
          : String(url).startsWith('https://attachments.invalid/'))
      )
        return fetch(url, init)
      const body = JSON.parse(init.body)
      window.calls.push(body.messages)
      if (official) return a.response('已核对。')
      return new Response(
        'data: {"choices":[{"delta":{"content":"已核对。"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } }
      )
    }
    window.ask = async (id, text) => {
      a.drafts.setDraftText(id, text)
      a.store.sendMessage(id)
      await a.waitIdle()
      const messages = a.store.useChatStore.getState().sessionCache[id].messages
      const reply = messages.at(-1)
      return {
        status: reply.status,
        error: reply.error?.localMessage?.key,
        count: window.calls.length,
        files: messages.at(-2).files.length,
      }
    }
  }, official)

export const runAttachmentRecallCases = async (run) => {
  await run('attachment scope excludes named files before and after a summary and in inherited chat', async page => {
    await mockConnection(page)
    const results = await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures, results = []
      for (const [i, question] of [
        '不要发合同.txt，只看其他的所有文件',
        '不要发合同.txt，只看其他的所有文件',
        'Read all uploaded files except 合同.txt',
        '只看新合同.txt',
        '请解释怎么在电脑上批量重命名所有文件',
        'How can I rename all files in a folder?',
        '看之前上传的所有文件',
        '只看新合同.txt 和 合同.txt',
        '别发合同.txt，只看新合同.txt',
        '请勿发送合同.txt，只读新合同.txt',
        '合同.txt不要上传，只读说明.txt',
        '不要发合同.txt，新合同.txt和说明.txt也不要发',
        '我没有要求读取合同.txt，请只看说明.txt',
        'Exclude 合同.txt and read 新合同.txt only',
        'Do not send 合同.txt or 新合同.txt. Read 说明.txt only.',
        '不要上传合同.txt，新合同.txt，只看说明.txt',
        '请分别发合同.txt、新合同.txt',
      ].entries()) {
        const id = 'scope-' + i
        const files = ['合同.txt','新合同.txt','说明.txt'].map((name,n) => ({
          id: id + n, name, isImage:false, mimeType:'text/plain', size:7, serverId:null,
        }))
        const past = [f.user(id + 'q','资料',{files}),f.assistant(id + 'a','收到')]
        const summary = i > 0 && i !== 2 && i !== 8 ? {
          text:'已整理', coveredRounds:1, updatedAt:Date.now(),
          signature:a.compression.summarySignature(a.compression.contextRounds(past),1),
        } : undefined
        await a.seed([f.session({id,title:id, messages:i === 2 ? [] : past, contextSummary:summary,
          inherited:i === 2 ? {fromId:'old',fromTitle:'之前',messages:past} : undefined,
        })], files.map((file,n) => ({ id:file.id,blob:new Blob(['BYTES_'+n]) })))
        const result = await window.ask(id, question)
        const raw = JSON.stringify(window.calls.at(-1))
        results.push([result.status,...[0,1,2].filter(n=>raw.includes('BYTES_'+n))])
      }
      return results
    })
    assert.deepEqual(results, [
      ['done',1,2], ['done',1,2], ['done',1,2], ['done',1], ['done'], ['done'],
      ['done',0,1,2], ['done',0,1],
      ['done',1], ['done',1], ['done',2], ['done'], ['done',2], ['done',1], ['done',2],
      ['done',2], ['done',0,1],
    ])
  })
  await run('attachment scope resolves old image comparisons and longest names without selecting substrings', async page => {
    const result = await page.evaluate(() => {
      const a = window.__audit, f = a.fixtures
      const files = ['旧图.png','第二张.png','任务 列表.txt','列表.txt'].map((name,i)=>({id:String(i),name,isImage:i<2}))
      const find = (text, fresh = false) => a.requestedHistoryFiles(
        f.user('q',text,{files:fresh ? [{id:'new',name:'当前.png',isImage:true}] : []}),
        [f.user('old','历史',{files})]
      ).map(x=>x.id)
      return [find('把这张新图和开头第一张图对比',true),find('第一张图',true),find('任务　列表．ｔｘｔ'),
        find('Read all uploaded files except the first image'),find('排除列表.txt，核对之前上传的所有文件')]
    })
    assert.deepEqual(result,[['0'],[],['2'],['1','2','3'],['0','1','2']])
  })
  await run('Word custom chat preserves separate running text and reports skipped drawings', async page => {
    await mockConnection(page)
    const result = await page.evaluate(async () => {
      const a=window.__audit, f=a.fixtures, id='read-word'
      const xml=(root,part)=>new Blob(['<w:'+root+' xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'+part+'</w:'+root+'>'])
      const p = text => '<w:p><w:r><w:t>'+text+'</w:t></w:r></w:p>'
      const blob=await a.writeArchive([
        {name:'word/header1.xml',blob:xml('hdr',p('PROJECT-21'))},
        {name:'word/document.xml',blob:xml('document','<w:body>'+p('正文')+'<w:p><w:r><w:drawing/></w:r></w:p></w:body>')},
        {name:'word/footer1.xml',blob:xml('ftr',p('REVIEW-02'))},
        {name:'word/footnotes.xml',blob:xml('footnotes','<w:footnote>'+p('脚注A')+'</w:footnote>')},
      ])
      await a.seed([f.session({id,title:'测试',messages:[]})])
      a.drafts.addDraftFiles(id,[new File([blob],'正文.docx')],'')
      const state=await window.ask(id,'页眉上是什么？')
      return [state.status,JSON.stringify(window.calls.at(-1)),a.store.useChatStore.getState().sessionCache[id].messages.at(-1).contextWarnings]
    })
    assert.equal(result[0],'done')
    assert.match(result[1],/Partial Word text.*正文.*header1.*PROJECT-21.*footer1.*REVIEW-02.*footnotes.*脚注A/)
    assert.equal(result[2][0].params.partialWordFiles,1)
  })
  await run('empty provider answers keep the unfinished question once without forwarding thinking',async page=>{
    await mockConnection(page)
    const result=await page.evaluate(async()=>{
      const a=window.__audit, f=a.fixtures, rows=[]
      const normal=window.fetch
      for(const [i,delta] of [{reasoning_content:'隐藏推理'},{content:'    '}].entries()){
        const id='empty-'+i
        await a.seed([f.session({id,title:id,messages:[]})])
        window.fetch=async()=>new Response('data: '+JSON.stringify({choices:[{delta,finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}})
        const first=await window.ask(id,'最近两小时')
        window.fetch=normal
        await window.ask(id,'继续')
        const text=JSON.stringify(window.calls.at(-1))
        rows.push([first.status,first.error,text.match(/最近两小时/g)?.length,text.includes('隐藏推理')])
      }
      return rows
    })
    assert.deepEqual(result,[['error','providerEmptyAnswer',1,false],['error','providerEmptyAnswer',1,false]])
  })
  await run(
    'Android provider bridge keeps split emoji, aborts cancelled transfers and starts only a complete request',
    async page => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        const profile = { ...a.providers.emptyProfile(), apiKey: 'synthetic' }
        const url = 'https://attachments.invalid/v1/chat/completions'
        const body = { x: 'a'.repeat(256 * 1024 - 7) + '🌊中文测试' }
        const expected = JSON.stringify(body)
        const send = () => a.providerClient.fetchProviderResponse(profile, url, body, window.control.signal)
        const response = await send()
        response.dispose()
        const parts = window.parts
        const request = window.started[0]
        const checks = {
          providerId: response.response.headers.get('x-request-id'),
          deepSeekId: response.response.headers.get('x-ds-request-id'),
          firstSize: parts[0]?.length, second: parts[1], matches: parts.join('') === expected,
          length: request?.stagedBytes === new TextEncoder().encode(expected).length,
          chunks: request?.chunks, full: Boolean(request?.body),
        }
        window.behaviour = 'cancel'
        try { await send() } catch (error) { checks.aborted = error.name }
        window.control = new AbortController()
        window.behaviour = 'no-space'
        try { await send() } catch (error) { checks.failure = error.localMessage?.key }
        return { ...checks, requests: window.started.length, cancelled: window.cancelled.size }
      })
      assert.deepEqual(result, {
        providerId: 'synthetic-upstream', deepSeekId: 'synthetic-ds',
        firstSize: 262143, second: '🌊中文测试"}', matches: true, length: true,
        chunks: 2, full: false, aborted: 'AbortError', failure: 'providerRequestBufferFailed',
        requests: 1, cancelled: 3,
      })
    },
    context => context.addInitScript(() => {
      window.CapacitorCustomPlatform = { name: 'android' }
      window.control = new AbortController()
      window.parts = []
      window.started = []
      window.cancelled = new Set()
      window.Capacitor = {
        PluginHeaders: [{name: 'CustomHttp', methods: ['start', 'appendRequest', 'read', 'cancel']
          .map(name => ({name, rtype: 'promise'}))}],
        nativePromise: async (plugin, method, args) => {
          if (plugin !== 'CustomHttp') return {}
          if (method === 'appendRequest') {
            if (window.behaviour === 'cancel') window.control.abort()
            else if (window.behaviour === 'no-space') throw {code:'REQUEST_BUFFER_ERROR'}
            else window.parts.push(args.part)
          }
          if (method === 'cancel') window.cancelled.add(args.id)
          if (method === 'start') {
            window.started.push(args)
            return {
              status: 204, contentType: 'application/json',
              requestId: 'synthetic-upstream', dsRequestId: 'synthetic-ds',
            }
          }
          return {}
        },
      }
    })
  )

  await run(
    'history attachments reuse an official file reference without dropping earlier text or replies',
    async (page) => {
      await mockConnection(page, true)
      const result = await page.evaluate(async () => {
        const a = window.__audit,
          f = a.fixtures
        const file = {
          id: 'shared',
          name: '同一份.txt',
          serverId: 'file-api-shared',
          size: 28,
          isImage: false,
          mimeType: 'text/plain',
        }
        const messages = [
          f.user('u1', '', { files: [file] }),
          f.assistant('a1', '第一份回答要保留'),
          f.user('u2', '同一份资料', { files: [file] }),
          f.assistant('a2', '第二份回答要保留'),
        ]
        await a.seed([f.session({ id: 'repeated', title: '重复引用', messages })])
        const reply = await window.ask('repeated', '看第一份文档')
        return { reply, body: JSON.stringify(window.calls) }
      })
      assert.equal(result.reply.status, 'done')
      assert.equal(result.reply.count, 1)
      assert.equal(result.body.match(/file-api-shared/g)?.length, 1)
      assert.match(result.body, /第一份回答要保留.*同一份资料.*第二份回答要保留/)
    }
  )

  await run(
    'history attachments keep earlier text once across four custom protocols without foreign file IDs',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit,
          f = a.fixtures
        const file = {
          id: 'shared',
          name: 'notes.txt',
          mimeType: 'text/plain',
          size: 14,
          isImage: false,
          serverId: 'foreign-server-id',
        }
        const part = await a.providerContent.prepareProviderMessages(
          { vision: false, pdf: false },
          {
            history: [
              f.user('u1', '', { files: [file] }),
              f.assistant('a1', '回答一'),
              f.user('u2', '重复引用', { files: [file] }),
              f.assistant('a2', '回答二'),
            ],
            question: f.user('now', '继续'),
          },
          new AbortController().signal,
          async () => new Blob(['CONTENT_9231'])
        )
        return ['openai', 'responses', 'anthropic', 'gemini'].map((protocol) =>
          JSON.stringify(
            a.providerClient.providerBody(
              { ...a.providers.emptyProfile(), protocol },
              'fixture',
              part,
              ''
            )
          )
        )
      })
      for (const serialized of result) {
        assert.doesNotMatch(serialized, /foreign-server-id/)
        assert.equal(serialized.match(/CONTENT_9231/g)?.length, 1)
        assert.match(serialized, /回答一.*重复引用.*回答二.*继续/)
      }
    }
  )

  await run(
    'history attachments resolve filenames and ordinals without choosing ambiguous or newly attached files',
    async (page) => {
      const result = await page.evaluate(() => {
        const a = window.__audit,
          f = a.fixtures
        const files = ['说明.txt', '图稿.png', '图稿.png', 'data.png', 'a.png', 'B.PNG'].map(
          (name, id) => ({ id: String(id), name, isImage: id !== 0 })
        )
        const find = (text, fresh = []) => {
          try {
            return a
              .requestedHistoryFiles(f.user('q', text, { files: fresh }), [
                f.user('history', '第一批', { files: files.slice(0, 3) }),
                f.user('history2', '第二批', { files: [files[1], ...files.slice(3)] }),
              ])
              .map((file) => file.id)
          } catch (error) {
            return error.localMessage.key
          }
        }
        return [
          find('按最开始那张图纸修改'),
          find('第 2 张图'),
          find('第一份文档'),
          find('上次发的照片'),
          find('用 data.png 看看'),
          find('图稿.png'),
          find('对比第一张图和最后一张图'),
          find('look at the first image'),
          find('看一下 b.png'),
          find('第一张图', [files[5]]),
          find('compare all images'),
          find('用第一张图稿.png'),
          find('第三个附件'),
          find('不用参考说明.txt'),
          find('怎么用脚本下载所有附件'),
          find('How can I download all attachments?'),
          find('只看新说明.txt', [{ id: 'fresh', name: '新说明.txt', isImage: false }]),
          find('对比第一张图', [files[5]]),
        ]
      })
      assert.deepEqual(result, [
        ['1'],
        ['2'],
        ['0'],
        ['5'],
        ['3'],
        'historyFileAmbiguous',
        ['1', '5'],
        ['1'],
        ['5'],
        [],
        ['1', '2', '3', '4', '5'],
        ['1'],
        ['2'],
        [],
        [],
        [],
        [],
        'historyImageAmbiguous',
      ])
    }
  )

  for (const official of [false, true]) {
    await run(
      'history attachments restore only a named file across a summary (' +
        (official ? 'official' : 'custom') +
        ')',
      async (page) => {
        await mockConnection(page, official)
        const result = await page.evaluate(async (official) => {
          const a = window.__audit,
            f = a.fixtures
          const files = ['图纸说明.txt', '其他.txt'].map((name, n) => ({
            id: 'doc-' + n,
            name,
            mimeType: 'text/plain',
            isImage: false,
            size: 10,
            serverId: 'file-api-' + n,
          }))
          const id = 'summary-restore'
          const messages = [
            f.user('q0', '请看原件', { files }),
            f.assistant('a0', '已阅读'),
            f.user('q1', '下一步'),
            f.assistant('a1', '可以继续'),
          ]
          const contextSummary = {
            text: '早期聊天涉及其他.txt',
            coveredRounds: 1,
            updatedAt: Date.now(),
            signature: a.compression.summarySignature(a.compression.contextRounds(messages), 1),
          }
          await a.seed(
            [f.session({ id, title: '图纸复核', messages, contextSummary })],
            official
              ? []
              : files.map((file, index) => ({
                  id: file.id,
                  blob: new Blob([index ? 'DO_NOT_RECALL' : 'TARGET_1824']),
                }))
          )
          const ordinary = await window.ask(id, '这次只聊文字')
          const asked = await window.ask(id, '请按图纸说明.txt 复核')
          const continued = await window.ask(id, '继续')
          const session = a.store.useChatStore.getState().sessionCache[id]
          return {
            ordinary,
            asked,
            continued,
            first: JSON.stringify(window.calls[0]),
            last: JSON.stringify(window.calls[1]),
            next: JSON.stringify(window.calls[2]),
            files: session.messages[0].files.length,
            summary: session.contextSummary?.text,
          }
        }, official)
        assert.equal(result.ordinary.status, 'done', JSON.stringify(result))
        assert.equal(result.asked.status, 'done', JSON.stringify(result))
        assert.equal(result.asked.files, 0)
        assert.equal(result.asked.count, 2)
        assert.equal(result.continued.count, 3)
        assert.equal(result.continued.files, 0)
        assert.match(result.next, official ? /file-api-0/ : /TARGET_1824/)
        assert.match(result.next, /Requested earlier attachment #1/)
        assert.doesNotMatch(result.next, /file-api-1|DO_NOT_RECALL|请看原件/)
        assert.equal(result.files, 2)
        assert.equal(result.summary, '早期聊天涉及其他.txt')
        assert.doesNotMatch(result.first, /TARGET_1824|DO_NOT_RECALL|file-api-|请看原件/)
        assert.match(result.last, official ? /file-api-0/ : /TARGET_1824/)
        assert.doesNotMatch(result.last, /file-api-1|DO_NOT_RECALL|请看原件/)
        if (!official) assert.doesNotMatch(result.last, /file-api-/)
      }
    )
  }

  await run(
    'history attachments keep a recent-only boundary even when the original name appears',
    async (page) => {
      await mockConnection(page)
      const result = await page.evaluate(async () => {
        const a = window.__audit,
          f = a.fixtures
        const file = {
          id: 'private',
          name: '旧文件.txt',
          size: 12,
          mimeType: 'text/plain',
          isImage: false,
          serverId: null,
        }
        const messages = [
          f.user('u', '原文', { files: [file] }),
          f.assistant('a', '已经读完。'),
          f.user('u2', '最近的问题'),
          f.assistant('a2', '最近的回答'),
        ]
        const contextSummary = a.compression.recentChatContext(
          a.compression.contextRounds(messages),
          undefined,
          1
        )
        await a.seed(
          [f.session({ id: 'recent', title: '最近聊天', messages, contextSummary })],
          [{ id: file.id, blob: new Blob(['FORBIDDEN_119']) }]
        )
        const reply = await window.ask('recent', '能看到旧文件.txt吗')
        return { reply, body: JSON.stringify(window.calls) }
      })
      assert.equal(result.reply.status, 'done')
      assert.doesNotMatch(result.body, /FORBIDDEN_119|已经读完/)
      assert.match(result.body, /最近的问题/)
    }
  )

  await run(
    'history attachments block a missing requested file and disclose unrelated omissions without usage',
    async (page) => {
      await mockConnection(page)
      await page.setViewportSize({ width: 320, height: 650 })
      const result = await page.evaluate(async () => {
        const a = window.__audit,
          f = a.fixtures
        a.settings.setShowUsage(false)
        const files = [
          {
            id: 'gone',
            name: '附件原件-样本图.png',
            mimeType: 'image/png',
            isImage: true,
            size: 30,
            serverId: null,
          },
        ]
        await a.seed([
          f.session({
            id: 'missing-attachment',
            title: '历史图片',
            messages: [
              f.user('oldq', '请看这张图', { files }),
              f.assistant('olda', '这张图展示了庭院的平面布局。'),
            ],
          }),
        ])
        const ordinary = await window.ask('missing-attachment', '请继续。')
        const logs = (await a.diagnostics.readDiagnosticLogs()).events
        const stats = logs.find(
          (event) => event.event === 'provider.history-attachments-skipped'
        )?.details
        return { ordinary, stats, body: JSON.stringify(window.calls) }
      })
      assert.equal(result.ordinary.status, 'done')
      assert.equal(result.stats.skippedMissing, 1)
      assert.doesNotMatch(result.body + JSON.stringify(result.stats), /附件原件|样本图.png/)
      assert.match(result.body, /庭院的平面布局/)
      await page.getByText('有 1 个旧附件没能完整发给模型').click()
      await page.getByText(/没发出的附件.*样本图/).waitFor()
      const check = async (name) => {
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
        if (process.env.FREESEEK_UX_EVIDENCE) {
          await page.screenshot({ path: resolve(process.env.FREESEEK_UX_EVIDENCE, name + '.png') })
        }
      }
      await check('attachment-zh')
      await page.evaluate(() => {
        window.__audit.settings.setThemePreference('dark')
        window.__audit.settings.setLocale('en-US')
      })
      await page.getByText(/Earlier attachments not sent in full/).waitFor()
      await check('attachment-en')
      await page.evaluate(() => window.__audit.settings.setLocale('zh-CN'))
      const error = await page.evaluate(() =>
        window.ask('missing-attachment', '按最开始那张图纸修改。')
      )
      assert.equal(error.error, 'historyFileMissing')
      assert.equal(error.count, 1)
      await page
        .getByText(/找不到.*样本图/)
        .last()
        .waitFor()
      await check('attachment-error')
    }
  )

  await run(
    'history attachments prioritize a requested original while optimizing other images under pressure',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit,
          f = a.fixtures
        const png = await new Promise((resolve) => document.createElement('canvas').toBlob(resolve))
        const size = 9 * 1024 * 1024
        const source = new Blob([png, new Uint8Array(size - png.size - 1), 'Q'], {
          type: 'image/png',
        })
        const files = ['old', 'later', 'current'].map((id) => ({
          id,
          name: id + '.png',
          size,
          isImage: true,
          mimeType: 'image/png',
          serverId: 'file-api-fake',
        }))
        let stats
        const messages = await a.providerContent.prepareProviderMessages(
          { vision: true, pdf: false },
          {
            inherited: {
              messages: [f.user('old', '第一张', { files: [files[0]] }), f.assistant('ra', '已读')],
            },
            history: [
              f.user('later', '第二张', { files: [files[1]] }),
              f.assistant('rb', '也已读'),
            ],
            question: f.user('now', '和最早那张图对比', { files: [files[2]] }),
            prefix: f.assistant('pause', '刚才回复的部分'),
          },
          new AbortController().signal,
          async () => source,
          (_, counts) => {
            stats = counts
          },
          { requested: new Map([['old', 'Original']]) }
        )
        const images = messages.flatMap((m) =>
          m.content.filter((p) => p.type === 'image').map((p) => p.data)
        )
        return {
          stats,
          sizes: images.map((image) => image.length),
          originals: [images[0], images[2]].every((image) => atob(image.slice(-4)).endsWith('Q')),
          turns: messages.map((message) => message.content.at(-1).text),
        }
      })
      assert.ok(result.originals)
      assert.equal(result.sizes[0], 12 * 1024 * 1024)
      assert.equal(result.sizes[2], result.sizes[0])
      assert.ok(result.sizes[1] < 10000)
      assert.equal(result.stats.compactImages, 1)
      assert.equal(result.stats.skippedForSize, 0)
      assert.deepEqual(result.turns.slice(0, 6), [
        '第一张',
        '已读',
        '第二张',
        '也已读',
        '和最早那张图对比',
        '刚才回复的部分',
      ])
      assert.match(result.turns[6], /Continue/)
    }
  )

  await run(
    'history attachments preserve text-only PDFs and never pass off a scan as extracted text',
    async (page) => {
      const result = await page.evaluate(
        async (fixtures) => {
          const a = window.__audit,
            f = a.fixtures
          const blobs = fixtures.map(
            (value) =>
              new Blob([Uint8Array.from(atob(value), (x) => x.charCodeAt(0))], {
                type: 'application/pdf',
              })
          )
          const files = blobs.map(({ size }, i) => ({
            id: String(i),
            name: 'example-' + i + '.pdf',
            isImage: false,
            mimeType: 'application/pdf',
            size,
            serverId: null,
          }))
          let stats
          const messages = await a.providerContent.prepareProviderMessages(
            { vision: false, pdf: false },
            {
              history: [f.user('old', '资料', { files }), f.assistant('reply', '已阅读资料')],
              question: f.user('new', '请再看一次 example-0.pdf'),
            },
            new AbortController().signal,
            async (id) => blobs[Number(id)],
            (_, counts) => {
              stats = counts
            },
            { requested: new Map([['0', 'Requested earlier document']]) }
          )
          return { stats, payload: JSON.stringify(messages) }
        },
        ['plain', 'scan', 'rich'].map((kind) => pdfRetryFixture(kind).toString('base64'))
      )
      assert.match(result.payload, /Expected PDF text 830152/)
      assert.doesNotMatch(result.payload, /"type":"pdf"/)
      assert.equal(result.stats.skippedUnsupported, 2)
    }
  )

  await run(
    'history attachments label local extracts and refuse truncated originals on an explicit request',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit,
          f = a.fixtures
        const blob = new Blob([
          '起始内容',
          'a'.repeat(2200000),
          '交付日期为五月十五日',
          'b'.repeat(2200000),
          '末尾内容',
        ])
        const file = {
          id: 'large',
          name: '合同.txt',
          mimeType: 'text/plain',
          size: blob.size,
          isImage: false,
          serverId: null,
        }
        const read = (requested) =>
          a.providerContent.prepareProviderMessages(
            { vision: false, pdf: false },
            {
              history: [f.user('q', '资料', { files: [file] }), f.assistant('a', '已阅读')],
              question: f.user('now', '交付日期'),
            },
            new AbortController().signal,
            async () => blob,
            (_, stats) => {
              info = stats
            },
            { requested }
          )
        let info, error
        const messages = await read(new Map())
        try {
          await read(new Map([['large', 'Original']]))
        } catch (e) {
          error = e.localMessage?.key
        }
        return { info, error, sample: messages[0].content[0].text }
      })
      assert.equal(result.info.excerptFiles, 1)
      assert.equal(result.error, 'historyFileTooLarge')
      assert.match(
        result.sample,
        /Excerpts only[\s\S]*起始内容[\s\S]*交付日期为五月十五日[\s\S]*末尾内容/
      )
      assert.ok(result.sample.length < 1200)
    }
  )
}
