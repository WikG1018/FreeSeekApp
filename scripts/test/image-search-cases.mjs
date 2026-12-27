import assert from 'node:assert/strict'

async function openDelayedGallery(page, mime = 'image/png') {
  await page.evaluate(async (mime) => {
    const a = window.__audit
    const { registerPicture } = await a.pictureMedia()
    const id = 'search-gallery'
    const canvas = document.createElement('canvas')
    const files = []
    for (let i = 0; i < 6; i++) {
      for (const ratio of [1, 2]) {
        canvas.width = ratio * (i % 2 ? 130 : 260)
        canvas.height = ratio * (i % 2 ? 260 : 130)
        const ctx = canvas.getContext('2d')
        ctx.fillStyle = ['#c44', '#4a4', '#35c'][i % 3]
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        files.push(await new Promise((r) => canvas.toBlob(r, mime)))
      }
    }
    const content = Array.from({ length: 6 }, (_, i) =>
      registerPicture(
        {
          type: 'web_search_result',
          title: '测试灯具' + (i + 1),
          url: 'https://example.org/item' + i,
          site_icon: null,
          site_name: null,
          page_age: null,
          encrypted_content: '',
          snippet: '',
        },
        'https://img.example.org/full' + i,
        'https://img.example.org/thumb' + i
      )
    )
    const blocks = [
      {
        type: 'server_tool_use',
        kind: 'image_search',
        name: 'deepseek_web_search',
        id,
        input: { action: 'search', queries: ['灯具'] },
        caller: { type: 'direct' },
      },
      { type: 'web_search_tool_result', tool_use_id: id, kind: 'image_search', content },
      { type: 'text', text: '找到 6 张图片' },
    ]
    const original = window.fetch
    window.viewerRequests = []
    window.offscreenPreviews = 0
    window.fetch = async (url, init) => {
      if (String(url).endsWith('/v1/tools/search')) throw new Error('Unexpected new search')
      if (!String(url).startsWith('https://img.example.org/')) return original(url, init)
      const i = Number(String(url).at(-1))
      if (String(url).includes('/full')) {
        window.viewerRequests.push(i)
        if (i === 1 && window.viewerRequests.filter((n) => n === 1).length === 1)
          await new Promise((resolve) => {
            window.finishDelayedPicture = resolve
          })
        if (i === 3 && window.viewerRequests.filter((n) => n === 3).length === 1)
          return new Response(null, { status: 503 })
        if (i === 5) return new Response(null, { status: 410 })
        if (i === 4 && window.holdOffscreen)
          await new Promise((resolve) => {
            window.finishOffscreenOriginal = resolve
          })
        return new Response(files[i * 2 + 1])
      }
      if (i === 4 && window.holdOffscreen) {
        window.offscreenPreviews++
        await new Promise((resolve) => {
          window.finishOffscreenPreview = resolve
        })
      }
      return new Response(files[i * 2])
    }
    await a.seed([
      a.fixtures.session({
        id: 'gallery-fixture',
        messages: [
          a.fixtures.user('gallery-q', '找六张灯具图片'),
          a.fixtures.assistant('gallery-a', '找到 6 张图片', { blocks }),
        ],
      }),
    ])
  }, mime)
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('.fs-picture img')].filter((i) => i.naturalWidth).length === 4
  )
  await page.evaluate(() => {
    const create = URL.createObjectURL.bind(URL),
      revoke = URL.revokeObjectURL.bind(URL)
    window.galleryURLs = new Set()
    URL.createObjectURL = (blob) => {
      const url = create(blob)
      window.galleryURLs.add(url)
      return url
    }
    URL.revokeObjectURL = (url) => {
      window.galleryURLs.delete(url)
      revoke(url)
    }
  })
  await page.locator('.fs-picture button').first().click()
  await page.waitForFunction(
    () =>
      document.querySelector('.fs-photo-actions button:enabled') &&
      !document.querySelector('.fs-photo-actions>div:last-child button').disabled
  )
  await page.evaluate(() => {
    window.galleryRoot = document.querySelector('[data-gallery-track]').closest('[role=dialog]')
    window.galleryShade = window.galleryRoot.firstElementChild
  })
  await page.waitForFunction(
    () =>
      !window.galleryRoot.getAnimations({ subtree: true }).some((a) => a.playState === 'running')
  )
}

