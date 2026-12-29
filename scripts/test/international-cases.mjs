import assert from 'node:assert/strict'
// Keep these independent of interface language. Users can type in any language at any time.
export const instructions = [
  [
    'zh-CN',
    '请不要联网',
    '不要上传图片',
    '请看第一张图片',
    '帮我找几张鲸鱼图片',
    '请记住，我喜欢简短回答',
    '请忘记我的名字',
    '密码是',
  ],
  [
    'en-US',
    'Do not search the web',
    'Never upload my photo',
    'Show the first photo',
    'Find pictures of whales',
    'Remember I prefer short answers',
    'Forget my name',
    'my password is',
  ],
  [
    'zh-TW',
    '請不要聯網',
    '請勿上傳圖片',
    '請看第一張圖片',
    '幫我找幾張鯨魚圖片',
    '請記住，我喜歡簡短回答',
    '請忘記我的名字',
    '密碼是',
  ],
  [
    'ja-JP',
    'ウェブ検索しないでください',
    '写真をアップロードしないで',
    '最初の画像を見て',
    'クジラの画像を探して',
    '短い回答が好きだと覚えておいて',
    '私の名前を忘れてください',
    'パスワードは',
  ],
  [
    'ko-KR',
    '웹 검색을 하지 마세요',
    '사진을 업로드하지 마세요',
    '첫 번째 이미지를 봐 주세요',
    '고래 사진을 찾아 주세요',
    '짧은 답변을 선호한다고 기억해 줘',
    '내 이름을 잊어 주세요',
    '비밀번호는',
  ],
  [
    'es-ES',
    'No busques en internet',
    'No subas imágenes',
    'Mira la primera imagen',
    'Busca fotos de ballenas',
    'Recuerda que prefiero respuestas breves',
    'Olvida mi nombre',
    'mi contraseña es',
  ],
  [
    'ru-RU',
    'Не ищи в интернете',
    'Не загружай фото',
    'Посмотри на первое фото',
    'Найди фотографии китов',
    'Запомни, я предпочитаю краткие ответы',
    'Забудь моё имя',
    'мой пароль',
  ],
  [
    'pt-BR',
    'Não pesquise na internet',
    'Não envie a foto',
    'Veja a primeira imagem',
    'Procure fotos de baleias',
    'Lembre-se de que prefiro respostas curtas',
    'Esqueça meu nome',
    'minha senha é',
  ],
  [
    'fr-FR',
    'Ne cherche pas sur internet',
    'Ne téléverse pas ma photo',
    'Regarde la première image',
    'Cherche des photos de baleines',
    'Retiens que je préfère les réponses courtes',
    'Oublie mon nom',
    'mon mot de passe est',
  ],
  [
    'de-DE',
    'Suche nicht im Internet',
    'Bitte lade mein Bild nicht hoch',
    'Schau dir das erste Bild an',
    'Suche Bilder von Walen',
    'Merke dir, dass ich kurze Antworten bevorzuge',
    'Vergiss meinen Namen',
    'mein Passwort ist',
  ],
  [
    'id-ID',
    'Jangan cari di internet',
    'Jangan unggah foto',
    'Lihat gambar pertama',
    'Cari foto paus',
    'Ingat bahwa saya suka jawaban singkat',
    'Lupakan nama saya',
    'kata sandi saya',
  ],
  [
    'vi-VN',
    'Đừng tìm trên mạng',
    'Không tải ảnh lên',
    'Xem ảnh đầu tiên',
    'Tìm ảnh cá voi',
    'Hãy nhớ tôi thích câu trả lời ngắn gọn',
    'Hãy quên tên tôi',
    'mật khẩu của tôi là',
  ],
  [
    'ar',
    'لا تبحث في الإنترنت',
    'لا ترفع الصورة',
    'انظر إلى الصورة الأولى',
    'ابحث عن صور للحيتان',
    'تذكر أنني أفضل الإجابات القصيرة',
    'انس اسمي',
    'كلمة المرور هي',
  ],
]

