// Render the real mobile layouts with synthetic examples. No user profiles, API
// credentials, native devices, or third-party requests enter the Pages build.
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const settle = async (page) =>
  page.evaluate(async () => {
    await document.fonts.ready
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
  })
// Render a localised social card at its intrinsic size. Text and branding are
// laid out independently, so a longer title never gets cropped on the image.
async function cover(ctx, root, output, edition) {
  const page = await ctx.newPage()
  await page.setViewportSize({ width: 600, height: 315 })
  const whales = await readFile(resolve(root, 'src/assets/share-whales.webp'))
  const brand = await readFile(resolve(root, 'src/assets/logo.png'))
  await page.setContent(`<!doctype html><html lang="${edition.lang}" dir="${edition.lang === 'ar' ? 'rtl' : 'ltr'}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <style>
    * { box-sizing: border-box }
    body {
      margin: 0;
      height: 315px;
      display: grid;
      grid-template-columns: 55% 45%;
      align-items: center;
      color: #142748;
      background: #fffdfa;
      font: 600 18px system-ui, sans-serif;
    }
    section { padding-inline: 28px 0 }
    header { display: flex; gap: 7px; align-items: center; color: #284ec0 }
    header img { width: 32px; height: 32px }
    header:lang(ar) { justify-content: flex-end }
    aside {
      height: 166px;
      display: flex;
      flex-direction: column;
      justify-content: center;
      font-size: 31px;
      font-weight: 720;
      line-height: 1.26;
      text-wrap: balance;
    }
    aside span { color: #3158d4 }
    aside:lang(ko) { word-break: keep-all }
    aside:lang(zh) *, aside:lang(ja) * { white-space: nowrap }
    small { font-size: 13px; color: #405572; font-weight: 500 }
    .art { width: 100%; height: 305px; object-fit: cover; object-position: 50% 59% }
  </style><body><section><header dir="ltr"><img src="data:image/png;base64,${brand.toString('base64')}">FreeSeek</header><aside><div></div><span></span></aside><small dir="ltr">Android · Windows · Web</small></section><img class="art" src="data:image/webp;base64,${whales.toString('base64')}"></body></html>`)
  await page.evaluate(async (lines) => {
    const copy = document.querySelector('aside')
    lines.forEach((line, i) => (copy.children[i].textContent = line))
    await document.fonts.ready
    let size = 31
    const crowded = () =>
      copy.scrollWidth > copy.clientWidth ||
      Array.from(copy.children).reduce((sum, n) => sum + n.offsetHeight, 0) > copy.clientHeight - 18
    while (crowded() && size > 17) copy.style.fontSize = --size + 'px'
    if (crowded()) throw Error('Social card text does not fit')
  }, edition.headline)
  await page.screenshot({ path: resolve(output, 'cover-' + edition.lang + '.png') })
  await page.close()
}
async function capture(browser, root, base, output, edition) {
  const { lang, locale: appLocale, sampleChat } = edition
  const ctx = await browser.newContext({
    locale: appLocale,
    viewport: { width: 390, height: 845 },
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
    reducedMotion: 'reduce',
    colorScheme: 'light',
    serviceWorkers: 'block',
    timezoneId: 'UTC',
  })
  try {
    await ctx.route('**/*', (r) =>
      r
        .request()
        .url()
        .startsWith(base + '/')
        ? r.continue()
        : r.abort()
    )
    await ctx.addInitScript((locale) => {
      localStorage.setItem('freeseek:locale', locale)
      for (const key of [
        'notice-version',
        'onboarded',
        'author-note-seen',
        'theme-intro-seen',
        'role-voice-intro-seen',
      ])
        localStorage.setItem('freeseek:' + key, '1')
      localStorage.setItem('freeseek:install-hint', 'seen')
    }, appLocale)
    await cover(ctx, root, output, edition)
    const page = await ctx.newPage()
    await page.clock.setFixedTime(new Date('2026-04-18T16:00:00Z'))
    page.setDefaultTimeout(6500)
    const errors = []
    page.on('pageerror', (err) => errors.push(err.message))
    await page.goto(base + '/?e2e=1')
    await page.getByTestId('chat-composer').waitFor()
    await page.waitForFunction(
      (locale) =>
        document.documentElement.lang === locale &&
        window.__audit.store.useChatStore.getState().ready,
      appLocale
    )
    const snap = async (name) => {
      await settle(page)
      if (errors.length) throw Error(errors.join('\n'))
      if (await page.evaluate(() => document.querySelector('[role="alert"]')?.innerText?.trim()))
        throw Error('Unexpected alert in ' + name + ' (' + lang + ')')
      await page.screenshot({
        path: resolve(output, lang + '-android-' + name + '.png'),
        animations: 'disabled',
        caret: 'hide',
      })
    }
    const show = async (id) => {
      await page.evaluate((id) => window.__audit.settingsDialog.openSettings(id), id)
      await page.locator('[data-settings-page="' + id + '"]').waitFor()
      await settle(page)
    }
    const close = () =>
      page.evaluate(() => {
        const d = window.__audit.settingsDialog
        d.closeSettings()
        d.finishCloseSettings()
      })
    const labels = await page.evaluate(async () => {
      const a = window.__audit
      const t = (await a.localization()).translatorFor(document.documentElement.lang)
      const keys = [
        'settings',
        'settingsDataManage',
        'historyImport',
        'settingsChatPreferences',
        'settingsReadAloudMode',
        'settingsRoleVoice',
        'providerSpeechTitle',
        'settingsApiService',
        'settingsVerifySave',
        'syncTitle',
        'syncLanTitle',
        'syncCloudTitle',
        'syncHost',
        'syncJoin',
        'syncNow',
        'assistantSettingsLabel',
        'assistantAskMode',
        'agentModePlan',
        'agentApprovePlan',
        'ttsPlay',
        'languageSetting',
      ]
      return Object.fromEntries(keys.map((key) => [key, t(key)]))
    })
    await show('account')
    await snap('api-service')
    await show('data')
    await snap('import')
    await page.evaluate(() => {
      // Like a fresh native install, only advertise the two transports without connecting either.
      window.freeseekSync = {
        hasSecret: async () => ({ present: false }),
        dav: async () => {
          throw Error('Offline example')
        },
        close: async () => {},
      }
    })
    await show('dataSync')
    await snap('sync')
    await close()
    await page.evaluate(
      async ({ sample, names }) => {
        const a = window.__audit,
          f = a.fixtures
        const { story, question, answer, book, task, complete, invite, agenda, list } = sample
        const files = [invite + '.html', agenda + '.md', list + '.csv'].map((name, index) => ({
          id: 'event-' + index,
          name,
          serverId: null,
          isImage: false,
          size: [2374, 1269, 430][index],
          mimeType: ['text/html', 'text/markdown', 'text/csv'][index],
        }))
        const taskSession = f.session({
          id: 'reading',
          title: book,
          mode: 'agent',
          messages: [
            f.user('rq', task),
            f.assistant('ra', complete, {
              task: { plan: [], steps: [], artifacts: files },
            }),
          ],
        })
        const roles = names.map((name, i) => ({
          id: 'voice-' + i,
          name,
          aliases: [],
          preset: ['Mia', 'Dean', 'Milo'][i],
          importance: i === 2 ? 'extra' : 'lead',
          source: 'model',
          createdAt: 1,
          voiceGender: i ? 'male' : 'female',
        }))
        a.settings.setRoleVoice({ enabled: true, providerId: null })
        a.providers.saveProvider(
          {
            ...a.providers.emptyProfile(),
            name: 'Xiaomi MiMo',
            protocol: 'openai',
            url: 'https://api.xiaomimimo.com/v1',
            apiKey: 'example-offline',
            model: 'mimo-v2.5-tts',
            models: ['mimo-v2.5-tts'],
          },
          true
        )
        const voiceSession = f.session({
          id: 'letter',
          title: story,
          voiceRoles: roles,
          messages: [f.user('lq', question), f.assistant('la', answer)],
        })
        await a.seed([voiceSession, taskSession])
      },
      { sample: sampleChat, names: edition.roles }
    )
    await page.locator('[data-role-voice-trigger]').click()
    await page.getByTestId('role-voice-list').waitFor()
    await snap('role-voices')
    await page.keyboard.press('Escape')
    await page.getByTestId('role-voice-list').waitFor({ state: 'hidden' })
    await page.locator('button[aria-controls=mobile-sider]').click()
    const search = page.locator('#mobile-sider').getByRole('searchbox')
    await search.fill(sampleChat.query)
    await page.locator('[data-search-message-id="la"]').first().waitFor()
    await search.blur()
    await snap('history-search')
    await page.getByTestId('sider-mask').click({ position: { x: lang === 'ar' ? 8 : 382, y: 252 } })
    await page.locator('#mobile-sider').waitFor({ state: 'hidden' })
    await page.evaluate(() => window.__audit.store.selectSession('reading'))
    await page.getByTestId('session-artifacts-button').click()
    await page.getByTestId('agent-artifact-list').waitFor()
    await snap('agent-results')
    return labels
  } finally {
    await ctx.close()
  }
}
export async function renderExamples(root, output, editions) {
  const bind = createServer()
  bind.listen(0, '127.0.0.1')
  await once(bind, 'listening')
  const port = bind.address().port
  await new Promise((done) => bind.close(done))
  const base = 'http://127.0.0.1:' + port
  const service = spawn(
    process.execPath,
    [
      resolve(root, 'node_modules/@rspack/cli/bin/rspack.js'),
      'serve',
      '-c',
      'scripts/test/rspack.config.mjs',
    ],
    {
      cwd: root,
      windowsHide: true,
      env: { ...process.env, FREESEEK_PAGES: '', FREESEEK_TEST_PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  )
  let logs = ''
  const collect = (data) => {
    logs = (logs + data).slice(-2000)
  }
  service.stderr.on('data', collect)
  service.stdout.on('data', collect)
  let browser
  try {
    const deadline = Date.now() + 60000
    for (;;) {
      try {
        if ((await fetch(base)).ok) break
      } catch {}
      if (Date.now() > deadline || service.exitCode !== null)
        throw Error('Could not start the demo renderer. ' + logs)
      await delay(180)
    }
    browser = await chromium.launch()
    const labels = {}
    for (const edition of editions) {
      labels[edition.lang] = await capture(browser, root, base, output, edition)
    }
    return labels
  } finally {
    service.kill()
    await browser?.close()
  }
}
