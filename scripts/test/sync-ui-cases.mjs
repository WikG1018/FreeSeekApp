import assert from 'node:assert/strict'

const button = (page, name) => page.getByRole('button', { name, exact: true })
const toggle = (page, name) => page.getByRole('switch', { name, exact: true })
const open = async (page, id = 'data') => {
  await page.evaluate(id => window.__audit.settingsDialog.openSettings(id), id)
  await page.locator('[data-settings-page="' + id + '"]').waitFor()
}
const visit = async (page, id) => {
  await page.locator('[data-settings-target="' + id + '"]').click()
  await page.locator('[data-settings-page="' + id + '"]').waitFor()
}

const nativeDrive = async page => page.evaluate(async () => {
  const a = window.__audit, f = a.fixtures
  await a.seed([f.session({ title: '双端测试', messages: [f.user('q', '周末去散步。')] })])
  const files = new Map()
  const info = window.__drive = { requests: 0, writes: 0, remembered: false, leaked: false, status: 0 }
  let value
  window.freeseekSync = {
    hasSecret: async () => ({ present: !!value }),
    readSecret: async () => ({ value }),
    saveSecret: async config => { value = config.value; info.remembered = true },
    clearSecret: async () => { value = undefined; info.remembered = false },
    close: async () => {},
    dav: async params => {
      info.requests++
      if (info.status) return { status: info.status }
      if (params.passphrase || params.data?.includes('周末去散步') || params.data?.includes('sync-fixture')) info.leaked = true
      const { method, name, data } = params
      if (method === 'MKCOL') return { status: 200 }
      if (method === 'PROPFIND') {
        const entries = ['', ...[...files.keys()].filter(name => !name.includes('/'))].map(name =>
          '<d:response><d:href>/dav/FreeSeekSync/v1/' + name + '</d:href></d:response>')
        return { status: 207, data: '<d:multistatus xmlns:d="DAV:">' + entries.join('') + '</d:multistatus>' }
      }
      if (method === 'PUT') {
        info.writes++
        files.set(name, data)
        return { status: 201 }
      }
      return files.has(name) ? { status: 200, data: files.get(name) } : { status: 404 }
    },
  }
})

const localNetwork = async page => page.evaluate(() => {
  const events = window.__network = { listen: 0, connect: 0, closed: false }
  let rejectWait, copied
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true, value: {
      writeText: async text => { copied = text },
      readText: async () => copied,
    },
  })
  window.freeseekSync = {
    listen: async () => { events.listen++; return { address: '192.168.1.9', port: 15438 } },
    accept: () => new Promise((_, reject) => { rejectWait = reject }),
    close: async () => { events.closed = true; rejectWait?.(new Error('SYNC_CLOSED')) },
    connect: async () => { events.connect++; throw new Error('SYNC_NO_LAN') },
  }
})

