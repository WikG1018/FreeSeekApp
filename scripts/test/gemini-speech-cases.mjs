import assert from 'node:assert/strict'

const key = 'test-google-speech-fixture'
const base = 'https://generativelanguage.googleapis.com/v1beta'
const raw = { mimeType: 'audio/L16;codec=pcm;rate=24000', data: Buffer.alloc(4800).toString('base64') }
const wave = (rate = 24000) => {
  const wav = Buffer.alloc(44 + 4800)
  wav.write('RIFF')
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(rate, 24)
  wav.writeUInt32LE(rate * 2, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(4800, 40)
  return { mimeType: 'audio/wav', data: wav.toString('base64') }
}
const audio = (...clips) => ({
  candidates: [{ finishReason: 'STOP', content: { parts: clips.map((inlineData) => ({ inlineData })) } }],
})
const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const choose = async (page, scope, name, option) => {
  await button(scope, name).click()
  await page.getByRole('option', { name: option }).click()
}
const listen = async (page, response = () => audio(wave())) => {
  const requests = []
  await page.route('https://generativelanguage.googleapis.com/**', async (route) => {
    const request = route.request()
    requests.push({ body: request.postDataJSON(), url: request.url(), headers: request.headers() })
    const reply = response(requests.length)
    await route.fulfill({ headers: { 'access-control-allow-origin': '*' },
      status: reply.status ?? 200, json: reply })
  })
  return requests
}
const idle = (page) => page.waitForFunction(() => window.__audit.readAloud.useReadAloud.getState().status === 'idle')
const voice = (request) => request.body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName
const part = (request) => request.body.contents[0].parts[0]
const setup = (page, characters) => page.evaluate(({ apiKey, characters }) => {
  const a = window.__audit
  a.settings.setApiKey(null)
  const settings = a.settings.useSettings.getState().roleVoice
  a.settings.setRoleVoice({
    plainSource: 'gemini', source: 'gemini', enabled: characters, gemini: { ...settings.gemini, apiKey },
  })
}, { apiKey: key, characters })

export const runGeminiSpeechCases = async (run, { seedReply, named, chatRoute }) => {
  await run('Gemini TTS keeps the lead voice when shared extras arrive and after reload', async (page) => {
    const requests = await listen(page)
    const lead = named('lead', '阿莫', { preset: '苏打', voiceGender: 'male' })
    const line = '「说话人：阿莫」\n他来了。'
    await seedReply(page, line, [lead])
    await setup(page, true)
    const play = async () => {
      await button(page.locator('[data-message-id="a1"]'), '朗读').click()
      await idle(page)
    }
    await play()
    const extra = { importance: 'extra', preset: '苏打', voiceGender: 'male' }
    await seedReply(page, line + '\n「说话人：店员」\n欢迎。\n「说话人：邻居」\n你好。', [
      lead, named('extra1', '店员', extra), named('extra2', '邻居', extra),
    ])
    await play()
    assert.equal(requests.length, 4)
    assert.equal(voice(requests[1]), voice(requests[0]))
    assert.notEqual(voice(requests[2]), voice(requests[1]))
    assert.equal(voice(requests[2]), voice(requests[3]))
    await page.reload()
    await page.waitForFunction(() => window.__audit?.store.useChatStore.getState().ready)
    await page.evaluate(() => window.__audit.store.selectSession('rv-read'))
    await play()
    assert.deepEqual(requests.slice(4).map(voice), requests.slice(1, 4).map(voice))
  })

  await run('Gemini TTS setup previews and reads with a separate key without a DeepSeek key', async (page) => {
    await page.setViewportSize({ width: 360, height: 780 })
    const requests = await listen(page, () => audio(wave(), raw))
    await seedReply(page, '先读**这句话**。\n\n~~~js\nprivateCode()\n~~~\n再读[链接名](https://example.org)。', [])
    await page.evaluate(() => {
      const a = window.__audit
      a.settings.setApiKey(null)
      a.settings.setRoleVoice({ enabled: false })
      a.settingsDialog.openSettings('chat')
      window.sampleCounts = []
      window.AudioContext = class extends window.AudioContext {
        createBuffer(channels, length, rate) {
          window.sampleCounts.push([channels, length, rate])
          return super.createBuffer(channels, length, rate)
        }
      }
    })
    const chat = page.locator('[data-settings-page="chat"]')
    await choose(page, chat, '朗读服务', /Google Gemini/)
    const speech = page.locator('[data-settings-page="plainSpeech"]')
    const input = speech.getByLabel('Gemini API 密钥', { exact: true })
    assert.equal(await input.getAttribute('type'), 'password')
    await input.fill(key)
    await choose(page, speech, '语音模型', /Flash-Lite/)
    await choose(page, speech, '朗读音色', /Sulafat/)
    if (process.env.FREESEEK_SPEECH_PREVIEWS) {
      await page.getByTestId('settings-scroll').evaluate((element) => { element.scrollTop = 0 })
      await page.screenshot({ path: 'tmp/regression/gemini-speech-zh.png', animations: 'disabled' })
    }
    await speech.getByRole('button', { name: /^试听\s*Sulafat/ }).click()
    await idle(page)
    assert.equal(requests.length, 1)
    assert.equal(requests[0].url, base + '/models/gemini-3.8-flash-lite-tts:generateContent')
    assert.equal(requests[0].headers['x-goog-api-key'], key)
    assert.equal(requests[0].headers.authorization, undefined)
    assert.equal(voice(requests[0]), 'Sulafat')
    assert.deepEqual(requests[0].body.generationConfig.responseModalities, ['AUDIO'])
    assert.equal(requests[0].body.messages, undefined)
    assert.deepEqual(await page.evaluate(() => window.sampleCounts), [[1, 2400, 24000], [1, 2400, 24000]])
    await button(speech, '保存并使用 Gemini').click()
    await chat.locator('[data-settings-target="plainSpeech"]').waitFor()
    await page.evaluate(() => window.__audit.settingsDialog.closeSettings())
    await button(page.locator('[data-message-id="a1"]'), '朗读').click()
    await idle(page)
    assert.equal(requests.length, 2)
    assert.equal(voice(requests[1]), 'Sulafat')
    assert.match(part(requests[1]).text, /先读这句话。\s+再读链接名。/)
    assert.doesNotMatch(part(requests[1]).text, /privateCode|example\.org/)
    assert.equal(await page.evaluate(() => window.__ttsRequests.length), 0)
    await page.reload()
    await page.waitForFunction(() => window.__audit?.store.useChatStore.getState().ready)
    assert.deepEqual(await page.evaluate(() => {
      const { roleVoice } = window.__audit.settings.useSettings.getState()
      return [roleVoice.plainSource, roleVoice.gemini.voice, roleVoice.source, roleVoice.enabled]
    }), ['gemini', 'Sulafat', 'follow', false])
    await page.evaluate(() => window.__audit.settingsDialog.openSettings('plainSpeech'))
    await input.fill('')
    await button(speech, '移除 Gemini 语音密钥').click()
    await speech.waitFor({ state: 'hidden' })
    assert.equal(await page.evaluate(() => window.__audit.settings.useSettings.getState().roleVoice.gemini.apiKey), '')
    assert.equal(await page.evaluate(() => window.__audit.providers.useProviders.getState().profiles[0].apiKey), 'sk-test-mimo')
  })

  await run('Gemini TTS reuses only a chosen official key and never falls back after removal', async (page) => {
    const requests = await listen(page)
    await seedReply(page, '别把我的文字交给其他服务。', [])
    await page.evaluate(({ base, key }) => {
      const a = window.__audit
      const save = (name, url, apiKey) => a.providers.saveProvider({
        ...a.providers.emptyProfile(), name, url, protocol: 'gemini', apiKey,
        headers: { 'x-chat-only': 'private-chat-header' }, extraBody: { temperature: 0.7 },
        model: 'gemini-chat', models: ['gemini-chat'],
      })
      window.savedSpeech = save('我的谷歌', base, key)
      save('其他网关', 'https://example.org/v1beta', 'gateway-only')
      a.settings.setApiKey('other-service')
      a.settings.setRoleVoice({ source: 'follow', enabled: true })
      a.settingsDialog.openSettings('chatSpeech')
    }, { base, key })
    const speech = page.locator('[data-settings-page="chatSpeech"]')
    await choose(page, speech, '连接方式', /Google Gemini/)
    await button(speech, 'Gemini 密钥来源').click()
    assert.equal(await page.getByRole('option', { name: /其他网关/ }).count(), 0)
    await page.getByRole('option', { name: '我的谷歌' }).click()
    assert.equal(await speech.locator('input[type=password]').count(), 0)
    if (process.env.FREESEEK_SPEECH_PREVIEWS) {
      await page.screenshot({ path: 'tmp/regression/gemini-role-service-zh.png', animations: 'disabled' })
    }
    await speech.getByRole('button', { name: /^试听旁白\s*Charon/ }).click()
    await idle(page)
    assert.equal(requests[0].headers['x-goog-api-key'], key)
    assert.equal(requests[0].headers['x-chat-only'], undefined)
    assert.equal(requests[0].body.temperature, undefined)
    await button(speech, '保存配音设置').click()
    await speech.waitFor({ state: 'hidden' })
    await page.evaluate(() => window.__audit.settingsDialog.closeSettings())
    assert.equal(await page.evaluate(() => {
      const a = window.__audit
      a.providers.removeProvider(window.savedSpeech.id)
      return localStorage.getItem('freeseek:role-voice').includes(window.savedSpeech.apiKey)
    }), false)
    await button(page.locator('[data-message-id="a1"]'), '朗读').click()
    await speech.waitFor()
    await speech.getByText('请重新选择 Google 连接或填写 Gemini 密钥。').waitFor()
    assert.equal(requests.length, 1)
    assert.equal(await page.evaluate(() => window.__ttsRequests.length), 0)
  })

  await run('Gemini TTS keeps three speakers distinct, preserves voice choices in a backup and ignores MiMo samples', async (page) => {
    const requests = await listen(page)
    await seedReply(page, [
      '「说话人：旁白｜语气：温柔」', '雨停了。',
      '「说话人：林悦｜语气：惊喜」', '快看彩虹！',
      '「说话人：阿川｜语气：轻声」', '我看到了。',
    ].join('\n'), [
      named('heroine', '林悦', { preset: undefined, voiceGender: 'female', description: '清亮的女声' }),
      named('lead', '阿川', { preset: '苏打', voiceGender: 'male' }),
    ])
    await setup(page, true)
    await page.locator('[data-role-voice-trigger]').click()
    await button(page, '编辑 林悦 的声音').click()
    const editor = page.getByRole('dialog', { name: '编辑角色' })
    assert.equal(await button(editor, '生成试音').count(), 0)
    await choose(page, editor, 'Gemini 音色', /Zephyr/)
    if (process.env.FREESEEK_SPEECH_PREVIEWS) {
      await page.screenshot({ path: 'tmp/regression/gemini-voice-editor-zh.png', animations: 'disabled' })
    }
    await button(editor, '保存').click()
    await editor.waitFor({ state: 'hidden' })
    await page.getByTestId('role-voice-list').waitFor()
    await page.keyboard.press('Escape')
    const restored = await page.evaluate(async () => {
      const a = window.__audit
      const session = await a.db.loadSession('rv-read')
      const zip = await a.exportArchive([session])
      await a.store.replaceHistory(async () => {
        await a.importArchive(new File([zip], 'gemini.zip', { type: 'application/zip' }), (id) => id)
      }, { allowEmpty: false })
      const result = await a.db.loadSession('rv-read')
      const role = result.voiceRoles.find((entry) => entry.name === '林悦')
      // An original sample can be missing locally. Gemini must never try to read it.
      role.voiceSample = { id: 'absent-mimo-sample', size: 2048 }
      await a.seed([result])
      a.store.selectSession(result.id)
      return [role.geminiVoice, role.description]
    })
    assert.deepEqual(restored, ['Zephyr', '清亮的女声'])
    await button(page.locator('[data-message-id="a1"]'), '朗读').click()
    await idle(page)
    assert.deepEqual(requests.map(voice), ['Charon', 'Zephyr', 'Puck'])
    assert.deepEqual(requests.map((req) => part(req).text), ['雨停了。', '快看彩虹！', '我看到了。'])
    assert.match(part(requests[1]).speechMetadata.style, /惊喜/)
    assert.doesNotMatch(JSON.stringify(requests), /voiceclone|data:audio|absent-mimo/)
  })

  await run('Gemini TTS long replies split without truncation and reject malformed or refused audio', async (page) => {
    const answer = '春风吹过田野。🌱'.repeat(57)
    const payloads = []
    const requests = await listen(page, () => payloads.shift() ?? audio(raw))
    await seedReply(page, answer, [])
    await setup(page, false)
    await button(page.locator('[data-message-id="a1"]'), '朗读').click()
    await idle(page)
    assert.ok(requests.length > 1)
    assert.equal(requests.map((req) => part(req).text).join(''), answer)
    assert.ok(requests.every((req) => req.url === base + '/models/gemini-3.8-flash-tts:generateContent'))
    const bad = [
      [audio(wave(8000)), 'ttsInvalidAudio'],
      [audio({ ...raw, data: '%%%=' }), 'ttsInvalidAudio'],
      [audio({ ...raw, mimeType: 'audio/mpeg' }), 'ttsInvalidAudio'],
      [{ candidates: [{ finishReason: 'SAFETY' }] }, 'ttsGeminiBlocked'],
      [{ candidates: [{ finishReason: 'MAX_TOKENS' }] }, 'ttsInterrupted'],
      [audio(), 'ttsNoAudio'],
      [{ status: 404 }, 'ttsGeminiModel'],
      [{ status: 403 }, 'ttsServiceDenied'],
      [{ status: 429 }, 'ttsGeminiQuota'],
    ]
    for (const [payload, expected] of bad) {
      payloads.push(payload)
      const message = await page.evaluate(() => new Promise((resolve) => {
        const a = window.__audit.readAloud
        a.toggleReadAloud('fixture', '只用于故障测试的朗读片段。', (e) => resolve(a.describeReadAloudError(e).key))
      }))
      assert.equal(message, expected)
    }
    const logs = await page.evaluate(async () => JSON.stringify(await window.__audit.diagnostics.readDiagnosticLogs()))
    assert.match(logs, /gemini\.synthesis/)
    assert.ok(!logs.includes(key) && !logs.includes('只用于故障测试'))
  })

  await run('Gemini TTS Android transport stops outstanding audio when changing replies', async (page) => {
    await setup(page, false)
    await page.evaluate(() => {
      const a = window.__audit.readAloud
      window.play = (id) => a.toggleReadAloud(id, '朗读测试。', (error) => window.audioErrors.push(error.name))
      window.play('first')
    })
    await page.waitForFunction(() => window.calls.length === 1)
    await page.evaluate(() => window.play('second'))
    await page.waitForFunction(() => window.calls.length === 2 && window.stops.includes(window.calls[0].id))
    await idle(page)
    const snapshot = await page.evaluate(() => ({ calls: window.calls, errors: window.audioErrors }))
    assert.deepEqual(snapshot.errors, [])
    assert.ok(snapshot.calls.every((req) => req.url === base + '/models/gemini-3.8-flash-tts:generateContent' &&
      req.headers['x-goog-api-key'] === key && req.waitForJson && req.method === 'POST'))
  }, (context) => context.addInitScript((payload) => {
    const pending = new Map()
    let sent = false
    window.calls = []
    window.stops = []
    window.audioErrors = []
    window.CapacitorCustomPlatform = { name: 'android' }
    window.Capacitor = {
      PluginHeaders: [{ name: 'CustomHttp', methods: ['start', 'read', 'cancel'].map((name) => ({ name, rtype: 'promise' })) }],
      nativePromise: async (plugin, method, args) => {
        if (plugin !== 'CustomHttp') return {}
        if (method === 'start') {
          window.calls.push(args)
          return { status: 200, contentType: 'application/json' }
        }
        if (method === 'cancel') {
          window.stops.push(args.id)
          pending.get(args.id)?.({ done: true })
          return {}
        }
        if (method === 'read') {
          if (args.id === window.calls[0].id) {
            return new Promise((resolve) => pending.set(args.id, resolve))
          }
          if (sent) return { done: true }
          sent = true
          return { data: btoa(JSON.stringify(payload)) }
        }
      },
    }
  }, audio(wave())))

  await run('Gemini TTS narrow dark settings keep provider keys separate and cancel an unsaved switch', async (page) => {
    await page.setViewportSize({ width: 320, height: 680 })
    await page.evaluate(() => {
      const a = window.__audit
      a.settings.setFsTheme('dusk')
      a.settings.setFontScale(1.25)
      a.settings.setRoleVoice({
        enabled: true, source: 'custom',
        custom: { url: 'https://example.org/v1', apiKey: 'test-mi-mo', model: '' },
      })
      a.settingsDialog.openSettings('chatSpeech')
    })
    const speech = page.locator('[data-settings-page="chatSpeech"]')
    await choose(page, speech, '连接方式', /Google Gemini/)
    const field = speech.getByLabel('Gemini API 密钥', { exact: true })
    assert.equal(await field.inputValue(), '')
    await field.fill(key)
    await button(speech, '旁白音色').click()
    assert.equal(await page.getByRole('option').count(), 30)
    await page.getByRole('option', { name: /Zubenelgenubi/ }).click()
    await button(speech, '旁白音色').scrollIntoViewIfNeeded()
    await page.waitForFunction(() => document.getAnimations().every((a) =>
      !Number.isFinite(a.effect?.getTiming().iterations) || a.playState !== 'running'))
    if (process.env.FREESEEK_SPEECH_PREVIEWS) {
      await page.screenshot({ path: 'tmp/regression/gemini-dark-zh.png', animations: 'disabled' })
    }
    assert.ok(await speech.evaluate((node) => node.scrollWidth <= node.clientWidth + 1))
    await choose(page, speech, '连接方式', /单独配置/)
    assert.equal(await speech.getByLabel('API 密钥', { exact: true }).inputValue(), 'test-mi-mo')
    await speech.getByLabel('服务地址').fill(base)
    await speech.getByRole('alert').filter({ hasText: 'Google Gemini' }).waitFor()
    await speech.getByLabel('API 密钥', { exact: true }).fill(key)
    assert.ok(await button(speech, '保存配音设置').isDisabled())
    assert.equal(await speech.getByRole('button', { name: /^试听旁白/ }).count(), 0)
    await button(page, '返回').click()
    await button(page, '放弃修改').click()
    assert.equal(await page.evaluate(() => window.__audit.settings.useSettings.getState().roleVoice.gemini.apiKey), '')
  })

  await run('Gemini TTS live and replay use the selected narrator', async (page) => {
    const requests = await listen(page)
    await seedReply(page, '昨天在下雨。', [named('lin', '林悦')])
    await setup(page, true)
    await chatRoute(page, ['今天天晴了。'])
    await page.evaluate(() => {
      const a = window.__audit
      a.settings.setApiKey('test-deepseek-chat-only')
      a.providers.selectModel({ providerId: 'deepseek', model: 'deepseek-flash' })
      a.store.setConversationRoleVoiceLive('rv-read', true)
    })
    const composer = page.getByTestId('chat-composer').locator('textarea')
    await composer.fill('那今天呢？')
    await composer.press('Enter')
    await page.getByText('今天天晴了。', { exact: true }).first().waitFor()
    await idle(page)
    await button(page, '朗读').last().click()
    await idle(page)
    assert.deepEqual(requests.map(voice), ['Charon', 'Charon'])
    assert.ok(requests.every((req) => part(req).text === '今天天晴了。' && req.headers['x-goog-api-key'] === key))
  })
}