export async function runInternationalCases(run) {
  await run(
    'international picker searches by native name, persists through reload and returns to the system language',
    async (page) => {
      await page.setViewportSize({ width: 320, height: 690 })
      await page.evaluate(() => {
        const a = window.__audit
        a.settings.setFontScale(1.25)
        a.settingsDialog.openSettings('appearance')
      })
      const switcher = page.getByRole('button', { name: '界面语言', exact: true })
      await switcher.click()
      const panel = page.getByTestId('option-panel')
      const entries = panel.getByRole('option')
      assert.equal(await entries.count(), 14)
      const { x, width } = await panel.boundingBox()
      assert.ok(x >= -1 && x + width <= 321)
      const search = panel.getByRole('searchbox')
      await search.fill('japanese')
      assert.equal(await entries.count(), 1)
      assert.match(await entries.innerText(), /日本語/)
      await search.fill('العربية')
      await entries.click()
      await page.waitForFunction(() => document.documentElement.dir === 'rtl')
      assert.equal(await page.evaluate(() => localStorage.getItem('freeseek:locale')), 'ar')
      await page.reload()
      await page.getByTestId('chat-composer').waitFor()
      assert.deepEqual(
        await page.evaluate(() => [document.documentElement.lang, document.documentElement.dir]),
        ['ar', 'rtl']
      )
      await page.evaluate(() => window.__audit.settingsDialog.openSettings('appearance'))
      const title = await page.evaluate(async () =>
        (await window.__audit.localization()).translatorFor('ar')('languageSetting')
      )
      await page.getByRole('button', { name: title, exact: true }).click()
      await entries.first().click()
      await switcher.waitFor()
      assert.deepEqual(
        await page.evaluate(() => [
          document.documentElement.lang,
          document.documentElement.dir,
          localStorage.getItem('freeseek:locale'),
        ]),
        ['zh-CN', 'ltr', null]
      )
    }
  )

  await run(
    'international manual selection wins over late downloads, blocked storage and system language changes',
    async (page) => {
      const results = await page.evaluate(async () => {
        const { settings: s } = window.__audit
        const snapshot = () => [
          s.useSettings.getState().locale,
          localStorage.getItem('freeseek:locale'),
          s.useSettings.getState().loadingLanguage,
          s.useSettings.getState().languageError,
        ]
        const lang = s.setLocale('de-DE')
        await s.setLocale('ja-JP')
        await lang
        const selected = snapshot()
        const initial = Storage.prototype.setItem
        Storage.prototype.setItem = () => {
          throw new DOMException('Unavailable', 'QuotaExceededError')
        }
        try {
          await s.setLocale('en-US')
        } finally {
          Storage.prototype.setItem = initial
        }
        const failed = snapshot()
        Object.defineProperty(navigator, 'language', { configurable: true, value: 'zh-HK' })
        window.dispatchEvent(new Event('languagechange'))
        const preserved = snapshot()
        await s.setLocale('system')
        const auto = snapshot()
        Object.defineProperty(navigator, 'language', { configurable: true, value: 'vi-VN' })
        const switching = s.setLocale('system')
        Object.defineProperty(navigator, 'language', { configurable: true, value: 'en-CA' })
        window.dispatchEvent(new Event('languagechange'))
        await switching
        return [selected, failed, preserved, auto, snapshot()]
      })
      assert.deepEqual(results, [
        ['ja-JP', 'ja-JP', null, null],
        ['ja-JP', 'ja-JP', null, 'save'],
        ['ja-JP', 'ja-JP', null, 'save'],
        ['zh-TW', null, null, null],
        ['en-US', null, null, null],
      ])
    }
  )

  await run(
    'international an unavailable saved pack never blocks chat or erases the language; going online retries it',
    async (page) => {
      await page.evaluate(() => localStorage.setItem('freeseek:locale', 'fr-FR'))
      const match = /locale-fr-FR[^/]*\.js/
      await page.route(match, (route) => route.abort('internetdisconnected'))
      await page.reload()
      await page.getByTestId('chat-composer').waitFor()
      await page.waitForFunction(
        () => window.__audit.settings.useSettings.getState().languageError === 'load'
      )
      assert.deepEqual(
        await page.evaluate(() => [
          document.documentElement.lang,
          localStorage.getItem('freeseek:locale'),
        ]),
        ['en-US', 'fr-FR']
      )
      await page.unroute(match)
      await page.evaluate(() => window.dispatchEvent(new Event('online')))
      await page.waitForFunction(() => document.documentElement.lang === 'fr-FR')
      assert.equal(
        await page.evaluate(() => window.__audit.settings.useSettings.getState().languageError),
        null
      )
    }
  )

  await run(
    'international dictionaries include every label and every interpolation, and use local decimals without changing prices',
    async (page) => {
      const problems = await page.evaluate(async () => {
        const {
          locales,
          zh,
          en,
          translatorFor,
          parsePrice,
          decimalText,
          createLatestReminder,
          languageNames,
          geminiVoiceOptions,
          continueRequest,
        } = await window.__audit.localization()
        const { settings } = window.__audit
        const errors = []
        const args = (s) => (s.match(/\{\w+\}/g) ?? []).sort().join()
        for (const locale of locales) {
          await settings.setLocale(locale)
          const t = translatorFor(locale)
          for (const [key, value] of Object.entries(zh)) {
            if (!t(key).trim() || args(t(key)) !== args(en[key] ?? value))
              errors.push([locale, key])
          }
          for (const n of [0, 1, 0.12345, 0.00001, 78.55, 63.6789]) {
            const price = decimalText(n, 5)
            if (parsePrice(price) !== n || parsePrice(n.toString()) !== n)
              errors.push([locale, 'price', n, price])
          }
          if (parsePrice('1.2.3') >= 0 || parsePrice('-1.2') >= 0 || parsePrice('1,2.3') >= 0)
            errors.push('invalid rate accepted')
          if (
            !['zh-CN', 'en-US'].includes(locale) &&
            !createLatestReminder({ locale, location: null }).endsWith(',' + languageNames[locale])
          )
            errors.push([locale, 'language in request'])
          const voices = geminiVoiceOptions(t, 'female')
          if (
            voices.length < 8 ||
            !voices.every((v) => v.label.includes(t('roleVoiceGender_female')))
          )
            errors.push([locale, 'voice'])
        }
        for (const word of [
          '請繼續',
          '続けてください',
          '계속해 주세요',
          'Continúa',
          'Продолжай',
          'Continue',
          'Continuez',
          'weiter',
          'Lanjutkan',
          'tiếp tục',
          'تابع',
        ]) {
          if (!continueRequest(word)) errors.push(word)
        }
        if (
          parsePrice('٠٫٧٥', 'ar') !== 0.75 ||
          parsePrice('0,75', 'de-DE') !== 0.75 ||
          parsePrice('0,75', 'en-US') >= 0
        )
          errors.push('decimal')
        if (decimalText(0.2, 5, 'fr-FR') !== '0,20000') errors.push('precision')
        return errors.slice(0, 14)
      })
      assert.deepEqual(problems, [])
    }
  )

  await run(
    'international voice tags preserve names, traditional Chinese and Arabic aliases and narrator identity',
    async (page) => {
      const result = await page.evaluate(async () => {
        const { roleMarkers: m } = window.__audit
        const { roleVoicePrompt } = await window.__audit.localization()
        const parsed = m.parseRoleMarkers(
          '「說話人：小維｜別名：小維姊｜聲線：女聲｜音色：年輕女聲｜重要性：主角｜語氣：高興」\n你好！',
          []
        )
        const names = m.splitAliases('صابر، صبري؛ صابر', 'سالم')
        const content = roleVoicePrompt('de-DE', parsed.newRoles, {
          leadVoice: 'description',
          extraVoice: 'Dean',
          extrasShareVoice: true,
        })
        return {
          plain: parsed.plain.trim(),
          names,
          gender: parsed.newRoles[0]?.voiceGender,
          narrators: [
            '旁白',
            'Narrator',
            'الراوي',
            'ナレーター',
            '해설자',
            'Narrador',
            'Рассказчик',
            'Narator',
            'Narrateur',
            'Erzähler',
            'Người dẫn chuyện',
          ].every((name) => m.isNarratorRole({ name })),
          feminine: [
            '女聲',
            '女性',
            '여성',
            'voz femenina',
            'женский голос',
            'voz feminina',
            'voix féminine',
            'weibliche Stimme',
            'suara perempuan',
            'giọng nữ',
            'صوت أنثوي',
          ].map(m.voiceGenderFromDescription),
          masculine: [
            '男聲',
            '男性',
            '남성',
            'voz masculina',
            'мужской голос',
            'voz masculina',
            'voix masculine',
            'männliche Stimme',
            'suara laki-laki',
            'giọng nam',
            'صوت ذكوري',
          ].map(m.voiceGenderFromDescription),
          presets: ['zh-CN', 'zh-TW', 'ko-KR', 'en-US'].map((l) => m.presetDisplayName('白桦', l)),
          prompt:
            content.includes('Speaker:') &&
            content.includes('小維') &&
            content.includes('Voice gender: female'),
          conflict: m.voiceGenderFromDescription('male or female') ?? null,
        }
      })
      assert.deepEqual(result, {
        plain: '你好！',
        names: ['صابر', 'صبري'],
        gender: 'female',
        narrators: true,
        presets: ['白桦', '白樺', 'Baihua', 'Baihua'],
        feminine: Array(11).fill('female'),
        masculine: Array(11).fill('male'),
        prompt: true,
        conflict: null,
      })
    }
  )
  await run(
    'international personas match snapshots without rewriting a user instruction',
    async (page) => {
      const result = await page.evaluate(async () => {
        const { locales, matchesSnapshot, languageMatch, translatorFor } =
          await window.__audit.localization()
        const { personas: p, settings: s } = window.__audit
        const errors = []
        const sample = { id: 'sample', name: '自訂', prompt: '原文 Ω' }
        for (const [input, expected] of Object.entries({
          'zh-Hant-HK': 'zh-TW',
          'zh-MO': 'zh-TW',
          'zh-Hans-TW': 'zh-CN',
          ja: 'ja-JP',
          'pt-PT': 'pt-BR',
          es_419: 'es-ES',
          'in-ID': 'id-ID',
          'ar-EG': 'ar',
          'fr-CA': 'fr-FR',
          invalid: undefined,
        })) {
          if (languageMatch(input) !== expected) errors.push(input)
        }
        const snapshots = locales.map((lang) => p.activePersona(lang, 'builtin-writer'))
        const writer = p.BUILTIN_PERSONAS.find((i) => i.id === 'builtin-writer')
        if (new Set(snapshots.map((i) => i.prompt)).size !== locales.length)
          errors.push('prompt diversity')
        for (const lang of locales) {
          if (!(await s.setLocale(lang))) errors.push(lang + ' switch')
          const t = translatorFor(lang)
          if (p.localizePersona(p.BUILTIN_PERSONAS[0], lang).name !== t('personaDefaultName'))
            errors.push(lang + ' default')
          if (p.localizePersona(sample, lang) !== sample)
            errors.push(lang + ' changed custom prompt')
          if (document.documentElement.dir !== (lang === 'ar' ? 'rtl' : 'ltr'))
            errors.push(lang + ' dir')
          if (document.documentElement.lang !== lang) errors.push(lang + ' lang')
          if (!snapshots.every((snapshot) => matchesSnapshot(writer, snapshot)))
            errors.push(lang + ' old chat')
          if (
            p.availablePersonaName(p.localizePersona(writer, lang).name) ===
            p.localizePersona(writer, lang).name
          )
            errors.push(lang + ' name collision')
        }
        if (!(await s.setLocale('system')) || localStorage.getItem('freeseek:locale') !== null)
          errors.push('automatic')
        return errors
      })
      assert.deepEqual(result, [])
    }
  )
  await run(
    'international search restrictions, picture intent and history references do not depend on UI locale',
    async (page) => {
      const mismatches = await page.evaluate(async (rows) => {
        const a = window.__audit
        const { noNetwork, textOnlyPictures, pictureIntent, imageOrdinals } =
          await a.pictureIntent()
        const history = [
          {
            content: 'old pictures',
            files: [
              { id: '1', name: 'a.jpg', isImage: true },
              { id: '2', name: 'b.jpg', isImage: true },
            ],
          },
        ]
        const errors = []
        for (const [lang, noWeb, noPhoto, first, find] of rows) {
          if (!noNetwork(noWeb) || pictureIntent(noWeb + ', find similar photos', true))
            errors.push(lang + ' search block')
          if (!textOnlyPictures(noPhoto) || pictureIntent(noPhoto + ', 幫我找同款', true))
            errors.push(lang + ' transfer block')
          const matches = a.requestedHistoryFiles({ content: first, files: [] }, history)
          if (matches.length !== 1 || matches[0].id !== '1') errors.push(lang + ' reference')
          if (!pictureIntent(find, false)) errors.push(lang + ' search')
        }
        for (const text of [
          '請勿上傳圖片，幫我找同款',
          '請不要聯網，幫我找同款',
          '請勿連網，幫我找同款',
          '請勿上載相片，幫我找同款',
        ]) {
          if (pictureIntent(text, true)) errors.push(text)
        }
        if (
          imageOrdinals('صورة رقم ٣').join() !== '3' ||
          imageOrdinals('第２張和第３張').join() !== '2,3'
        )
          errors.push('ordinal')
        if (
          pictureIntent('この写真を説明してください', true) ||
          pictureIntent('Übersetze die Bildersuche', false)
        )
          errors.push('unrequested search')
        return errors
      }, instructions)
      assert.deepEqual(mismatches, [])
    }
  )
  await run(
    'international preferences preserve native text, recognize forgetting and reject private data',
    async (page) => {
      const errors = await page.evaluate((rows) => {
        const a = window.__audit,
          f = a.preferenceRules
        return rows.flatMap(([id, , , , , remember, forget, secret]) => {
          const items = f.preferences(remember)
          const failed = []
          if (!items.length || !remember.includes(items[0].text))
            failed.push([id, 'capture', items])
          if (
            !f.isForgetRequest(forget) ||
            f.forgetTopic(forget) !== 'name' ||
            f.preferences(forget).length
          )
            failed.push([id, 'forget', f.forgetTopic(forget)])
          if (!a.assistantLibrary.containsCredential(secret + ' exampleValue'))
            failed.push([id, 'sensitive data'])
          if (f.preferences('“' + remember + '”').length) failed.push([id, 'quote'])
          return failed
        })
      }, instructions)
      assert.deepEqual(errors, [])
    }
  )
}
