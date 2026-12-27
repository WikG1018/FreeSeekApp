import assert from 'node:assert/strict'

const visualViewport = (page, height, top = 0) => page.evaluate(async ({ height, top }) => {
  const viewport = window.visualViewport
  if (height) {
    Object.defineProperties(viewport, {
      height: { configurable: true, value: height },
      offsetTop: { configurable: true, value: top },
    })
  } else {
    delete viewport.height
    delete viewport.offsetTop
  }
  viewport.dispatchEvent(new Event('resize'))
  viewport.dispatchEvent(new Event('scroll'))
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
}, { height, top })

const visible = async locator => {
  const result = await locator.evaluate(el => {
    const box = el.getBoundingClientRect()
    const viewport = window.visualViewport
    const x = box.left + box.width / 2
    return {
      top: box.top, bottom: box.bottom, start: viewport.offsetTop,
      end: viewport.offsetTop + viewport.height,
      hit: [box.top + 3, box.bottom - 3].every(y => el.contains(document.elementFromPoint(x, y))),
    }
  })
  assert.ok(result.top >= result.start - 1 && result.bottom <= result.end + 1 && result.hit, JSON.stringify(result))
}

const openMemory = async page => {
  await page.evaluate(() => window.__audit.settingsDialog.openSettings('memories'))
  await page.getByRole('button', { name: '添加记忆', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '添加记忆', exact: true })
  await dialog.locator('textarea').fill('周六去图书馆')
  return dialog
}

