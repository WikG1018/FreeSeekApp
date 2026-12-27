import assert from 'node:assert/strict'

const savePreview = async (page, name) => {
  if (process.env.FREESEEK_COMPOSER_SHARE_PREVIEWS) {
    await page.locator('html[data-fs-starting]').waitFor({ state: 'detached' })
    await page.screenshot({ path: 'tmp/regression/' + name + '-zh.png', animations: 'disabled' })
  }
}

const traceComposer = (surface) =>
  surface.evaluateHandle((node) => {
    const editor = node.querySelector('textarea')
    const send = node.querySelector('[data-chat-mode-send]')
    const outside = document.elementFromPoint(5, 66)
    const frames = []
    let next
    const record = () => {
      const rect = node.getBoundingClientRect()
      frames.push({
        height: rect.height,
        sendBottom: send.getBoundingClientRect().bottom,
        editorHeight: editor.getBoundingClientRect().height,
        uncovered: document.elementFromPoint(5, 66) === outside,
        active: document.activeElement === editor,
        clip: getComputedStyle(node).clipPath,
      })
      next = requestAnimationFrame(record)
    }
    record()
    return {
      stop() {
        cancelAnimationFrame(next)
        return frames
      },
    }
  })

const checkMotion = async (trace, direction) => {
  const frames = await trace.evaluate((capture) => capture.stop())
  await trace.dispose()
  const heights = frames.map(({ height }) => height)
  assert.ok(
    heights.some(
      (height) => height > Math.min(...heights) + 4 && height < Math.max(...heights) - 4
    ),
    'the editor itself grows and shrinks through intermediate heights'
  )
  assert.ok(
    frames.every(({ height }, i) => !i || (height - frames[i - 1].height) * direction >= -1),
    'surface height moves consistently in the intended direction'
  )
  for (const frame of frames) {
    assert.ok(frame.uncovered, 'the chat margin remains uncovered in every animation frame')
    assert.ok(frame.active && frame.editorHeight >= 20, 'the active text area stays visible')
    assert.equal(frame.clip, 'none', 'the editor is never revealed by masking its content')
    assert.ok(Math.abs(frame.sendBottom - frames[0].sendBottom) <= 1)
  }
}

