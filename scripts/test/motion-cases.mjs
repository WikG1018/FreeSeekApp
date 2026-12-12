import assert from 'node:assert/strict'

export const runMotionCases = async run => {
  await run('motion continuity paces adjacent packet sizes and reveals every glyph on interruption', async page => {
    await page.evaluate(() => {
      const a = window.__audit
      a.settings.setApiKey('fixture')
      const fetcher = window.fetch
      window.fetch = (url, init) => {
        if (!String(url).endsWith('/messages')) return fetcher(url, init)
        const encoder = new TextEncoder()
        return Promise.resolve(new Response(new ReadableStream({
          start(controller) {
            const send = data => controller.enqueue(encoder.encode('data: ' + JSON.stringify(data) + '\n\n'))
            send({ type: 'message_start', message: { usage: { input_tokens: 24, output_tokens: 0 } } })
            send({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '看看沿途的风景。' } })
            window.__motionFeed = {
              think: thinking => send({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking } }),
              answer: text => {
                send({ type: 'content_block_stop', index: 0 })
                send({ type: 'content_block_start', index: 1, content_block: { type: 'text', text } })
              },
              add: text => send({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text } }),
              end: () => {
                send({ type: 'content_block_stop', index: 1 })
                send({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 168 } })
                send({ type: 'message_stop' })
                controller.close()
              },
            }
          },
        }), { headers: { 'content-type': 'text/event-stream' } }))
      }
      a.drafts.setDraftText(null, '傍晚想去河边散步，怎么走？')
      a.store.sendMessage(null)
    })
    const preview = page.getByTestId('thought-preview')
    await preview.waitFor()
    const thought = '\n沿河走一会儿。'.repeat(25)
    await page.evaluate(text => window.__motionFeed.think(text), thought)
    await page.waitForFunction(() => document.querySelector('[data-testid=thought-preview]').innerText.includes('沿河走'))
    const pending = await preview.locator('[data-reply-reveal]').count()
    assert.ok(pending > 0 && pending <= 48)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await preview.locator('[data-reply-reveal]').first().waitFor({ state: 'detached' })
    assert.equal(await preview.textContent(), '看看沿途的风景。' + thought)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    assert.equal(await preview.locator('[data-reply-reveal]').count(), 0)
    const counts = []
    let expected = ''
    for (const n of [160, 161]) {
      const packet = '湖'.repeat(n - 4) + '🌤️。'
      const start = expected.length
      expected += packet
      await page.evaluate(({ packet, start }) => {
        if (start) window.__motionFeed.add(packet)
        else window.__motionFeed.answer(packet)
      }, { packet, start })
      await page.waitForFunction(end => !!document.querySelector('[data-reply-reveal="' + end + '"]'), expected.length)
      const spans = await page.locator('[data-reply-reveal]').evaluateAll(
        (all, start) => all.filter(s => Number(s.dataset.replyReveal) > start).map(s => s.textContent), start)
      assert.equal(spans.join(''), packet)
      assert.ok(spans.some(s => s.includes('🌤️')))
      counts.push(spans.length)
      // Compare isolated bursts. Overlapping packets intentionally share one pending tail.
      await page.waitForFunction(() => [...document.querySelectorAll('[data-reply-reveal]')]
        .every(node => node.getAnimations().length === 0))
    }
    assert.ok(counts[0] >= 18 && counts[0] <= 40 && Math.abs(counts[0] - counts[1]) <= 2, JSON.stringify(counts))
    await page.evaluate(() => window.__motionFeed.end())
    await page.locator('[data-reply-reveal]').first().waitFor({ state: 'detached' })
    await page.getByText(expected, { exact: true }).waitFor()
  })

  await run('motion continuity catches a partially open or closing mobile drawer', async page => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.locator('html[data-fs-starting]').waitFor({ state: 'detached' })
    for (const opening of [true, false]) {
      const state = await page.evaluate(async opening => {
        const drawer = document.getElementById('mobile-sider')
        const api = window.__audit.mobileSider
        const next = () => new Promise(resolve => requestAnimationFrame(resolve))
        const touch = (type, x, count) => {
          const e = new Event(type, { bubbles: true, cancelable: true })
          const touches = Array.from({ length: count }, (_, identifier) => ({ identifier, clientX: x, clientY: 282 }))
          Object.defineProperty(e, 'touches', { value: touches })
          drawer.dispatchEvent(e)
        }
        drawer.getBoundingClientRect()
        if (opening) api.openMobileSider()
        else api.closeMobileSider()
        await Promise.resolve()
        const slide = drawer.getAnimations().find(effect => effect.transitionProperty === 'transform')
        slide.pause()
        slide.currentTime = 38
        const before = drawer.getBoundingClientRect()
        const dx = opening ? -20 : 20
        touch('touchstart', 105, 1)
        touch('touchmove', 105 + dx, 1)
        const after = drawer.getBoundingClientRect()
        touch('touchstart', 105 + dx, 2)
        const released = !api.useMobileSider.getState().dragging && !drawer.style.transform
        await next()
        await Promise.allSettled(drawer.getAnimations().map(effect => effect.finished))
        return { before: before.right, width: before.width, error: after.right - before.right - dx, released }
      }, opening)
      assert.ok(state.before > 24 && state.before < state.width - 24)
      assert.ok(state.released && Math.abs(state.error) < 1, JSON.stringify(state))
    }
    await page.emulateMedia({ reducedMotion: 'reduce' })
    assert.equal(await page.locator('#mobile-sider').evaluate(el => getComputedStyle(el).transitionDelay), '0s')
  })

  await run('motion continuity respects the final edge movement when release shares its frame', async page => {
    await page.setViewportSize({ width: 360, height: 540 })
    await page.evaluate(() => window.__audit.settingsDialog.openSettings('home'))
    const scroll = page.getByTestId('settings-scroll')
    const shifts = await scroll.evaluate(async el => {
      el.scrollTop = 0
      const content = el.querySelector('[data-scroll-edge-content]')
      const emit = (type, y) => {
        const event = new Event(type, { bubbles: true, cancelable: true })
        const touches = type === 'touchend' ? [] : [{ identifier: 1, clientX: 125, clientY: y }]
        Object.defineProperty(event, 'touches', { value: touches })
        content.dispatchEvent(event)
      }
      emit('touchstart', 100)
      emit('touchmove', 200)
      await new Promise(resolve => requestAnimationFrame(resolve))
      const shift = () => parseFloat(el.style.getPropertyValue('--fs-edge-shift')) || 0
      const pulled = shift()
      emit('touchmove', 99)
      emit('touchend', 99)
      return [pulled, shift()]
    })
    assert.ok(shifts[0] > 0 && shifts[1] === 0, JSON.stringify(shifts))
  })

  await run('motion continuity keeps disclosure geometry on zoom, reversal and reduced motion', async page => {
    await page.evaluate(() => {
      window.__audit.settings.setFontScale(1.25)
      window.__audit.settingsDialog.openSettings('account')
    })
    const toggle = page.locator('[data-guide=true] button[aria-controls]').first()
    await toggle.waitFor()
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
    const result = await toggle.evaluate(async button => {
      const body = document.getElementById(button.getAttribute('aria-controls'))
      await Promise.allSettled(body.getAnimations().map(a => a.finished))
      const height = () => body.getBoundingClientRect().height
      const start = height()
      button.click()
      await Promise.resolve()
      const folding = body.getAnimations()[0]
      folding.pause()
      folding.currentTime = 0
      const initial = height()
      folding.currentTime = 44
      const half = height()
      button.click()
      await Promise.resolve()
      const reopening = body.getAnimations()[0]
      reopening.pause()
      reopening.currentTime = 0
      return { start, initial, half, reversed: height() }
    })
    assert.ok(result.start > 100 && Math.abs(result.start - result.initial) < 1, JSON.stringify(result))
    assert.ok(result.half < result.start && Math.abs(result.half - result.reversed) < 1, JSON.stringify(result))
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.waitForFunction(id => !document.getElementById(id).getAnimations().length, await toggle.getAttribute('aria-controls'))
    await toggle.click()
    assert.equal(await toggle.evaluate(e => document.getElementById(e.getAttribute('aria-controls')).hidden), true)
  })

  await run('motion continuity dismisses a dialog from its current opacity without flashing', async page => {
    await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures
      await a.seed([f.session({ messages: [f.user('q', '示例问题'), f.assistant('a', '示例回答')] })])
      a.settingsDialog.openSettings('data')
    })
    const trigger = page.getByRole('button', { name: '删除所有对话', exact: true })
    await trigger.waitFor()
    const result = await trigger.evaluate(async button => {
      button.click()
      await new Promise(resolve => requestAnimationFrame(resolve))
      const panel = [...document.querySelectorAll('[role="dialog"]')].at(-1)
      const opacity = () => Number(getComputedStyle(panel).opacity)
      for (const a of panel.getAnimations()) {
        a.pause()
        a.currentTime = 32
      }
      const start = opacity()
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      await Promise.resolve()
      return [start, opacity()]
    })
    assert.ok(result[0] > 0 && result[0] < .9 && result[1] <= result[0] + .02, JSON.stringify(result))
    await page.getByRole('dialog', { name: '删除后，所有对话都将被清空且无法找回' }).waitFor({ state: 'detached' })
    await trigger.waitFor()
  })

  await run('motion continuity blocks a focused destructive action during keyboard dismissal', async page => {
    await page.setViewportSize({ width: 1250, height: 844 })
    await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures
      await a.seed([f.session({ id: 'kept', messages: [f.user('q', '保留这条对话'), f.assistant('a', '好的')] })])
      a.settingsDialog.openSettings('data')
    })
    const trigger = page.getByRole('button', { name: '删除所有对话', exact: true })
    await trigger.focus()
    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog', { name: '删除后，所有对话都将被清空且无法找回' })
    const confirm = dialog.getByRole('button', { name: '删除所有对话', exact: true })
    await confirm.focus()
    await confirm.evaluate(el => el.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Escape', isComposing: true, bubbles: true, cancelable: true,
    })))
    assert.ok(await confirm.evaluate(el => !el.closest('[inert]')))
    await page.keyboard.press('Escape')
    await page.keyboard.press('Enter')
    await dialog.waitFor({ state: 'detached' })
    await page.waitForFunction(() => document.activeElement?.textContent?.trim() === '删除所有对话')
    assert.equal(await trigger.evaluate(el => el === document.activeElement), true)
    assert.deepEqual(await page.evaluate(() => window.__audit.store.useChatStore.getState().sessions.map(s => s.id)), ['kept'])
  })

  await run('motion continuity holds the editor baseline and closes a shortened draft in one pass', async page => {
    await page.setViewportSize({ width: 390, height: 844 })
    const surface = page.getByTestId('composer-input-surface')
    const editor = surface.locator('textarea')
    await editor.fill('傍晚去海边看一场日落。\n'.repeat(45))
    const expand = surface.getByRole('button', { name: '展开编辑' })
    await expand.waitFor()
    const frames = await surface.evaluate(async node => {
      const input = node.querySelector('textarea')
      await Promise.allSettled(input.parentElement.getAnimations().map(effect => effect.finished))
      node.querySelector('[aria-label="展开编辑"]').click()
      await Promise.resolve()
      const effect = node.getAnimations().find(a => a.transitionProperty === 'height')
      effect.pause()
      return [32, 48, 62, 103, 130, 168].map(ms => {
        effect.currentTime = ms
        return input.getBoundingClientRect().bottom
      })
    })
    assert.ok(Math.max(...frames) - Math.min(...frames) <= 1, JSON.stringify(frames))
    await surface.evaluate(node => node.getAnimations().forEach(a => a.finish()))
    await editor.fill('从小桥出发。')
    const sizes = await surface.evaluate(async node => {
      const input = node.querySelector('textarea')
      node.querySelector('[aria-label="收起编辑"]').click()
      await Promise.resolve()
      const slide = node.getAnimations().find(a => a.transitionProperty === 'height')
      const target = parseFloat(slide.effect.getKeyframes().at(-1).height)
      slide.finish()
      for (let i = 0; i < 4; i++) await new Promise(resolve => requestAnimationFrame(resolve))
      return { target, final: node.offsetHeight, active: input === document.activeElement, moving: input.parentElement.getAnimations().length }
    })
    assert.ok(sizes.active && !sizes.moving && Math.abs(sizes.target - sizes.final) < 1, JSON.stringify(sizes))
    assert.equal(await editor.inputValue(), '从小桥出发。')
  })

  await run('motion continuity opens and closes long reasoning without skipping multiple screens', async page => {
    await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures
      a.settings.setFontScale(1.25)
      await a.seed([f.session({ messages: [
        f.user('q', '安排一段散步路线。'),
        f.assistant('a', '', { blocks: [
          { type: 'thinking', thinking: '沿着河边走到小桥。\n\n'.repeat(45), startedAt: 1000, endedAt: 4000 },
          { type: 'text', text: '可以从河边出发。' },
        ] }),
      ] })])
    })
    const title = page.locator('[data-thought-state=settled]')
    const result = await title.evaluate(async button => {
      const body = document.getElementById(button.getAttribute('aria-controls'))
      const height = () => body.getBoundingClientRect().height
      const at = ms => {
        const animation = body.getAnimations()[0]
        animation.pause()
        animation.currentTime = ms
        return height()
      }
      button.click()
      await Promise.resolve()
      const first = at(0)
      const middle = at(65)
      button.click()
      await Promise.resolve()
      const reverse = at(0)
      const visible = !!body.querySelector('.ds-think-content') && body.inert
      button.click()
      await Promise.resolve()
      const again = at(0)
      body.getAnimations()[0].finish()
      return { first, middle, reverse, again, visible, end: height(), locked: body.inert }
    })
    assert.ok(result.end > 800 && result.first < 1 && result.middle < result.end, JSON.stringify(result))
    assert.ok(result.visible && !result.locked && Math.abs(result.reverse - result.middle) < 1 &&
      Math.abs(result.again - result.reverse) < 1, JSON.stringify(result))
    await title.click()
    await page.locator('.ds-think-content').waitFor({ state: 'detached' })
  })
}