export const runOverlayKeyboardCases = async run => {
  await run('unsaved pricing and tool edits survive returning to the editor without committing changes', async page => {
    await page.setViewportSize({ width: 360, height: 740 })
    const button = name => page.getByRole('button', { name, exact: true })
    for (const [id, label, value] of [
      ['usagePricing', '缓存命中 空闲时段', '23.567'],
      ['agentExtensions', 'HTTPS 服务地址', 'https://example.invalid/agent/temporary'],
    ]) {
      await page.evaluate(key => window.__audit.settingsDialog.openSettings(key), id)
      const field = page.getByLabel(label, { exact: true })
      const start = await field.inputValue()
      await field.fill(value)
      await button('返回').first().click()
      await button('继续编辑').click()
      assert.equal(await field.inputValue(), value)
      await field.fill(start)
      await page.keyboard.press('Escape')
      await field.waitFor({ state: 'detached' })
      assert.equal(await button('放弃修改').count(), 0)
    }
  })

  await run('overlay keyboard keeps a sheet above the visual viewport without moving settings or chat', async page => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.evaluate(() => window.__audit.settings.setFontScale(1.25))
    const dialog = await openMemory(page)
    const input = dialog.locator('textarea')
    const save = dialog.getByRole('button', { name: '保存', exact: true })
    const background = () => page.evaluate(() => [
      document.querySelector('[data-testid=settings-scroll]'),
      document.querySelector('[data-testid=chat-composer] textarea'),
    ].map(el => el.getBoundingClientRect().bottom))
    const previous = await background()
    const original = await dialog.boundingBox()
    for (const top of [0, 115]) {
      await visualViewport(page, 469, top)
      assert.deepEqual(await background(), previous)
      await visible(input)
      await visible(save)
      assert.equal(await input.evaluate(el => el === document.activeElement), true)
    }
    await visualViewport(page)
    assert.deepEqual(await dialog.boundingBox(), original)
    assert.equal(await input.inputValue(), '周六去图书馆')
  })

  await run('overlay keyboard leaves a reachable editor and scrollable actions in short landscape', async page => {
    await page.setViewportSize({ width: 736, height: 375 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.evaluate(() => document.documentElement.style.setProperty('--fs-safe-top', '24px'))
    const dialog = await openMemory(page)
    await page.setViewportSize({ width: 736, height: 168 })
    await page.waitForFunction(() => document.activeElement?.closest('[data-ime-compact]') !== null)
    await visualViewport(page)
    await visible(dialog.locator('textarea'))
    const save = dialog.getByRole('button', { name: '保存', exact: true })
    await save.scrollIntoViewIfNeeded()
    await visible(save)
    await save.click()
    await page.getByRole('button', { name: /周六去图书馆/ }).waitFor()
  })

  await run('overlay keyboard dismisses only the top panel and preserves an unsaved draft', async page => {
    await page.setViewportSize({ width: 390, height: 844 })
    const dialog = await openMemory(page)
    const scope = dialog.getByRole('button', { name: '适用范围' })
    await scope.click()
    const panel = page.getByTestId('option-panel')
    await panel.waitFor()
    for (const ime of [{ isComposing: true }, { keyCode: 229 }]) {
      await panel.evaluate((el, ime) => el.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Escape', bubbles: true, cancelable: true, ...ime,
      })), ime)
      assert.equal(await panel.count(), 1)
    }
    await page.mouse.click(14, 115)
    await panel.waitFor({ state: 'detached' })
    assert.equal(await scope.evaluate(el => el === document.activeElement), true)
    assert.equal(await dialog.locator('textarea').inputValue(), '周六去图书馆')
    await page.mouse.click(14, 115)
    const guard = page.getByRole('dialog', { name: '放弃未保存的修改？' })
    await guard.getByRole('button', { name: '继续编辑' }).click()
    assert.equal(await dialog.locator('textarea').inputValue(), '周六去图书馆')
    await page.keyboard.press('Escape')
    await guard.getByRole('button', { name: '放弃修改' }).click()
    await dialog.waitFor({ state: 'detached' })
    await page.getByRole('button', { name: '添加记忆', exact: true }).waitFor()
  })

  await run('overlay keyboard returns from a delete confirmation to a working memory editor', async page => {
    const draft = await openMemory(page)
    await draft.getByRole('button', { name: '保存', exact: true }).click()
    await page.getByRole('button', { name: /周六去图书馆/ }).click()
    const editor = page.getByRole('dialog', { name: '编辑记忆', exact: true })
    const field = editor.locator('textarea')
    await field.fill('周日去图书馆')
    for (const back of [() => page.keyboard.press('Escape'), () => page.evaluate(() => history.back())]) {
      await editor.getByRole('button', { name: '删除', exact: true }).click()
      await page.getByRole('dialog', { name: '删除这条记忆？' }).waitFor()
      await back()
      await field.waitFor()
      assert.equal(await field.inputValue(), '周日去图书馆')
      assert.ok(await editor.evaluate(el => !el.inert && el.contains(document.activeElement)))
    }
    await editor.getByRole('button', { name: '保存', exact: true }).click()
    await page.getByRole('button', { name: /周日去图书馆/ }).waitFor()
  })

  await run('overlay keyboard keeps reader matches visible and clears Windows title bar space', async page => {
    await page.setViewportSize({ width: 736, height: 375 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures
      const blob = new Blob(['第一站 公园。\n第二站 书店。\n'.repeat(12)], { type: 'text/plain' })
      const file = { id: 'walk', name: '周末散步.txt', size: blob.size, mimeType: blob.type, isImage: false, serverId: null }
      await a.seed([f.session({ id: 'reading', mode: 'agent', messages: [
        f.user('q', '写一份路线。'),
        f.assistant('a', '整理好了。', { task: { plan: [], steps: [], artifacts: [file] } }),
      ] })], [{ id: file.id, blob }])
      await a.store.selectSession('reading')
    })
    await page.getByTestId('task-output').first().click()
    const reader = page.locator('[aria-modal=true]').last()
    const field = reader.getByRole('searchbox')
    await field.fill('公园')
    await visualViewport(page, 168, 20)
    await visible(field)
    await visible(reader.locator('mark').first())
    await visualViewport(page)
    await visible(reader.getByRole('button', { name: '保存原件' }))
    await page.setViewportSize({ width: 1200, height: 780 })
    await page.evaluate(() => {
      document.documentElement.dataset.fsWindow = ''
      document.documentElement.style.setProperty('--fs-safe-top', '32px')
      window.__audit.settings.setFontScale(1.25)
    })
    await visualViewport(page)
    await page.waitForFunction(() => {
      const reader = document.querySelector('[aria-modal=true] input[type=search]')?.closest('[aria-modal=true]')
      const box = reader?.getBoundingClientRect()
      return box?.top >= 31 && Math.abs(box.bottom - innerHeight) <= 1
    })
    const box = await reader.boundingBox()
    assert.ok(box.y >= 31 && Math.abs(box.y + box.height - 780) <= 1, JSON.stringify(box))
    await visible(field)
  })
}