export const runComposeAndShareCases = async (run) => {
  await run('touch selection starts in line-end whitespace, survives scrolling away and back, and extends past the screen', async (page) => {
    const touch = await page.context().newCDPSession(page)
    await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await page.setViewportSize({ width: 390, height: 760 })
    await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures
      const lines = Array.from({ length: 70 }, (_, i) => '第' + i + '段周末阅读记录')
      lines[12] = '在这里选书店'
      await a.seed([f.session({ id: 'long-select', messages: [f.user('q', '我的读书记录'),
        f.assistant('a', lines.join('\n\n'))] })])
      Object.defineProperty(navigator.clipboard, 'writeText', {
        configurable: true, value: async value => { window.__selectedCopy = value },
      })
    })
    const finger = (type, pt) => touch.send('Input.dispatchTouchEvent', { type, touchPoints: pt ? [pt] : [] })
    const area = page.getByTestId('message-scroll')
    const line = page.getByText('在这里选书店', { exact: true })
    await line.evaluate(el => el.scrollIntoView({ block: 'center' }))
    const pos = await line.boundingBox()
    const point = { x: pos.x + pos.width - 12, y: pos.y + pos.height / 2 }
    await finger('touchStart', point)
    const menu = page.getByRole('dialog', { name: '消息选项', exact: true })
    await menu.waitFor()
    await finger('touchEnd')
    await menu.getByRole('button', { name: '选择文字' }).click()
    const selected = () => page.evaluate(() => String(getSelection()))
    await page.waitForFunction(() => getSelection().toString().endsWith('店'))
    const original = await selected()
    const controls = page.locator('[data-message-selection-controls]')
    const end = controls.locator('[data-handle="end"]')
    await end.waitFor()
    const previous = await area.evaluate(el => el.scrollTop)
    await finger('touchStart', { x: 199, y: 480 })
    for (const y of [462, 431, 387, 338, 284]) await finger('touchMove', { x: 199, y })
    await page.waitForFunction(top => document.querySelector('[data-testid="message-scroll"]').scrollTop > top + 60, previous)
    // End the scroll without a platform-dependent fling before jumping back to the selection.
    await finger('touchCancel')
    await area.evaluate(el => { el.scrollTop += 950 })
    await end.waitFor({ state: 'hidden' })
    assert.equal(await selected(), original)
    await line.evaluate(el => el.scrollIntoView({ block: 'center' }))
    const handlePoint = { x: 6, y: 6 }
    await end.click({ trial: true, position: handlePoint })
    assert.equal(await selected(), original)
    const box = await end.boundingBox()
    const from = { x: box.x + handlePoint.x, y: box.y + handlePoint.y }
    const startTop = await area.evaluate(el => el.scrollTop)
    const bottom = await area.evaluate(el => {
      const rect = el.getBoundingClientRect()
      return rect.bottom - (parseFloat(getComputedStyle(el).scrollPaddingBottom) || 0) - 2
    })
    await finger('touchStart', from)
    await page.locator('[data-message-selection-controls][data-dragging]').waitFor({ state: 'attached' })
    await finger('touchMove', { x: 90, y: bottom })
    await controls.locator('[dir="auto"]').waitFor()
    await page.waitForFunction(top => document.querySelector('[data-testid="message-scroll"]').scrollTop > top + 80, startTop)
    await finger('touchEnd')
    const adjusted = await selected()
    assert.ok(adjusted.startsWith(original) && adjusted.includes('第13段'), adjusted)
    await controls.getByRole('button', { name: '复制', exact: true }).click()
    assert.equal(await page.evaluate(() => window.__selectedCopy), adjusted)
    await controls.waitFor({ state: 'detached' })
  })
  await run('a touch selection can be extended across paragraphs and copied', async (page) => {
    const touch = await page.context().newCDPSession(page)
    await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await page.setViewportSize({ width: 320, height: 740 })
    await page.evaluate(async () => {
      const { seed, fixtures: f } = window.__audit
      await seed([f.session({ id: 'touch-selection', messages: [
        f.user('touch-question', '我们在哪里见面？'),
        f.assistant('touch-answer', '我们约在**北门**集合。\n\n然后去书店。'),
      ] })])
      Object.defineProperty(navigator.clipboard, 'writeText', {
        configurable: true, value: async text => { window.__copiedSelection = text },
      })
    })
    const body = page.locator('[data-message-id="touch-answer"] [data-message-share-body]')
    const start = body.getByText('北门', { exact: true })
    await start.scrollIntoViewIfNeeded()
    const rect = await start.boundingBox()
    const point = { x: rect.x + rect.width / 4, y: rect.y + rect.height / 2 }
    const finger = (type, at) => touch.send('Input.dispatchTouchEvent', { type, touchPoints: at ? [at] : [] })
    await finger('touchStart', point)
    const menu = page.getByRole('dialog', { name: '消息选项', exact: true })
    await menu.waitFor()
    await finger('touchEnd')
    await menu.getByRole('button', { name: '选择文字', exact: true }).click()
    const controls = page.locator('[data-message-selection-controls]')
    const end = controls.locator('[data-handle="end"]')
    await end.waitFor()
    assert.equal(await page.evaluate(() => String(getSelection())), '北门')
    const dest = await body.getByText('然后去书店。', { exact: true }).evaluate(el => {
      const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()
      const caret = document.createRange()
      caret.setStart(text, text.length - 1)
      caret.collapse(true)
      const rect = caret.getBoundingClientRect()
      return { x: rect.x, y: rect.y + rect.height / 2 }
    })
    const box = await end.boundingBox()
    const from = { x: box.x + 6, y: box.y + 6 }
    await finger('touchStart', from)
    await finger('touchMove', { x: dest.x + 6, y: dest.y + from.y - point.y })
    await finger('touchEnd')
    assert.match(await page.evaluate(() => String(getSelection())), /^北门集合。[\s\S]*然后去书店$/)
    await controls.getByRole('button', { name: '复制', exact: true }).click()
    await controls.waitFor({ state: 'detached' })
    assert.match(await page.evaluate(() => window.__copiedSelection), /^北门集合。[\s\S]*然后去书店$/)
  })
  await run(
    'expanded composer keeps its draft, caret and floating send button with IME',
    async (page) => {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.evaluate(async () => {
        document.documentElement.style.setProperty('--fs-safe-top', '32px')
        const a = window.__audit
        a.settings.setApiKey('composer-fixture-key')
        a.settings.setSearch(false)
        await a.seed([
          a.fixtures.session({
            id: 'long-draft',
            title: '周末散步计划',
            messages: [
              a.fixtures.user('initial-question', '周六想和朋友轻松过一天，有什么安排？'),
              a.fixtures.assistant(
                'initial-answer',
                '上午沿河走走，中午到附近的小店吃饭。下午留点空，想逛书店就去，走累了也可以坐下来喝杯咖啡。'
              ),
            ],
          }),
        ])
        const viewport = window.visualViewport
        const height = viewport.height
        Object.defineProperty(viewport, 'height', {
          configurable: true,
          get: () => window.__composerImeHeight ?? height,
        })
        window.__composerImeHeight = 530
      })
      const composer = page.getByTestId('chat-composer')
      const surface = page.getByTestId('composer-input-surface')
      const editor = composer.locator('textarea')
      const expand = composer.getByRole('button', { name: '展开编辑' })
      const collapse = composer.getByRole('button', { name: '收起编辑' })
      const send = composer.locator('[data-chat-mode-send]')
      await editor.fill('简短的草稿。')
      assert.equal(await expand.count(), 0)
      const draft = [
        '请把下面的周六安排改写成一条能直接发到群里的消息，保留时间和集合点，语气自然一些。',
        ...Array.from(
          { length: 20 },
          (_, index) =>
            '第 ' +
            (index + 1) +
            ' 段安排\n十点在青禾路见。出站沿着河边走，大家想拍照的话就在旧桥附近停一会儿。下雨就直接到书店。'
        ),
      ].join('\n\n')
      await editor.fill(draft)
      await expand.waitFor()
      await page.locator('[data-fs-app-frame][data-ime-open]').waitFor()
      await page.locator('html[data-fs-starting]').waitFor({ state: 'detached' })
      await composer.evaluate((node) =>
        Promise.allSettled(
          node
            .closest('[data-composer-boundary]')
            .getAnimations()
            .map(({ finished }) => finished)
        )
      )
      const [sendBox, expandBox, editorBox] = await Promise.all([
        send.boundingBox(),
        expand.boundingBox(),
        editor.boundingBox(),
      ])
      assert.ok(expandBox.y + expandBox.height <= sendBox.y, 'expand stays above send')
      assert.equal(expandBox.x, sendBox.x, 'expand shares the send column')
      assert.ok(editorBox.x + editorBox.width <= expandBox.x + 1, 'editor stays beside the actions')
      await editor.evaluate((node) => {
        window.__longDraftInput = node
        window.__longDraftBlur = 0
        node.addEventListener('blur', () => window.__longDraftBlur++)
        node.focus()
        node.setSelectionRange(7, 14)
        node.scrollTop = 0
      })
      await savePreview(page, 'composer-compact')
      const statusContent = await page.evaluateHandle(() =>
        document.elementFromPoint(innerWidth / 2, 16)
      )
      const opening = await traceComposer(surface)
      await expand.click()
      await collapse.waitFor()
      await surface.evaluate((node) =>
        Promise.allSettled(node.getAnimations().map(({ finished }) => finished))
      )
      await checkMotion(opening, 1)
      const [expandedBox, expandedSend, collapseBox] = await Promise.all([
        surface.boundingBox(),
        send.boundingBox(),
        collapse.boundingBox(),
      ])
      assert.equal(expandedSend.width, sendBox.width)
      assert.ok(
        Math.abs(expandedSend.y - sendBox.y) <= 1,
        JSON.stringify({ sendBox, expandedSend, expandedBox })
      )
      assert.equal(expandedSend.y, collapseBox.y)
      assert.equal(collapseBox.x + collapseBox.width, expandedSend.x)
      assert.ok(expandedBox.y >= 32 && expandedBox.y + expandedBox.height <= 531)
      assert.ok(
        await page.evaluate(
          (content) => document.elementFromPoint(innerWidth / 2, 16) === content,
          statusContent
        ),
        'the expanded editor leaves the immersive status bar area uncovered'
      )
      await statusContent.dispose()
      assert.deepEqual(
        await editor.evaluate((node) => [
          node === window.__longDraftInput,
          document.activeElement === node,
          node.selectionStart,
          node.selectionEnd,
          window.__longDraftBlur,
        ]),
        [true, true, 7, 14, 0]
      )
      assert.equal(await editor.inputValue(), draft)
      await savePreview(page, 'composer-expanded')
      const scroll = await editor.evaluate((node) => {
        if (node.scrollHeight <= node.clientHeight * 2)
          throw new Error('Expected a multi-screen draft')
        node.scrollTop = node.scrollHeight / 2
        return node.scrollTop
      })
      assert.deepEqual(await send.boundingBox(), expandedSend)
      await savePreview(page, 'composer-scrolled')
      const closing = await traceComposer(surface)
      await collapse.click()
      await expand.waitFor()
      await checkMotion(closing, -1)
      assert.equal(
        await editor.evaluate((node) => document.activeElement === node && !window.__longDraftBlur),
        true
      )
      await expand.click()
      await collapse.waitFor()
      assert.equal(await editor.evaluate((node) => node.scrollTop), scroll)
      await page.keyboard.press('Escape')
      await expand.waitFor()
      assert.equal(await editor.inputValue(), draft)

      const interrupted = await expand.evaluate(async (button) => {
        const surface = button.closest('[data-testid="composer-input-surface"]')
        const initialHeight = surface.offsetHeight
        button.click()
        for (let frame = 0; frame < 7 && surface.offsetHeight <= initialHeight + 2; frame++) {
          await new Promise((resolve) => requestAnimationFrame(resolve))
        }
        const before = surface.offsetHeight
        surface.querySelector('[aria-label="收起编辑"]').click()
        return { before, after: surface.offsetHeight, initialHeight }
      })
      assert.ok(interrupted.before > interrupted.initialHeight + 2)
      assert.ok(interrupted.before < expandedBox.height - 2)
      assert.ok(Math.abs(interrupted.before - interrupted.after) <= 1, JSON.stringify(interrupted))
      await expand.waitFor()
      await expand.click()
      await collapse.waitFor()
      await page.mouse.click(5, 66)
      await expand.waitFor()
      assert.equal(await editor.evaluate((node) => document.activeElement === node), true)

      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.evaluate(() => {
        window.__audit.settings.setThemePreference('dark')
        window.__composerImeHeight = 430
        window.visualViewport.dispatchEvent(new Event('resize'))
      })
      await page.setViewportSize({ width: 320, height: 720 })
      await expand.click()
      await collapse.waitFor()
      assert.equal(await surface.evaluate((node) => node.getAnimations().length), 0)
      await savePreview(page, 'composer-expanded-dark')
      await page.evaluate(() => window.history.back())
      await expand.waitFor()
      assert.equal(await editor.inputValue(), draft)
    }
  )

  await run(
    'expanded composer follows edits and backward selections and keeps short text visible while folding',
    async (page) => {
      await page.setViewportSize({ width: 320, height: 760 })
      await page.evaluate(() => {
        window.__audit.settings.setFontScale(1.25)
        window.__audit.settings.setThemePreference('dark')
      })
      const surface = page.getByTestId('composer-input-surface')
      const editor = surface.locator('textarea')
      const expand = surface.getByRole('button', { name: '展开编辑' })
      const collapse = surface.getByRole('button', { name: '收起编辑' })
      const draft = Array.from({ length: 80 }, (_, i) => 'L' + i).join('\n')
      await editor.fill(draft)
      await editor.evaluate((node) => {
        window.__longDraftInput = node
        window.__longDraftBlur = 0
        node.addEventListener('blur', () => window.__longDraftBlur++)
      })
      await expand.click()
      await collapse.waitFor()
      await editor.press('Control+Home')
      await editor.press('ArrowDown')
      await editor.press('End')
      await editor.press('k')
      await collapse.click()
      await expand.waitFor()
      assert.deepEqual(
        await editor.evaluate((node) => [node.selectionStart, node.scrollTop, node.value.slice(0, 6)]),
        [6, 0, 'L0\nL1k']
      )

      await page.emulateMedia({ reducedMotion: 'reduce' })
      const index = await editor.evaluate((node) => {
        const start = node.value.indexOf('L40')
        node.setSelectionRange(start, node.value.length, 'backward')
        return start
      })
      await expand.click()
      await collapse.waitFor()
      const caret = await editor.evaluate((node) => {
        const line = parseFloat(getComputedStyle(node).lineHeight)
        return {
          start: node.selectionStart,
          end: node.selectionEnd,
          direction: node.selectionDirection,
          visible: node.scrollTop <= 40 * line && node.scrollTop + node.clientHeight >= 41 * line,
        }
      })
      assert.deepEqual(caret, { start: index, end: draft.length + 1, direction: 'backward', visible: true })

      await page.emulateMedia({ reducedMotion: 'no-preference' })
      await editor.fill('散步。')
      const lastFrame = await collapse.evaluate(async (button) => {
        const surface = button.closest('[data-testid="composer-input-surface"]')
        const input = surface.querySelector('textarea')
        button.click()
        await Promise.resolve()
        const animations = surface.parentElement.getAnimations({ subtree: true })
        const fold = animations.find((a) => a.effect.target === surface && a.transitionProperty === 'height')
        const time = fold.effect.getTiming().duration - 1
        for (const animation of animations) {
          animation.pause()
          animation.currentTime = time
        }
        const box = input.parentElement.getBoundingClientRect()
        const result = {
          visible: input.parentElement.clientHeight >= parseFloat(getComputedStyle(input).lineHeight),
          clear: box.right <= button.getBoundingClientRect().left,
        }
        for (const animation of animations) {
          animation.finish()
        }
        return result
      })
      assert.deepEqual(lastFrame, { visible: true, clear: true })
      await collapse.waitFor({ state: 'detached' })
      assert.deepEqual(
        await editor.evaluate((node) => [
          node === window.__longDraftInput, document.activeElement === node, window.__longDraftBlur, node.value,
        ]),
        [true, true, 0, '散步。']
      )

      await page.setViewportSize({ width: 640, height: 250 })
      await page.locator('[data-fs-app-frame][data-ime-compact]').waitFor()
      await editor.fill(draft)
      await expand.click()
      await collapse.waitFor()
      const target = await collapse.evaluate(async (button) => {
        const surface = button.closest('[data-testid="composer-input-surface"]')
        await Promise.allSettled(surface.getAnimations().map((animation) => animation.finished))
        button.click()
        await Promise.resolve()
        const fold = surface.getAnimations().find((a) => a.transitionProperty === 'height')
        return parseFloat(fold.effect.getKeyframes().at(-1).height)
      })
      await expand.waitFor()
      assert.equal(await surface.evaluate((node) => node.offsetHeight), target)
    }
  )

  await run(
    'conversation sharing picks the visible turn and locally previews the exact model-labeled PNG',
    async (page) => {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.evaluate(async () => {
        const a = window.__audit
        const f = a.fixtures
        const original = f.session({
          id: 'share-trip',
          title: '周末散步计划',
          messages: [
            f.user('trip-question', '周六想和朋友轻松过一天，有什么安排？'),
            f.assistant(
              'trip-answer',
              '上午沿河走走，中午到附近的小店吃饭。下午留点空，想逛书店就去。'
            ),
            f.user('rain-question', '如果下雨，怎么安排更方便？'),
            f.assistant('hidden-alternate', '未选择的回复版本。'),
          ],
        })
        const answer =
          '把集合点改到书店，大家到了就能先进去逛。雨大时整段行程留在室内。\n\n' +
          '- [x] 提交初稿\n  - [ ] 核对数据\n- 记得带伞。\n\n1. 先逛书店。\n2. 吃午饭。\n\n' +
          Array.from(
            { length: 32 },
            (_, index) =>
              '备选安排 ' +
              (index + 1) +
              '。从地铁站步行到书店，雨大就先去咖啡店等候。午饭过后可以去市图书馆。'
          ).join('\n\n')
        await a.seed([
          a.branches.appendBranch(original, 'rain-question', [
            f.assistant('rain-answer', answer, {
              model: 'deepseek-flash',
              responseModel: 'deepseek-v4-pro',
              blocks: [
                { type: 'thinking', thinking: '本次思考私有夹具。' },
                { type: 'text', text: answer },
              ],
            }),
            f.user('last-question', '帮我写成能直接发给朋友的一句话。'),
            f.assistant('last-answer', '周六十点书店门口见，先逛书店再一起吃午饭，下雨记得带伞。'),
          ]),
        ])
        a.drafts.setDraftText('share-trip', '保留这条没发的草稿。')
        window.__conversationShareDraws = []
        window.__conversationShares = []
        const fillText = CanvasRenderingContext2D.prototype.fillText
        CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
          window.__conversationShareDraws.push(text)
          return fillText.call(this, text, ...args)
        }
        const toBlob = HTMLCanvasElement.prototype.toBlob
        HTMLCanvasElement.prototype.toBlob = function (callback, ...options) {
          toBlob.call(
            this,
            (png) => {
              window.__canvasShareOriginal = png
              callback(png)
            },
            ...options
          )
        }
        Object.defineProperties(navigator, {
          canShare: { configurable: true, value: () => true },
          share: {
            configurable: true,
            value: async (data) => window.__conversationShares.push(data),
          },
        })
      })
      const body = page.locator('[data-message-id="rain-answer"] [data-message-share-body]')
      await body.scrollIntoViewIfNeeded()
      const box = await body.boundingBox()
      const touch = {
        isPrimary: true,
        pointerType: 'touch',
        pointerId: 1,
        button: 0,
        clientX: box.x + 65,
        clientY: box.y + 15,
      }
      const menu = page.getByRole('dialog', { name: '消息选项', exact: true })
      await body.dispatchEvent('pointerdown', touch)
      await body.dispatchEvent('pointermove', { ...touch, clientY: touch.clientY + 32 })
      await page.waitForTimeout(500)
      assert.equal(await menu.count(), 0, 'scrolling does not open the hold menu')
      await body.dispatchEvent('pointerdown', touch)
      await menu.waitFor()
      await body.dispatchEvent('pointerup', touch)
      assert.equal(await menu.locator('[data-emphasis]').count(), 0)
      assert.deepEqual(await menu.locator('[data-panel-item]').allTextContents(), ['选择文字', '分享对话'])
      await savePreview(page, 'conversation-share-menu')
      await menu.getByRole('button', { name: '分享对话', exact: true }).click()
      const share = page.getByTestId('conversation-share')
      await share.getByText('周末散步计划', { exact: true }).waitFor()
      await share.locator('[data-share-entry="rain-answer"]').getByText('版本 2/2').waitFor()
      assert.match(await share.locator('[data-share-entry="rain-answer"]').innerText(), /☑ 提交初稿[\s\S]*□ 核对数据/)
      await share.getByText('已选 2 条').waitFor()
      const selected = share.locator('[data-share-entry] [aria-checked="true"]')
      assert.deepEqual(
        await selected.evaluateAll((nodes) =>
          nodes.map((node) => node.closest('[data-share-entry]').dataset.shareEntry)
        ),
        ['rain-question', 'rain-answer']
      )
      assert.equal(await share.getByRole('checkbox').count(), 6)
      await savePreview(page, 'conversation-share-select')
      await share.getByRole('button', { name: '全选', exact: true }).click()
      await share.getByText('已选 6 条').waitFor()
      await share.getByRole('button', { name: '取消全选', exact: true }).click()
      assert.equal(await share.getByRole('button', { name: '生成长图' }).isEnabled(), false)
      for (const id of ['rain-question', 'rain-answer']) {
        await share
          .locator('[data-share-entry="' + id + '"]')
          .getByRole('checkbox')
          .click()
      }
      await share.getByRole('button', { name: '分享文字', exact: true }).click()
      const text = await page.evaluate(() => window.__conversationShares[0]?.text)
      assert.match(text, /我\n如果下雨[\s\S]+助手\n把集合点改到书店/)
      assert.match(text, /☑ 提交初稿[\s\S]*□ 核对数据[\s\S]*• 记得带伞。[\s\S]*1\. 先逛书店。[\s\S]*2\. 吃午饭。/)
      assert.doesNotMatch(text, /未选择的回复|本次思考|周六想和朋友|保留这条/)
      await share.getByRole('button', { name: '生成长图', exact: true }).click()
      const preview = page.getByRole('dialog', { name: '图片预览' })
      const image = preview.getByRole('img', { name: '分享图片 1 / 1' })
      await image.waitFor()
      const shown = await image.evaluate(async (img) => {
        await img.decode()
        const png = await (await fetch(img.src)).blob()
        const pixels = async (file) => {
          const image = await createImageBitmap(file)
          const canvas = document.createElement('canvas')
          canvas.width = image.width
          canvas.height = image.height
          const context = canvas.getContext('2d')
          context.drawImage(image, 0, 0)
          image.close()
          const hash = await crypto.subtle.digest(
            'SHA-256',
            context.getImageData(0, 0, canvas.width, canvas.height).data
          )
          canvas.width = canvas.height = 0
          return [...new Uint8Array(hash)]
        }
        return {
          width: img.naturalWidth,
          height: img.naturalHeight,
          url: img.src,
          header: [...new Uint8Array(await png.arrayBuffer()).slice(0, 8)],
          bytes: png.size,
          originalBytes: window.__canvasShareOriginal.size,
          pixels: await pixels(png),
          originalPixels: await pixels(window.__canvasShareOriginal),
        }
      })
      assert.equal(shown.width, 1260)
      assert.ok(shown.height > 5000, 'the old pages fit in one full-resolution image')
      assert.deepEqual(shown.header, [137, 80, 78, 71, 13, 10, 26, 10])
      assert.ok(shown.bytes <= shown.originalBytes, 'keep the smaller lossless PNG')
      assert.deepEqual(
        shown.pixels,
        shown.originalPixels,
        'the exported PNG keeps every source pixel'
      )
      const draws = await page.evaluate(() => window.__conversationShareDraws)
      const drawn = draws.join('\n')
      assert.match(drawn, /☑ 提交初稿[\s\S]*□ 核对数据/)
      assert.equal(draws[0], 'FreeSeek')
      assert.doesNotMatch(drawn, /对话分享/)
      assert.deepEqual(draws.slice(-4), [
        '用你喜欢的模型聊天',
        '开源 AI 客户端，功能特色:角色配音/Agent模式',
        'github.com/WikG1018/FreeSeekApp/releases/latest',
        '扫码下载',
      ])
      assert.match(drawn, /助手（DeepSeek V4 Pro）/)
      assert.match(drawn, /备选安排 32/)
      assert.doesNotMatch(drawn, /未选择的回复|本次思考|周六想和朋友/)
      await savePreview(page, 'conversation-share-image')
      await preview.getByRole('button', { name: '分享图片', exact: true }).click()
      assert.equal(
        await page.evaluate(() => window.__conversationShares[1]?.files[0]?.type),
        'image/png'
      )
      const download = page.waitForEvent('download')
      await preview.getByRole('button', { name: '保存图片', exact: true }).click()
      assert.match((await download).suggestedFilename(), /^FreeSeek-.*\.png$/)
      await preview.getByRole('button', { name: '返回', exact: true }).click()
      await preview.waitFor({ state: 'hidden' })
      assert.equal(
        await page.evaluate(
          (url) =>
            fetch(url).then(
              () => true,
              () => false
            ),
          shown.url
        ),
        false
      )
      await share.getByText('已选 2 条').waitFor()
      await page.evaluate(() => {
        const blob = HTMLCanvasElement.prototype.toBlob
        HTMLCanvasElement.prototype.toBlob = function (callback, ...options) {
          if (this.height > 4096) {
            callback(null)
          } else {
            blob.call(this, callback, ...options)
          }
        }
      })
      await share.getByRole('button', { name: '生成长图', exact: true }).click()
      await preview.getByRole('img', { name: '分享图片 1 / 2' }).waitFor()
      await preview.getByRole('button', { name: '下一张', exact: true }).click()
      const last = preview.getByRole('img', { name: '分享图片 2 / 2' })
      assert.equal(
        await last.evaluate(async (image) => {
          await image.decode()
          return image.naturalWidth
        }),
        1260
      )
      assert.equal(await preview.locator('img').count(), 1)
      await preview.getByRole('button', { name: '返回', exact: true }).click()
      await preview.waitFor({ state: 'hidden' })
      await share.getByRole('button', { name: '返回', exact: true }).click()
      await share.waitFor({ state: 'hidden' })
      assert.equal(
        await page.getByTestId('chat-composer').locator('textarea').inputValue(),
        '保留这条没发的草稿。'
      )
      // A long reply can be taller than the scrollport; target a visible word in its first paragraph.
      const paragraph = body.getByText('把集合点改到书店', { exact: false }).first()
      await paragraph.scrollIntoViewIfNeeded()
      const spot = await paragraph.evaluate((el) => {
        const word = document.createRange()
        const index = el.firstChild.textContent.indexOf('书店')
        word.setStart(el.firstChild, index)
        word.setEnd(el.firstChild, index + 1)
        const rect = word.getBoundingClientRect()
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
      })
      await page.mouse.click(spot.x, spot.y, { button: 'right' })
      await menu.waitFor()
      await menu.getByRole('button', { name: '选择文字', exact: true }).click()
      assert.equal(await page.evaluate(() => String(getSelection())), '书店')
      await page.evaluate(() => {
        getSelection().removeAllRanges()
        Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => false })
        Object.defineProperty(navigator.clipboard, 'writeText', {
          configurable: true,
          value: async (text) => {
            window.__sharedClipboard = text
          },
        })
      })
      await page.setViewportSize({ width: 1280, height: 900 })
      const question = page.locator('[data-message-id="last-question"]')
      const questionMore = question.getByRole('button', { name: '消息选项' })
      await questionMore.click()
      assert.deepEqual(await menu.locator('[data-panel-item]').allTextContents(), ['选择文字', '分享对话'])
      await menu.getByRole('button', { name: '选择文字', exact: true }).click()
      assert.equal(await page.evaluate(() => String(getSelection())), '')
      const pick = await question.locator('[data-message-share-body]').evaluate((el) => {
        const node = el.firstChild
        const index = node.textContent.indexOf('朋友')
        const char = document.createRange()
        char.setStart(node, index)
        char.setEnd(node, index + 1)
        const rect = char.getBoundingClientRect()
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
      })
      await page.mouse.click(pick.x, pick.y)
      assert.equal(await page.evaluate(() => String(getSelection())), '朋友')
      await page.evaluate(() => getSelection().removeAllRanges())
      await questionMore.focus()
      await page.keyboard.press('Enter')
      await menu.getByRole('button', { name: '选择文字', exact: true }).focus()
      await page.keyboard.press('Enter')
      assert.ok(await page.evaluate(() => String(getSelection()).length > 0))
      await page.evaluate(() => getSelection().removeAllRanges())
      const more = page
        .locator('[data-message-id="rain-answer"]')
        .getByRole('button', { name: '消息选项' })
      await more.focus()
      await page.keyboard.press('Enter')
      await menu.getByRole('button', { name: '分享对话', exact: true }).click()
      await share.getByRole('button', { name: '分享文字', exact: true }).click()
      await share.getByText('已复制所选对话文字', { exact: true }).waitFor()
      assert.equal(await page.evaluate(() => window.__sharedClipboard), text)
    }
  )

  await run('conversation sharing keeps checked and pending tasks across image pages', async page => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures
      const list = Array.from({ length: 124 }, (_, index) =>
        '- [' + (index % 2 ? ' ' : 'x') + '] 清单第' + index + '项').join('\n')
      await a.seed([f.session({ messages: [f.user('checklist-q', '清单'), f.assistant('checklist-a', list)] })])
      const fillText = CanvasRenderingContext2D.prototype.fillText
      window.checklistPages = []
      CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
        if (text === 'FreeSeek') window.checklistPages.push([])
        if (text.includes('清单第')) window.checklistPages.at(-1).push(text)
        return fillText.call(this, text, ...args)
      }
    })
    await page.locator('[data-message-id="checklist-a"]').getByRole('button', { name: '消息选项' }).focus()
    await page.keyboard.press('Enter')
    await page.getByRole('button', { name: '分享对话', exact: true }).click()
    await page.getByRole('button', { name: '生成长图', exact: true }).click()
    const preview = page.getByRole('dialog', { name: '图片预览' })
    await preview.getByRole('button', { name: '下一张' }).click()
    await preview.getByRole('img', { name: '分享图片 2 / 2' }).waitFor()
    const pages = await page.evaluate(() => window.checklistPages)
    assert.equal(pages.length, 2)
    assert.ok(pages.every(part => part.length > 1))
    assert.deepEqual(pages.flat(), Array.from({ length: 124 }, (_, index) =>
      (index % 2 ? '□' : '☑') + ' 清单第' + index + '项'))
  })

  await run(
    'data management reports the current browser storage estimate and can refresh it',
    async (page) => {
      await page.evaluate(() => {
        let used = 2 * 1024 * 1024
        Object.defineProperty(navigator.storage, 'estimate', {
          configurable: true,
          value: async () => ({ usage: used, quota: 10 * 1024 * 1024 }),
        })
        window.__growTestStorage = () => {
          used = 3 * 1024 * 1024
        }
        window.__audit.settingsDialog.openSettings('data')
      })
      const usage = page.getByRole('button', { name: '已使用存储', exact: true })
      await usage.getByText('约 2.0 MB').waitFor()
      await usage.click()
      await page.getByText('这是浏览器对本机站点数据的估算。', { exact: true }).waitFor()
      await page.evaluate(() => window.__growTestStorage())
      await page.getByRole('button', { name: '刷新用量', exact: true }).click()
      await usage.getByText('约 3.0 MB').waitFor()
    }
  )
}
