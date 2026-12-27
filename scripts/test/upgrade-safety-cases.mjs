import assert from 'node:assert/strict'

export const runUpgradeSafetyCases = async (run) => {
  await run(
    'upgrade safety: a withdrawn update cannot be installed or revived by a stale mirror',
    async (page) => {
      const results = await page.evaluate(async () => {
        const u = window.__audit.update
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
        const results = []
        for (const cache of ['ready', 'partial', 'empty']) {
          let target = 'v99.0.1',
            mirror = false
          const current = 'v' + u.currentVersion()
          localStorage.removeItem('freeseek:update-cache')
          u.useUpdate.setState({ status: 'idle', release: null })
          window.Capacitor.nativePromise = async (_, method, options) => {
            if (method === 'hasFile')
              return {
                exists: cache === 'ready',
                path: 'cached.apk',
                partialBytes: cache === 'partial' ? 50 : 0,
              }
            if (method !== 'get') throw Error('unexpected ' + method)
            if (mirror && !options.url.startsWith('https://gh-proxy.com/'))
              return { status: 503, body: '' }
            const name = 'freeseek-' + target + '-release.apk'
            return {
              status: 200,
              body: JSON.stringify({
                tag_name: target,
                assets: [
                  {
                    name,
                    size: 100,
                    digest: 'sha256:' + 'b'.repeat(64),
                    browser_download_url:
                      'https://github.com/WikG1018/FreeSeekApp/releases/download/' +
                      target +
                      '/' +
                      name,
                  },
                ],
              }),
            }
          }
          const check = async () => {
            await u.checkForUpdate({ force: true })
            const { status, filePath, release, percent } = u.useUpdate.getState()
            return [status, !!filePath, release?.tag === current, percent]
          }
          const before = await check()
          target = current
          const after = await check()
          mirror = true
          target = 'v99.0.1'
          const stale = await check()
          results.push([before, after, stale, (await u.installUpdate()).installed])
        }
        return results
      })
      for (const [i, [before, after, stale, installed]] of results.entries()) {
        assert.equal(before[0], i === 0 ? 'ready' : 'available')
        assert.deepEqual(after, ['latest', false, true, 0])
        assert.deepEqual(stale, after)
        assert.equal(installed, false)
      }
    },
    (context) =>
      context.addInitScript(() => {
        window.CapacitorCustomPlatform = { name: 'android' }
        window.Capacitor = {
          PluginHeaders: [
            {
              name: 'Update',
              methods: ['get', 'hasFile', 'install'].map((name) => ({ name, rtype: 'promise' })),
            },
          ],
        }
      })
  )

  await run(
    'upgrade safety: old worker, delayed activation and late update cannot claim readiness',
    async (page) => {
      const states = await page.evaluate(async () => {
        const u = window.__audit.update
        const version = '99.0.0',
          files = ['static/js/main.12345678.js']
        const oldFetch = window.fetch,
          normalTimer = window.setTimeout
        window.fetch = async (url, options) =>
          String(url).includes('web-version.json')
            ? new Response(JSON.stringify({ version, files }))
            : String(url).includes('main.12345678')
              ? new Response('ok')
              : oldFetch(url, options)
        let active = '3.0.0',
          delayed,
          late
        const worker = {
          state: 'activated',
          postMessage: (_, ports) => ports[0].postMessage({ version: active, files }),
        }
        const reg = {
          active: worker,
          update: async () => {
            if (delayed)
              await new Promise((r) => {
                late = r
              })
          },
        }
        const sw = { controller: worker, getRegistration: async () => reg }
        Object.defineProperty(navigator, 'serviceWorker', { value: sw, configurable: true })
        window.setTimeout = (fn, ms, ...args) => normalTimer(fn, ms === 30000 ? 90 : ms, ...args)
        const check = async () => {
          await u.checkForUpdate({ force: true })
          for (let i = 0; i < 100 && u.useUpdate.getState().status === 'downloading'; ++i)
            await new Promise((r) => normalTimer(r, 10))
          return u.useUpdate.getState().status
        }
        const stale = await check()
        delayed = true
        const timeout = await check()
        delayed = false
        active = version
        const ready = await check()
        late()
        await new Promise((r) => normalTimer(r, 100))
        window.setTimeout = normalTimer
        return [stale, timeout, ready, u.useUpdate.getState().status]
      })
      assert.deepEqual(states, ['available', 'available', 'ready', 'ready'])
    }
  )

  await run(
    'upgrade safety: failed draft write blocks reload, other drafts save and a retry succeeds',
    async (page) => {
      const result = await page.evaluate(async () => {
        const { update, drafts } = window.__audit
        const set = Storage.prototype.setItem,
          key = 'freeseek:draft-texts:null'
        Storage.prototype.setItem = function (k, v) {
          if (k === key) throw new DOMException('quota', 'QuotaExceededError')
          return set.call(this, k, v)
        }
        drafts.setDraftText(null, '未保存')
        drafts.setDraftText('other', '已保存')
        update.useUpdate.setState({
          release: { version: '99.0.0', webFiles: ['main.js'] },
          status: 'ready',
        })
        const failure = await update.installUpdate()
        const saved = JSON.parse(localStorage.getItem('freeseek:draft-texts:"other"')).text
        Storage.prototype.setItem = set
        const second = await window.fixtureClose()
        return [failure.reason, saved, second, JSON.parse(localStorage.getItem(key)).text]
      })
      assert.deepEqual(result, ['draft-unsaved', '已保存', true, '未保存'])
    },
    (context) =>
      context.addInitScript(() => {
        window.freeseekBeforeClose = (check) => {
          window.fixtureClose = check
          return () => {}
        }
      })
  )

  await run(
    'upgrade safety: Windows close checks unsent attachments in inactive drafts',
    async (page) => {
      const states = await page.evaluate(async () => {
        const { drafts } = window.__audit
        drafts.setDraftText(null, '纯文字')
        const before = await window.fixtureClose()
        drafts.addDraftFiles(
          'inactive',
          [new File(['clip'], 'paste.txt', { type: 'text/plain' })],
          '',
          { deferUpload: true }
        )
        const pending = await window.fixtureClose()
        drafts.clearDraft('inactive')
        return [before, pending, await window.fixtureClose()]
      })
      assert.deepEqual(states, [true, 'draft-attachments', true])
    },
    (context) =>
      context.addInitScript(() => {
        window.freeseekBeforeClose = (check) => {
          window.fixtureClose = check
          return () => {}
        }
      })
  )
}