export async function runImageSearchCases(run) {
  await run('preview cache recovers from open and clear failures without losing the retry action', async page => {
    await page.evaluate(async () => {
      const a = window.__audit
      const media = await a.pictureMedia()
      const open = indexedDB.open.bind(indexedDB)
      const test = await new Promise((resolve, reject) => {
        const req = open('freeseek-picture-cache', 1)
        req.onupgradeneeded = () => req.result.createObjectStore('items')
        req.onerror = reject
        req.onsuccess = () => resolve(req.result)
      })
      const tx = test.transaction('items', 'readwrite')
      tx.objectStore('items').put({
        source: 'https://example.org/', expires: Date.now() + 60000, time: Date.now(),
        preview: new Blob(['preview']), size: 7,
      }, 'test')
      await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = reject })
      test.close()
      // A real asynchronous VersionError must not leave a rejected connection cached.
      await new Promise((resolve, reject) => {
        const request = open('temporary-version-mismatch', 2)
        request.onsuccess = () => { request.result.close(); resolve() }
        request.onerror = reject
      })
      indexedDB.open = (name, ...args) => {
        if (name === 'freeseek-picture-cache') {
          indexedDB.open = open
          return open('temporary-version-mismatch', 1)
        }
        return open(name, ...args)
      }
      await media.pictureCacheBytes().catch(() => {})
      indexedDB.open = open
      a.settingsDialog.openSettings('data')
    })
    await page.getByRole('button', { name: /已使用存储/ }).click()
    const clear = page.getByRole('button', { name: '清理图片预览缓存' })
    await clear.waitFor()
    await page.evaluate(() => {
      const update = IDBCursor.prototype.update
      IDBCursor.prototype.update = function (...args) {
        if (this.source.name === 'items') {
          IDBCursor.prototype.update = update
          throw new DOMException('Unavailable', 'QuotaExceededError')
        }
        return update.apply(this, args)
      }
    })
    await clear.click()
    await page.getByText(/图片缓存没能清理/).waitFor()
    assert.equal(await page.evaluate(async () => (await window.__audit.pictureMedia()).pictureCacheBytes()), 7)
    await clear.click()
    await clear.waitFor({ state: 'hidden' })
    assert.equal(await page.evaluate(async () => (await window.__audit.pictureMedia()).pictureCacheBytes()), 0)
  })
  await run('image gallery shares the chosen JPEG once, even after retrying a failed or cancelled share', async page => {
    await page.evaluate(() => {
      window.calls = []
      navigator.canShare = ({ files }) => files[0].type === 'image/jpeg'
      navigator.share = async ({ files }) => {
        window.calls.push([files.length, files[0].type, files[0].name.endsWith('.jpg'), navigator.userActivation.isActive])
        if (window.calls.length === 1) throw new DOMException('Blocked', 'NotAllowedError')
        if (window.calls.length === 2) throw new DOMException('Cancelled', 'AbortError')
        await new Promise(resolve => { window.releaseChooser = resolve })
      }
    })
    await openDelayedGallery(page, 'image/jpeg')
    const share = page.getByRole('button', { name: '分享', exact: true })
    await share.click()
    await page.getByText(/暂时打不开分享面板/).waitFor()
    await share.click()
    await page.getByText(/暂时打不开分享面板/).waitFor({ state: 'hidden' })
    await share.evaluate(b => { b.click(); b.click() })
    await page.waitForFunction(() => !!window.releaseChooser)
    assert.ok(await share.isDisabled())
    assert.ok(await page.evaluate(() => window.galleryRoot.contains(document.activeElement)))
    assert.deepEqual(await page.evaluate(() => window.calls),
      Array(3).fill([1, 'image/jpeg', true, true]))
    await page.keyboard.press('ArrowRight')
    await page.waitForFunction(() => !!window.finishDelayedPicture)
    await page.evaluate(() => window.finishDelayedPicture())
    await page.waitForFunction(() => !document.querySelector('.fs-photo-tools button:disabled'))
    await page.evaluate(() => window.releaseChooser())
    await page.waitForFunction(() => !document.querySelector('.fs-photo-tools button:disabled'))
    assert.deepEqual(await page.evaluate(() => window.viewerRequests), [0, 1])
  })

  await run('image gallery shares the visible preview while offline and uses the original after retry', async page => {
    await page.evaluate(() => {
      window.shared = []
      navigator.canShare = () => true
      navigator.share = async ({ files }) => {
        const b = await createImageBitmap(files[0])
        window.shared.push([b.width,b.height])
        b.close()
      }
    })
    await openDelayedGallery(page)
    await page.getByRole('button',{name:'下一张',exact:true}).click()
    await page.waitForFunction(() => !!window.finishDelayedPicture)
    await page.getByRole('button',{name:'分享预览图'}).click()
    await page.evaluate(() => window.finishDelayedPicture())
    await page.getByRole('button',{name:'分享',exact:true}).click()
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowRight')
    await page.getByText(/原图暂时打不开/).waitFor()
    await page.getByRole('button',{name:'分享预览图'}).click()
    await page.locator('.fs-photo-load-error button').click()
    await page.getByRole('button',{name:'分享',exact:true}).click()
    await page.waitForFunction(() => window.shared.length === 4)
    assert.deepEqual(await page.evaluate(() => window.shared),[[130,260],[260,520],[130,260],[260,520]])
  })

  await run('image gallery crops only the chosen picture for sharing and asking and restores the full file', async page => {
    await page.evaluate(() => {
      window.shared = []
      navigator.canShare = () => true
      navigator.share = async ({ files }) => {
        const b = await createImageBitmap(files[0])
        window.shared.push([b.width,b.height])
        b.close()
      }
    })
    await openDelayedGallery(page)
    const button = name => page.getByRole('button',{name,exact:true})
    await button('裁剪').click()
    await button('1:1').click()
    await button('完成').click()
    await button('分享').click()
    await page.waitForFunction(() => window.shared.length === 1)
    const [w,h] = await page.evaluate(() => window.shared[0])
    assert.equal(w,h)
    assert.ok(w > 120 && w < 260)
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowLeft')
    await button('裁剪').click()
    assert.equal(await button('1:1').getAttribute('aria-pressed'), 'true')
    await button('还原整张图').click()
    await button('完成').click()
    await button('分享').click()
    await page.waitForFunction(() => window.shared.length === 2)
    assert.deepEqual(await page.evaluate(() => window.shared[1]), [520,260])
    await button('裁剪').click()
    await button('4:3').click()
    await button('完成').click()
    // The composer owns a new thumbnail URL after "Ask". Only the
    // previously captured viewer URLs must be revoked when it closes.
    await page.locator('.fs-crop').waitFor({ state: 'detached' })
    await page.evaluate(() => { window.viewerOnly = [...window.galleryURLs] })
    await button('用于提问').click()
    await page.waitForFunction(() => !document.querySelector('[data-gallery-track]') &&
      window.viewerOnly.every(url => !window.galleryURLs.has(url)))
    const dimensions = await page.evaluate(async () => {
      const { attachments } = window.__audit.drafts.getDraft('gallery-fixture')
      const b = await createImageBitmap(attachments[0].file)
      const dimensions = [b.width,b.height]
      b.close()
      return dimensions
    })
    assert.equal(dimensions[0]*3,dimensions[1]*4)
  })

  await run('image gallery copies real PNG bytes without Web Share and reports clipboard failures', async page => {
    await page.evaluate(() => {
      Object.defineProperty(navigator,'share',{ value: undefined })
      Object.defineProperty(navigator,'clipboard',{ value: { async write([item]) {
        if (!window.allowCopy) throw new DOMException('Denied','NotAllowedError')
        const png = await item.getType('image/png')
        const bitmap = await createImageBitmap(png)
        window.copied = [png.type,bitmap.width,bitmap.height]
        bitmap.close()
      } } })
    })
    await openDelayedGallery(page,'image/webp')
    const copy=page.getByRole('button',{name:'复制图片',exact:true})
    await copy.click()
    await page.getByText(/复制失败，请检查剪贴板/).waitFor()
    await page.evaluate(() => { window.allowCopy=true })
    await copy.click()
    await page.getByText(/图片已复制/).waitFor()
    assert.deepEqual(await page.evaluate(() => window.copied), ['image/png',520,260])
  })

  await run('image lookup honors opt-outs after authorization and resolves complete local ordinals', async page => {
    const actual = await page.evaluate(async () => {
      const a = window.__audit
      const { imageOrdinals, noNetwork, pictureIntent, textOnlyPictures } = await a.pictureIntent()
      const refusals = ['别以图搜图，直接告诉我这是什么','不要使用图片搜索，帮我找同款','不允许联网，帮我找同款','Do not use reverse image search']
      const allowed = ['请不要上传原图，按文字找相关图片','Find similar photos without uploading this photo']
      return [
        refusals.every(q => noNetwork(q) && !pictureIntent(q,true)),
        allowed.every(q => textOnlyPictures(q) && !!pictureIntent(q,true)),
        imageOrdinals('给我第十一张和第十二张、第四十八张、第五十张图片的链接'),
        imageOrdinals('image 100'), imageOrdinals('images 2 and 3'), imageOrdinals('第0张'),
      ]
    })
    assert.deepEqual(actual,[true,true,[11,12,48,50],[-1],[2,3],[-1]])
  })

  for (const separate of [false,true]) {
    await run('image lookup preserves search-specific errors in chat with separate key ' + separate, async page => {
      await page.evaluate(async separate => {
        const a = window.__audit
        await a.seed([a.fixtures.session({id:'images',title:'图片检索'})])
        a.settings.setApiKey('fixture')
        a.settings.setSearch(true)
        if (separate) {
          a.settings.saveThirdPartySearch({ enabled:true, keySource:'separate', apiKey:'search-fixture' })
          a.settings.setThirdPartySearchOn(true)
          a.providers.saveProvider({
            ...a.providers.emptyProfile(), name:'文本模型', model:'custom-text',
            url:'https://model.example.test/v1', protocol:'openai', apiKey:'model-fixture',
          }, true)
        }
        window.responses = [504,503,429,402,408,401]
        window.lookups = 0
        window.models = 0
        const old = window.fetch
        window.fetch = async (url,init) => {
          if (String(url).endsWith('/v1/tools/search')) {
            window.lookups++
            return new Response('{}',{status:window.responses.shift()})
          }
          if (/\/(?:messages|completions)$/.test(String(url))) {
            window.models++
            return a.response('示例')
          }
          return old(url,init)
        }
        window.askPhoto = () => {
          a.drafts.setDraftText('images','帮我找几张台灯图片')
          a.store.sendMessage('images')
        }
        window.askPhoto()
      },separate)
      await page.locator('.fs-photo-options button').last().click()
      const expected = ['费用暂时无法确认','搜索服务繁忙','搜索服务繁忙','搜索余额不足','费用暂时无法确认','搜索密钥无效']
      for (const [i,text] of expected.entries()) {
        if (i) { await page.evaluate(() => window.askPhoto()) }
        await page.waitForFunction(n => window.lookups >= n, i + 1)
        const id = await page.evaluate(async () => {
          const a = window.__audit
          await a.waitIdle()
          return a.store.useChatStore.getState().sessionCache.images.messages.at(-1).id
        })
        await page.locator('[data-message-id="'+id+'"]').getByText(text,{exact:false}).first().waitFor()
      }
      assert.deepEqual(await page.evaluate(() => [window.lookups,window.models]),[6,0])
    })
  }

  await run('image lookup reads every requested source locally and reports the available range', async page => {
    const result = await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures, out = []
      a.settings.setApiKey('fixture')
      a.settings.setSearch(true)
      let calls = 0
      const old = fetch
      window.fetch = async (url,init) => {
        if (String(url).endsWith('/messages') || String(url).endsWith('/v1/tools/search')) {
          calls++
          return a.response('不应联网')
        }
        return old(url,init)
      }
      for (const [i,q] of ['第十一张的来源','第1张和第2张的链接','第2、3张的链接','image 100 source','第十三张的链接'].entries()) {
        const id = 'order'+i
        const content = Array.from({length:12},(_,n) => ({
          type:'web_search_result',title:'作品',url:'https://example.org/img'+(n+1),picture_id:'p'+n,
          site_icon:null,site_name:null,page_age:null,encrypted_content:'',snippet:'',
        }))
        const blocks = [
          {type:'server_tool_use',kind:'image_search',name:'deepseek_web_search',id:'search-abc',input:{action:'search',queries:['书桌']},caller:{type:'direct'}},
          {type:'web_search_tool_result',tool_use_id:'search-abc',kind:'image_search',content},
          {type:'text',text:'找到 12 张图片'},
        ]
        await a.seed([f.session({id,title:'书桌',messages:[f.user(id+'q','给我12张书桌的图片'),f.assistant(id+'a','找到 12 张图片',{blocks})]})])
        a.drafts.setDraftText(id,q)
        await a.store.sendMessage(id)
        await a.waitIdle()
        const reply = (await a.db.loadSession(id)).messages.at(-1)
        out.push(reply.error?.localMessage?.params?.count ?? reply.blocks.at(-1)?.text)
      }
      return [calls,out]
    })
    assert.deepEqual(result,[0,[
      'https://example.org/img11','https://example.org/img1\n\nhttps://example.org/img2',
      'https://example.org/img2\n\nhttps://example.org/img3',12,12,
    ]])
  })

  await run('image lookup sends only text when uploading a photo is declined, including the next turn', async page => {
    await page.evaluate(async () => {
      const a = window.__audit
      await a.seed([a.fixtures.session({id:'private-image',title:'查找图片'})])
      a.settings.setApiKey('fixture')
      a.settings.setSearch(true)
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 160
      const blob = await new Promise(resolve => canvas.toBlob(resolve))
      const old = fetch
      window.photos = []
      window.uploads = 0
      const send = XMLHttpRequest.prototype.send
      XMLHttpRequest.prototype.send = function (...args) { window.uploads++; return send.apply(this,args) }
      window.fetch = async (url,init) => {
        if (String(url).endsWith('/v1/tools/search')) {
          const q = JSON.parse(init.body)
          window.photos.push([q.type,!!q.image])
          return Response.json({ type:q.type, results:[] })
        }
        if (String(url).endsWith('/anthropic/v1/messages')) {
          window.photos.push(['model',JSON.stringify(JSON.parse(init.body).messages).includes('"type":"image"')])
          return a.response('已收到')
        }
        return old(url,init)
      }
      window.requestPhoto = text => {
        a.drafts.setDraftText('private-image',text)
        if (text !== '继续聊天') {
          a.drafts.addDraftFiles('private-image',[new File([blob],'私人照片.png',{type:'image/png'})],'fixture')
        }
        a.store.sendMessage('private-image')
      }
      window.requestPhoto('找同款')
    })
    const approve = page.locator('.fs-photo-options button').last()
    await approve.click()
    await page.evaluate(() => window.__audit.waitIdle())
    await page.evaluate(() => window.requestPhoto('请不要上传原图，按文字找相关图片'))
    await approve.click()
    await page.evaluate(() => window.__audit.waitIdle())
    await page.evaluate(() => window.requestPhoto('继续聊天'))
    await page.evaluate(() => window.__audit.waitIdle())
    assert.deepEqual(await page.evaluate(() => [window.photos,window.uploads]),
      [[['image_to_image',true],['text_to_image',false],['model',false]],0])
  })

  await run('image lookup on restored media asks before charging and replaces only expired results', async page => {
    await page.evaluate(async () => {
      const a = window.__audit
      await a.seed([a.fixtures.session({id:'lights',title:'书桌'})])
      a.settings.setApiKey('fixture')
      a.settings.setSearch(true)
      const old = fetch
      window.paid = 0
      const canvas = document.createElement('canvas')
      canvas.width = 86
      canvas.height = 56
      const blob = await new Promise(r => canvas.toBlob(r))
      window.fetch = async(url,init) => {
        if (String(url).endsWith('/v1/tools/search')) {
          window.paid++
          return Response.json({type:'text_to_image',results:[{
            title:'台灯',url:'https://example.org/desk'+window.paid,
            image:{url:'https://img.example.org/light',thumbnail_url:'https://img.example.org/thumb'},
          }]})
        }
        if (String(url).startsWith('https://img.example.org/')) { return new Response(blob) }
        return old(url,init)
      }
      a.drafts.setDraftText('lights','帮我找一张书桌灯的照片')
      a.store.sendMessage('lights')
    })
    const dialog = page.locator('[data-testid=photo-approval]')
    await dialog.locator('button').last().click()
    await page.waitForFunction(() => document.querySelector('.fs-picture img')?.naturalWidth)
    await page.evaluate(async () => {
      const a = window.__audit
      await a.waitIdle()
      const {name,blob} = await a.backup.exportHistory()
      await a.backup.clearHistory()
      await a.backup.importHistory(new File([blob],name,{type:'application/zip'}))
      await a.seed([await a.db.loadSession('lights')])
      void a.store.regenerateReply('lights')
    })
    await dialog.waitFor()
    assert.match(await dialog.innerText(),/再次计费/)
    assert.equal(await page.evaluate(() => window.paid),1)
    await dialog.locator('button').first().click()
    await page.evaluate(() => window.__audit.waitIdle())
    assert.equal(await page.evaluate(() => window.paid),1)
    await page.evaluate(() => { void window.__audit.store.regenerateReply('lights') })
    await dialog.waitFor()
    await dialog.locator('button').last().click()
    await page.evaluate(() => window.__audit.waitIdle())
    await page.waitForFunction(() => document.querySelector('.fs-picture img')?.naturalWidth)
    const result = await page.evaluate(async () => {
      const a = window.__audit
      const reply = (await a.db.loadSession('lights')).messages.at(-1)
      return [window.paid, a.chatView.buildReplyView(reply,false).images.map(hit => hit.source), reply.usage.standalone_image_requests]
    })
    assert.deepEqual(result,[2,['https://example.org/desk2'],1])
  })

  await run(
    'image lookup keeps two different pictures on one page in both official modes',
    async (page) => {
      const result = await page.evaluate(() =>
        ['image_search', 'deep_image_search'].map((kind) => {
          const a = window.__audit
          const blocks = [
            {
              type: 'server_tool_use',
              id: 'stub',
              name: 'deepseek_web_search',
              kind,
              input: { action: 'search', queries: [] },
              caller: { type: 'direct' },
            },
            {
              type: 'web_search_tool_result',
              kind,
              tool_use_id: 'stub',
              content: [1, 2, 1].map((i) => ({
                type: 'web_search_result',
                title: 'demo',
                url: 'https://example.com/gallery',
                image_url: 'https://example.com/picture' + i + '.jpg',
                site_name: null,
                site_icon: null,
                page_age: null,
                snippet: 'demo',
                encrypted_content: '',
              })),
            },
          ]
          const view = a.chatView.buildReplyView({ blocks }, false)
          return [view.sources.length, view.images?.length]
        })
      )
      assert.deepEqual(result, [
        [1, 2],
        [1, 2],
      ])
    }
  )
  await run(
    'image lookup stages camera photos locally even on the official connection',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        let uploads = 0
        XMLHttpRequest.prototype.send = function () {
          uploads++
        }
        window.fetch = async () => {
          uploads++
          return Response.json({ id: 'file_1' })
        }
        const canvas = document.createElement('canvas')
        const blob = await new Promise((resolve) => canvas.toBlob(resolve))
        const err = a.drafts.addDraftFiles(
          null,
          [new File([blob], 'camera.png', { type: 'image/png' })],
          'test'
        )
        await new Promise((resolve) => setTimeout(resolve, 300))
        return [err, uploads, a.drafts.getDraft(null).attachments.length]
      })
      assert.deepEqual(result, [null, 0, 1])
    }
  )
  await run(
    'image lookup crops pixels before sending, opens gallery, preserves a receipt and reuses the result',
    async (page) => {
      await page.evaluate(async () => {
        const a = window.__audit
        await a.seed([a.fixtures.session({ id: 'photos' })])
        a.settings.setApiKey('test-photo-fixture')
        a.settings.setSearch(true)
        const canvas = document.createElement('canvas')
        canvas.width = 320
        canvas.height = 220
        const ctx = canvas.getContext('2d')
        ctx.fillStyle = '#df2709'
        ctx.fillRect(0, 0, 320, 220)
        ctx.fillStyle = '#056739'
        ctx.fillRect(26, 18, 268, 184)
        const blob = await new Promise((resolve) => canvas.toBlob(resolve))
        window.calls = []
        window.reads = 0
        window.uploads = 0
        const old = window.fetch
        XMLHttpRequest.prototype.send = function () {
          window.uploads++
        }
        window.fetch = async (url, init) => {
          if (String(url).endsWith('/v1/tools/search')) {
            window.calls.push(JSON.parse(init.body))
            return Response.json({
              type: 'image_to_image',
              results: Array.from({ length: 7 }, (_, i) => ({
                title: '绿植参考图' + i,
                url: 'https://example.com/gallery',
                image: {
                  url: 'https://img.example.com/photo' + i,
                  thumbnail_url: 'https://img.example.com/thumbnail' + i,
                  image_alt: '参考图片' + i,
                },
              })),
            })
          }
          if (String(url).startsWith('https://img.example.com/')) {
            window.reads++
            if (init.headers || init.credentials !== 'omit') {
              throw Error('unexpected headers')
            }
            return new Response(blob)
          }
          return old(url, init)
        }
        a.drafts.setDraftText('photos', '帮我找同款')
        a.drafts.addDraftFiles(
          'photos',
          [new File([blob], 'plant.png', { type: 'image/png' })],
          'test'
        )
      })
      await page.locator('[data-testid=chat-composer] button:has(img)').first().click()
      await page.locator('.fs-photo-actions button').first().click()
      await page.locator('.fs-crop header button').last().click()
      await page.waitForFunction(
        () => !!window.__audit.drafts.getDraft('photos').attachments[0].originalImage
      )
      assert.deepEqual(await page.evaluate(() => [window.uploads, window.calls.length]), [0, 0])
      await page.evaluate(() => {
        window.__audit.store.sendMessage('photos')
      })
      await page.locator('[data-testid=photo-approval] button').last().click()
      await page.evaluate(() => window.__audit.waitIdle())
      const output = await page.evaluate(async () => {
        const a = window.__audit,
          s = await a.db.loadSession('photos'),
          reply = s.messages.at(-1),
          request = window.calls[0]
        if (!request) {
          return [reply.error]
        }
        const image = await createImageBitmap(
          new Blob([Uint8Array.from(atob(request.image.base64), (c) => c.charCodeAt(0))])
        )
        const canvas = document.createElement('canvas')
        canvas.width = image.width
        canvas.height = image.height
        const ctx = canvas.getContext('2d')
        ctx.drawImage(image, 0, 0)
        const pixels = ctx.getImageData(0, 0, image.width, image.height).data
        return [
          request.type,
          request.query ?? null,
          window.uploads,
          image.width,
          image.height,
          pixels.some((v, i) => i % 4 === 0 && v > 160),
          reply.status,
          reply.usage?.standalone_search_requests,
          reply.usage?.standalone_image_requests,
          JSON.stringify(reply).includes('thumbnail0'),
        ]
      })
      assert.deepEqual(output, ['image_to_image', null, 0, 256, 176, false, 'done', 1, 1, false])
      await page.waitForFunction(() => document.querySelector('.fs-picture img')?.naturalWidth > 0)
      assert.equal(await page.locator('.fs-picture-group .fs-picture').count(), 4)
      await page.locator('.fs-see-gallery').click()
      await page.waitForFunction(
        () => document.querySelectorAll('.fs-pictures[data-count="all"] img').length >= 2
      )
      await page.locator('.fs-pictures[data-count="all"] .fs-picture button').first().click()
      await page.locator('.fs-photo-index button').last().click()
      await page.locator('.fs-photo-actions button').last().click()
      assert.equal(
        await page.evaluate(() => window.__audit.drafts.getDraft('photos').attachments.length),
        1
      )
      const state = await page.evaluate(async () => {
        const a = window.__audit
        await a.store.regenerateReply('photos')
        await a.waitIdle()
        const s = await a.db.loadSession('photos')
        const { name, blob } = await a.backup.exportHistory()
        await a.backup.importHistory(
          new File([blob], name, { type: 'application/zip' }),
          undefined,
          async () => new Set(['photos'])
        )
        const v = await a.db.loadSession('photos')
        return [
          window.calls.length,
          s.messages.at(-1).status,
          s.messages.at(-1).usage?.standalone_search_requests ?? 0,
          a.chatView.buildReplyView(v.messages.at(-1), false).images.length,
          v.messages[1].usage.standalone_image_requests,
        ]
      })
      assert.deepEqual(state, [1, 'done', 0, 7, 1])
    }
  )
  await run(
    'image lookup Agent embeds verified local media in DOCX PPTX HTML without external file references',
    async (page) => {
      const output = await page.evaluate(async () => {
        const a = window.__audit
        const { registerPicture } = await a.pictureMedia()
        const media = registerPicture(
          { url: 'https://example.com/desk' },
          'https://cdn.example.com/photo'
        )
        const hit = {
          id: media.picture_id,
          source: media.url,
          origins: [media.url],
          title: '来源示例',
          alt: '暖色台灯',
        }
        const canvas = document.createElement('canvas')
        canvas.width = 720
        canvas.height = 480
        const ctx = canvas.getContext('2d')
        ctx.fillStyle = '#f4e6cd'
        ctx.fillRect(0, 0, 720, 480)
        ctx.fillStyle = '#cb5c21'
        ctx.beginPath()
        ctx.arc(360, 210, 152, Math.PI, 2 * Math.PI)
        ctx.fill()
        ctx.fillRect(342, 210, 36, 150)
        ctx.fillRect(249, 358, 222, 22)
        const blob = await new Promise((resolve) => canvas.toBlob(resolve))
        const prev = window.fetch
        window.fetch = async (url, init) =>
          String(url) === 'https://cdn.example.com/photo' ? new Response(blob) : prev(url, init)
        const saved = new Map(),
          signal = new AbortController().signal
        let count = 0
        const search = {
          execute: async () => {
            count++
            return { text: 'result', pictures: [hit], sourceUrls: [hit.source] }
          },
          unavailable() {},
        }
        const tools = a.createTaskTools({
          sessionId: 'fixture',
          flashTools: true,
          files: [],
          signal,
          load: async (id) => saved.get(id),
          save: async (file, data) => {
            saved.set(file.id, data)
            return true
          },
          publish() {},
          search,
        })
        for (let i = 0; i < 2; i++) {
          await tools.execute('search_images', { query: '橙色台灯', count: 4 }, 10000)
        }
        const check = await tools.execute('inspect_search_images', { ids: [hit.id] }, 10000)
        const selected = [
          {
            title: '暖色光线',
            text: '圆顶灯罩可以遮挡直射光。摆放时，让灯罩下沿低于视线。',
            image_id: hit.id,
          },
          {
            title: '木质桌面',
            text: '灯体与桌面保留足够的距离，给阅读区留出空间。',
            image_id: hit.id,
          },
        ]
        const data = {}
        for (const ext of ['docx', 'pptx', 'html', 'zip']) {
          const r = await tools.execute(
            'create_illustrated_file',
            { title: '阅读角布置指南', file_name: '参考.' + ext, pages: selected },
            25000
          )
          if (r.isError) {
            return [ext, r.text]
          }
          const doc = [...saved.values()].at(-1)
          if (ext === 'zip') {
            const raw = await doc.text()
            data.zip =
              raw.includes('images/figure-1.jpg') &&
              raw.includes('index.html') &&
              raw.includes('sources.json') &&
              !raw.includes('data:image/')
            continue
          }
          if (ext === 'docx') {
            window.fetch = async (url, init) =>
              String(url) === 'https://cdn.example.com/photo'
                ? new Response(null, { status: 410 })
                : prev(url, init)
          }
          if (ext === 'html') {
            data.html = (await doc.text()).split('data:image/jpeg;base64,').length - 1
            continue
          }
          const { readLaidOutFile } = await a.photoPreview()
          const loaded = await readLaidOutFile(ext, doc, signal)
          if (ext === 'pptx') {
            data.pptx = loaded.document.count
            for (let i = 0; i < loaded.document.count; i++) {
              const frame = await loaded.document.render(i, 950, signal)
              const img = new Image()
              img.src = frame.url
              await img.decode()
              const layer = document.createElement('canvas')
              layer.width = 950
              layer.height = 535
              const ctx = layer.getContext('2d')
              ctx.drawImage(img, 0, 0, 950, 535)
              const pixels = ctx.getImageData(530, 40, 400, 412).data
              if (pixels.filter((n, index) => index % 4 === 0 && n < 110).length < 100) {
                throw Error('Missing visible slide text')
              }
            }
            loaded.document.close()
          } else {
            const root = document.createElement('div')
            document.body.append(root)
            await (
              await a.photoWord()
            ).renderAsync(loaded.document, root, undefined, { ignoreFonts: true })
            const images = [...root.querySelectorAll('img')]
            await Promise.all(images.map((img) => img.decode()))
            data.docx = images.length
            root.remove()
          }
        }
        return [count, check.images?.length, data]
      })
      assert.deepEqual(output, [1, 1, { docx: 2, pptx: 2, html: 2, zip: true }])
    }
  )
  await run(
    'image lookup preflight keeps draft on cancel, charges only successful nonempty queries and respects offline intent',
    async (page) => {
      await page.evaluate(async () => {
        const a = window.__audit
        await a.seed([a.fixtures.session({ id: 'typed' })])
        a.settings.setApiKey('photo-test-text')
        a.settings.setSearch(true)
        const previous = window.fetch
        window.requests = []
        window.models = []
        window.fetch = async (url, init) => {
          if (String(url).endsWith('/v1/tools/search')) {
            window.requests.push(JSON.parse(init.body))
            return Response.json({
              type: 'text_to_image',
              results:
                window.requests.length === 1
                  ? []
                  : [
                      {
                        title: '示例',
                        url: 'https://example.com/post',
                        image: { url: 'https://example.com/pic' },
                      },
                    ],
            })
          }
          if (String(url).endsWith('/messages')) {
            window.models.push(JSON.parse(init.body))
            return a.response('回复')
          }
          return previous(url, init)
        }
        a.drafts.setDraftText('typed', '找几张空调外机图片')
      })
      const send = () => page.locator('[data-chat-mode-send]').click()
      await send()
      await page.locator('.fs-photo-options button').first().click()
      assert.deepEqual(
        await page.evaluate(() => [
          window.requests.length,
          window.__audit.drafts.getDraft('typed').text,
          window.__audit.store.useChatStore.getState().sessionCache.typed.messages.length,
        ]),
        [0, '找几张空调外机图片', 0]
      )
      await send()
      await page.locator('.fs-photo-options button').last().click()
      await page.waitForFunction(() => window.requests.length === 1)
      await page.evaluate(() => window.__audit.waitIdle())
      await page.evaluate(() => window.__audit.drafts.setDraftText('typed', '帮我找12张台灯图片'))
      await send()
      await page.waitForFunction(() => window.requests.length === 2)
      await page.evaluate(() => window.__audit.waitIdle())
      await page.evaluate(() =>
        window.__audit.drafts.setDraftText('typed', '不要联网，介绍一下台灯')
      )
      await send()
      await page.evaluate(() => window.__audit.waitIdle())
      const result = await page.evaluate(async () => {
        const replies = (await window.__audit.db.loadSession('typed')).messages.filter(
          (m) => m.role === 'assistant'
        )
        return [
          window.requests.map((r) => [r.type, r.count, !!r.image]),
          replies.map((m) => m.usage?.standalone_image_requests ?? 0),
          window.models.length,
          window.models.some((m) => m.tools?.length),
        ]
      })
      assert.deepEqual(result, [
        [
          ['text_to_image', 10, false],
          ['text_to_image', 12, false],
        ],
        [0, 1, 0],
        1,
        false,
      ])
    }
  )
  await run(
    'image lookup never treats quotes, translation, drawing or instructions to stay offline as image requests',
    async (page) => {
      const result = await page.evaluate(async () => {
        const { pictureIntent } = await window.__audit.pictureIntent()
        const skip = [
          '把这段翻译成中文 “帮我找几张灯的照片”',
          '不要联网找图',
          '不要给我搜台灯的照片',
          '别帮我找同款',
          '请画一张猫的图片',
          '我想了解怎么搜图',
          '只提取文字',
          '给图片写说明',
          '这个照片是在什么地方拍的',
          'Do not search for similar images',
          'what is this?',
          '找出图片中的错误',
          '看看图片中有几个人',
          '给我看看图片里的文字',
          '我来解释这张图片',
          '照片里找找这个配件',
          '从这里找出几张图片里的数字',
        ]
        return [
          skip.filter((text) => pictureIntent(text, true)),
          ['帮我找几张马的实拍图', '找同款', 'Find similar photos', '找原图出处'].filter(
            (text) => !pictureIntent(text, true)
          ),
        ]
      })
      assert.deepEqual(result, [[], []])
    }
  )

  await run(
    'image lookup handles empty, duplicate and invalid results, server failures and cache expiry without extra charges',
    async (page) => {
      const response = await page.evaluate(async () => {
        const a = window.__audit,
          media = await a.pictureMedia()
        const { searchForReply } = await a.photoSearch()
        const { sharedSources, snapshotShareMessages } = await a.photoShare()
        const { signal } = new AbortController()
        let calls = 0,
          reads = 0,
          status = 200
        const old = window.fetch
        const payload = Array.from({ length: 50 }, (_, i) => ({
          url: 'https://example.com/web/' + i,
          title: '参考图' + i,
          image: {
            url: 'https://cdn.example.com/img' + (i || 1) + '?token=private',
            image_alt: '灯光',
          },
        }))
        window.fetch = async (url, init) => {
          if (String(url).endsWith('/v1/tools/search')) {
            calls++
            if (status !== 200) {
              return Response.json({ error: { message: 'no' } }, { status })
            }
            return Response.json({ results: payload })
          }
          if (String(url).startsWith('https://cdn.example.com/')) {
            reads++
            return new Response(null, { status: 410 })
          }
          return old(url, init)
        }
        const query = () =>
          searchForReply(
            { query: '台灯', count: 50, type: 'text_to_image' },
            'synthetic',
            signal,
            5000,
            'main'
          )
        const r = await query()
        const blocks = [
          {
            type: 'server_tool_use',
            id: 'search-test',
            name: 'deepseek_web_search',
            kind: 'image_search',
            input: { action: 'search', queries: ['合成'] },
            caller: { type: 'direct' },
          },
          {
            type: 'web_search_tool_result',
            kind: 'image_search',
            tool_use_id: 'search-test',
            content: r.content,
          },
        ]
        const message = { role: 'assistant', blocks, status: 'done' }
        const images = a.chatView.buildReplyView(message, false).images
        const hit = images[0]
        const shared = sharedSources(snapshotShareMessages([message])[0])
        let expired = false
        try {
          await media.readPicture(hit.id, hit.source, true, signal)
        } catch (e) {
          expired = e instanceof media.PictureUnavailable
        }
        await media.changePictureOwners('main', { id: 'branch', items: new Set([hit.id]) })
        await media.changePictureOwners('main')
        const kept = !!(await media.pictureLink(hit.id, hit.source))
        await media.changePictureOwners('branch')
        const deleted = !(await media.pictureLink(hit.id, hit.source))
        const safe = [
          'https://127.0.0.1/a',
          'https://username:password@site.com/p',
          'http://example.com/w',
          'https://site.local/',
        ].every((url) => !media.registerPicture({ url: 'https://example.com/' }, url).picture_id)
        const errors = []
        for (status of [400, 401, 402, 408, 413, 429, 503, 504]) {
          try {
            await query()
          } catch (e) {
            errors.push([e.status, e.localMessage?.key])
          }
        }
        return [
          r.billed,
          images.length,
          hit.origins.length,
          shared.includes('https://example.com/web/1'),
          shared.includes('private'),
          expired,
          kept,
          deleted,
          safe,
          calls,
          reads,
          errors,
        ]
      })
      assert.deepEqual(response, [
        true,
        49,
        2,
        true,
        false,
        true,
        true,
        true,
        true,
        9,
        1,
        [
          [400, 'thirdPartySearchHttpError'],
          [401, 'photoKey'],
          [402, 'photoBalance'],
          [408, 'photoUnknown'],
          [413, 'photoInvalid'],
          [429, 'photoBusy'],
          [503, 'photoBusy'],
          [504, 'photoUnknown'],
        ],
      ])
    }
  )
  await run(
    'image lookup chooses exactly one photo, keeps the chosen answer source and never calls the model on a link request',
    async (page) => {
      await page.evaluate(async () => {
        const a = window.__audit
        await a.seed([a.fixtures.session({ id: 'select' })])
        a.settings.setApiKey('select-image-fixture')
        a.settings.setSearch(true)
        const canvas = document.createElement('canvas')
        const files = []
        for (const w of [120, 186, 280]) {
          canvas.width = w
          const blob = await new Promise((resolve) => canvas.toBlob(resolve))
          files.push(new File([blob], 'draw' + w + '.png', { type: 'image/png' }))
        }
        const prev = window.fetch
        window.requests = []
        window.models = 0
        window.fetch = async (url, init) => {
          if (String(url).endsWith('/v1/tools/search')) {
            window.requests.push(JSON.parse(init.body))
            return Response.json({
              results: [1, 2].map((i) => ({
                url: 'https://example.com/lamp' + i,
                title: '台灯',
                image: { url: 'https://img.example.com/lamp' + i },
              })),
            })
          }
          if (String(url).endsWith('/messages')) {
            window.models++
            return a.response('消息')
          }
          if (String(url).startsWith('https://img.example.com/')) {
            return new Response(files[1])
          }
          return prev(url, init)
        }
        a.drafts.setDraftText('select', '帮我找同款，白色的')
        a.drafts.addDraftFiles('select', files, 'select')
      })
      await page.locator('[data-chat-mode-send]').click()
      assert.equal(await page.locator('.fs-photo-options button').last().isDisabled(), true)
      await page.locator('.fs-photo-choices button').nth(1).click()
      await page.locator('.fs-photo-options button').last().click()
      await page.waitForFunction(() => window.requests.length > 0)
      const result = await page.evaluate(async () => {
        const a = window.__audit
        await a.waitIdle()
        const input = window.requests[0]
        const decoded = await createImageBitmap(
          new Blob([Uint8Array.from(atob(input.image.base64), (c) => c.charCodeAt(0))])
        )
        a.drafts.setDraftText('select', '第二张的链接呢')
        await a.store.sendMessage('select')
        await a.waitIdle()
        const session = await a.db.loadSession('select')
        return [
          decoded.width,
          input.query.includes('白色'),
          window.requests.length,
          window.models,
          session.messages.at(-1).blocks.at(-1).text,
        ]
      })
      assert.deepEqual(result, [186, true, 1, 0, 'https://example.com/lamp2'])
    }
  )

  await run(
    'image lookup in a custom text-only conversation separates secrets and sends only source metadata for comparison',
    async (page) => {
      await page.evaluate(async () => {
        const a = window.__audit
        await a.seed([a.fixtures.session({ id: 'isolation' })])
        a.settings.setApiKey('official-isolation')
        a.settings.saveThirdPartySearch({
          enabled: true,
          keySource: 'separate',
          apiKey: 'image-isolation',
        })
        a.settings.setThirdPartySearchOn(true)
        a.providers.saveProvider(
          {
            ...a.providers.emptyProfile(),
            model: 'custom-text',
            url: 'https://model.example.test/v1',
            protocol: 'openai',
            apiKey: 'model-isolation',
          },
          true
        )
        const original = window.fetch
        window.calls = []
        window.fetch = async (url, init) => {
          if (String(url).startsWith('https://img.example.com/')) {
            return new Response(null, { status: 410 })
          }
          if (String(url).endsWith('/v1/tools/search')) {
            window.calls.push([
              'search',
              new Headers(init.headers).get('Authorization'),
              JSON.parse(init.body).type,
            ])
            return Response.json({
              results: [
                {
                  title: 'test lamp fixture',
                  url: 'https://example.com/desk',
                  summary: '40 by 50',
                  image: { url: 'https://img.example.com/photo?token=not-for-model' },
                },
              ],
            })
          }
          if (String(url).includes('model.example.test')) {
            window.calls.push([
              'model',
              new Headers(init.headers).get('Authorization'),
              init.body.includes('test lamp fixture'),
              /base64|not-for-model|image-isolation|official-isolation|private-input|image_url/.test(
                init.body
              ),
              !!JSON.parse(init.body).tools?.length,
            ])
            return new Response(
              'data: ' +
                JSON.stringify({
                  choices: [{ delta: { content: '资料里有尺寸。' }, finish_reason: 'stop' }],
                  usage: { prompt_tokens: 100, completion_tokens: 10 },
                }) +
                '\n\ndata: [DONE]\n\n',
              { headers: { 'Content-Type': 'text/event-stream' } }
            )
          }
          return original(url, init)
        }
        const canvas = document.createElement('canvas')
        const blob = await new Promise((resolve) => canvas.toBlob(resolve))
        a.drafts.setDraftText('isolation', '找同款，比较尺寸')
        a.drafts.addDraftFiles(
          'isolation',
          [new File([blob], 'private-input.png', { type: blob.type })],
          'test'
        )
      })
      await page.locator('[data-chat-mode-send]').click()
      await page.locator('.fs-photo-options button').last().click()
      await page.waitForFunction(() => window.calls.length > 0, null, { timeout: 4000 })
      const value = await page.evaluate(async () => {
        const a = window.__audit
        await a.waitIdle()
        const reply = (await a.db.loadSession('isolation')).messages.at(-1)
        const stats = a.usage.computeReplyUsage(reply)
        return [
          window.calls,
          reply.status,
          stats.imageSearches,
          stats.costCny,
          stats.unpricedRequests > 0,
          reply.error?.localMessage?.key ?? null,
        ]
      })
      assert.deepEqual(value, [
        [
          ['search', 'Bearer image-isolation', 'image_to_image'],
          ['model', 'Bearer model-isolation', true, false, false],
        ],
        'done',
        1,
        0.005,
        true,
        null,
      ])
    }
  )

  await run(
    'image lookup keeps native source images opt-in and never follows URLs from imported history',
    async (page) => {
      const value = await page.evaluate(async () => {
        const a = window.__audit
        const { registerServerPictures } = await a.pictureMedia()
        const replies = [1, 2].map((i) => {
          const id = 'server-' + i
          const kind = i === 1 ? 'image_search' : 'deep_image_search'
          const blocks = [
            {
              type: 'server_tool_use',
              id,
              kind,
              name: 'deepseek_web_search',
              input: { action: 'search', queries: [] },
              caller: { type: 'direct' },
            },
            {
              type: 'web_search_tool_result',
              tool_use_id: id,
              kind,
              content: [
                {
                  type: 'web_search_result',
                  title: '示例',
                  url: 'https://example.com/gallery',
                  image_url: 'https://img.example.com/unsafe' + i,
                  site_name: null,
                  site_icon: null,
                  page_age: null,
                  snippet: '',
                  encrypted_content: '',
                },
              ],
            },
          ]
          if (i === 2) {
            registerServerPictures(blocks[1], 'native')
          }
          return [
            a.fixtures.user('q' + i, '看图'),
            a.fixtures.assistant('answer' + i, '请看参考图', {
              blocks: [...blocks, { type: 'text', text: '请看参考图' }],
            }),
          ]
        })
        const prev = window.fetch
        window.external = 0
        window.fetch = async (url, init) => {
          if (String(url).includes('img.example.com')) {
            window.external++
            return new Response(null, { status: 410 })
          }
          return prev(url, init)
        }
        await a.seed([a.fixtures.session({ id: 'native', messages: replies.flat() })])
        return JSON.stringify(replies[1]).includes('unsafe2')
      })
      assert.equal(value, false)
      await page
        .locator('.fs-picture button')
        .filter({ hasText: '加载图片' })
        .waitFor({ timeout: 4500 })
      assert.equal(await page.evaluate(() => window.external), 0)
      await page.locator('.fs-picture button').filter({ hasText: '加载图片' }).click()
      await page.waitForFunction(() => window.external === 1)
      assert.equal(await page.evaluate(() => window.external), 1)
    }
  )

  await run(
    'image gallery keeps its backdrop and preview while swapping slow originals, handles races and retry',
    async (page) => {
      await openDelayedGallery(page)
      const next = page.locator('.fs-photo-index button').last()
      const prev = page.locator('.fs-photo-index button').first()
      const save = page.locator('.fs-photo-actions>div:last-child button').first()
      await next.click()
      await page.waitForFunction(
        () =>
          window.finishDelayedPicture &&
          document.querySelector('[data-gallery-index="1"] img')?.naturalWidth === 130
      )
      assert.deepEqual(
        await page.evaluate(() => [
          window.galleryRoot ===
            document.querySelector('[data-gallery-track]').closest('[role=dialog]'),
          window.galleryShade.getAnimations().length,
          document.querySelectorAll('[data-gallery-track] img:not([src])').length,
          window.viewerRequests,
          document.querySelector('[data-gallery-index="1"]').getAttribute('aria-hidden'),
        ]),
        [true, 0, 0, [0, 1], 'false']
      )
      assert.ok(await save.isDisabled())
      await next.click()
      await page.waitForFunction(
        () =>
          document.querySelector('[data-gallery-index="2"] img:last-child')?.naturalWidth === 520
      )
      await page.evaluate(() => window.finishDelayedPicture())
      await page.waitForFunction(
        () => !document.querySelector('[data-gallery-track]').getAnimations().length
      )
      assert.equal(
        await page.locator('.fs-photo-origin button').first().innerText(),
        '来源网页 · 测试灯具3'
      )
      assert.ok(await save.isEnabled())
      await next.click()
      await page.locator('.fs-photo-load-error button').click()
      await page.waitForFunction(
        () =>
          document.querySelector('[data-gallery-index="3"] img:last-child')?.naturalWidth === 260
      )
      assert.ok(await save.isEnabled())
      await prev.click()
      assert.deepEqual(await page.evaluate(() => window.viewerRequests), [0, 1, 2, 3, 3])
      await page.keyboard.press('ArrowRight')
      await page.keyboard.press('ArrowRight')
      await page.keyboard.press('ArrowRight')
      await page
        .locator('.fs-photo-load-error')
        .filter({ hasText: '过期' })
        .waitFor({ timeout: 5000 })
      assert.ok(await save.isDisabled())
      assert.ok(await next.isDisabled())
      assert.equal(await page.locator('[data-gallery-index="5"] img').count(), 1)
      await page.keyboard.press('Escape')
      await page.waitForFunction(
        () => !document.querySelector('[data-gallery-track]') && window.galleryURLs.size === 0
      )
    }
  )
  await run(
    'image gallery reuses a loading neighbour, then adds only its original to the draft',
    async (page) => {
      await openDelayedGallery(page)
      await page.evaluate(() => {
        window.holdOffscreen = true
      })
      await page.keyboard.press('ArrowRight')
      await page.waitForFunction(() => window.finishDelayedPicture)
      await page.evaluate(() => window.finishDelayedPicture())
      await page.keyboard.press('ArrowRight')
      await page.keyboard.press('ArrowRight')
      await page.waitForFunction(() => window.finishOffscreenPreview)
      await page.keyboard.press('ArrowRight')
      await page.waitForFunction(() => window.finishOffscreenOriginal)
      await page.evaluate(() => window.finishOffscreenPreview())
      await page.waitForFunction(
        () => document.querySelector('[data-gallery-index="4"] img')?.naturalWidth === 260
      )
      const ask = page.locator('.fs-photo-actions>div:last-child button').last()
      assert.ok(await ask.isDisabled())
      assert.equal(await page.evaluate(() => window.offscreenPreviews), 1)
      await page.evaluate(() => window.finishOffscreenOriginal())
      await ask.click({ timeout: 4500 })
      await page.waitForFunction(() => !document.querySelector('[data-gallery-track]'))
      assert.deepEqual(
        await page.evaluate(async () => {
          const { attachments } = window.__audit.drafts.getDraft('gallery-fixture')
          const bitmap = await createImageBitmap(attachments[0].file)
          const dimensions = [attachments.length, bitmap.width, bitmap.height]
          bitmap.close()
          return dimensions
        }),
        [1, 520, 260]
      )
    }
  )
  await run(
    'image gallery follows drag, springs back at the edge and separates zoom and cancellation from navigation',
    async (page) => {
      await openDelayedGallery(page)
      const track = page.locator('[data-gallery-track]')
      const left = () => track.evaluate((el) => el.getBoundingClientRect().x)
      const settle = () =>
        page.waitForFunction(
          () => !document.querySelector('[data-gallery-track]')?.getAnimations().length
        )
      const drag = async (x, y, endX, endY) => {
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(endX, endY, { steps: 6 })
      }
      const session = await page.context().newCDPSession(page)
      const touch = (type, x) =>
        session.send('Input.dispatchTouchEvent', {
          type,
          touchPoints: x ? [{ x, y: 405 }] : [],
        })
      await touch('touchStart', 304)
      await touch('touchMove', 150)
      await page.waitForFunction(
        () => document.querySelector('[data-gallery-track]').getBoundingClientRect().left < -80
      )
      await touch('touchCancel')
      await session.detach()
      await settle()
      assert.ok(Math.abs(await left()) < 1)
      assert.equal(
        await page.locator('[data-gallery-index="0"]').getAttribute('aria-hidden'),
        'false'
      )
      await drag(120, 410, 264, 410)
      assert.ok((await left()) > 0 && (await left()) < 70)
      await page.mouse.up()
      await settle()
      assert.ok(Math.abs(await left()) < 1)
      await drag(300, 390, 157, 400)
      assert.ok(Math.abs((await left()) + 143) < 2)
      await page.mouse.up()
      await settle()
      assert.match(await page.locator('.fs-photo-index span').innerText(), /^2\s*\//)
      await page.waitForFunction(() => window.finishDelayedPicture)
      await page.evaluate(() => window.finishDelayedPicture())
      await page.waitForFunction(
        () =>
          document.querySelector('[data-gallery-index="1"] img:last-child')?.naturalWidth === 260
      )
      await page.mouse.dblclick(195, 414, { delay: 35 })
      await page.waitForFunction(() => !!document.querySelector('[data-zoomed]'))
      await drag(265, 408, 72, 416)
      await page.mouse.up()
      assert.match(await page.locator('.fs-photo-index span').innerText(), /^2\s*\//)
      await page.keyboard.press('0')
      await page.waitForFunction(() => !document.querySelector('[data-zoomed]'))
      await drag(134, 444, 160, 560)
      await page.mouse.up()
      assert.match(await page.locator('.fs-photo-index span').innerText(), /^2\s*\//)
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.keyboard.press('ArrowLeft')
      assert.match(await page.locator('.fs-photo-index span').innerText(), /^1\s*\//)
      assert.equal(await track.evaluate((el) => el.getAnimations().length), 0)
      await page.keyboard.press('Escape')
      await page.waitForFunction(
        () => !document.querySelector('[data-gallery-track]') && window.galleryURLs.size === 0
      )
    }
  )
}
