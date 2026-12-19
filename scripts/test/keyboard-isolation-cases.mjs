import assert from 'node:assert/strict'

const layout = (page) => page.evaluate(() => {
  const position = (selector) => {
    const element = document.querySelector(selector)
    const { top, bottom } = element.getBoundingClientRect()
    return [Math.round(top), Math.round(bottom), element.scrollTop]
  }
  return {
    page: position('main'),
    header: position('main [data-testid="chat-header"]'),
    composer: position('main [data-testid="chat-composer"]'),
    history: document.querySelector('main [data-testid="message-scroll"]')
      ? position('main [data-testid="message-scroll"]')
      : null,
  }
})

const openDrawer = async (page) => {
  await page.locator('[aria-controls="mobile-sider"]').click()
  const drawer = page.getByTestId('mobile-sider')
  await drawer.getByRole('searchbox').waitFor()
  return drawer
}

const keyboard = (page, height, top = 0) => page.evaluate(([height, top]) => {
  Object.defineProperties(visualViewport, {
    height: { configurable: true, value: height },
    offsetTop: { configurable: true, value: top },
  })
  visualViewport.dispatchEvent(new Event('resize'))
}, [height, top])

const android = async (page, width, full, visible = full) => {
  await page.evaluate(({ full, visible }) => {
    const root = document.documentElement
    root.setAttribute('data-android-window', '')
    root.toggleAttribute('data-ime-open', full !== visible)
    root.style.setProperty('--fs-native-top', '35px')
    root.style.setProperty('--fs-native-bottom', full === visible ? '23.25px' : '0px')
    root.style.setProperty('--fs-native-system-bottom', '23.25px')
    root.style.setProperty('--fs-native-window-height', full + 'px')
  }, { full, visible })
  await page.setViewportSize({ width, height: visible })
  await page.evaluate(() => new Promise(requestAnimationFrame))
}

