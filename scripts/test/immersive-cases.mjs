import assert from 'node:assert/strict'

export const runImmersiveCases = async ({ run }) => {
  await run('removing draft files and cancelling the file picker keep the keyboard, selection and draft intact', async page => {
    const root = page.getByTestId('chat-composer')
    const editor = root.locator('textarea')
    const panel = page.getByTestId('option-panel')
    await page.evaluate(async () => {
      const a = window.__audit
      a.settings.setApiKey('fixture')
      const canvas = document.createElement('canvas')
      const image = await new Promise(resolve => canvas.toBlob(resolve))
      const files = [new File([image], '示例图.png', { type: 'image/png' }),
        new File(['说明'], '附件.txt', { type: 'text/plain' })]
      a.drafts.addDraftFiles(null, files, '', {
        selection: { providerId: 'deepseek', model: 'deepseek-flash' }, deferUpload: true,
      })
    })
    await editor.fill('还是在这里继续输入')
    await editor.evaluate(el => {
      el.setSelectionRange(2, 5)
      window.lostFocus = 0
      el.addEventListener('blur', () => window.lostFocus++)
    })
    const focus = () => editor.evaluate(el => [
      document.activeElement === el, el.selectionStart, el.selectionEnd, el.value, window.lostFocus,
    ])
    const before = await focus()
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true })
    const remove = root.locator('[data-draft-remove]')
    for (const count of [2, 1]) {
      assert.equal(await remove.count(), count)
      const r = await remove.first().boundingBox()
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart',
        touchPoints: [{ x: r.x + r.width / 2, y: r.y + r.height / 2 }] })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await page.waitForFunction(n => document.querySelectorAll('[data-draft-remove]').length === n, count - 1)
      assert.deepEqual(await focus(), before)
    }
    await cdp.detach()
    const plus = root.getByRole('button', { name: '添加附件', exact: true })
    await page.evaluate(() => {
      // Exercise both picker outcomes used by mobile WebViews.
      HTMLInputElement.prototype.click = function () {
        if (this.type !== 'file') throw new Error('unexpected picker')
        document.activeElement?.blur()
        this.dispatchEvent(new Event(window.testPickerEvent, { bubbles: true }))
      }
    })
    for (const event of ['cancel', 'change']) {
      await page.evaluate(type => { window.testPickerEvent = type }, event)
      await plus.click()
      await panel.getByRole('button', { name: '文件', exact: true }).click()
      await panel.waitFor({ state: 'detached' })
      assert.deepEqual((await focus()).slice(0, 4), before.slice(0, 4))
    }
    await editor.evaluate(el => el.blur())
    await plus.click()
    await panel.getByRole('button', { name: '相册', exact: true }).click()
    await panel.waitFor({ state: 'detached' })
    assert.equal((await focus())[0], false)
  })

  await run(
    'immersive reading fills the viewport and follows the real composer height without moving reading position',
    async (page) => {
      await page.evaluate(async () => {
        const a = window.__audit,
          f = a.fixtures
        a.settings.setApiKey('fixture')
        await a.seed([
          f.session({
            messages: [
              f.user('u', 'Question'),
              f.assistant(
                'a',
                Array.from({ length: 45 }, (_, i) =>
                  `第 ${i + 1} 段：一段用于验证滚动位置与完整内容的长文本。`.repeat(3)
                ).join('\n\n')
              ),
            ],
          }),
        ])
      })
      await page.waitForTimeout(400)
      const before = await page.evaluate(() => {
        const view = document.querySelector('[data-testid="chat-view"]'),
          scroll = document.querySelector('[data-testid="message-scroll"]'),
          composer = document.querySelector('[data-testid="chat-composer"]')
        scroll.scrollTop = 420
        return {
          view: view.getBoundingClientRect().toJSON(),
          scroll: scroll.getBoundingClientRect().toJSON(),
          composer: composer.getBoundingClientRect().height,
          inputRow: composer
            .querySelector('[data-testid="composer-input-row"]')
            .getBoundingClientRect().height,
          mask: getComputedStyle(scroll).webkitMaskImage,
        }
      })
      assert.equal(before.view.top, before.scroll.top)
      assert.equal(before.view.bottom, before.scroll.bottom)
      assert.match(before.mask, /linear-gradient/)
      assert.ok(before.inputRow <= 56 && before.composer <= 108)
      await page.waitForTimeout(100)
      await page.locator('textarea').fill('第一段\n第二段\n第三段\n第四段\n第五段')
      await page.waitForTimeout(400)
      const after = await page.evaluate(() => {
        const scroll = document.querySelector('[data-testid="message-scroll"]'),
          view = document.querySelector('[data-testid="chat-view"]'),
          dock = document.querySelector('[data-testid="chat-dock"]')
        return {
          top: scroll.scrollTop,
          dock: dock.getBoundingClientRect().height,
          inset: parseFloat(getComputedStyle(view).getPropertyValue('--composer-inset')),
          padding: parseFloat(getComputedStyle(scroll.firstElementChild).paddingBottom),
        }
      })
      assert.ok(Math.abs(after.top - 420) < 2, JSON.stringify(after))
      assert.ok(after.dock > before.composer + 40)
      assert.ok(after.inset >= after.dock + 30)
      assert.equal(after.padding, after.inset)
      await page.getByTestId('message-scroll').evaluate((el) => {
        el.scrollTop = el.scrollHeight
      })
      await page.waitForTimeout(100)
      const end = await page.evaluate(() => ({
        last: document
          .querySelector('[data-testid="message-scroll"]')
          .firstElementChild.lastElementChild.getBoundingClientRect().bottom,
        dock: document.querySelector('[data-testid="chat-dock"]').getBoundingClientRect().top,
      }))
      assert.ok(end.last <= end.dock - 20, JSON.stringify(end))
    }
  )
  await run('streaming reply previews five thought lines and holds the opening of a long answer', async (page) => {
    const parsers = []
    page.on('worker', worker => parsers.push(worker))
    await page.evaluate(async () => {
      const a = window.__audit
      const f = a.fixtures
      a.settings.setApiKey('fixture')
      a.settings.setRoleVoice({ enabled: true })
      a.providers.saveProvider({
        ...a.providers.emptyProfile(), name: '小米 MiMo', protocol: 'openai',
        url: 'https://api.xiaomimimo.com/v1', apiKey: 'fixture-voice',
        model: 'mimo-v2.5-tts', models: ['mimo-v2.5-tts'],
      }, false)
      await a.seed([f.session({
        id: 'streaming-viewport',
        title: '长回复验收',
        messages: [
          f.user('history-question', '请先介绍这个故事的背景。'),
          f.assistant('history-answer', Array.from({ length: 24 }, (_, index) =>
            '故事发生在雨后的街角。' + (index + 1)
          ).join('\n\n')),
        ],
      })])
      const original = window.fetch
      window.fetch = async (url, init) => {
        if (!String(url).endsWith('/messages')) return original(url, init)
        return new Response(new ReadableStream({ start(controller) {
          const encoder = new TextEncoder()
          const emit = (event) =>
            controller.enqueue(encoder.encode('data: ' + JSON.stringify(event) + '\n\n'))
          const paragraphs = (count) =>
            Array(count).fill('雨刚停，街灯映在水洼里。巷口还亮着一盏灯。').join('\n\n')
          const add = (text) => emit({
            type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text },
          })
          emit({ type: 'message_start', message: { usage: { input_tokens: 15, output_tokens: 0 } } })
          emit({ type: 'content_block_start', index: 0, content_block: {
            type: 'thinking',
            thinking: Array.from({ length: 9 }, (_, index) => '推敲故事第 ' + (index + 1) + ' 处细节。').join('\n'),
          } })
          window.__streamingView = {
            think: (text) => emit({
              type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: text },
            }),
            answer: () => {
              emit({ type: 'content_block_stop', index: 0 })
              emit({ type: 'content_block_start', index: 1, content_block: {
                type: 'text', text: '故事从这里开始。',
              } })
            },
            extend: (marker) => add('\n\n' + paragraphs(60) + '\n\n' + marker),
            finish: () => {
              emit({ type: 'content_block_stop', index: 1 })
              emit({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 512 } })
              emit({ type: 'message_stop' })
              controller.close()
            },
          }
        } }), { headers: { 'Content-Type': 'text/event-stream' } })
      }
    })
    const question = '请继续写这个雨夜的故事。'
    await page.getByTestId('chat-composer').locator('textarea').fill(question)
    await page.getByRole('button', { name: '发送', exact: true }).click()
    const scroll = page.getByTestId('message-scroll')
    const summary = page.getByTestId('reply-summary').last()
    const thought = summary.locator('button[aria-expanded]')
    const voice = summary.getByRole('button', { name: '边生成边朗读', exact: true })
    const preview = page.getByTestId('thought-preview')
    await preview.waitFor()
    const questionTop = () => scroll.evaluate((element, prompt) => {
      const question = [...element.querySelectorAll('[data-message-id]')]
        .find((node) => node.textContent.includes(prompt))
      const inset = parseFloat(getComputedStyle(element).scrollPaddingTop)
      return question.getBoundingClientRect().top - element.getBoundingClientRect().top - inset
    }, question)
    const thinkingPosition = await questionTop()
    assert.ok(Math.abs(thinkingPosition) < 4, 'latest question is aligned below the chat header')
    assert.equal(await thought.getAttribute('aria-expanded'), 'false')
    await page.waitForFunction(() => {
      const element = document.querySelector('[data-testid="thought-preview"]')
      return element && element.firstElementChild.getBoundingClientRect().bottom <=
        element.getBoundingClientRect().bottom + 1
    })
    const lines = await preview.evaluate((element) => {
      const clip = element.getBoundingClientRect()
      const walker = document.createTreeWalker(element.firstElementChild, NodeFilter.SHOW_TEXT)
      const first = walker.nextNode()
      let last = first
      while (walker.nextNode()) last = walker.currentNode
      const firstLine = document.createRange()
      firstLine.setStart(first, 0)
      firstLine.setEnd(first, 1)
      const lastLine = document.createRange()
      lastLine.setStart(last, last.length - 1)
      lastLine.setEnd(last, last.length)
      return {
        capacity: clip.height / parseFloat(getComputedStyle(element).lineHeight),
        clipped: firstLine.getBoundingClientRect().bottom <= clip.top,
        newestVisible: lastLine.getBoundingClientRect().bottom <= clip.bottom,
      }
    })
    assert.ok(Math.abs(lines.capacity - 5) < 0.01)
    assert.ok(lines.clipped && lines.newestVisible)
    const thoughtMotion = await preview.evaluate(node => new Promise(resolve => {
      const line = '再看灯光从哪里照进这条小巷。'
      const body = node.firstElementChild
      const offset = body.textContent.length + 1
      const started = performance.now()
      const samples = []
      const frame = (now) => {
        const glyphs = [...body.querySelectorAll('[data-reply-reveal]')]
          .filter(glyph => Number(glyph.dataset.replyReveal) > offset)
        const visible = glyphs.filter(glyph => Number(getComputedStyle(glyph).opacity) > 0.55).length
        const top = Math.round(body.getBoundingClientRect().top - node.getBoundingClientRect().top)
        samples.push({ visible, top })
        if (visible === line.length || now - started > 1350) resolve({ samples, length: line.length })
        else requestAnimationFrame(frame)
      }
      window.__streamingView.think('\n' + line)
      requestAnimationFrame(frame)
    }))
    assert.equal(thoughtMotion.samples.at(-1).visible, thoughtMotion.length)
    assert.ok(new Set(thoughtMotion.samples.map(sample => sample.visible)).size >= 5, 'new thought glyphs are revealed individually')
    assert.ok(new Set(thoughtMotion.samples.map(sample => sample.top)).size >= 4, 'new thought lines travel through the preview')
    assert.ok(thoughtMotion.samples.every(({ top }, index) => index === 0 || top <= thoughtMotion.samples[index - 1].top + 1),
      'entering a new thought line must not scroll past the last visible row and rebound')
    const thoughtBox = await thought.boundingBox()
    const voiceBox = await voice.boundingBox()
    assert.ok(thoughtBox && voiceBox && thoughtBox.x + thoughtBox.width < voiceBox.x)
    assert.ok(Math.abs(voiceBox.y + voiceBox.height / 2 - thoughtBox.y - thoughtBox.height / 2) < 1)
    if (process.env.FREESEEK_SPEECH_PREVIEWS) {
      await page.screenshot({ path: 'tmp/regression/reply-thinking-preview-zh.png', animations: 'disabled' })
    }

    await thought.click()
    await scroll.locator('.ds-think-content').waitFor()
    const expandedPosition = await questionTop()
    const expandedText = scroll.locator('.ds-think-content').last()
    assert.equal(await expandedText.locator('[data-reply-reveal]').count(), 0)
    await expandedText.evaluate(async node => {
      const disclosure = node.closest('[data-expanded-thought]')
      while (disclosure.getAnimations().length) {
        await Promise.allSettled(disclosure.getAnimations().map(animation => animation.finished))
      }
      // Wait for the animation's clip to clear before sending text into the visible tail.
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    })
    await page.evaluate(() => window.__streamingView.think(' 继续梳理场景的细节。'))
    await expandedText.getByText(/继续梳理场景/).waitFor()
    assert.ok(await expandedText.locator('[data-reply-reveal]').count() > 0)
    await page.evaluate(() => window.__streamingView.answer())
    const start = scroll.getByText('故事从这里开始。', { exact: true })
    await start.waitFor()
    assert.equal(await scroll.locator('.ds-think-content').count(), 0)
    assert.equal(await preview.count(), 0)
    assert.equal(await thought.isDisabled(), true)
    const firstAnswerPosition = await questionTop()
    assert.ok(Math.abs(firstAnswerPosition - thinkingPosition) < 2,
      `question placement at thinking ${thinkingPosition}, expanded ${expandedPosition}, answer ${firstAnswerPosition}`)
    assert.ok(await start.evaluate((element) =>
      element.getBoundingClientRect().bottom <
        document.querySelector('[data-testid="chat-dock"]').getBoundingClientRect().top
    ))
    const glide = await scroll.evaluate((node) => new Promise(resolve => {
      const starting = node.scrollTop
      const time = performance.now()
      const positions = [starting]
      window.__streamingView.extend('后续段落已到达。')
      const frame = (now) => {
        positions.push(node.scrollTop)
        const reply = [...node.querySelectorAll('[data-message-id]')].at(-1)
        const target = reply.offsetTop - parseFloat(getComputedStyle(node).scrollPaddingTop)
        if (Math.abs(node.scrollTop - target) < 2 || now - time > 1750) resolve(positions)
        else requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    }))
    assert.ok(new Set(glide.map(Math.round)).size >= 5, `the viewport should ease between lines: ${glide}`)
    assert.ok(glide.every((position, i) => i === 0 || position >= glide[i - 1] - 1),
      `the opening should not jump backward as the answer grows: ${glide}`)
    await scroll.getByText('后续段落已到达。', { exact: true }).waitFor()
    await page.waitForFunction(() => {
      const viewport = document.querySelector('[data-testid="message-scroll"]')
      const reply = [...viewport.querySelectorAll('[data-message-id]')].at(-1)
      const inset = parseFloat(getComputedStyle(viewport).scrollPaddingTop)
      const top = reply.getBoundingClientRect().top - viewport.getBoundingClientRect().top
      return Math.abs(top - inset) < 3
    })
    const anchoredPosition = await scroll.evaluate((element) => element.scrollTop)
    assert.ok(anchoredPosition > 0)
    const opening = await start.evaluate((element) => {
      const bounds = element.getBoundingClientRect()
      const header = document.querySelector('[data-testid="chat-header"]').getBoundingClientRect()
      const dock = document.querySelector('[data-testid="chat-dock"]').getBoundingClientRect()
      return bounds.top >= header.bottom && bounds.bottom < dock.top
    })
    assert.equal(opening, true, 'the first sentence stays between the floating header and dock')
    await page.evaluate(() => window.__streamingView.extend('更多段落已到达。'))
    const laterText = scroll.getByText('更多段落已到达。', { exact: true })
    await laterText.waitFor()
    assert.equal(await laterText.evaluate(node => node.closest('p').querySelectorAll('[data-reply-reveal]').length), 0,
      'offscreen output should not create new text animations')
    assert.equal(parsers.length, 1, 'long streaming text uses a single parser worker')
    assert.ok(Math.abs(await scroll.evaluate((element) => element.scrollTop) - anchoredPosition) < 2)
    if (process.env.FREESEEK_SPEECH_PREVIEWS) {
      await page.screenshot({ path: 'tmp/regression/reply-turn-beginning-zh.png', animations: 'disabled' })
    }

    await page.getByRole('button', { name: '回到底部', exact: true }).click()
    await page.waitForFunction(() => {
      const element = document.querySelector('[data-testid="message-scroll"]')
      return element.scrollHeight - element.scrollTop - element.clientHeight < 2
    })
    await page.evaluate(() => {
      window.__streamingView.extend('最后一段仍然可见。')
      window.__streamingView.finish()
    })
    await page.evaluate(() => window.__audit.waitIdle())
    await scroll.getByText('最后一段仍然可见。', { exact: true }).waitFor()
    await page.waitForFunction(() => {
      const element = document.querySelector('[data-testid="message-scroll"]')
      return element.scrollHeight - element.scrollTop - element.clientHeight < 2
    })
    assert.equal(await preview.count(), 0)
    assert.equal(await thought.getAttribute('aria-expanded'), 'false')
  })

  await run(
    'attachment chooser preserves compact composer height and keeps every action usable with large text',
    async (page) => {
      await page.evaluate(() => {
        window.__audit.settings.setApiKey('fixture')
        navigator.mediaDevices.getUserMedia = async () => {
          throw new DOMException('No camera', 'NotFoundError')
        }
      })
      const idleHeight = (await page.getByTestId('chat-composer').boundingBox()).height
      const trigger = page.getByRole('button', { name: '添加附件', exact: true })
      await trigger.click()
      const panel = page.getByTestId('option-panel')
      assert.equal(await panel.getByRole('button').count(), 3)
      assert.equal((await page.getByTestId('chat-composer').boundingBox()).height, idleHeight)
      await panel.getByRole('button', { name: '拍照', exact: true }).click()
      await panel.waitFor({ state: 'hidden' })
      const preview = page.getByRole('dialog', { name: '拍照', exact: true })
      await preview.getByRole('alert').waitFor()
      await preview.getByRole('button', { name: '取消', exact: true }).click()
      await preview.waitFor({ state: 'detached' })
      await page.waitForFunction(
        () => document.activeElement?.getAttribute('aria-label') === '添加附件'
      )
      await page.setViewportSize({ width: 320, height: 720 })
      await page.evaluate(() => window.__audit.settings.setFontScale(1.25))
      await page.locator('textarea').fill('大字号输入测试')
      await page.waitForTimeout(350)
      const composer = await page.getByTestId('chat-composer').boundingBox()
      const rects = []
      for (const name of ['深度思考', '智能搜索', '添加附件', '发送']) {
        const rect = await page.getByRole('button', { name, exact: true }).boundingBox()
        assert.ok(
          rect &&
            rect.x >= composer.x - 1 &&
            rect.x + rect.width <= composer.x + composer.width + 1 &&
            rect.y + rect.height <= composer.y + composer.height + 1,
          JSON.stringify({ name, rect, composer })
        )
        rects.push(rect)
      }
      for (let i = 0; i < rects.length; i++)
        for (let j = i + 1; j < rects.length; j++) {
          const a = rects[i],
            b = rects[j]
          assert.ok(
            Math.min(a.x + a.width, b.x + b.width) <= Math.max(a.x, b.x) + 1 ||
              Math.min(a.y + a.height, b.y + b.height) <= Math.max(a.y, b.y) + 1,
            'Action buttons overlap'
          )
        }
      await page.evaluate(() => {
        const original = window.fetch
        window.fetch = async (url, init) =>
          String(url).endsWith('/messages') ? window.__audit.response('Done') : original(url, init)
      })
      await page.getByRole('button', { name: '发送', exact: true }).click()
      await page.evaluate(() => window.__audit.waitIdle())
      await page.waitForTimeout(350)
      assert.ok((await page.getByTestId('composer-input-row').boundingBox()).height <= 70)
      assert.ok(
        await page
          .getByTestId('composer-toolbar')
          .getByRole('button', { name: '深度思考' })
          .isVisible()
      )
    }
  )

  await run(
    'model, thinking, search and context usage fit long names, large type and both locales',
    async (page) => {
      const model = 'gateway/' + '很长的模型名称-'.repeat(22) + 'instruct'
      await page.evaluate((name) => {
        const a = window.__audit
        a.settings.setApiKey('fixture')
        a.settings.setShowModelSwitcher(true)
        a.providers.saveProvider(
          {
            ...a.providers.emptyProfile(),
            name: '私有服务',
            url: 'https://primary.example/v1',
            model: name,
          },
          true
        )
      }, model)
      const bar = page.getByTestId('composer-toolbar'),
        trigger = page.getByTestId('composer-model')
      const matrix = [
        [320, 680, 1.25, 'zh-CN'],
        [360, 740, 1, 'zh-CN'],
        [320, 568, 1.25, 'en-US'],
        [780, 360, 1.25, 'en-US'],
        [1024, 768, 1, 'zh-CN'],
      ]
      for (const [w, h, scale, locale] of matrix) {
        await page.setViewportSize({ width: w, height: h })
        await page.evaluate(
          ([size, language]) => {
            const settings = window.__audit.settings
            settings.setFontScale(size)
            settings.setLocale(language)
          },
          [scale, locale]
        )
        const labels = locale === 'zh-CN' ? ['深度思考', '智能搜索'] : ['DeepThink', 'Search']
        for (const name of labels) {
          const button = bar.getByRole('button', { name, exact: true })
          assert.equal(await button.getAttribute('aria-disabled'), 'true')
          assert.ok((await button.innerText()).trim().length > 0)
        }
        assert.equal(await trigger.getAttribute('title'), model)
        const geometry = await bar.evaluate((el) => {
          const buttons = [...el.querySelectorAll('button')]
          const boxes = buttons.map((b) => b.getBoundingClientRect())
          const measured = buttons[0].querySelector('[data-model-label]')
          const input = document
            .querySelector('[data-testid=composer-input-surface]')
            .getBoundingClientRect()
          return {
            compact: el.dataset.compact,
            sizes: boxes.map((box) => Math.round(box.width)),
            available: Math.round(input.width),
            within: boxes.every(
              (r) => r.left >= input.left - 1 && r.right <= input.right + 1 && r.height >= 43
            ),
            separated: boxes
              .slice(1)
              .every(
                (r, i) =>
                  r.left >= boxes[i].right - 1 &&
                  Math.abs(r.y + r.height / 2 - boxes[0].y - boxes[0].height / 2) < 1.5
              ),
            overflow: el.scrollWidth - el.clientWidth,
            clipped: measured.scrollWidth > measured.clientWidth,
            complete: buttons
              .filter((b) => b.hasAttribute('aria-pressed'))
              .every((b) => {
                const text = b.querySelector('span > span')
                return text.scrollWidth <= text.clientWidth + 1
              }),
          }
        })
        assert.ok(
          geometry.within &&
            geometry.separated &&
            geometry.clipped &&
            geometry.complete &&
            geometry.overflow <= 1,
          JSON.stringify({ w, scale, ...geometry })
        )
      }
      await page.evaluate(() => {
        window.__audit.settings.setLocale('zh-CN')
        window.__audit.settings.setShowModelSwitcher(false)
      })
      await trigger.waitFor({ state: 'detached' })
      assert.equal(await bar.getByRole('button').count(), 3)
      await page.evaluate(() => {
        window.__audit.settings.setThinking(false)
        window.__audit.providers.selectModel({ providerId: 'deepseek', model: 'deepseek-flash' })
      })
      for (const name of ['深度思考', '智能搜索']) {
        const tool = bar.getByRole('button', { name, exact: true })
        await tool.click()
        assert.equal(await tool.getAttribute('aria-pressed'), 'true')
      }
      await page.reload()
      await page.waitForFunction(() => window.__audit?.store.useChatStore.getState().ready)
      assert.equal(
        await bar
          .getByRole('button', { name: '深度思考', exact: true })
          .getAttribute('aria-pressed'),
        'false'
      )
      assert.equal(
        await bar
          .getByRole('button', { name: '智能搜索', exact: true })
          .getAttribute('aria-pressed'),
        'true'
      )
    }
  )

  await run(
    'model switch animation keeps toolbar hit areas separated throughout the transition',
    async (page) => {
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      const short = 'Flash'
      const long = 'DeepSeek V4 Pro'
      const id = await page.evaluate(
        ([short, long]) => {
          const a = window.__audit
          a.settings.setFontScale(1.25)
          a.settings.setShowModelSwitcher(true)
          return a.providers.saveProvider(
            {
              ...a.providers.emptyProfile(),
              name: 'Motion check',
              url: 'https://motion.example.test/v1',
              model: short,
              models: [short, long],
            },
            true
          ).id
        },
        [short, long]
      )
      for (const width of [600, 320]) {
        await page.setViewportSize({ width, height: 760 })
        await page.evaluate(
          ([id, short]) =>
            window.__audit.providers.selectModel({
              providerId: id,
              model: short,
            }),
          [id, short]
        )
        await page.waitForTimeout(210)
        const result = await page.evaluate(
          async ([id, long, short]) => {
            const a = window.__audit
            const toolbar = document.querySelector('[data-testid=composer-toolbar]')
            const trigger = toolbar.querySelector('[data-testid=composer-model]')
            let sawWidthMotion = false
            const badFrames = []
            for (const model of [long, short]) {
              a.providers.selectModel({ providerId: id, model })
              for (let frame = 0; frame < 14; frame++) {
                await new Promise((resolve) => requestAnimationFrame(resolve))
                const input = document
                  .querySelector('[data-testid=composer-input-surface]')
                  .getBoundingClientRect()
                const bounds = [...toolbar.querySelectorAll('button')].map((item) =>
                  item.getBoundingClientRect()
                )
                sawWidthMotion ||= trigger
                  .getAnimations()
                  .some((animation) =>
                    animation.effect.getKeyframes().some((keyframe) => keyframe.width)
                  )
                if (
                  !bounds.every(
                    (item, index) =>
                      item.left >= input.left - 1 &&
                      item.right <= input.right + 1 &&
                      (index === 0 || item.left >= bounds[index - 1].right - 1)
                  )
                ) {
                  badFrames.push({ model, frame })
                }
              }
            }
            return { sawWidthMotion, badFrames }
          },
          [id, long, short]
        )
        assert.deepEqual(
          result.badFrames,
          [],
          'toolbar overflowed or overlapped at ' + width + 'px'
        )
        if (width === 600) assert.equal(result.sawWidthMotion, true)
      }
    }
  )

  await run(
    'conversation context usage lists drafts separately and keeps the editor focused',
    async (page) => {
      const providerId = await page.evaluate(() => {
        const a = window.__audit
        return a.providers.saveProvider(
          {
            ...a.providers.emptyProfile(),
            url: 'https://context.example/v1',
            model: 'bounded',
            models: ['bounded', 'unknown'],
            contextWindows: { bounded: 1000 },
            maxOutputTokens: 100,
          },
          true
        ).id
      })
      const ring = page.getByTestId('context-usage')
      const draft = page.getByTestId('chat-composer').locator('textarea')
      const panel = page.getByRole('dialog', { name: '上下文使用', exact: true })
      await draft.fill('abcdefg')
      await draft.evaluate((el) => el.setSelectionRange(2, 4))
      const caret = () =>
        draft.evaluate((el) => [
          document.activeElement === el,
          el.selectionStart,
          el.selectionEnd,
          el.value,
        ])
      const before = await caret()
      await ring.click()
      await panel.getByText('136 / 1k tokens', { exact: true }).waitFor()
      assert.equal(await ring.getAttribute('aria-label'), '本会话上下文，估算已用 14%')
      assert.deepEqual(await caret(), before)
      const anchor = await ring.boundingBox(),
        floating = await panel.boundingBox()
      assert.ok(floating.y + floating.height < anchor.y)
      assert.equal(await panel.getAttribute('data-pointer'), '')
      await page.evaluate(() => {
        const a = window.__audit
        a.drafts.addDraftFiles(
          null,
          [new File(['a'.repeat(1800)], 'attachment.txt', { type: 'text/plain' })],
          ''
        )
      })
      await panel.getByText('602', { exact: true }).waitFor()
      await panel.getByText('136 / 1k tokens', { exact: true }).waitFor()
      assert.equal(await ring.getAttribute('data-level'), null)
      await page.evaluate(() => window.__audit.drafts.setDraftText(null, 'x'.repeat(1400)))
      await panel.getByText('1k', { exact: true }).waitFor()
      assert.equal(await ring.getAttribute('data-level'), null)
      await page.evaluate(
        (providerId) => window.__audit.providers.selectModel({ providerId, model: 'unknown' }),
        providerId
      )
      await panel.getByText('当前模型未设置上下文上限。', { exact: true }).waitFor()
      assert.equal(await ring.getAttribute('aria-label'), '当前模型未设置上下文上限。')
      assert.equal(await ring.getAttribute('data-level'), null)
      await panel.getByRole('button', { name: '关闭', exact: true }).click()
      await panel.waitFor({ state: 'hidden' })
      assert.ok((await caret())[0])
      await ring.click()
      await page.keyboard.press('Escape')
      await panel.waitFor({ state: 'hidden' })
      assert.ok((await caret())[0])
    }
  )

  await run(
    'one-tap model selection keeps the draft caret and supports bounded grouped catalogs while typing',
    async (page) => {
      await page.evaluate(() => {
        const a = window.__audit
        a.settings.setShowModelSwitcher(true)
        a.settings.setApiKey('fixture')
        a.settings.saveThirdPartySearch({ enabled: true, keySource: 'official', apiKey: '' })
        a.providers.saveProvider(
          {
            ...a.providers.emptyProfile(),
            name: '工作室网关',
            url: 'https://review.example/v1',
            model: 'private-model',
            models: Array.from({ length: 5000 }, (_, i) => 'studio-model-' + i),
          },
          false
        )
      })
      const draft = page.getByTestId('chat-composer').locator('textarea'),
        trigger = page.getByTestId('composer-model'),
        panel = page.getByTestId('option-panel')
      await draft.fill('湖面倒映着傍晚的灯')
      await draft.evaluate((el) => el.setSelectionRange(2, 4))
      const caret = () =>
        draft.evaluate((el) => [
          document.activeElement === el,
          el.selectionStart,
          el.selectionEnd,
          el.value,
        ])
      const original = await caret()
      await trigger.click()
      assert.deepEqual(await caret(), original)
      assert.equal(await panel.getByRole('option').count(), 40)
      const sheet = await panel.boundingBox(),
        anchor = await trigger.boundingBox()
      assert.ok(sheet.y + sheet.height <= anchor.y + 1)
      await panel.getByRole('option', { name: /DeepSeek V4 Pro/ }).click()
      assert.deepEqual(await caret(), original)
      assert.equal((await trigger.textContent()).trim(), 'V4 Pro')
      const tool = page.getByTestId('composer-toolbar').getByRole('button', { name: '智能搜索' })
      await tool.click()
      assert.equal(await tool.getAttribute('aria-pressed'), 'true')
      assert.deepEqual(await caret(), original)
      await trigger.click()
      await panel.getByRole('button', { name: '显示更多模型' }).click()
      assert.equal(await panel.getByRole('option').count(), 80)
      const filter = panel.getByRole('searchbox')
      await filter.fill('studio-model-4999')
      assert.equal(await panel.getByRole('option').count(), 1)
      await panel.getByRole('option').click()
      await panel.waitFor({ state: 'detached' })
      assert.deepEqual(await caret(), original)
      assert.equal(await trigger.getAttribute('title'), 'studio-model-4999')
      // The same custom model name may be used by different configured providers.
      await page.evaluate(() => {
        const a = window.__audit
        a.providers.saveProvider(
          {
            ...a.providers.emptyProfile(),
            name: '第二服务',
            url: 'https://other.example/v1',
            model: 'studio-model-4999',
          },
          false
        )
      })
      await trigger.click()
      await panel.getByRole('searchbox').fill('第二服务')
      await panel.getByRole('option').click()
      assert.equal(
        await page.evaluate(() => {
          const { profiles, selection } = window.__audit.providers.useProviders.getState()
          return profiles.find((p) => p.id === selection.providerId).name
        }),
        '第二服务'
      )
      await trigger.click()
      await page.keyboard.press('Escape')
      assert.deepEqual(await caret(), original)
      await trigger.focus()
      await page.keyboard.press('Space')
      await panel.waitFor()
      await page.keyboard.press('Home')
      await page.keyboard.press('Enter')
      await panel.waitFor({ state: 'detached' })
      assert.equal(await trigger.getAttribute('title'), 'DeepSeek Flash')
      assert.ok(await trigger.evaluate((el) => el === document.activeElement))
    }
  )

  await run(
    'a draft image and inherited images explain model limits without losing attachments or branch selection',
    async (page) => {
      await page.evaluate(() => {
        const a = window.__audit
        a.settings.setApiKey('fixture')
        a.settings.setShowModelSwitcher(true)
        a.providers.saveProvider({
          ...a.providers.emptyProfile(),
          url: 'https://models.example.test/v1',
          model: 'scope-vision',
          models: ['scope-vision', 'scope-text', 'scope-pdf'],
          modelSettings: { 'scope-vision': { vision: true }, 'scope-pdf': { pdf: true } },
        })
      })
      const root = page.getByTestId('chat-composer'),
        trigger = page.getByTestId('composer-model'),
        panel = page.getByTestId('option-panel')
      await root.locator('input[type=file][accept="image/*"]:not([capture])').setInputFiles({
        name: 'pixel.png',
        mimeType: 'image/png',
        buffer: Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+cqGQAAAAASUVORK5CYII=',
          'base64'
        ),
      })
      await trigger.click()
      const pro = panel.getByRole('option', { name: /DeepSeek V4 Pro/ })
      assert.ok(await pro.isDisabled())
      assert.match(await pro.textContent(), /不支持图片/)
      assert.ok(
        await panel.getByRole('option', { name: /DeepSeek Flash.*文本 · 图片 · PDF/ }).isEnabled()
      )
      assert.ok(
        await panel.getByRole('option', { name: /^scope-vision.*文本 · 图片$/ }).isEnabled()
      )
      assert.ok(await panel.getByRole('option', { name: /^scope-pdf.*文本 · PDF/ }).isDisabled())
      const textOnly = panel.getByRole('option', { name: /^scope-text.*纯文本/ })
      assert.ok(await textOnly.isDisabled())
      await page.keyboard.press('Escape')
      assert.ok(await root.getByRole('img', { name: 'pixel.png', exact: true }).isVisible())
      await root.getByRole('button', { name: '删除', exact: true }).click()
      await trigger.click()
      assert.ok(await pro.isEnabled())
      assert.ok(await textOnly.isEnabled())
      await page.keyboard.press('Escape')
      await page.evaluate(async () => {
        const a = window.__audit,
          f = a.fixtures
        await a.seed([
          f.session({
            id: 'image-history',
            inherited: {
              fromId: 'parent',
              fromTitle: 'Parent',
              messages: [
                f.user('u', 'Picture', {
                  files: [{ id: 'img', name: 'pic.jpg', isImage: true, mimeType: 'image/jpeg' }],
                }),
                f.assistant('a', 'Done'),
              ],
            },
          }),
        ])
      })
      await trigger.click()
      assert.ok(await pro.isDisabled())
      assert.ok(await textOnly.isDisabled())
      await page.evaluate(() =>
        window.__audit.store.useChatStore.setState({
          streaming: { 'image-history': new AbortController() },
        })
      )
      await panel.waitFor({ state: 'detached' })
      assert.ok(await trigger.isDisabled())
      for (const name of ['深度思考', '智能搜索'])
        assert.ok(await root.getByRole('button', { name, exact: true }).isVisible())
    }
  )

  await run(
    'scrolling content remains visible around the floating dock while the input surface stays opaque',
    async (page) => {
      await page.evaluate(async () => {
        const a = window.__audit,
          f = a.fixtures
        a.settings.setApiKey('fixture')
        await a.seed([
          f.session({
            messages: [f.user('u', 'Q'), f.assistant('a', '滚动内容。\n\n'.repeat(80))],
          }),
        ])
      })
      for (const [width, height, scale, model, theme, draft] of [
        [390, 844, 1, true, 'light', ''],
        [390, 844, 1, true, 'dark', ''],
        [320, 568, 1.25, true, 'light', '多行内容\n'.repeat(6)],
        [740, 260, 1, false, 'dark', '键盘'],
      ]) {
        await page.setViewportSize({ width, height })
        await page.evaluate(
          ([scale, model, theme]) => {
            const settings = window.__audit.settings
            settings.setFontScale(scale)
            settings.setShowModelSwitcher(model)
            settings.setThemePreference(theme)
          },
          [scale, model, theme]
        )
        await page.locator('textarea').fill(draft)
        await page.waitForTimeout(250)
        const points = await page.evaluate(() => {
          const scroll = document.querySelector('[data-testid=message-scroll]'),
            view = document.querySelector('[data-testid=chat-view]')
          const rect = scroll.getBoundingClientRect(),
            bar = document.querySelector('[data-testid=composer-toolbar]').getBoundingClientRect(),
            input = document
              .querySelector('[data-testid=composer-input-row]')
              .getBoundingClientRect()
          const fade =
            (parseFloat(getComputedStyle(view).getPropertyValue('--message-fade-bottom')) *
              rect.height) /
            view.clientHeight
          const side = Math.floor(rect.left + 3),
            floor = Math.floor
          scroll.scrollTop = 220
          return [
            [side, floor(rect.bottom - fade - 3)],
            [side, floor(bar.top + bar.height / 2)],
            [side, floor(input.top + input.height / 2)],
            [side, floor(rect.bottom - 2)],
            [floor(input.left + input.width * 0.65), floor(input.bottom - 6)],
          ]
        })
        const shots = []
        const scroll = page.getByTestId('message-scroll')
        for (const color of ['#000', '#fff']) {
          await scroll.evaluate((el, color) => (el.style.backgroundColor = color), color)
          shots.push((await page.screenshot({ caret: 'hide' })).toString('base64'))
        }
        const samples = await page.evaluate(
          async ({ points, shots }) => {
            return Promise.all(
              shots.map(async (shot) => {
                const img = new Image()
                img.src = 'data:image/png;base64,' + shot
                await img.decode()
                const canvas = document.createElement('canvas')
                canvas.width = img.width
                canvas.height = img.height
                const ctx = canvas.getContext('2d')
                ctx.drawImage(img, 0, 0)
                return points.map(([x, y]) => ctx.getImageData(x, y, 1, 1).data[0])
              })
            )
          },
          { points, shots }
        )
        const alpha = samples[1].map((v, i) => Math.abs(v - samples[0][i]) / 255),
          [reading, tools, input, edge, surface] = alpha
        assert.ok(
          reading > 0.9 &&
            tools >= 0.25 &&
            tools < 0.52 &&
            input < tools &&
            input > edge &&
            edge >= 0.07 &&
            edge < 0.19 &&
            surface <= 0.01,
          JSON.stringify({ width, height, theme, alpha, points })
        )
      }
    }
  )

  await run(
    'touching the attachment button preserves the editing focus, selection and viewport, including compact landscape',
    async (page) => {
      await page.evaluate(() => window.__audit.settings.setApiKey('fixture'))
      const root = page.getByTestId('chat-composer'),
        draft = root.locator('textarea'),
        panel = page.getByTestId('option-panel')
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
      const tap = async (locator) => {
        const r = await locator.boundingBox()
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchStart',
          touchPoints: [{ x: r.x + r.width / 2, y: r.y + r.height / 2, id: 1 }],
        })
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      }
      const plus = () => root.getByRole('button', { name: '添加附件', exact: true })
      for (const [width, height] of [
        [390, 440],
        [740, 180],
      ]) {
        await page.setViewportSize({ width, height })
        await draft.fill('继续在原来的位置输入')
        await draft.focus()
        await draft.evaluate((t) => {
          t.setSelectionRange(2, 5)
          t.dataset.focusLost = '0'
          t.onblur = () => (t.dataset.focusLost = '1')
        })
        const state = () =>
          draft.evaluate((t) => [
            document.activeElement === t,
            t.selectionStart,
            t.selectionEnd,
            t.value,
            t.dataset.focusLost,
            t.getBoundingClientRect().y,
            window.visualViewport.height,
          ])
        const expected = await state()
        await tap(plus())
        await panel.waitFor()
        assert.deepEqual(await state(), expected)
        assert.equal(await panel.getByRole('button').count(), 3)
        if (width > height) {
          const rows = await panel
            .getByRole('button')
            .evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().y))
          assert.ok(Math.max(...rows) - Math.min(...rows) < 1)
        }
        await tap(root.getByRole('button', { name: '关闭', exact: true }))
        await panel.waitFor({ state: 'detached' })
        assert.deepEqual(await state(), expected)
        await tap(plus())
        await panel.waitFor()
        await page.keyboard.press('Escape')
        await panel.waitFor({ state: 'detached' })
        assert.deepEqual(await state(), expected)
      }
      await cdp.detach()
      await plus().focus()
      await page.keyboard.press('Space')
      await panel.waitFor()
      assert.ok(
        await panel
          .getByRole('button')
          .first()
          .evaluate((el) => el === document.activeElement)
      )
      await page.keyboard.press('Escape')
      assert.ok(await plus().evaluate((el) => el === document.activeElement))

      // Selecting a model option via touch when the textarea still holds stale DOM focus
      // must not call textarea.focus() again (which pops up the Android WebView IME).
      await page.evaluate(() => window.__audit.settings.setShowModelSwitcher(true))
      await page.setViewportSize({ width: 390, height: 844 })
      const cdp2 = await page.context().newCDPSession(page)
      await cdp2.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
      const tap2 = async (locator) => {
        const r = await locator.boundingBox()
        await cdp2.send('Input.dispatchTouchEvent', {
          type: 'touchStart',
          touchPoints: [{ x: r.x + r.width / 2, y: r.y + r.height / 2, id: 1 }],
        })
        await cdp2.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      }
      await draft.focus()
      await draft.evaluate((t) => {
        const orig = t.focus.bind(t)
        t.dataset.refocusCount = '0'
        t.focus = (...args) => {
          t.dataset.refocusCount = String(Number(t.dataset.refocusCount) + 1)
          return orig(...args)
        }
      })
      const modelBtn = root.getByTestId('composer-model')
      await modelBtn.waitFor()
      await tap2(modelBtn)
      await panel.waitFor()
      await tap2(panel.getByRole('option').nth(1))
      await panel.waitFor({ state: 'detached' })
      assert.equal(await draft.evaluate((t) => t.dataset.refocusCount), '0')
      await cdp2.detach()
    }
  )
}
