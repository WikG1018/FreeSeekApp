import assert from 'node:assert/strict'

const note = (page) => page.getByRole('dialog', { name: '作者寄语', exact: true })
const noteSeen = (page) => page.evaluate(() => localStorage.getItem('freeseek:author-note-seen'))
const continueUsing = (page) =>
  note(page).getByRole('button', { name: '继续使用', exact: true }).click()
const previousInstall = () => {
  localStorage.setItem('freeseek:notice-version', '1')
  localStorage.setItem('freeseek:onboarded', '1')
  localStorage.setItem('freeseek:theme-intro-seen', '1')
  localStorage.setItem('freeseek:role-voice-intro-seen', '1')
}

export const runStartupGuidanceCases = async ({ run }) => {
  await run('author share menu sends only a local poster or the installed APK after choosing', async page => {
    const trigger = note(page).getByRole('button', { name: '分享给好友' })
    const choice = name => page.getByRole('menuitem', { name, exact: true })
    await trigger.click()
    await choice('分享安装包').waitFor()
    assert.deepEqual(await page.evaluate(() => window.__appShares), [])
    const keep = await note(page).getByRole('button', { name: '继续使用' }).boundingBox()
    const menu = await page.getByRole('menu').boundingBox()
    assert.ok(menu.y >= 0 && menu.y + menu.height < keep.y)
    await page.keyboard.press('Escape')
    await page.getByRole('menu').waitFor({ state: 'hidden' })
    await trigger.click()
    await choice('分享海报').click()
    await page.waitForFunction(() => window.__appShares.includes('finish'))
    assert.deepEqual(await page.evaluate(() => window.__appShares), ['create', 'finish'])
    const image = await page.evaluate(async () => {
      const bytes = new Uint8Array(window.__posterBytes)
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
      const canvas = document.createElement('canvas')
      canvas.width = 228
      canvas.height = 228
      const ctx = canvas.getContext('2d')
      ctx.drawImage(bitmap, 733, 1237, 228, 228, 0, 0, 228, 228)
      return { width: bitmap.width, height: bitmap.height, qr: [...ctx.getImageData(0, 0, 228, 228).data] }
    })
    assert.equal(image.width, 1024)
    assert.equal(image.height, 1536)
    const { decodeQR } = await import('qr/decode.js')
    assert.equal(decodeQR({ width: 228, height: 228, data: new Uint8ClampedArray(image.qr) }),
      'https://github.com/WikG1018/FreeSeekApp/releases/latest')
    await trigger.click()
    await choice('分享安装包').click()
    await page.waitForFunction(() => window.__appShares.includes('shareInstalledApk'))
    assert.deepEqual(await page.evaluate(() => window.__appShares), ['create', 'finish', 'shareInstalledApk'])
    await continueUsing(page)
  }, async context => {
    await context.addInitScript(previousInstall)
    await context.addInitScript(() => {
      window.__appShares = []
      window.CapacitorCustomPlatform = { name: 'android' }
      window.Capacitor = {
        PluginHeaders: [{ name: 'DiagnosticShare', methods: ['create', 'write', 'finish', 'shareInstalledApk']
          .map(name => ({ name, rtype: 'promise' })) }],
        nativePromise: async (plugin, method, data) => {
          if (plugin !== 'DiagnosticShare') return {}
          if (method !== 'write') window.__appShares.push(method)
          if (method === 'create') {
            if (data.fileName !== 'FreeSeek.png' || !data.artifact) throw Error('wrong share type')
            window.__posterBytes = new ArrayBuffer(data.size)
            window.__position = 0
            return { id: 'poster' }
          }
          if (method === 'write') {
            const bytes = Uint8Array.from(atob(data.data), c => c.charCodeAt(0))
            new Uint8Array(window.__posterBytes).set(bytes, window.__position)
            window.__position += bytes.length
          }
          return { launched: true }
        },
      }
    })
  })

  await run(
    'the author note is acknowledged once and reopens above the same donation sheet',
    async (page) => {
      await note(page).waitFor()
      assert.equal(await noteSeen(page), null)
      await page.reload()
      await note(page).waitFor()
      assert.equal(await note(page).getByRole('button', { name: '关闭', exact: true }).count(), 0)
      assert.equal(
        await note(page).getByRole('link', { name: 'GitHub 点星' }).getAttribute('href'),
        'https://github.com/WikG1018/FreeSeekApp'
      )
      const donation = page.getByRole('dialog', { name: '感谢开发者', exact: true })
      await note(page).getByRole('button', { name: '请我喝杯咖啡' }).click()
      await donation.getByRole('button', { name: '作者寄语' }).click()
      await donation.waitFor({ state: 'detached' })
      assert.equal(await note(page).count(), 1)
      await continueUsing(page)
      await note(page).waitFor({ state: 'detached' })
      assert.equal(await noteSeen(page), '1')
      await page.reload()
      const sidebar = page.getByRole('button', { name: '打开边栏', exact: true })
      if (await sidebar.isVisible()) await sidebar.click()
      await page.getByRole('button', { name: '感谢开发者', exact: true }).click()
      await donation.getByRole('radio', { name: '支付宝' }).check()
      const entry = donation.getByRole('button', { name: '作者寄语' })
      await entry.click()
      await note(page).waitFor()
      await page.keyboard.press('Escape')
      await note(page).waitFor({ state: 'detached' })
      assert.equal(await donation.getByRole('radio', { name: '支付宝' }).isChecked(), true)
      await page.waitForFunction(() => document.activeElement?.textContent.trim() === '作者寄语')
      await entry.click()
      await note(page).getByRole('button', { name: '请我喝杯咖啡' }).click()
      await note(page).waitFor({ state: 'detached' })
      assert.equal(await donation.count(), 1)
    },
    (context) => context.addInitScript(previousInstall)
  )

  await run('a new installation shows only the usage notice and the guide', async (page) => {
    const clean = new URL(page.url())
    clean.search = ''
    await page.goto(clean.href)
    await page.getByRole('button', { name: '我已阅读，继续', exact: true }).click()
    await page.getByRole('button', { name: '先进去看看', exact: true }).click()
    await page.locator('#fs-startup').waitFor({ state: 'hidden' })
    assert.equal(await noteSeen(page), '1')
    assert.equal(await note(page).count(), 0)
    await page.reload()
    await page.locator('#fs-startup').waitFor({ state: 'hidden' })
    assert.equal(await page.getByRole('dialog').count(), 0)
  })

  await run(
    'existing history still identifies an upgrade when legacy flags and API settings are missing',
    async (page) => {
      await page.setViewportSize({ width: 1080, height: 780 })
      await page.evaluate(async () => {
        const { seed, fixtures } = window.__audit
        await seed([fixtures.session({ id: 'startup-existing', title: '本机旧聊天' })])
        for (const name of [
          'onboarded',
          'notice-version',
          'author-note-seen',
          'theme-intro-seen',
          'role-voice-intro-seen',
        ]) {
          localStorage.removeItem('freeseek:' + name)
        }
      })
      await page.reload()
      await note(page).waitFor()
      assert.equal(await noteSeen(page), null)
      await continueUsing(page)
      await note(page).waitFor({ state: 'detached' })
      assert.equal(await noteSeen(page), '1')
    }
  )

  await run(
    'a startup history read failure leaves upgrade prompts pending for the next normal launch',
    async (page) => {
      await page.getByRole('heading', { name: '聊天列表暂时没能打开' }).waitFor()
      assert.equal(await note(page).count(), 0)
      assert.equal(await noteSeen(page), null)
      await page.evaluate(() => {
        sessionStorage.setItem('allow-startup-history-read', '1')
      })
      await page.getByRole('button', { name: '重试', exact: true }).click()
      await page.waitForFunction(() => window.__audit.store.useChatStore.getState().ready)
      await page.getByTestId('chat-composer').waitFor()
      assert.equal(await note(page).count(), 0)
      assert.equal(await noteSeen(page), null)
      await page.reload()
      await note(page).waitFor()
    },
    async (context) => {
      await context.addInitScript(previousInstall)
      await context.addInitScript(() => {
        const open = indexedDB.open.bind(indexedDB)
        indexedDB.open = (name, version) => {
          if (name === 'freeseek' && !sessionStorage.getItem('allow-startup-history-read')) {
            throw new DOMException('Synthetic startup read failure', 'UnknownError')
          }
          return open(name, version)
        }
      })
    },
    false
  )

  await run('a restore takes priority over an upgrade introduction already open', async page => {
    await note(page).waitFor()
    await page.evaluate(() => window.__audit.historyVault.useHistoryVault.setState({ phase: 'restoring' }))
    await page.locator('section[aria-label="正在找回你的聊天"]').waitFor()
    await note(page).waitFor({ state: 'detached' })
    await page.evaluate(() => window.__audit.historyVault.useHistoryVault.setState({ phase: 'idle' }))
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
    assert.equal(await note(page).count(), 0)
    assert.equal(await noteSeen(page), null)
    await page.reload()
    await note(page).waitFor()
  }, context => context.addInitScript(previousInstall))

  await run(
    'Android notification permission waits for startup guidance and composer focus',
    async (page) => {
      await note(page).waitFor()
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.clock.install()
      const checks = () => page.evaluate(() => window.__startupNotificationChecks)
      await page.clock.runFor(7200)
      assert.equal(await checks(), 0)
      await continueUsing(page)
      await note(page).waitFor({ state: 'detached' })
      const composer = page.getByTestId('chat-composer').locator('textarea').first()
      await composer.click()
      await page.clock.runFor(7200)
      assert.equal(await checks(), 0)
      await composer.evaluate((el) => el.blur())
      await page.clock.runFor(6800)
      await page.waitForFunction(() => window.__startupNotificationChecks === 1)
      assert.equal(
        await page.evaluate(() => localStorage.getItem('freeseek:notification-prompted')),
        null
      )
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      await page.clock.runFor(6800)
      await page.waitForFunction(
        () => localStorage.getItem('freeseek:notification-prompted') === '1'
      )
      assert.equal(await checks(), 2)
      assert.equal(
        await page.evaluate(() => localStorage.getItem('freeseek:notification-prompted')),
        '1'
      )
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      await page.clock.runFor(6800)
      assert.equal(await checks(), 2)
    },
    async (context) => {
      await context.addInitScript(previousInstall)
      await context.addInitScript(() => {
        window.CapacitorCustomPlatform = { name: 'android' }
        window.__startupNotificationChecks = 0
        window.Capacitor = {
          PluginHeaders: [
            {
              name: 'AgentGoals',
              methods: [
                ...['requestNotices', 'activeGoal', 'viewingSession', 'removeListener'].map(
                  (name) => ({ name, rtype: 'promise' })
                ),
                { name: 'addListener', rtype: 'callback' },
              ],
            },
          ],
          nativeCallback: () => 'startup-listener',
          nativePromise: async (_plugin, method) => {
            if (method === 'activeGoal') return { sessionId: null }
            if (method === 'requestNotices') {
              return ++window.__startupNotificationChecks === 1
                ? { deferred: true }
                : { granted: false }
            }
            return {}
          },
        }
      })
    }
  )
}