export const runKeyboardIsolationCases = async (run) => {
  await run('Chinese typing and composer growth leave rich chat history styles and the reading position alone', async (page) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures
      a.settings.setComposerEnter('newline')
      const messages = Array.from({ length: 90 }, (_, i) => [
        f.user('q' + i, '第' + i + '次提问'),
        f.assistant('a' + i, '## 读书笔记\n\n' + '- **要点** 把书中的例子和自己的想法分开写。\n'.repeat(24)),
      ]).flat()
      await a.seed([
        f.session({ id: 'notes', messages }),
        f.session({ id: 'other', messages: [f.user('other-q', '周末计划')] }),
      ])
    })
    const list = page.getByTestId('message-scroll')
    const editor = page.getByTestId('chat-composer').locator('textarea')
    const more = list.getByRole('button', { name: /加载更早的消息/ })
    await more.waitFor()
    const initial = await list.locator('[data-message-id]').count()
    await more.evaluate(el => el.click())
    await page.waitForFunction(count => document.querySelectorAll('[data-message-id]').length > count, initial)
    await editor.focus()
    await keyboard(page, 460)
    await list.evaluate(el => { el.scrollTop = 620 })
    await page.waitForTimeout(240)
    const before = await layout(page)
    const ime = await page.context().newCDPSession(page)
    try {
      await ime.send('Input.imeSetComposition', { text: 'biji', selectionStart: 4, selectionEnd: 4 })
      await ime.send('Input.insertText', { text: '笔记' })
      await ime.send('Input.insertText', { text: '\n第一行\n第二行\n第三行' })
    } finally {
      await ime.detach()
    }
    await page.waitForTimeout(360)
    const after = await layout(page)
    assert.equal(await editor.inputValue(), '笔记\n第一行\n第二行\n第三行')
    assert.ok(after.composer[0] < before.composer[0] && after.composer[1] <= 460)
    assert.ok(Math.abs(after.history[2] - before.history[2]) < 2)
    // Assert the isolation itself, rather than a device-dependent millisecond threshold.
    const geometry = await list.evaluate(el => {
      const leaf = getComputedStyle(el.querySelector('[data-message-id] strong'))
      return {
        padding: getComputedStyle(el.firstElementChild).paddingBottom,
        inset: getComputedStyle(el).scrollPaddingBottom,
        inherited: ['--composer-inset', '--composer-height', '--message-mask', '--message-fade-bottom',
          '--app-viewport-height'].filter(key => leaf.getPropertyValue(key).trim()),
      }
    })
    assert.equal(geometry.padding, geometry.inset)
    assert.deepEqual(geometry.inherited, [])
    await keyboard(page, 844)
    await page.evaluate(() => window.__audit.store.selectSession('other'))
    await list.locator('[data-message-id="other-q"]').waitFor()
    assert.equal(await editor.inputValue(), '')
    await page.evaluate(() => window.__audit.store.selectSession('notes'))
    await list.locator('[data-message-id="a89"]').waitFor()
    assert.equal(await editor.inputValue(), '笔记\n第一行\n第二行\n第三行')
  })

  await run('long replies keep their measured height across typing, rotation and returning to older text', async (page) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures
      const messages = Array.from({ length: 12 }, (_, i) => [
        f.user('ask-' + i, '阅读建议'),
        f.assistant('reply-' + i, '- **读书笔记** 请把自己的想法和原书中的例子分开，写完再核对原文。\n'.repeat(32)),
      ]).flat()
      await a.seed([f.session({ id: 'rich', messages })])
    })
    const list = page.getByTestId('message-scroll')
    const oldest = list.locator('[data-message-id="reply-0"] [data-message-share-body]')
    const latest = list.locator('[data-message-id="reply-11"] [data-message-share-body]')
    await latest.waitFor()
    const more = list.getByRole('button', { name: /加载更早的消息/ })
    while (await more.count()) {
      const count = await list.locator('[data-message-id]').count()
      await more.evaluate(el => el.click())
      await page.waitForFunction(n => document.querySelectorAll('[data-message-id]').length > n, count)
    }
    await list.evaluate(el => { el.scrollTop = el.scrollHeight })
    const size = async () => oldest.evaluate(el => el.offsetHeight)
    const deferred = async () => page.waitForFunction(() => {
      const node = document.querySelector('[data-message-id="reply-0"] [data-message-share-body]')
      return node?.style.contentVisibility === 'auto' && parseFloat(node.style.containIntrinsicBlockSize) > 0
    })
    await deferred()
    const portrait = await size()
    const editor = page.getByTestId('chat-composer').locator('textarea')
    await editor.fill('先整理一下\n再对照原文。')
    await page.waitForTimeout(250)
    assert.equal(await size(), portrait)
    assert.equal(await latest.evaluate(el => el.style.contentVisibility), '')
    await page.setViewportSize({ width: 700, height: 390 })
    await page.waitForFunction(h => document.querySelector(
      '[data-message-id="reply-0"] [data-message-share-body]'
    ).offsetHeight < h, portrait)
    await deferred()
    await page.evaluate(() => window.__audit.settings.setFontScale(1.25))
    await page.waitForTimeout(240)
    await deferred()
    const expected = await size()
    await oldest.evaluate(el => el.scrollIntoView({ block: 'center' }))
    await page.waitForFunction(() => !document.querySelector(
      '[data-message-id="reply-0"] [data-message-share-body]'
    ).style.contentVisibility)
    assert.equal(await size(), expected)
    assert.equal(await oldest.locator('li').count(), 32)
    assert.equal(await editor.inputValue(), '先整理一下\n再对照原文。')
  })

  await run('sidebar keyboard leaves the scaled home and draft still, then releases the composer', async (page) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.evaluate(() => window.__audit.settings.setFontScale(1.25))
    const editor = page.getByTestId('chat-composer').locator('textarea')
    await editor.fill('保留这份草稿')
    const drawer = await openDrawer(page)
    const field = drawer.getByRole('searchbox')
    const before = await layout(page)
    await field.fill('春季')
    await keyboard(page, 210, 17)
    assert.deepEqual(await layout(page), before)
    const box = await drawer.boundingBox()
    assert.ok(Math.abs(box.y - 17) < 1 && Math.abs(box.height - 210) < 1)
    const list = await drawer.getByTestId('sider-list').boundingBox()
    assert.ok(list.height >= 75 && list.y + list.height <= 228)
    await field.press('Escape')
    await drawer.getByTestId('sider-footer').waitFor()
    await keyboard(page, 844)
    await page.keyboard.press('Escape')
    await drawer.waitFor({ state: 'hidden' })
    assert.deepEqual(await layout(page), before)
    assert.equal(await editor.inputValue(), '保留这份草稿')
    await editor.focus()
    await keyboard(page, 455)
    const composing = await layout(page)
    assert.ok(composing.composer[1] <= 455 && composing.composer[0] > 0)
    await editor.blur()
    await page.waitForFunction(() => !document.querySelector('[data-fs-app-frame][data-ime-open]'))
    assert.deepEqual(await layout(page), before)
  })

  await run('Android sidebar search preserves the scrolled chat and navigation inset until the window recovers', async (page) => {
    await android(page, 390, 844)
    await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures
      await a.seed([
        f.session({
          id: 'scroll',
          messages: Array.from({ length: 18 }, (_, i) => f.user('row-' + i, '沿着小路散步。'.repeat(20))),
        }),
        f.session({ id: 'trip', title: '周末', messages: [f.user('lake', '去湖边看日落')] }),
      ])
    })
    const history = page.getByTestId('message-scroll')
    await history.locator('[data-message-id="row-17"]').waitFor()
    const drawer = await openDrawer(page)
    await history.evaluate((list) => { list.scrollTop = 430 })
    const before = await layout(page)
    assert.ok(before.history[2] > 0)
    const field = drawer.getByRole('searchbox')
    await field.fill('湖边')
    await android(page, 390, 844, 485)
    const result = drawer.locator('[data-search-message-id="lake"]')
    await result.waitFor()
    assert.deepEqual(await layout(page), before)
    assert.equal((await drawer.boundingBox()).height, 485)
    await result.click()
    await drawer.waitFor({ state: 'hidden' })
    await page.locator('[data-message-id="lake"]').waitFor()
    assert.deepEqual((await layout(page)).page, before.page)
    await android(page, 390, 844)
    await openDrawer(page)
    assert.equal(await field.inputValue(), '湖边')
    assert.ok(await field.evaluate((input) => input !== document.activeElement))
    await field.focus()
    await android(page, 390, 844, 485)
    await drawer.locator('[data-chat-mode-anchor]').click()
    await drawer.waitFor({ state: 'hidden' })
    await android(page, 390, 844)
    assert.equal((await layout(page)).history, null)
    assert.equal(await page.locator('main').evaluate((node) => node.style.height), '')
  })

  await run('renaming a low sidebar row stays above the keyboard and respects IME confirmation and Escape', async (page) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.evaluate(async () => {
      const a = window.__audit
      await a.seed(Array.from({ length: 18 }, (_, i) => a.fixtures.session({
        id: 'entry-' + i, title: '行程 ' + i, updatedAt: Date.now() - i * 1000,
      })))
    })
    const drawer = await openDrawer(page)
    const startRename = async () => {
      await drawer.locator('[data-session-id="entry-11"] [aria-haspopup="menu"]').click()
      await page.getByRole('menuitem', { name: '重命名' }).click()
    }
    const before = await layout(page)
    await startRename()
    const edit = drawer.locator('input:not([type="search"])')
    await edit.fill('输入中的候选词')
    await keyboard(page, 205, 12)
    await page.waitForFunction(() => {
      const input = document.querySelector('#mobile-sider input:not([type="search"])')
      const rect = input.getBoundingClientRect()
      return rect.top >= 12 && rect.bottom <= 217
    })
    assert.deepEqual(await layout(page), before)
    for (const key of [{ key: 'Enter', keyCode: 229 }, { key: 'Escape', isComposing: true }]) {
      await edit.dispatchEvent('keydown', key)
      assert.equal(await edit.inputValue(), '输入中的候选词')
    }
    await edit.press('Escape')
    await keyboard(page, 844)
    await drawer.getByText('行程 11', { exact: true }).waitFor()
    await startRename()
    await edit.fill('雨天行程')
    await edit.press('Enter')
    await drawer.getByText('雨天行程', { exact: true }).waitFor()
    assert.ok(await drawer.isVisible())
  })

  await run('sidebar input follows phone rotation without holding the previous screen height', async (page) => {
    await android(page, 390, 844)
    const drawer = await openDrawer(page)
    const field = drawer.getByRole('searchbox')
    await field.fill('旋转后保留')
    await android(page, 390, 844, 455)
    await android(page, 700, 390, 192)
    assert.equal((await layout(page)).page[1], 390)
    assert.equal((await drawer.boundingBox()).height, 192)
    assert.ok((await drawer.getByTestId('sider-list').boundingBox()).height >= 75)
    await android(page, 390, 844, 455)
    assert.equal((await layout(page)).page[1], 844)
    assert.equal(await field.inputValue(), '旋转后保留')
    await android(page, 390, 844)
    await drawer.getByTestId('sider-footer').waitFor()
    await page.getByTestId('sider-mask').click({ position: { x: 375, y: 190 } })
    await drawer.waitFor({ state: 'hidden' })
    assert.equal((await layout(page)).page[1], 844)
  })
}
