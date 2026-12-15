import assert from 'node:assert/strict'

const play = (page) => page.locator('[data-message-id="a1"]').getByRole('button', { name: '朗读', exact: true }).click()
const idle = (page) => page.waitForFunction(() => window.__audit.readAloud.useReadAloud.getState().status === 'idle')
const requests = (page) => page.evaluate(() => window.__ttsRequests)

export const runStoryPlaybackCases = async (run, { seedReply, named, chatRoute }) => {
  await run('Story playback keeps code and link targets out of live and replay synthesis', async (page) => {
    const answer = '打开[说明书](https://example.org/read(v1)?token=private)，再看**下一页**。\n\n~~~js\nlet secret = 1\n~~~'
    await seedReply(page, answer, [])
    await play(page)
    await idle(page)
    await chatRoute(page, [answer])
    await page.evaluate(() => {
      const a = window.__audit
      a.settings.setApiKey('test-story-chat')
      a.providers.selectModel({ providerId: 'deepseek', model: 'deepseek-flash' })
      a.store.setConversationRoleVoiceLive('rv-read', true)
    })
    const composer = page.getByTestId('chat-composer').locator('textarea')
    await composer.fill('继续')
    await composer.press('Enter')
    await page.waitForFunction(() => window.__ttsRequests.length >= 2)
    await idle(page)
    assert.deepEqual((await requests(page)).map((entry) => entry.text), Array(2).fill('打开说明书，再看下一页。'))
  })

  await run('Story playback never submits a code-only answer through the fallback', async (page) => {
    await seedReply(page, '~~~javascript\nconst privateCode = 42\n~~~', [])
    await play(page)
    await idle(page)
    assert.deepEqual(await requests(page), [])
    await page.getByText('这条回复没有适合朗读的正文。', { exact: true }).waitFor()
  })

  await run('Story playback uses a manually chosen narrator in unmarked paragraphs', async (page) => {
    await seedReply(page, '雨停了。\n\n⟦林悦⟧走吧。\n\n⟦旁白⟧她抬起头。', [
      named('n', '旁白', { preset: '冰糖', source: 'user', importance: 'supporting' }), named('d', '林悦'),
    ])
    await play(page)
    await idle(page)
    assert.deepEqual((await requests(page)).map((entry) => entry.voice), ['冰糖', '茉莉', '冰糖'])
  })

  await run('Story playback separates same-gender Gemini leads and matches their previews', async (page) => {
    await seedReply(page, '⟦小夏⟧你好。\n\n⟦小秋⟧你好。\n\n⟦小冬⟧你好。\n\n⟦小夏⟧再见！',
      ['小夏', '小秋', '小冬'].map((name, index) => named('s' + index, name, { voiceGender: 'female' })))
    const calls = []
    await page.route('https://generativelanguage.googleapis.com/**', async (route) => {
      const { generationConfig } = route.request().postDataJSON()
      calls.push(generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName)
      const inlineData = { mimeType: 'audio/l16;rate=24000', data: Buffer.alloc(4800).toString('base64') }
      await route.fulfill({ json: { candidates: [{ finishReason: 'STOP', content: { parts: [{ inlineData }] } }] } })
    })
    await page.evaluate(() => {
      const a = window.__audit
      const { gemini } = a.settings.useSettings.getState().roleVoice
      a.settings.setRoleVoice({ source: 'gemini', gemini: { ...gemini, apiKey: 'test-voices' } })
    })
    await play(page)
    await idle(page)
    assert.equal(new Set(calls).size, 3)
    assert.equal(calls[0], calls[3])
    await page.locator('[data-role-voice-trigger]').click()
    const list = page.getByTestId('role-voice-list')
    for (const [index, name] of ['小夏', '小秋', '小冬'].entries()) {
      const row = list.getByRole('listitem').filter({ hasText: name })
      assert.ok((await row.innerText()).includes(calls[index]))
      await row.getByRole('button').first().click()
      await idle(page)
      assert.equal(calls.at(-1), calls[index])
    }
  })

  await run('Story playback keeps a missing MiMo sample recoverable without skipping dialogue', async (page) => {
    await seedReply(page, '⟦小夏⟧你先听我说。\n\n⟦小秋⟧你说吧。\n\n⟦小夏⟧再见。', [
      named('a', '小夏', { preset: undefined, source: 'user', description: '清亮女声',
        voiceSample: { id: 'missing-test-voice', size: 1024 } }), named('b', '小秋'),
    ])
    await play(page)
    await page.getByRole('alert').filter({ hasText: '找不到这段试音' }).waitFor()
    assert.equal((await requests(page)).length, 0)
    await page.getByRole('button', { name: '本次按描述朗读' }).click()
    await idle(page)
    assert.deepEqual((await requests(page)).map((entry) => entry.text), ['你先听我说。', '你说吧。', '再见。'])
    assert.equal(await page.evaluate(() =>
      window.__audit.store.useChatStore.getState().sessionCache['rv-read'].voiceRoles[0].voiceSample.id
    ), 'missing-test-voice')
  })

  await run('Story playback keeps the live switch discoverable before any character appears', async (page) => {
    await seedReply(page, '一段普通回复。', [])
    const trigger = page.locator('[data-role-voice-trigger]')
    await trigger.click()
    const panel = page.getByTestId('role-voice-list')
    await panel.getByText(/还没有角色/).waitFor()
    const live = panel.getByRole('switch', { name: '边生成边朗读' })
    await live.click()
    await panel.getByText(/点停止只会停下当前这条/).waitFor()
    assert.ok(await page.evaluate(() => window.__audit.store.useChatStore.getState().sessionCache['rv-read'].roleVoiceLive))
    await live.click()
    assert.equal(await live.getAttribute('aria-checked'), 'false')
    assert.equal((await requests(page)).length, 0)
  })

  await run('Story playback cancels a pending line when a saved speech connection is removed', async (page) => {
    await seedReply(page, '⟦青衣⟧你好。\n\n⟦青衣⟧再见。', [named('a', '青衣')])
    await page.evaluate(() => {
      window.abortCount = 0
      const original = window.fetch
      window.fetch = (url, init) => {
        if (!String(url).includes('xiaomimimo.com')) return original(url, init)
        window.sentLine = true
        return new Promise((_, reject) => init.signal.addEventListener('abort', () => {
          window.abortCount++
          reject(init.signal.reason)
        }))
      }
    })
    await play(page)
    await page.waitForFunction(() => window.sentLine)
    const stopped = await page.evaluate(() => {
      const a = window.__audit
      a.providers.removeProvider(a.providers.useProviders.getState().profiles[0].id)
      return [window.abortCount, a.readAloud.useReadAloud.getState().status]
    })
    assert.deepEqual(stopped, [1, 'idle'])
  })

  await run('Story playback sends authorization problems to the speech settings and returns to the chat', async (page) => {
    await seedReply(page, '⟦青衣⟧你好。', [named('a', '青衣')])
    await page.evaluate(() => {
      const original = window.fetch
      window.fetch = (url, init) => String(url).includes('xiaomimimo.com')
        ? Promise.resolve(new Response('{}', { status: 401 })) : original(url, init)
    })
    await play(page)
    await page.getByRole('button', { name: '检查配音设置' }).click()
    const settings = page.locator('[data-settings-page=chatSpeech]')
    await settings.waitFor()
    await idle(page)
    await page.getByRole('button', { name: '返回', exact: true }).click()
    await settings.waitFor({ state: 'hidden' })
    await page.locator('[data-message-id="a1"]').waitFor()
    assert.equal(await page.locator('[data-settings-page]').count(), 0)
  })

  await run('Story playback separates pasted aliases, detects conflicts and follows them on replay', async (page) => {
    await seedReply(page, '⟦小林⟧听得见吗？\n\n⟦悦悦⟧再试一次。', [
      named('a', '林悦', { preset: '冰糖' }), named('b', '陈青'),
    ])
    await page.locator('[data-role-voice-trigger]').click()
    await page.getByRole('button', { name: '编辑 林悦 的声音' }).click()
    const editor = page.getByRole('dialog', { name: '编辑角色' })
    await editor.getByRole('button', { name: '角色资料' }).click()
    const alias = editor.getByLabel('添加别名')
    await alias.fill('悦悦、陈青，小林,悦悦')
    await alias.press('Enter')
    await editor.getByRole('button', { name: '保存', exact: true }).click()
    await editor.getByRole('alert').filter({ hasText: '已被其他角色使用' }).waitFor()
    await editor.getByRole('button', { name: /陈青/ }).click()
    await editor.getByRole('button', { name: '保存', exact: true }).click()
    await editor.waitFor({ state: 'hidden' })
    await page.getByTestId('role-voice-list').waitFor()
    await page.keyboard.press('Escape')
    const role = await page.evaluate(async () => (await window.__audit.db.loadSession('rv-read')).voiceRoles[0])
    assert.deepEqual(role.aliases, ['悦悦', '小林'])
    await play(page)
    await idle(page)
    assert.deepEqual((await requests(page)).map((entry) => entry.voice), ['冰糖', '冰糖'])
  })

  await run('Story playback does not merge conflicting genders on a fuzzy name match or store refused speakers', async (page) => {
    const result = await page.evaluate((lead) => {
      const a = window.__audit
      const text = '「说话人：小雨｜声线：男声｜音色：白桦｜重要性：主角」\n你好。'
      const cast = a.roleMarkers.parseRoleMarkers(text, [lead])
      const session = a.fixtures.session({ id: 'rejected', voiceRoles: [lead], messages: [] })
      const rejected = { ...a.fixtures.assistant('rejected-a', text), status: 'done', stopReason: 'refusal' }
      const next = a.roleVoiceBridge.withReplyRoles(session, rejected, { ...a.settings.useSettings.getState().roleVoice, enabled: true })
      return [cast.newRoles[0]?.voiceGender, cast.newRoles[0]?.preset, session === next]
    }, named('f', '林小雨', { voiceGender: 'female' }))
    assert.deepEqual(result, ['male', '白桦', true])
  })

  await run('Story playback finds a folded extra by alias and keeps the filter after editing', async (page) => {
    await page.setViewportSize({ width: 340, height: 660 })
    const cast = Array.from({ length: 24 }, (_, index) => named('support-' + index, '旅客' + (index + 1), {
      importance: index > 3 ? 'extra' : 'supporting', aliases: index === 22 ? ['老木匠'] : [],
    }))
    await seedReply(page, '窗外是连绵的雪山。', cast)
    await page.evaluate(() => window.__audit.settings.setFsTheme('dusk'))
    await page.locator('[data-role-voice-trigger]').click()
    const search = page.getByLabel('搜索角色名或别名')
    await search.fill('木匠')
    const panel = page.getByTestId('role-voice-list')
    assert.equal(await panel.getByRole('listitem').count(), 1)
    assert.match(await panel.innerText(), /旅客23/)
    if (process.env.FREESEEK_SPEECH_PREVIEWS) {
      await page.screenshot({ path: 'tmp/regression/story-search-zh.png', animations: 'disabled' })
    }
    await panel.getByRole('button', { name: '编辑 旅客23 的声音' }).click()
    await page.getByRole('dialog', { name: '编辑角色' }).getByRole('button', { name: '取消' }).click()
    await panel.waitFor()
    assert.equal(await search.inputValue(), '木匠')
    await search.fill('不存在的名字')
    await panel.getByText(/没找到角色/).waitFor()
    await page.getByRole('button', { name: '清空', exact: true }).click()
    assert.equal(await search.inputValue(), '')
    await panel.getByRole('button', { name: /其他角色 20 人/ }).waitFor()
  })

  await run('Story playback finishes split markers and links once without voicing code or query strings', async (page) => {
    await seedReply(page, '普通回复。', [
      named('n', '旁白', { preset: '冰糖', source: 'user', importance: 'supporting' }), named('yu', '林悦'),
    ])
    const status = await page.evaluate(async () => {
      const a = window.__audit
      const roleVoice = a.settings.useSettings.getState().roleVoice
      const profile = a.roleVoiceProfile.roleVoiceProfile(a.providers.useProviders.getState().profiles, roleVoice)
      const cast = a.store.useChatStore.getState().sessionCache['rv-read'].voiceRoles
      const reply = { ...a.fixtures.assistant('live-test', ''), status: 'streaming' }
      const failures = []
      const track = a.roleVoiceBridge.streamRoleVoice(reply, cast, roleVoice, profile, '旁白', (error) => failures.push(error.message))
      let text = ''
      for (const fragment of [
        '雨停了。\n「说话人：林', '悦｜语气：轻声」\n打开[小册子](https://example.org/lookup?',
        'secret=abc)，读第三页。', '\n~~~js\nconsole.log("private")\n~~~\n「说话人：旁', '白」\n一阵风吹来。', '故事结束',
      ]) {
        text += fragment
        track.update({ ...reply, blocks: [{ type: 'text', text }] })
        await new Promise((resolve) => setTimeout(resolve, 90))
      }
      track.update({ ...reply, status: 'done', blocks: [{ type: 'text', text }] })
      return failures
    })
    await idle(page)
    assert.deepEqual(status, [])
    assert.deepEqual((await requests(page)).map(({ voice, text }) => [voice, text]), [
      ['冰糖', '雨停了。'], ['茉莉', '打开小册子，读第三页。'], ['冰糖', '一阵风吹来。'], ['冰糖', '故事结束'],
    ])
  })

  await run('Story playback stops a long reply from the header without scrolling back', async (page) => {
    await page.setViewportSize({ width: 360, height: 760 })
    await seedReply(page, '⟦林悦⟧' + '沿着海岸一直走，前面是灯塔。'.repeat(38), [named('a', '林悦')])
    await page.evaluate(() => {
      const original = window.fetch
      window.fetch = (url, init) => {
        if (!String(url).includes('xiaomimimo.com')) return original(url, init)
        const audio = { choices: [{ message: { audio: { data: btoa('\0'.repeat(48000 * 10)) } } }] }
        return Promise.resolve(new Response(JSON.stringify(audio), { headers: { 'Content-Type': 'application/json' } }))
      }
    })
    await play(page)
    await page.waitForFunction(() => window.__audit.readAloud.useReadAloud.getState().status === 'playing')
    await page.locator('[data-message-id="a1"]').evaluate((el) => el.scrollIntoView({ block: 'end' }))
    await page.locator('[data-role-voice-trigger]').click()
    const panel = page.getByTestId('role-voice-list')
    await panel.getByRole('button', { name: '暂停朗读', exact: true }).click()
    if (process.env.FREESEEK_SPEECH_PREVIEWS) {
      await page.screenshot({ path: 'tmp/regression/story-player-zh.png', animations: 'disabled' })
    }
    await panel.getByRole('button', { name: '继续朗读', exact: true }).click()
    await panel.getByRole('button', { name: '停止朗读', exact: true }).click()
    await idle(page)
  })
}