export const runSyncUiCases = async run => {
  await run('sync UI defaults off, keeps the browser web-only and reveals a lower password above the keyboard', async page => {
    await page.setViewportSize({ width: 320, height: 568 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.evaluate(() => window.__audit.settings.setFontScale(1.25))
    await open(page)
    await visit(page, 'dataSync')
    assert.equal(await button(page, '局域网同步').count(), 0)
    await page.getByText(/仅支持允许跨域访问的 WebDAV/).waitFor()
    await visit(page, 'syncCloud')
    const enable = toggle(page, '启用网盘同步')
    assert.equal(await enable.getAttribute('aria-checked'), 'false')
    assert.equal(await button(page, '立即同步').count(), 0)
    await enable.click()
    assert.equal(await page.getByRole('switch').count(), 1)
    await page.evaluate(() => { window.open = url => { window.__guideUrl = url; return null } })
    await page.getByText(/请在坚果云.*不要填登录密码/).waitFor()
    await button(page, '如何生成应用密码').click()
    assert.equal(await page.evaluate(() => window.__guideUrl), 'https://help.jianguoyun.com/?p=2064')
    await button(page, '网盘服务').click()
    await page.getByRole('option', { name: '自定义 WebDAV' }).click()
    assert.equal(await button(page, '如何生成应用密码').count(), 0)
    await page.getByText(/按服务商的要求填写 WebDAV 访问密码/).waitFor()
    assert.equal(await page.getByText(/不要填登录密码/).count(), 0)
    await page.getByLabel('WebDAV 地址').fill('http://drive.invalid/')
    await button(page, '立即同步').click()
    const hint = page.getByText(/完整的 HTTPS 地址/)
    await hint.waitFor()
    assert.ok(await hint.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight))
    const pass = page.getByLabel('同步密码', { exact: true })
    await pass.fill('sync-fixture')
    const visible = await pass.evaluate(async field => {
      const view = window.visualViewport
      Object.defineProperties(view, {
        height: { configurable: true, value: 285 },
        offsetTop: { configurable: true, value: 42 },
      })
      view.dispatchEvent(new Event('resize'))
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const box = field.getBoundingClientRect()
      return field === document.activeElement && box.top >= 42 && box.bottom <= 327 &&
        document.elementFromPoint(box.x + 10, box.y + 10) === field
    })
    assert.ok(visible)
    await page.evaluate(() => {
      delete visualViewport.height
      delete visualViewport.offsetTop
      visualViewport.dispatchEvent(new Event('resize'))
    })
    await button(page, '返回').click()
    await button(page,'放弃修改').click()
    await visit(page, 'syncCloud')
    assert.equal(await pass.inputValue(), '')
    assert.equal(await enable.getAttribute('aria-checked'), 'true')
    await enable.click()
    assert.equal(await page.evaluate(() => JSON.stringify(localStorage).includes('sync-fixture')), false)
  })

  await run('sync UI verifies first cloud password, stores only by request and preserves the encrypted copy when forgotten', async page => {
    await nativeDrive(page)
    await page.setViewportSize({ width: 320, height: 568 })
    await page.evaluate(() => window.__audit.settings.setFontScale(1.25))
    await open(page, 'dataSync')
    await page.getByText(/角色配音和音色样本/).waitFor()
    assert.equal(await page.getByText('未开启', { exact: true }).count(), 2)
    await visit(page, 'syncCloud')
    await toggle(page, '启用网盘同步').click()
    const remember = toggle(page, '在本机安全保存配置')
    assert.equal(await remember.getAttribute('aria-checked'), 'false')
    const auto = toggle(page, '自动同步')
    await auto.click()
    await page.getByText(/保存网盘地址、账号和两项密码/).waitFor()
    await page.getByText(/请先点「立即同步」/).waitFor()
    assert.equal(await remember.count(), 0)
    assert.equal(await page.evaluate(() => window.__drive.remembered), false)
    await auto.click()
    await page.getByLabel('网盘账号', { exact: true }).fill('fixture@drive.invalid')
    await page.getByLabel('应用密码', { exact: true }).fill('app-fixture')
    const password = page.getByLabel('同步密码', { exact: true })
    await password.fill('short')
    const sync = button(page, '立即同步')
    await sync.click()
    await page.getByRole('alert').filter({ hasText: /至少 10/ }).waitFor()
    assert.equal(await page.evaluate(() => window.__drive.requests), 0)
    await password.fill('sync-fixture')
    await remember.click()
    await page.evaluate(() => { window.__drive.status = 401 })
    await sync.click()
    await page.getByText(/网盘验证失败/).waitFor()
    assert.equal(await page.evaluate(() => window.__drive.remembered), false)
    await page.evaluate(() => { window.__drive.status = 0 })
    await sync.click()
    const dialog = page.getByRole('dialog', { name: '创建加密副本' })
    const repeat = dialog.getByLabel('确认同步密码')
    await repeat.fill('not-the-same')
    await repeat.evaluate(field => {
      field.focus()
      Object.defineProperty(visualViewport, 'height', { configurable: true, value: 283 })
      visualViewport.dispatchEvent(new Event('resize'))
    })
    await page.waitForFunction(() => {
      const field = document.activeElement
      const box = field.getBoundingClientRect()
      return field.tagName === 'INPUT' && box.bottom <= 283 && box.top >= 0 &&
        document.elementFromPoint(box.left + 8, box.bottom - 4) === field
    })
    await page.evaluate(() => {
      delete visualViewport.height
      visualViewport.dispatchEvent(new Event('resize'))
    })
    await button(dialog, '创建加密副本').click()
    await dialog.getByRole('alert').waitFor()
    assert.equal(await page.evaluate(() => window.__drive.writes), 0)
    await repeat.fill('sync-fixture')
    await button(dialog, '创建加密副本').click()
    await page.getByText('已发送 1 条，接收 0 条。').waitFor()
    const info = await page.evaluate(() => window.__drive)
    assert.ok(info.writes >= 2 && info.remembered && !info.leaked)
    await button(page, '返回').click()
    await visit(page, 'syncCloud')
    await page.waitForFunction(() => document.querySelector('[data-settings-page=syncCloud] input[type=password]')?.value)
    assert.equal(await remember.getAttribute('aria-checked'), 'true')
    assert.equal(await page.evaluate(() => window.__drive.requests), info.requests)
    await sync.click()
    await page.getByText('没有需要同步的新内容。').waitFor()
    await password.fill('wrong-passphrase')
    await button(page, '同步并保存').click()
    await page.getByText(/无法解密网盘副本/).waitFor()
    await button(page, '网盘服务').click()
    await page.getByRole('option', { name: '自定义 WebDAV' }).click()
    assert.equal(await page.getByLabel('应用密码', { exact: true }).inputValue(), '')
    await toggle(page, '启用网盘同步').click()
    await button(page, '忘记本机配置').click()
    const forget = page.getByRole('dialog', { name: '忘记网盘配置？' })
    await button(forget, '忘记本机配置').click()
    await page.getByText('已清除本机保存的配置。').waitFor()
    assert.ok(await page.evaluate(writes => !window.__drive.remembered && window.__drive.writes === writes &&
      !/sync-fixture|app-fixture|fixture@drive/.test(JSON.stringify(localStorage)), info.writes))
  })

  await run('cloud edits pause only temporarily, restore preferences and retry a failed save without another transfer', async page => {
    await nativeDrive(page)
    await open(page, 'syncCloud')
    await toggle(page, '启用网盘同步').click()
    const auto = toggle(page, '自动同步')
    await auto.click()
    const username = page.getByLabel('网盘账号', { exact:true })
    const password = page.getByLabel('应用密码', { exact:true })
    await username.fill('fixture@drive.invalid')
    await password.fill('app-fixture')
    await page.getByLabel('同步密码', { exact:true }).fill('sync-fixture')
    await button(page, '立即同步').click()
    const dialog = page.getByRole('dialog', { name: '创建加密副本' })
    await dialog.getByLabel('确认同步密码').fill('sync-fixture')
    await button(dialog, '创建加密副本').click()
    await page.waitForFunction(() => localStorage.getItem('freeseek:syncCloud-auto') === '1')
    await username.fill('new@drive.invalid')
    await page.getByText('已暂停', {exact:true}).waitFor()
    assert.equal(await password.inputValue(), '')
    assert.equal(await page.evaluate(() => localStorage.getItem('freeseek:syncCloud-auto')), '1')
    await page.keyboard.press('Escape')
    await button(page, '继续编辑').click()
    assert.equal(await username.inputValue(), 'new@drive.invalid')
    await username.fill('fixture@drive.invalid')
    await page.getByText('已暂停', {exact:true}).waitFor({state:'hidden'})
    assert.ok(await password.inputValue())
    await username.fill('new@drive.invalid')
    await button(page,'返回').click()
    await button(page,'放弃修改').click()
    await visit(page,'syncCloud')
    await page.waitForFunction(() => document.querySelector('input[type=password]')?.value)
    assert.equal(await auto.getAttribute('aria-checked'),'true')
    assert.equal(await username.inputValue(),'fixture@drive.invalid')
    await auto.click()
    await password.fill('edit-for-original-only')
    await username.fill('new@drive.invalid')
    assert.equal(await password.inputValue(), '')
    await auto.click()
    await username.fill('fixture@drive.invalid')
    assert.equal(await password.inputValue(), 'edit-for-original-only')
    await password.fill('app-fixture')
    await button(page,'同步并保存').waitFor()
    assert.equal(await page.evaluate(() => localStorage.getItem('freeseek:syncCloud-auto')), '0')
    await button(page,'返回').click()
    await button(page,'放弃修改').click()
    await visit(page,'syncCloud')
    await page.waitForFunction(() => document.querySelector('input[type=password]')?.value)
    assert.equal(await auto.getAttribute('aria-checked'), 'false')
    await auto.click()
    await password.fill('changed-app')
    await page.evaluate(() => {
      const save = window.freeseekSync.saveSecret
      window.freeseekSync.saveSecret = async () => {
        window.freeseekSync.saveSecret = save
        throw new Error('simulated storage failure')
      }
    })
    await button(page,'同步并保存').click()
    await page.getByRole('alert').filter({hasText:'新设置还没保存'}).waitFor()
    const count = await page.evaluate(() => window.__drive.requests)
    await button(page,'重新保存设置').click()
    await button(page,'立即同步').waitFor()
    assert.equal(await page.evaluate(() => window.__drive.requests),count)
    await password.fill('changed-again')
    await auto.click()
    await button(page,'返回').click()
    await button(page,'放弃修改').click()
    assert.equal(await page.evaluate(() => localStorage.getItem('freeseek:syncCloud-auto')), '0')
  })

  await run('sync UI keeps a disabled drive locked and cancels a new endpoint without replacing saved credentials', async page => {
    await page.evaluate(() => {
      const original = {
        baseUrl: 'https://first.invalid/dav/', username: 'test', password: 'first-app', passphrase: 'first-sync-password',
      }
      const state = window.__lockedDrive = { reads: 0, saves: 0, forgets: 0, started: 0, cancelled: 0, wrong: false }
      let pending
      window.freeseekSync = {
        hasSecret: async () => ({ present: state.forgets === 0 }),
        readSecret: async () => { state.reads++; return { value: JSON.stringify(original) } },
        saveSecret: async () => { state.saves++ },
        clearSecret: async () => { state.forgets++ },
        dav: async params => {
          state.started++
          if (params.password !== 'second-app' || params.baseUrl !== 'https://second.invalid/dav/') state.wrong = true
          return new Promise(resolve => { pending = { id: params.id, resolve } })
        },
        close: async ({ id }) => {
          if (pending?.id === id) {
            state.cancelled++
            pending.resolve({ status: 200 })
            pending = undefined
          }
        },
      }
    })
    await open(page, 'syncCloud')
    const enable = toggle(page, '启用网盘同步')
    const snapshot = () => page.evaluate(() => window.__lockedDrive)
    const address = page.getByLabel('WebDAV 地址', { exact: true })
    const password = page.getByLabel('应用密码', { exact: true })
    const start = button(page, '同步并保存')
    await button(page, '忘记本机配置').waitFor()
    assert.equal((await snapshot()).reads, 0)
    await enable.click()
    await address.waitFor()
    assert.equal((await snapshot()).reads, 1)
    assert.ok(await password.inputValue())
    await address.fill('https://second.invalid/dav/')
    assert.equal(await password.inputValue(), '')
    await start.click()
    await page.getByText(/请填写网盘账号和应用密码/).waitFor()
    assert.equal((await snapshot()).started, 0)
    await password.fill('second-app')
    await start.click()
    await page.waitForFunction(() => window.__lockedDrive.started > 0)
    assert.ok(await enable.isDisabled())
    await button(page, '取消同步').click()
    await page.getByText('已取消同步。').waitFor()
    assert.deepEqual(await snapshot(), { reads: 1, saves: 0, forgets: 0, started: 1, cancelled: 1, wrong: false })
    assert.equal(await enable.getAttribute('aria-checked'), 'true')
    await button(page, '返回').click()
    await button(page, '放弃修改').click()
    await visit(page, 'syncCloud')
    await address.waitFor()
    assert.equal(await address.inputValue(), 'https://first.invalid/dav/')
    await enable.click()
    await button(page, '返回').click()
    await visit(page, 'syncCloud')
    assert.equal(await enable.getAttribute('aria-checked'), 'false')
    assert.equal(await password.count(), 0)
    await button(page, '忘记本机配置').click()
    await button(page.getByRole('dialog', { name: '忘记网盘配置？' }), '忘记本机配置').click()
    await page.getByText('已清除本机保存的配置。').waitFor()
    assert.deepEqual(await snapshot(), { reads: 2, saves: 0, forgets: 1, started: 1, cancelled: 1, wrong: false })
  })

  await run('sync UI handles QR images locally, requires explicit joining, and stops a pending invitation on confirmed back', async page => {
    await localNetwork(page)
    await open(page, 'syncLan')
    const enabled = toggle(page, '启用局域网同步')
    assert.equal(await enabled.getAttribute('aria-checked'), 'false')
    await enabled.click()
    assert.equal(await page.evaluate(() => window.__network.listen), 0)
    await button(page, '发起同步').click()
    const qr = page.getByRole('img', { name: '配对二维码' })
    await qr.waitFor()
    const qrPng = await qr.evaluate(async image => {
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      canvas.getContext('2d').drawImage(image, 0, 0)
      return canvas.toDataURL().split(',')[1]
    })
    await button(page, '复制配对码').click()
    await button(page, '已复制').waitFor()
    await page.keyboard.press('Escape')
    await button(page, '留在此页').click()
    assert.equal(await page.evaluate(() => window.__network.closed), false)
    await button(page, '返回').click()
    await button(page, '停止并离开').click()
    await button(page, '局域网同步').waitFor()
    assert.equal(await page.evaluate(() => window.__network.closed), true)
    await visit(page, 'syncLan')
    const input = page.getByLabel('一次性配对码')
    await button(page, '粘贴').click()
    const pasted = await input.inputValue()
    assert.ok(pasted.startsWith('FreeSeek1:'))
    await input.fill('')
    await page.locator('[data-settings-page=syncLan] input[type=file]').setInputFiles({
      name: 'pairing.png', mimeType: 'image/png', buffer: Buffer.from(qrPng, 'base64'),
    })
    await page.waitForFunction(() => document.querySelector('[data-settings-page=syncLan] textarea')?.value)
    assert.ok(await input.inputValue() === pasted)
    assert.equal(await page.evaluate(() => window.__network.connect), 0)
    await button(page, '加入同步').click()
    await page.getByRole('alert').filter({ hasText: /未找到可用的局域网/ }).waitFor()
    assert.equal(await page.evaluate(() => window.__network.connect), 1)
    assert.equal(await page.evaluate(() => JSON.stringify(localStorage).includes('FreeSeek1:')), false)
    await button(page, '发起同步').click()
    await qr.waitFor()
    await button(page, '取消同步').click()
    await page.getByText('已取消同步。').waitFor()
    assert.equal(await page.locator('[data-settings-page=syncLan] code').count(), 0)
  })

  await run('sync UI requires matching numbers and two approvals before exchanging chats', async page => {
    const context = await page.context().browser().newContext({
      locale: 'zh-CN', viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
    })
    const origin = new URL(page.url()).origin
    await context.route('**/*', route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.fulfill({ status: 503, body: '{}' }))
    const other = await context.newPage()
    try {
      await other.goto(page.url())
      await other.waitForFunction(() => window.__audit?.store.useChatStore.getState().ready)
      const devices = [page, other]
      const buffers = [[], []], listeners = [[], []]
      let connect
      const connected = new Promise(resolve => { connect = resolve })
      await Promise.all(devices.map(async (device, index) => {
        const peer = 1 - index
        await device.exposeFunction('__listen', () => connected)
        await device.exposeFunction('__connect', () => connect())
        await device.exposeFunction('__send', ({ data }) => {
          const read = listeners[peer].shift()
          if (read) read({ data })
          else buffers[peer].push(data)
        })
        await device.exposeFunction('__receive', () => buffers[index].length
          ? { data: buffers[index].shift() } : new Promise(resolve => listeners[index].push(resolve)))
        await device.evaluate(async index => {
          const a = window.__audit, f = a.fixtures
          await a.seed([f.session({
            id: 'walk-' + index, title: index ? '书店' : '河堤',
            messages: [f.user('msg-' + index, index ? '周末去书店。' : '周末在河堤散步。')],
          })])
          window.freeseekSync = {
            listen: async () => ({ address: '192.168.1.9', port: 15438 }),
            accept: window.__listen, connect: window.__connect, send: window.__send, receive: window.__receive,
            close: async () => {},
          }
        }, index)
        await open(device, 'syncLan')
        await toggle(device, '启用局域网同步').click()
      }))
      await button(page, '发起同步').click()
      const invite = await page.locator('[data-settings-page=syncLan] code').textContent()
      await other.getByLabel('一次性配对码').fill(invite)
      await button(other, '加入同步').click()
      const dialogs = devices.map(device => device.getByRole('dialog', { name: '核对两台设备上的数字' }))
      const numbers = await Promise.all(dialogs.map(dialog => dialog.locator('strong').textContent()))
      assert.ok(/^\d{6}$/.test(numbers[0]) && numbers[0] === numbers[1])
      const sessions = device => device.evaluate(() =>
        window.__audit.store.useChatStore.getState().sessions.map(chat => chat.title).sort())
      await button(dialogs[0], '数字一致').click()
      assert.deepEqual(await sessions(page), ['河堤'])
      assert.deepEqual(await sessions(other), ['书店'])
      await button(dialogs[1], '数字一致').click()
      for (const device of devices) {
        await device.getByText('已发送 1 条，接收 1 条。').waitFor()
        assert.deepEqual(await sessions(device), ['书店', '河堤'])
      }
    } finally {
      await context.close()
    }
  })

  await run('sync UI keeps native choices readable and navigable in a dark English split layout', async page => {
    await page.setViewportSize({ width: 1120, height: 760 })
    await page.evaluate(() => {
      window.freeseekSync = { readSecret: async () => ({}) }
      window.__audit.settings.setLocale('en-US')
      window.__audit.settings.setThemePreference('dark')
      window.__audit.settings.setFontScale(1.25)
    })
    await open(page)
    await visit(page, 'dataSync')
    await visit(page, 'syncLan')
    await toggle(page, 'Enable local network sync').click()
    const section = page.locator('[data-settings-page=syncLan]')
    assert.ok(await section.evaluate(el => el.scrollWidth <= el.clientWidth + 1 &&
      [...el.querySelectorAll('button')].every(button => button.scrollWidth <= button.clientWidth + 1)))
    await page.keyboard.press('Escape')
    await page.locator('[data-settings-page=dataSync]').waitFor()
    assert.ok(await page.locator('[data-settings-target=syncLan]').evaluate(el => el === document.activeElement))
    await page.keyboard.press('Escape')
    await page.locator('[data-settings-page=data]').waitFor()
    assert.ok(await page.locator('[data-settings-target=dataSync]').evaluate(el => el === document.activeElement))
  })
}
