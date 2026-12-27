import assert from 'node:assert/strict'

const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const editor = (page) => page.getByRole('dialog').filter({ has: page.locator('[data-settings-page="personaEdit"]') })
const library = (page) => page.locator('[data-settings-page="personas"]')
const open = async (page) => {
  await page.evaluate(() => window.__audit.settingsDialog.openSettings('personas'))
  await library(page).waitFor()
}
const picker = (page) => page.locator('[data-persona-picker]')
const snapshot = async (page, label, target = library(page)) => {
  await target.waitFor()
  await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  })
  await target.evaluate((el) => Promise.all((el.closest('[role=dialog]') ?? el).getAnimations({ subtree: true })
    .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
    .map((animation) => animation.finished.catch(() => {}))))
  await page.waitForFunction((el) => {
    const bounds = el.getBoundingClientRect()
    return bounds.left >= -1 && bounds.right <= innerWidth + 1
  }, await target.elementHandle())
  assert.ok(await target.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), label)
  if (process.env.FREESEEK_PERSONA_PREVIEWS) {
    await page.mouse.move(0, 0)
    await page.screenshot({ path: 'tmp/regression/persona-' + label + '.png', animations: 'disabled' })
  }
}

export async function runPersonaCases(run) {
  await run('Persona picker uses a temporary choice for one conversation and preserves snapshots', async (page) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.evaluate(() => {
      const a = window.__audit
      a.settings.setApiKey('synthetic-persona-key')
      a.personas.addPersona('旅行搭子', '按天安排行程，每天推荐两三个地方。')
      a.personas.addPersona('英语陪练', '用简短的日常英语和我聊天。')
    })
    if (process.env.FREESEEK_PERSONA_PREVIEWS) {
      await page.waitForTimeout(900)
    }
    await snapshot(page, 'home-zh', picker(page))
    assert.equal(await picker(page).locator('svg').count(), 1)
    await picker(page).click()
    await button(page, '仅本次对话').click()
    await snapshot(page, 'picker-zh', page.getByTestId('option-panel'))
    await page.getByRole('option', { name: /旅行搭子/ }).click()
    assert.match(await picker(page).innerText(), /旅行搭子/)
    const result = await page.evaluate(async () => {
      const a = window.__audit
      const systems = []
      window.fetch = async (_, init) => {
        const body = JSON.parse(init.body)
        if (body.system) systems.push(body.system)
        return a.response('行程已准备好')
      }
      const send = async (id, text) => {
        a.drafts.setDraftText(id, text)
        await a.store.sendMessage(id)
        await a.waitIdle()
      }
      const draft = a.store.useChatStore.getState().draftPersonaId
      await send(null, '第一次去杭州')
      const id = a.store.useChatStore.getState().activeId
      a.personas.updatePersona(draft, '我的旅行搭子', '现在只推荐一个地方。')
      await send(id, '第二天呢')
      const role = a.store.useChatStore.getState().sessionCache[id].persona
      a.store.newChat()
      await send(null, '新问题')
      const state = a.store.useChatStore.getState()
      return { systems, name: role.name, next: state.sessionCache[state.activeId].persona ?? null,
        defaultId: a.personas.usePersonas.getState().defaultId }
    })
    assert.equal(result.name, '旅行搭子')
    assert.equal(result.defaultId, 'builtin-default')
    assert.equal(result.next, null)
    assert.ok(result.systems.filter((system) => system.includes('按天安排行程')).length >= 2)
    assert.doesNotMatch(result.systems.at(-1), /按天安排行程|现在只推荐/)
  })

  await run('Persona library previews a template, makes a copy and returns to the correct screen', async (page) => {
    await page.setViewportSize({ width: 384, height: 810 })
    await picker(page).click()
    await button(page, '管理人设').click()
    await snapshot(page, 'library-zh')
    await button(library(page), '查看写作助手').click()
    await snapshot(page, 'template-zh', editor(page))
    await button(editor(page), '复制并编辑').click()
    assert.match(await page.locator('#persona-prompt').inputValue(), /润色/)
    await page.locator('#persona-name').fill('我的写作教练')
    await editor(page).getByRole('switch').click()
    await snapshot(page, 'copy-zh', editor(page))
    await button(editor(page), '保存').click()
    await button(library(page), '编辑我的写作教练').waitFor()
    await snapshot(page, 'personal-zh')
    await button(page, '返回').click()
    await library(page).waitFor({ state: 'hidden' })
    await snapshot(page, 'home-custom-zh', picker(page))
    assert.equal(await picker(page).innerText(), '我的写作教练')
    assert.ok(await picker(page).locator('span').last().evaluate(
      (el) => el.scrollWidth <= el.clientWidth && el.clientWidth > 0
    ))
    assert.equal(await page.evaluate(() => {
      const a = window.__audit.personas
      return a.activePersona().name
    }), '我的写作教练')
  })

  await run('Persona editor prevents blank instructions and duplicate names, keeping text on a storage failure', async (page) => {
    await page.setViewportSize({ width: 360, height: 740 })
    await open(page)
    await button(page, '新建人设').click()
    await page.locator('#persona-name').fill('写作助手')
    await page.locator('#persona-prompt').fill('  ')
    const save = button(editor(page), '保存')
    assert.ok(await save.isDisabled())
    await button(editor(page), '填入示例').click()
    await save.click()
    await editor(page).getByRole('alert').filter({ hasText: '已经有这个名字' }).waitFor()
    await page.locator('#persona-name').fill('旅行搭子')
    await editor(page).getByRole('switch').click()
    await page.evaluate(() => {
      const p = Storage.prototype
      const original = p.setItem
      p.setItem = function (key, value) {
        if (key === 'freeseek:default-persona') {
          p.setItem = original
          throw new DOMException('fixture', 'QuotaExceededError')
        }
        return original.call(this, key, value)
      }
    })
    await save.click()
    await editor(page).getByRole('alert').filter({ hasText: '本机存储' }).waitFor()
    assert.equal(await page.evaluate(() => localStorage.getItem('freeseek:personas')), null)
    assert.match(await page.locator('#persona-prompt').inputValue(), /旅行搭子/)
    await save.click()
    await library(page).waitFor()
    await button(page, '旅行搭子的更多操作').click()
    await page.getByRole('menuitem', { name: '删除' }).click()
    const confirm = page.getByRole('dialog', { name: '删除人设？' })
    assert.match(await confirm.innerText(), /默认助手/)
    await button(confirm, '删除').click()
    await confirm.waitFor({ state: 'detached' })
    assert.equal(await page.evaluate(() => window.__audit.personas.activePersona()), null)
  })

  await run('Persona import keeps different instructions, skips duplicates and rejects invalid batches atomically', async (page) => {
    const result = await page.evaluate(async () => {
      const a = window.__audit.personas
      const add = (records) => a.importPersonas(new File(['\uFEFF' + JSON.stringify(records)], 'test.json'))
      const id = a.addPersona('旅行搭子', '原有提示词', true)
      const rows = [{ name: '旅行搭子', prompt: '另一份' }, { name: '旅行搭子', prompt: '原有提示词' }]
      const counts = [await add(rows), await add(rows)]
      let error
      try { await add([{ name: 'first', prompt: 'one' }, { name: 'empty', prompt: ' ' }]) }
      catch (reason) { error = reason.reason }
      const { personas } = JSON.parse(await a.exportPersonas().blob.text())
      return { counts, error, personas, same: a.usePersonas.getState().defaultId === id }
    })
    assert.deepEqual(result, {
      counts: [1, 0], error: 'blank', same: true, personas: [
        { name: '旅行搭子', prompt: '原有提示词' }, { name: '旅行搭子 (2)', prompt: '另一份' },
      ],
    })
  })

  await run('Persona picker changes only the current chat and preserves the previous prompt for continuation', async (page) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures
      a.personas.addPersona('校对助手', '只标出错别字。')
      await a.seed([f.session({
        id: 'proof', title: '检查文章', persona: { name: '旧版', prompt: '以前的要求' },
        messages: [f.user('u1', '帮我校对'), f.assistant('a1', '第一句')],
      })])
    })
    await page.getByRole('heading', { name: /检查文章/ }).getByRole('button').press('Shift+F10')
    const modal = page.getByRole('dialog', { name: '对话助手' })
    await modal.locator('[data-persona-picker]').click()
    const panel = page.getByTestId('option-panel')
    await snapshot(page, 'switch-zh', panel)
    const popup = await panel.boundingBox()
    const trigger = await picker(page).boundingBox()
    assert.ok(popup.height >= 290 && popup.y + popup.height <= trigger.y + 1)
    await page.getByRole('option', { name: /校对助手/ }).click()
    await snapshot(page, 'current-zh', modal)
    const saved = await page.evaluate(() => {
      const a = window.__audit
      const session = a.store.useChatStore.getState().sessionCache.proof
      return [session.persona.name, session.messages.at(-1).systemPrompt, a.personas.activePersona()]
    })
    assert.deepEqual(saved, ['校对助手', '以前的要求', null])
  })

  await run('Persona menu follows a dialog that is still sliding in when tapped', async (page) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures
      await a.seed([f.session({
        id: 'moving-picker', title: '快速切换',
        messages: [f.user('question', '你好'), f.assistant('answer', '你好')],
      })])
    })
    // Hold the real entrance transition at its first frame. A normal Playwright
    // click waits for stability and would miss a tap during that transition.
    await page.addStyleTag({ content: '[aria-modal="true"] { transition-duration: 0s, 10s !important }' })
    await page.getByRole('heading', { name: /快速切换/ }).getByRole('button').press('Shift+F10')
    const dialog = page.getByRole('dialog', { name: '对话助手' })
    const trigger = dialog.locator('[data-persona-picker]')
    const start = await trigger.evaluate((button) => {
      const surface = button.closest('[aria-modal="true"]')
      const slide = surface.getAnimations().find((item) => item.transitionProperty === 'transform')
      if (!slide) throw new Error('Expected the dialog entrance transition')
      slide.pause()
      slide.currentTime = 0
      button.click()
      return button.getBoundingClientRect().top
    })
    const panel = page.getByTestId('option-panel')
    await snapshot(page, 'switch-early', panel)
    await dialog.evaluate((el) => {
      for (const animation of el.getAnimations()) animation.finish()
    })
    await page.waitForFunction(() => {
      const anchor = document.querySelector('[data-persona-picker]').getBoundingClientRect()
      const menu = document.querySelector('[data-testid="option-panel"]').getBoundingClientRect()
      return Math.abs(anchor.top - menu.bottom - 7) <= 1
    }, null, { timeout: 2000 })
    assert.ok(start - (await trigger.boundingBox()).y > 7)
  })

  await run('Persona picker shows selected Agents and never applies a chat persona to a task', async (page) => {
    await page.evaluate(async () => {
      const a = window.__audit
      const agent = await a.assistantLibrary.saveAgent({
        name: '校对专员', prompt: '核对标点', model: null, search: false, attachments: true, memory: 'private',
      })
      a.store.setSessionAgent(null, { id: agent.id, name: agent.name })
      a.settings.setAskChatMode(true)
    })
    assert.match(await picker(page).innerText(), /校对专员/)
    await picker(page).click()
    await page.getByRole('option', { name: /翻译专家/ }).click()
    assert.equal(await page.evaluate(() => window.__audit.store.useChatStore.getState().draftAgent), null)
    const result = await page.evaluate(async () => {
      const a = window.__audit
      await a.seed([a.fixtures.session({ id: 'working', mode: 'agent', messages: [] })])
      return a.store.setSessionPersona('working', { name: '校对', prompt: '检查标点' })
    })
    assert.equal(result, false)
  })

  await run('Persona storage protects newer copies and does not rewrite the library to change a default', async (page) => {
    const result = await page.evaluate(() => {
      const a = window.__audit.personas
      const first = a.addPersona('自己的助手', '按条目回答')
      const original = Storage.prototype.setItem
      let writes = 0
      Storage.prototype.setItem = function (key, value) {
        if (key === 'freeseek:personas') writes++
        return original.call(this, key, value)
      }
      a.setDefaultPersona(first)
      Storage.prototype.setItem = original
      const other = JSON.stringify([{ id: 'other', name: '另一份', prompt: '不同版本' }])
      localStorage.setItem('freeseek:personas', other)
      let blocked
      try { a.updatePersona(first, '改名', '只写结论') } catch (error) { blocked = error.reason }
      return [writes, blocked, localStorage.getItem('freeseek:personas') === other, a.activePersona().name]
    })
    assert.deepEqual(result, [0, 'changed', true, '自己的助手'])
  })

  await run('Persona switching waits for queued sends and leaves a failed save recoverable', async (page) => {
    const busy = await page.evaluate(async () => {
      const a = window.__audit
      await a.seed([a.fixtures.session({ id: 'queue', messages: [], persona: { name: '原设定', prompt: '一' } })])
      const state = a.store.useChatStore
      state.setState({ sendQueues: new Map([['queue', { saved: { items: [{ id: 'pending' }] } }]]) })
      const changed = a.store.setSessionPersona('queue', { name: '新设定', prompt: '二' })
      state.setState({ sendQueues: new Map() })
      return [changed, state.getState().sessionCache.queue.persona.name]
    })
    assert.deepEqual(busy, [false, '原设定'])
    await page.evaluate(() => {
      const a = window.__audit
      a.store.newChat()
      const original = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (key === 'freeseek:default-persona') throw new DOMException('fixture', 'QuotaExceededError')
        return original.call(this, key, value)
      }
    })
    await picker(page).click()
    const entry = page.getByRole('option', { name: /翻译专家/ })
    await entry.click()
    await page.getByTestId('option-panel').getByRole('alert').filter({ hasText: '保存失败' }).waitFor()
    await button(page, '仅本次对话').click()
    await entry.click()
    assert.match(await picker(page).innerText(), /翻译专家/)
    assert.equal(await page.evaluate(() => window.__audit.personas.activePersona()), null)
  })

  await run('Persona search survives editing and includes instructions and localized presets', async (page) => {
    await page.evaluate(() => {
      const a = window.__audit
      for (let i = 0; i < 60; i++) a.personas.addPersona('角色 ' + i, '练习用代号 ' + (1000 + i))
    })
    await picker(page).click()
    await page.getByRole('searchbox', { name: '筛选选项' }).fill('代号 1059')
    await page.getByRole('option', { name: /角色 59/ }).click()
    assert.match(await picker(page).innerText(), /角色 59/)
    await open(page)
    await library(page).getByRole('searchbox').fill('代号 1059')
    await button(page, '编辑角色 59').click()
    await button(editor(page), '取消').click()
    assert.equal(await library(page).getByRole('searchbox').inputValue(), '代号 1059')
    await button(page, '清空搜索').click()
    assert.equal(await library(page).getByRole('searchbox').inputValue(), '')
    await page.evaluate(() => window.__audit.settings.setLocale('en-US'))
    await library(page).getByRole('searchbox').fill('Polish a draft')
    await button(library(page), 'View Writing assistant').waitFor()
  })

  await run('Persona screens fit narrow dark and wide English layouts with large fonts and long names', async (page) => {
    await page.setViewportSize({ width: 320, height: 640 })
    await page.evaluate(() => {
      const a = window.__audit
      a.settings.setFontScale(1.25)
      a.settings.setThemePreference('dark')
      a.settings.setFsTheme('dusk')
      a.personas.addPersona('写作与校对'.repeat(15), '一段较长的提示词'.repeat(100), true)
    })
    await snapshot(page, 'narrow-home-zh', picker(page))
    await open(page)
    await snapshot(page, 'narrow-zh')
    await button(page, '新建人设').click()
    await snapshot(page, 'narrow-edit-zh', editor(page))
    await page.locator('#persona-name').fill('旅行搭子')
    await button(page, '填入示例').click()
    await snapshot(page, 'narrow-example-zh', editor(page))
    await page.evaluate(() => {
      const a = window.__audit
      a.settings.setLocale('en-US')
      a.settings.setFsTheme('firefly')
    })
    await snapshot(page, 'narrow-en', editor(page))
    await page.setViewportSize({ width: 1170, height: 830 })
    await snapshot(page, 'desktop-en', editor(page))
    await button(editor(page), 'Save').click()
    await snapshot(page, 'desktop-library-en')
    await page.evaluate(() => {
      const a = window.__audit
      a.settings.setLocale('zh-CN')
      a.settings.setThemePreference('light')
      a.settings.setFsTheme('dawn')
      a.settings.setFontScale(1)
    })
    await snapshot(page, 'desktop-zh')
  })
}
