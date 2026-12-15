import assert from 'node:assert/strict'

const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const open = async (page) => {
  if (!(await page.getByTestId('role-voice-list').isVisible())) {
    await page.locator('[data-role-voice-trigger]').click()
  }
  await button(page, '编辑 林悦 的声音').click()
  const editor = page.getByRole('dialog', { name: '编辑角色' })
  await editor.waitFor()
  return editor
}
const storedRole = (page) =>
  page.evaluate(async () => (await window.__audit.db.loadSession('rv-read')).voiceRoles[0])
const visible = async (page, editor, label) => {
  // The overlay updates its keyboard insets on the frame after the viewport changes.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  await editor.evaluate((el) => Promise.all(el.getAnimations({ subtree: true })
    .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
    .map((animation) => animation.finished.catch(() => {}))))
  if (process.env.FREESEEK_SPEECH_PREVIEWS) {
    await page.mouse.move(0, 0)
    await page.screenshot({ path: 'tmp/regression/editor-' + label + '.png', animations: 'disabled' })
  }
  const metrics = await editor.evaluate((el) => {
    const bounds = el.getBoundingClientRect()
    const save = [...el.querySelectorAll('button')].at(-1).getBoundingClientRect()
    const clipped = [...el.querySelectorAll('[data-role-editor], [data-role-audition], [data-scroll-edge]')]
      .some((node) => node.scrollWidth > node.clientWidth + 1)
    return {
      inside: bounds.left >= -1 && bounds.right <= innerWidth + 1 && bounds.top >= -1 &&
        save.bottom <= innerHeight + 1 && save.top >= 0 && save.height > 0,
      clipped,
    }
  })
  assert.deepEqual(metrics, { inside: true, clipped: false }, label)
}
const sampleServer = (page) => page.evaluate(() => {
  const ordinary = window.fetch
  window.__samples = 0
  window.fetch = async (url, init) => {
    if (!String(url).includes('xiaomimimo.com')) {
      return ordinary(url, init)
    }
    const n = ++window.__samples
    if (window.__holdSample) {
      return new Promise((_, reject) => {
        init.signal.addEventListener('abort', () => {
          window.__cancelledSample = true
          reject(init.signal.reason)
        }, { once: true })
      })
    }
    const data = btoa(String.fromCharCode(n).repeat(9600))
    return Response.json({ choices: [{ message: { audio: { data } } }] })
  }
})
const sampleCount = (page) => page.evaluate(() => window.__samples)
const description = '清亮柔和的年轻女声，语速舒缓，尾音微微上扬。'

export async function runRoleEditorCases(run, { seedReply, named }) {
  const seed = async (page, overrides = {}) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await seedReply(page, '⟦林悦⟧听见了吗？', [named('rv-editor', '林悦', {
      voiceGender: 'female', preset: undefined, description, aliases: ['小悦', '悦悦'],
      nature: '慢热，熟悉后喜欢开玩笑。', ...overrides,
    })])
  }

  await run('Role editor compares locally, keeps the chosen take and restores it after editing', async (page) => {
    await seed(page)
    await sampleServer(page)
    let editor = await open(page)
    await visible(page, editor, 'design-zh')
    await button(editor, '生成试音').click()
    await button(editor, '再听一次').waitFor()
    await button(editor, '换一个声音').click()
    await button(editor, '再听一次').waitFor()
    await button(editor, '试听上一版').click()
    await button(editor, '试听新版').click()
    await button(editor, '试听上一版').click()
    await button(editor, '再听一次').waitFor()
    await visible(page, editor, 'compare-zh')
    await page.setViewportSize({ width: 844, height: 390 })
    await visible(page, editor, 'rotated-zh')
    await button(editor, '保存并固定声线').click()
    await editor.waitFor({ state: 'hidden' })
    const saved = await storedRole(page)
    const firstByte = await page.evaluate(async (id) => {
      const file = await window.__audit.db.loadFile(id)
      return new Uint8Array(await file.arrayBuffer())[44]
    }, saved.voiceSample.id)
    assert.equal(firstByte, 1)
    // Removing the service should not prevent a local replay.
    await page.evaluate(() => window.__audit.settings.setRoleVoice({
      source: 'custom', custom: { url: '', apiKey: '', model: '' },
    }))
    await page.getByTestId('role-voice-list').waitFor()
    editor = await open(page)
    assert.equal(await button(editor, '换一个声音').count(), 0)
    await editor.getByLabel('音色描述').fill('活泼轻快的女声')
    await button(editor, '恢复原声').click()
    assert.equal(await editor.getByLabel('音色描述').inputValue(), description)
    await button(editor, '再听一次').click()
    await button(editor, '再听一次').waitFor()
    await button(editor, '保存').click()
    await editor.waitFor({ state: 'hidden' })
    assert.deepEqual((await storedRole(page)).voiceSample, saved.voiceSample)
    assert.equal(await sampleCount(page), 2)
  })

  await run('Role editor cancels an in-flight sample and keeps the original draft on dismissal', async (page) => {
    await seed(page)
    await sampleServer(page)
    await page.evaluate(() => { window.__holdSample = true })
    const editor = await open(page)
    await editor.getByLabel('音色描述').fill('利落的成年女声')
    await button(editor, '生成试音').click()
    await page.waitForFunction(() => window.__samples === 1)
    assert.ok(await button(editor, '保存').isDisabled())
    await button(editor, '取消生成').click()
    await page.waitForFunction(() => window.__cancelledSample)
    assert.ok(await button(editor, '保存').isEnabled())
    assert.equal(await editor.getByLabel('音色描述').inputValue(), '利落的成年女声')
    await page.evaluate(() => { window.__cancelledSample = false })
    await button(editor, '生成试音').click()
    await page.waitForFunction(() => window.__samples === 2)
    await button(editor, '取消').click()
    await editor.waitFor({ state: 'hidden' })
    await page.waitForFunction(() => window.__cancelledSample)
    assert.equal((await storedRole(page)).description, description)
  })

  await run('Role editor can undo a rewrite and ignores a cancelled response after manual input', async (page) => {
    await seed(page)
    await page.evaluate(() => {
      const { providers } = window.__audit
      providers.saveProvider({
        ...providers.emptyProfile(), name: '测试', protocol: 'responses', url: 'https://editor.example/v1',
        apiKey: 'test-editor', model: 'fixture', models: ['fixture'],
      }, true)
    })
    let count = 0
    let release
    const hold = new Promise((resolve) => { release = resolve })
    await page.route('https://editor.example/v1/responses', async (route) => {
      if (++count === 2) await hold
      const event = { type: 'response.completed', response: { output: [
        { type: 'message', content: [{ type: 'output_text', text: '轻快明亮的女声' }] },
      ] } }
      await route.fulfill({ contentType: 'text/event-stream', body: 'data: ' + JSON.stringify(event) + '\n\n' })
    })
    const editor = await open(page)
    const field = editor.getByLabel('音色描述')
    await button(editor, '让模型重写').click()
    await button(editor, '撤销重写').waitFor()
    assert.equal(await field.inputValue(), '轻快明亮的女声')
    await button(editor, '撤销重写').click()
    assert.equal(await field.inputValue(), description)
    const request = page.waitForRequest('https://editor.example/v1/responses')
    await button(editor, '让模型重写').click()
    await request
    await field.fill('我自己的声音描述')
    release()
    await button(editor, '让模型重写').waitFor()
    await button(editor, '保存').click()
    await editor.waitFor({ state: 'hidden' })
    assert.equal((await storedRole(page)).description, '我自己的声音描述')
  })

  await run('Role editor steps through matching MiMo voices silently and previews only on demand', async (page) => {
    await seed(page, { preset: '茉莉', description: undefined })
    const editor = await open(page)
    const preset = button(editor, '预置音色')
    const original = await preset.innerText()
    await button(editor, '下一个音色').click()
    assert.notEqual(await preset.innerText(), original)
    await button(editor, '上一个音色').click()
    assert.equal(await preset.innerText(), original)
    await button(editor, '下一个音色').click()
    assert.equal(await page.evaluate(() => window.__ttsRequests.length), 0)
    await button(editor, '试听').click()
    await page.waitForFunction(() => window.__ttsRequests.length > 0)
    const voice = await page.evaluate(() => window.__ttsRequests[0].voice)
    assert.ok(['冰糖', 'Mia', 'Chloe'].includes(voice))
    assert.ok((await preset.innerText()).includes(voice))
    await button(editor, '保存').click()
    await editor.waitFor({ state: 'hidden' })
    assert.equal((await storedRole(page)).preset, voice)
  })

  await run('Role editor cycles Gemini voices with the correct gender and keeps the MiMo settings', async (page) => {
    await seed(page, { geminiVoice: 'Kore' })
    await page.evaluate(() => {
      const a = window.__audit
      a.settings.setRoleVoice({
        source: 'gemini', gemini: { ...a.settings.useSettings.getState().roleVoice.gemini, apiKey: 'test-gemini-editor' },
      })
      a.settings.setFsTheme('dusk')
      a.settings.setThemePreference('dark')
    })
    const editor = await open(page)
    await button(editor, '下一个音色').click()
    assert.match(await button(editor, 'Gemini 音色').innerText(), /Zephyr/)
    await visible(page, editor, 'gemini-dark-zh')
    await button(editor, '声线').click()
    await page.getByRole('option', { name: '男声', exact: true }).click()
    assert.doesNotMatch(await button(editor, 'Gemini 音色').innerText(), /Zephyr/)
    await button(editor, '声线').click()
    await page.getByRole('option', { name: '女声', exact: true }).click()
    await button(editor, 'Gemini 音色').click()
    await page.getByRole('option', { name: /Zephyr/ }).click()
    await button(editor, '保存').click()
    await editor.waitFor({ state: 'hidden' })
    const role = await storedRole(page)
    assert.equal(role.geminiVoice, 'Zephyr')
    assert.equal(role.description, description)
  })

  await run('Role editor reveals details and reports excess pasted aliases without discarding them', async (page) => {
    await seed(page, { aliases: [] })
    await page.setViewportSize({ width: 360, height: 680 })
    const editor = await open(page)
    await button(editor, '角色资料').click()
    const field = editor.getByLabel('性格底色')
    await page.waitForFunction((el) => {
      const field = el.getBoundingClientRect()
      const scroller = el.closest('[data-scroll-edge]').getBoundingClientRect()
      const shelf = el.closest('[aria-hidden]')
      return shelf.offsetHeight >= shelf.scrollHeight && field.height > 0 &&
        field.top >= scroller.top - 1 && field.bottom <= scroller.bottom + 1
    }, await field.elementHandle())
    const alias = editor.getByLabel('添加别名')
    const values = Array.from({ length: 51 }, (_, i) => '旅客' + i).join('、')
    await alias.fill(values)
    await alias.press('Enter')
    await button(editor, '保存').click()
    await editor.getByRole('alert').filter({ hasText: '最多保留 50 个别名' }).waitFor()
    assert.equal(await alias.inputValue(), values)
    await alias.fill('小悦')
    await button(editor, '保存').click()
    await editor.waitFor({ state: 'hidden' })
    assert.deepEqual((await storedRole(page)).aliases, ['小悦'])
  })

  await run('Role editor keeps names, aliases and the footer reachable at large scale and in English', async (page) => {
    await seed(page)
    await page.setViewportSize({ width: 320, height: 570 })
    await page.evaluate(() => {
      window.__audit.settings.setFontScale(1.25)
      window.__audit.settings.setFsTheme('dawn')
    })
    const editor = await open(page)
    await button(editor, '角色资料').click()
    const alias = editor.getByLabel('添加别名')
    await alias.fill('悦儿、小林')
    await alias.press('Enter')
    await editor.getByLabel('性格底色').focus()
    await page.setViewportSize({ width: 320, height: 385 })
    await visible(page, editor, 'compact-zh')
    assert.ok(await editor.getByLabel('性格底色').evaluate((el) => {
      const field = el.getBoundingClientRect()
      const scroller = el.closest('[data-scroll-edge]').getBoundingClientRect()
      return field.top >= scroller.top - 1 && field.bottom <= scroller.bottom + 1
    }))
    await page.setViewportSize({ width: 450, height: 890 })
    await page.evaluate(() => window.__audit.settings.setFontScale(1))
    await editor.getByLabel('名字').fill('林悦然')
    await editor.getByLabel('性格底色').scrollIntoViewIfNeeded()
    await visible(page, editor, 'details-zh')
    await page.evaluate(() => {
      window.__audit.settings.setLocale('en-US')
      window.__audit.settings.setFsTheme('firefly')
    })
    const english = page.getByRole('dialog', { name: 'Edit character' })
    await page.setViewportSize({ width: 320, height: 630 })
    await visible(page, english, 'narrow-en')
    await page.setViewportSize({ width: 1080, height: 900 })
    await visible(page, english, 'desktop-en')
    await button(english, 'Save').click()
    await english.waitFor({ state: 'hidden' })
    const saved = await storedRole(page)
    assert.equal(saved.name, '林悦然')
    assert.deepEqual(saved.aliases, ['林悦', '小悦', '悦悦', '悦儿', '小林'])
  })
}
