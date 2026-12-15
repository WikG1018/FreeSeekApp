import assert from 'node:assert/strict'

export const runCompatibilityCases = async (run) => {
  await run(
    'legacy cursor requests preserve all imported chats, files and storage totals',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit,
          f = a.fixtures,
          now = Date.now()
        const file = (id) => ({
          id,
          name: id + '.txt',
          serverId: null,
          size: 4,
          isImage: false,
          mimeType: 'text/plain',
        })
        await a.seed(
          [
            f.session({
              id: 'cursor-a',
              messages: [f.user('a', 'A', { files: [file('file-a')] })],
            }),
            f.session({
              id: 'cursor-b',
              messages: [f.user('b', 'B', { files: [file('file-b')] })],
            }),
            f.session({ id: 'cursor-c', messages: [f.user('c', 'C')] }),
          ],
          [
            { id: 'file-a', blob: new Blob(['AAAA']) },
            { id: 'file-b', blob: new Blob(['BBBB']) },
          ]
        )
        const pack = await a.backup.exportHistory()
        await a.backup.clearHistory()
        const { added: count } = await a.backup.importHistory(new File([pack.blob], pack.name))
        const totals = await a.db.getStorageSummary()
        return {
          count,
          files: totals.fileCount,
          bytes: totals.originalBytes,
          ids: a.store.useChatStore
            .getState()
            .sessions.map((s) => s.id)
            .sort(),
          original: await (await a.db.loadFile('file-b')).text(),
        }
      })
      assert.deepEqual(result, {
        count: 3,
        files: 2,
        bytes: 8,
        ids: ['cursor-a', 'cursor-b', 'cursor-c'],
        original: 'BBBB',
      })
    },
    (context) =>
      context.addInitScript(() => {
        delete IDBCursor.prototype.request
      })
  )

  await run(
    'v13 repairs a partial legacy summary index without changing stored conversations',
    async (page) => {
      const result = await page.evaluate(async () => ({
        ids: (await window.__audit.db.loadSessionSummaries()).map((s) => s.id).sort(),
        text: (await window.__audit.db.loadSession('index-b')).messages[0].content,
      }))
      assert.deepEqual(result, { ids: ['index-a', 'index-b'], text: '完整保留 B' })
    },
    (context) =>
      context.addInitScript(() => {
        delete IDBCursor.prototype.request
        window.__seedReady = new Promise((resolve, reject) => {
          const request = indexedDB.open('freeseek', 12)
          request.onupgradeneeded = () => {
            for (const name of [
              'sessions',
              'sessionSummaries',
              'files',
              'sessionsStaging',
              'filesStaging',
            ]) {
              const store = request.result.createObjectStore(name, { keyPath: 'id' })
              if (name === 'sessionSummaries')
                store.createIndex('fileIds', 'fileIds', { multiEntry: true })
            }
          }
          request.onerror = () => reject(request.error)
          request.onsuccess = () => {
            const db = request.result,
              tx = db.transaction(['sessions', 'sessionSummaries'], 'readwrite'),
              now = Date.now()
            for (const suffix of ['a', 'b']) {
              const session = {
                id: 'index-' + suffix,
                title: suffix,
                createdAt: now,
                updatedAt: now,
                messages: [
                  {
                    id: suffix,
                    role: 'user',
                    content: '完整保留 ' + suffix.toUpperCase(),
                    files: [],
                    createdAt: now,
                  },
                ],
              }
              tx.objectStore('sessions').put(session)
              if (suffix === 'a')
                tx.objectStore('sessionSummaries').put({
                  id: session.id,
                  title: suffix,
                  createdAt: now,
                  updatedAt: now,
                  fileIds: [],
                })
            }
            tx.oncomplete = () => {
              db.close()
              resolve()
            }
            tx.onerror = () => reject(tx.error)
          }
        })
      })
  )
  await run(
    'data import appends chats, confirms duplicates, and cancellation or invalid ZIP keeps history',
    async (page) => {
      const encoded = await page.evaluate(async () => {
        const a = window.__audit,
          f = a.fixtures
        const target = f.session({
          id: 'import-ui-new',
          title: 'Imported UI',
          messages: [f.user('target', 'Imported through UI')],
        })
        const blob = await a.exportArchive([target])
        const base64 = await new Promise((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result).split(',')[1])
          reader.onerror = reject
          reader.readAsDataURL(blob)
        })
        await a.seed([
          f.session({
            id: 'import-ui-original',
            title: 'Original UI',
            messages: [f.user('original', 'Keep until confirmed')],
          }),
        ])
        a.settingsDialog.openSettings('data')
        return base64
      })
      const input = page.locator('input[type="file"][accept*="application/zip"]'),
        file = {
          name: 'native-backup.zip',
          mimeType: 'application/zip',
          buffer: Buffer.from(encoded, 'base64'),
        }
      await input.setInputFiles(file)
      await page.getByRole('button', { name: '取消', exact: true }).click()
      assert.equal(
        await page.evaluate(() => window.__audit.store.useChatStore.getState().sessions[0].title),
        'Original UI'
      )
      await input.setInputFiles(file)
      // 暂停第一次文件读取，在校验期间实际按返回并点遮罩。
      await page.evaluate(() => {
        const read = Blob.prototype.arrayBuffer
        const pause = new Promise((resolve) => {
          window.__resumeImport = resolve
        })
        Blob.prototype.arrayBuffer = async function () {
          Blob.prototype.arrayBuffer = read
          await pause
          return read.call(this)
        }
      })
      await page.getByRole('button', { name: '开始导入', exact: true }).click()
      const working = page.getByRole('dialog', { name: '正在导入', exact: true })
      await working.waitFor()
      // Dismissing the progress sheet minimizes it without cancelling the import.
      const progress = page.locator('[data-settings-target="import-progress"]')
      for (const minimize of [
        () => page.keyboard.press('Escape'),
        () => page.mouse.click(4, 4),
        () => working.getByRole('button', { name: '收起', exact: true }).click(),
      ]) {
        await minimize()
        await working.waitFor({ state: 'hidden' })
        await progress.getByText('查看进度', { exact: true }).waitFor()
        assert.equal(await page.evaluate(() => window.__audit.store.useChatStore.getState().sessions[0].title), 'Original UI')
        await progress.click()
        await working.waitFor()
      }
      assert.ok(
        await working.evaluate((el) => {
          const box = el.getBoundingClientRect()
          return el.contains(
            document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
          )
        })
      )
      await page.evaluate(() => window.__resumeImport())
      await page.getByRole('dialog', { name: '导入完成', exact: true }).waitFor()
      const titles = () => page.evaluate(() =>
        window.__audit.store.useChatStore.getState().sessions.map(({ title }) => title).sort()
      )
      assert.deepEqual(await titles(), ['Imported UI', 'Original UI'])
      await page.getByRole('button', { name: '稍后', exact: true }).click()
      await input.setInputFiles({
        name: 'broken.zip',
        mimeType: 'application/zip',
        buffer: Buffer.from('Invalid ZIP'),
      })
      await page.getByRole('button', { name: '开始导入', exact: true }).click()
      await page.getByRole('dialog', { name: '导入失败', exact: true }).waitFor()
      assert.deepEqual(await titles(), ['Imported UI', 'Original UI'])
      await page
        .getByRole('dialog', { name: '导入失败', exact: true })
        .getByRole('button', { name: '关闭', exact: true })
        .click()
      await input.setInputFiles(file)
      await page.getByRole('button', { name: '开始导入', exact: true }).click()
      const duplicates = page.getByRole('dialog', { name: '选择保留哪一份', exact: true })
      await duplicates.waitFor()
      assert.equal(await duplicates.getByRole('radio', { name: /保留本机/ }).isChecked(), true)
      await duplicates.getByRole('button', { name: '取消', exact: true }).click()
      await duplicates.waitFor({ state: 'hidden' })
      assert.deepEqual(await titles(), ['Imported UI', 'Original UI'])
    }
  )

  await run(
    'missing legacy WebView APIs cannot prevent startup, chat or diagnostic export',
    async (page) => {
      await page.locator('#fs-startup').waitFor({ state: 'hidden' })
      const result = await page.evaluate(async () => {
        const a = window.__audit,
          f = a.fixtures
        a.settings.setApiKey('sk-LEGACY_PRIVATE_CANARY_123')
        const session = f.session()
        await a.seed([session])
        const fetch = window.fetch
        window.fetch = async (url, init) =>
          String(url).endsWith('/messages') ? a.response() : fetch(url, init)
        a.drafts.setDraftText(session.id, 'Legacy test')
        a.store.sendMessage(session.id)
        await a.waitIdle()
        const pack = await a.diagnosticBundle.createDiagnosticBundle(),
          files = {}
        for await (const entry of a.readArchive(new File([pack.blob], pack.name))) {
          files[entry.path] = await (await a.readEntry(entry)).text()
        }
        const stop = new AbortController()
        stop.abort()
        let aborted = false
        try {
          stop.signal.throwIfAborted()
        } catch (error) {
          aborted = error.name === 'AbortError'
        }
        return {
          status: a.store.useChatStore.getState().sessionCache[session.id].messages.at(-1).status,
          ready: getComputedStyle(document.getElementById('fs-startup')).display === 'none',
          zipEntries: Object.keys(files).length,
          json: JSON.stringify(files),
          aborted,
          reverse: [1, 2, 3].toReversed(),
          sorted: [3, 1, 2].toSorted(),
          own: Object.hasOwn({ a: 1 }, 'a'),
        }
      })
      assert.equal(result.status, 'done')
      assert.equal(result.ready, true)
      assert.equal(result.zipEntries, 6)
      assert.doesNotMatch(result.json, /LEGACY_PRIVATE_CANARY/)
      assert.equal(result.aborted, true)
      assert.equal(result.own, true)
      assert.deepEqual(result.reverse, [3, 2, 1])
      assert.deepEqual(result.sorted, [1, 2, 3])
    },
    async (context) => {
      await context.addInitScript(() => {
        for (const [target, names] of [
          [Array.prototype, ['at', 'toReversed', 'toSorted']],
          [Object, ['hasOwn', 'fromEntries']],
          [Promise, ['allSettled']],
          [String.prototype, ['replaceAll']],
          [Blob.prototype, ['text', 'arrayBuffer', 'stream']],
          [AbortSignal.prototype, ['throwIfAborted']],
          [crypto, ['randomUUID']],
          [Intl, ['DisplayNames']],
          [MediaQueryList.prototype, ['addEventListener', 'removeEventListener']],
        ]) {
          for (const name of names) {
            Object.defineProperty(target, name, {
              configurable: true,
              writable: true,
              value: undefined,
            })
          }
        }
        window.ResizeObserver = undefined
      })
    }
  )

  await run(
    'plain text bypasses file preparation and runtime failures are diagnosed without user content',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        a.settings.setApiKey('sk-legacy-fixture-only')
        a.settings.setSearch(true)
        const session = a.fixtures.session()
        await a.seed([session])
        const originalFetch = window.fetch
        let requests = 0
        window.fetch = async (url, init) => {
          if (!String(url).endsWith('/messages')) return originalFetch(url, init)
          requests++
          return a.response()
        }
        const originalReverse = Array.prototype.toReversed
        Array.prototype.toReversed = undefined
        const error = a.diagnostics.diagnosticError(
          new TypeError('context.toReversed is not a function PRIVATE_CHAT_CANARY')
        )
        try {
          a.drafts.setDraftText(session.id, '111')
          a.store.sendMessage(session.id)
          await a.waitIdle()
        } finally {
          Array.prototype.toReversed = originalReverse
          window.fetch = originalFetch
        }
        return {
          status: a.store.useChatStore.getState().sessionCache[session.id].messages.at(-1).status,
          requests,
          error,
        }
      })
      assert.equal(result.status, 'done')
      assert.equal(result.requests, 1)
      assert.equal(result.error.reason, 'runtime-capability')
      assert.equal(result.error.runtimeApi, 'toReversed')
      assert.doesNotMatch(JSON.stringify(result.error), /PRIVATE_CHAT_CANARY/)
    }
  )

  await run(
    'mobile taps skip scroll measurements and only a single-finger drag checks its container',
    async (page) => {
      await page.setViewportSize({ width: 390, height: 844 })
      const result = await page.evaluate(() => {
        const container = document.createElement('div')
        const target = document.createElement('div')
        container.style.cssText = 'position:fixed; width:40px; height:20px; overflow:auto'
        target.style.height = '100px'
        container.append(target)
        document.querySelector('[data-fs-app-frame]').append(container)
        const getStyle = window.getComputedStyle
        let reads = 0
        window.getComputedStyle = (element, pseudo) => {
          reads++
          return getStyle(element, pseudo)
        }
        const dispatch = (node, type, count) =>
          node.dispatchEvent(new TouchEvent(type, {
            bubbles: true,
            cancelable: true,
            touches: Array.from({ length: count }, (_, identifier) => new Touch({ identifier, target: node })),
          }))
        try {
          dispatch(target, 'touchstart', 1)
          const tapReads = reads
          dispatch(target, 'touchend', 0)
          dispatch(target, 'touchstart', 1)
          const scrollAllowed = dispatch(target, 'touchmove', 1)
          const firstMoveReads = reads
          dispatch(target, 'touchmove', 1)
          const repeatedMoveReads = reads - firstMoveReads
          dispatch(target, 'touchend', 0)
          const button = document.querySelector('[data-fs-app-frame] button')
          dispatch(button, 'touchstart', 1)
          const pageScrollBlocked = !dispatch(button, 'touchmove', 1)
          dispatch(button, 'touchstart', 2)
          const pinchAllowed = dispatch(button, 'touchmove', 2)
          dispatch(button, 'touchend', 0)
          return { tapReads, firstMoveReads, repeatedMoveReads, scrollAllowed, pageScrollBlocked, pinchAllowed }
        } finally {
          window.getComputedStyle = getStyle
          container.remove()
        }
      })
      assert.ok(result.firstMoveReads > 0)
      assert.equal(result.tapReads, 0)
      assert.equal(result.repeatedMoveReads, 0)
      assert.equal(result.scrollAllowed, true)
      assert.equal(result.pageScrollBlocked, true)
      assert.equal(result.pinchAllowed, true)
    }
  )

  await run(
    'foreground restores the composer when a transient visual viewport reports zero height',
    async (page) => {
      const input = page.getByTestId('chat-composer').locator('textarea')
      await input.fill('保留输入草稿')
      const output = await page.evaluate(async () => {
        const viewport = window.visualViewport
        const frame = document.querySelector('[data-fs-app-frame]')
        const plainFocus = frame.style.getPropertyValue('--app-viewport-height')
        Object.defineProperty(viewport, 'height', { configurable: true, value: 0 })
        viewport.dispatchEvent(new Event('resize'))
        await new Promise(requestAnimationFrame)
        const minimum = frame.getBoundingClientRect().height
        Object.defineProperty(viewport, 'height', { configurable: true, value: 575 })
        window.dispatchEvent(new Event('freeseek:native-foreground'))
        const recovered = frame.getBoundingClientRect().height
        delete viewport.height
        viewport.dispatchEvent(new Event('resize'))
        return { plainFocus, minimum, recovered }
      })
      assert.equal(output.plainFocus, '', 'normal focus does not change the full-height layout')
      assert.ok(output.minimum > 300)
      assert.equal(output.recovered, 575)
      assert.equal(await input.inputValue(), '保留输入草稿')
    }
  )

  await run(
    'startup shows only the local brand mark and joins the actual home position',
    async (page) => {
      const startup = page.locator('#fs-startup')
      await page.waitForFunction(() => {
        const mark = document.getElementById('fs-startup-mark')
        return (
          mark.complete && mark.naturalWidth > 0 && typeof window.__finishStartup === 'function'
        )
      })
      assert.equal(await startup.locator('img').isVisible(), true)
      assert.equal((await startup.innerText()).trim(), '')
      assert.equal(await startup.getByRole('button').count(), 0)
      const palette = await page.locator('#fs-startup').evaluate((node) => ({
        color: getComputedStyle(node).getPropertyValue('--startup-rgb').trim(),
        mode: document.documentElement.getAttribute('data-fs-startup-theme'),
        style: document.documentElement.getAttribute('data-fs-theme'),
      }))
      assert.equal(palette.style, 'classic')
      assert.equal(palette.color, palette.mode === 'dark' ? '21,21,23' : '255,255,255')
      await page.evaluate(() => window.__finishStartup())
      await page.waitForFunction(() => Boolean(document.querySelector('#root > .app-scaler')))
      assert.equal(
        await page.evaluate(() => window.__audit.store.useChatStore.getState().ready),
        false
      )
      assert.equal(await startup.locator('img').isVisible(), true)
      assert.equal((await startup.innerText()).trim(), '')
      const movement = await page.evaluate(() => {
        const panel = document.getElementById('fs-startup')
        return new Promise((resolve) => {
          const observer = new MutationObserver(() => {
            if (panel.dataset.handoff !== 'home') return
            observer.disconnect()
            const mark = document.getElementById('fs-startup-mark')
            const target = document.querySelector('[data-startup-target]')
            const rect = (element) => {
              const { top, left, width } = element.getBoundingClientRect()
              return { top, left, width }
            }
            const frames = [rect(mark)]
            const facts = {
              landing: rect(target),
              hiddenTarget: getComputedStyle(target).opacity === '0',
              sameImage: target.querySelector('img').src === mark.src,
              interactive: getComputedStyle(panel).pointerEvents === 'none',
            }
            const sample = () => {
              if (panel.style.display === 'none') {
                resolve({ frames, ...facts })
              } else {
                frames.push(rect(mark))
                requestAnimationFrame(sample)
              }
            }
            requestAnimationFrame(sample)
          })
          observer.observe(panel, { attributes: true, attributeFilter: ['data-handoff'] })
          window.__finishStartupStorage()
        })
      })
      const end = movement.frames.at(-1)
      assert.ok(movement.frames[0].width > end.width)
      assert.ok(new Set(movement.frames.map(({ width }) => Math.round(width))).size >= 5)
      for (const axis of ['left', 'top', 'width']) {
        assert.ok(Math.abs(end[axis] - movement.landing[axis]) < 0.75, JSON.stringify(movement))
      }
      assert.ok(movement.hiddenTarget && movement.sameImage && movement.interactive)
      await startup.waitFor({ state: 'hidden' })
      const home = page.getByTestId('welcome-whale')
      assert.equal(await home.evaluate((node) => getComputedStyle(node).opacity), '1')
    },
    async (context) => {
      await context.addInitScript(() => {
        localStorage.setItem('freeseek:theme-preference', 'dark')
        localStorage.setItem('freeseek:font-scale', '1.25')
        window.__seedReady = new Promise((resolve) => {
          window.__finishStartup = resolve
        })
        const storage = new Promise((resolve) => {
          window.__finishStartupStorage = resolve
        })
        const open = IDBFactory.prototype.open
        IDBFactory.prototype.open = function (name, ...args) {
          const request = open.call(this, name, ...args)
          if (name === 'freeseek') {
            const addListener = request.addEventListener.bind(request)
            request.addEventListener = (type, listener, options) => {
              addListener(
                type,
                type === 'success'
                  ? (event) => storage.then(() => listener.call(request, event))
                  : listener,
                options
              )
            }
          }
          return request
        }
      })
    },
    false
  )

  await run(
    'restoring a chat reveals that chat directly and reduced motion skips the handoff',
    async (page) => {
      await page.locator('#fs-startup').waitFor({ state: 'hidden' })
      await page.evaluate(async () => {
        const { seed, fixtures } = window.__audit
        await seed([
          fixtures.session({
            id: 'startup-resume',
            title: '重启衔接测试',
            messages: [fixtures.user('startup-message', '继续整理计划')],
          }),
        ])
      })
      await page.addInitScript(() => {
        window.__startupRoutes = []
        new MutationObserver((records) => {
          for (const { target } of records) {
            if (target.id === 'fs-startup' && target.dataset.handoff) {
              window.__startupRoutes.push(target.dataset.handoff)
            }
          }
        }).observe(document, {
          subtree: true,
          attributes: true,
          attributeFilter: ['data-handoff'],
        })
      })
      const checkResumed = async () => {
        await page.locator('#fs-startup').waitFor({ state: 'hidden' })
        await page.getByTestId('chat-header').getByText('重启衔接测试', { exact: true }).waitFor()
        assert.equal(await page.getByTestId('welcome-whale').count(), 0)
        return page.evaluate(() => window.__startupRoutes)
      }
      await page.reload()
      assert.deepEqual(await checkResumed(), ['page'])
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.reload()
      assert.deepEqual(await checkResumed(), [])
    }
  )

  await run(
    'startup page selection persists and opens the new-chat home while preserving history',
    async (page) => {
      const id = 'startup-page-saved-chat'
      const title = '周末计划'
      const originalText = '周六上午去图书馆'
      const draft = '还没发出的补充计划'
      await page.evaluate(
        async ({ id, title, originalText, draft }) => {
          const a = window.__audit
          await a.seed([
            a.fixtures.session({
              id,
              title,
              messages: [a.fixtures.user('weekend-plan', originalText)],
            }),
          ])
          a.drafts.setDraftText(id, draft)
          a.drafts.flushDraftTexts()
        },
        { id, title, originalText, draft }
      )

      const openPreferences = async () => {
        await page.locator('#fs-startup').waitFor({ state: 'hidden' })
        await page.evaluate(() => window.__audit.settingsDialog.openSettings('home'))
        await page.getByRole('button', { name: '对话偏好', exact: true }).click()
      }
      const row = page.getByRole('button', { name: '启动后打开', exact: true })
      const menu = page.getByRole('listbox', { name: '启动后打开', exact: true })

      await openPreferences()
      await row.getByText('上次对话', { exact: true }).waitFor()
      await row.click()
      await menu.waitFor()
      assert.deepEqual(await menu.getByRole('option').allTextContents(), ['上次对话', '新对话首页'])
      assert.equal(
        await menu
          .getByRole('option', { name: '上次对话', exact: true })
          .getAttribute('aria-selected'),
        'true'
      )
      await page.evaluate(() => {
        const setItem = Storage.prototype.setItem
        window.__restoreStartupStorage = () => {
          Storage.prototype.setItem = setItem
        }
        Storage.prototype.setItem = function (key, value) {
          if (key === 'freeseek:startup-page') {
            throw new DOMException('Test storage failure', 'QuotaExceededError')
          }
          return setItem.call(this, key, value)
        }
      })
      await menu.getByRole('option', { name: '新对话首页', exact: true }).click()
      await page.getByRole('alert').filter({ hasText: '启动选项保存失败' }).waitFor()
      await row.getByText('上次对话', { exact: true }).waitFor()
      await page.evaluate(() => window.__restoreStartupStorage())

      await row.click()
      await menu.getByRole('option', { name: '新对话首页', exact: true }).click()
      await row.getByText('新对话首页', { exact: true }).waitFor()
      assert.equal(
        await page.evaluate(() => window.__audit.store.useChatStore.getState().activeId),
        id
      )

      await page.reload()
      await page.getByTestId('welcome-whale').waitFor()
      assert.deepEqual(
        await page.evaluate(async (id) => {
          const a = window.__audit
          const state = a.store.useChatStore.getState()
          return {
            active: state.activeId,
            ids: state.sessions.map((session) => session.id),
            loaded: Object.keys(state.sessionCache),
            savedText: (await a.db.loadSession(id)).messages[0].content,
            savedDraft: a.drafts.getDraft(id).text,
          }
        }, id),
        { active: null, ids: [id], loaded: [], savedText: originalText, savedDraft: draft }
      )

      await openPreferences()
      await row.getByText('新对话首页', { exact: true }).waitFor()
      await row.click()
      await menu.getByRole('option', { name: '上次对话', exact: true }).click()
      await row.getByText('上次对话', { exact: true }).waitFor()
      await page.reload()
      await page.getByTestId('chat-header').getByText(title, { exact: true }).waitFor()
      await page.getByText(originalText, { exact: true }).waitFor()
      assert.equal(
        await page.evaluate(() => window.__audit.store.useChatStore.getState().activeId),
        id
      )
    }
  )

  await run('startup restores the durable chat or explicit home when WebView preferences lag behind', async (page) => {
    const id = 'durable-newly-finished-chat'
    await page.evaluate(async (id) => {
      const a = window.__audit
      await a.seed([a.fixtures.session({ id, title: '新完成的对话' })])
      await a.settings.setStartupPage('last-chat')
      if ((await a.db.loadStartupRoute()).activeChat !== id) throw new Error('Selection was not committed')
      localStorage.removeItem('freeseek:active-session')
      localStorage.setItem('freeseek:startup-page', 'new-chat')
    }, id)
    await page.reload()
    await page.waitForFunction(id => window.__audit?.store.useChatStore.getState().activeId === id, id)
    await page.evaluate(async id => {
      const a = window.__audit
      a.store.newChat()
      if ((await a.db.loadStartupRoute()).activeChat !== null) throw new Error('Home was not committed')
      localStorage.setItem('freeseek:active-session', id)
    }, id)
    await page.reload()
    await page.getByTestId('welcome-whale').waitFor()
    assert.equal(await page.evaluate(() => window.__audit.store.useChatStore.getState().activeId), null)
  })

  await run('chat saves request strict durability and retry on a WebView without transaction options', async (page) => {
    const result = await page.evaluate(async () => {
      const a = window.__audit
      const original = IDBDatabase.prototype.transaction
      let modern = true, strictCalls = 0, legacyCalls = 0
      IDBDatabase.prototype.transaction = function(stores, mode, options) {
        if (this.name === 'freeseek' && mode === 'readwrite') {
          if (options?.durability === 'strict') {
            strictCalls++
            if (!modern) throw new TypeError('Unsupported transaction options')
          } else if (!modern) legacyCalls++
        }
        return original.apply(this, arguments)
      }
      try {
        await a.db.saveSession(a.fixtures.session({ id:'strict-modern' }))
        modern = false
        await a.db.saveSession(a.fixtures.session({ id:'strict-legacy' }))
        return { strictCalls, legacyCalls, saved:!!await a.db.loadSession('strict-legacy') }
      } finally { IDBDatabase.prototype.transaction = original }
    })
    assert.equal(result.strictCalls, 2)
    assert.ok(result.legacyCalls >= 1 && result.saved)
  })

  await run('Android stores a confirmed startup selection outside the WebView database', async (page) => {
    const result = await page.evaluate(async () => {
      const a = window.__audit
      await a.seed([a.fixtures.session({ id: 'native-route-chat' })])
      await a.settings.setStartupPage('new-chat')
      const selected = await a.db.loadStartupRoute()
      a.store.newChat()
      const home = await a.db.loadStartupRoute()
      const request = indexedDB.open('freeseek')
      const db = await new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error) })
      const tx = db.transaction('historyState'), store = tx.objectStore('historyState')
      const [chat, page] = [store.get('activeChat'), store.get('startupPage')]
      await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error) })
      db.close()
      return { selected, home, webWrites: chat.result !== undefined || page.result !== undefined }
    })
    assert.deepEqual(result.selected, { activeChat:'native-route-chat', startupPage:'new-chat', chatSource:'native', pageSource:'native' })
    assert.deepEqual(result.home, { ...result.selected, activeChat:null })
    assert.equal(result.webWrites, false)
  }, (context) => context.addInitScript(() => {
    const values = {}
    window.CapacitorCustomPlatform = {name: 'android'}
    window.Capacitor = {
      PluginHeaders: [{name:'StartupRoute', methods:['save','read'].map(name => ({name,rtype:'promise'}))}],
      nativePromise: async (plugin, method, options) => {
        if (plugin !== 'StartupRoute') return {}
        if (method === 'save') Object.assign(values, options)
        return {...values}
      },
    }
  }))

  for (const broken of [false, true]) {
    await run(
      'Android restore keeps the native surface until ' + (broken ? 'recovery is visible' : 'chat is visible'),
      async (page) => {
        await page.waitForFunction(() => window.__restoreSignals?.length)
        assert.deepEqual(await page.evaluate(() => window.__restoreSignals), [
          { chat: !broken, failure: broken, markHidden: true },
        ])
        if (broken) await page.locator('#fs-startup-retry').waitFor()
        else await page.getByTestId('chat-composer').waitFor()
      },
      async (context) => {
        await context.addInitScript(() => {
          window.__restoreSignals = []
          window.Capacitor = {
            nativePromise: async (plugin, method) => {
              if (plugin === 'StartupHandoff' && method === 'restored') {
                window.__restoreSignals.push({
                  chat: !!document.querySelector('[data-fs-app-frame]') &&
                    document.getElementById('fs-startup').style.display === 'none',
                  failure: document.getElementById('fs-startup-failure').style.display === 'block',
                  markHidden: document.getElementById('fs-startup-mark').style.display === 'none',
                })
              }
              return {}
            },
          }
          Object.defineProperty(window, '__FreeSeekStartup', {
            configurable: true,
            set(guard) {
              Object.defineProperty(window, '__FreeSeekStartup', { value: guard, configurable: true })
              guard.restoring()
              guard.restoring()
            },
          })
        })
        if (broken) await context.route('**/static/js/main.*.js', (route) => route.abort())
      },
      !broken
    )
  }

  await run(
    'blocked application script shows recovery controls without loading the application',
    async (page) => {
      await page.getByRole('heading', { name: 'FreeSeek 未能启动', exact: true }).waitFor()
      assert.equal(
        await page.getByRole('button', { name: '重新启动', exact: true }).isVisible(),
        true
      )
      assert.equal(
        await page.getByRole('button', { name: '导出启动诊断', exact: true }).isVisible(),
        true
      )
      assert.equal(await page.evaluate(() => document.getElementById('root').childElementCount), 0)
    },
    async (context) => {
      await context.route('**/static/js/main.*.js', (route) => route.abort())
    },
    false
  )

  await run(
    'startup keeps the ready home visible after a WebView layout notification',
    async (page) => {
      await page.waitForFunction(() => window.__startupNotificationSent === true)
      assert.equal(
        await page.evaluate(() => window.__layoutWarningLeftStartupRunning),
        true,
        'The layout notification should leave the startup guard active'
      )
      await page.locator('#fs-startup').waitFor({ state: 'hidden', timeout: 3500 })
      assert.equal(await page.locator('#fs-startup-failure').isVisible(), false)
      await page.getByPlaceholder('发消息', { exact: true }).waitFor({ state: 'visible' })
    },
    async (context) => {
      await context.addInitScript(() => {
        Object.defineProperty(window, '__FreeSeekStartup', {
          configurable: true,
          set(guard) {
            const notify = () => {
              window.dispatchEvent(
                new ErrorEvent('error', {
                  message: 'ResizeObserver loop completed with undelivered notifications.',
                })
              )
            }
            const ready = guard.ready
            guard.ready = (handoff) =>
              ready((reveal) => {
                notify()
                window.__startupNotificationSent = true
                handoff(reveal)
              })
            Object.defineProperty(window, '__FreeSeekStartup', { value: guard, configurable: true })
            notify()
            window.__layoutWarningLeftStartupRunning =
              document.getElementById('fs-startup-failure').style.display === 'none'
          },
        })
      })
    }
  )
  await run(
    'startup defers to explicit failures after entering the home transition',
    async (page) => {
      await page.waitForFunction(() => window.__startupNotificationSent === true)
      await page.locator('#fs-startup').waitFor({ state: 'hidden', timeout: 3500 })
      await page.evaluate(() => window.__FreeSeekStartup.fail('render', new TypeError('Render failed')))
      await page.getByRole('heading', { name: 'FreeSeek 界面显示异常', exact: true }).waitFor()
    },
    async (context) => {
      await context.addInitScript(() => {
        Object.defineProperty(window, '__FreeSeekStartup', {
          configurable: true,
          set(guard) {
            const ready = guard.ready
            guard.ready = (handoff) =>
              ready((reveal) => {
                window.dispatchEvent(new ErrorEvent('error', { message: 'Unclassified browser event' }))
                window.__startupNotificationSent = true
                handoff(reveal)
              })
            Object.defineProperty(window, '__FreeSeekStartup', { value: guard, configurable: true })
          },
        })
      })
    }
  )
  await run(
    'startup recovery can export metadata without exposing raw exception content',
    async (page) => {
      await page.evaluate(() => {
        const error = new TypeError('sk-SECRET_STARTUP_CANARY chat content')
        error.name = 'PRIVATE_STARTUP_ERROR_NAME'
        window.__FreeSeekStartup.fail('render', error)
      })
      await page.getByRole('heading', { name: 'FreeSeek 界面显示异常', exact: true }).waitFor()
      const wait = page.waitForEvent('download')
      await page.getByRole('button', { name: '导出启动诊断', exact: true }).click()
      const download = await wait
      const stream = await download.createReadStream()
      const chunks = []
      for await (const chunk of stream) {
        chunks.push(chunk)
      }
      const text = Buffer.concat(chunks).toString('utf8')
      assert.doesNotMatch(text, /SECRET_STARTUP_CANARY|chat content|PRIVATE_STARTUP_ERROR_NAME/)
      assert.equal(JSON.parse(text).report.errorName, 'Error')
    }
  )
  await run(
    'a slow network keeps waiting instead of failing the startup',
    async (page) => {
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('Network.enable')
      // 约 80 KB/s：页面在 10 秒时肯定还没就绪，正是国内直连慢网络下的真实情况
      await cdp.send('Network.emulateNetworkConditions', {
        offline: false,
        latency: 300,
        downloadThroughput: 80 * 1024,
        uploadThroughput: 80 * 1024,
      })
      const slow = page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {})
      const loadedAt = Date.now()
      // 7 秒提示「正在加载」，10 秒不得判死（旧行为是 10 秒直接停在错误页，缓存也再填不满）
      await page.waitForFunction(
        () => {
          const hint = document.getElementById('fs-startup-hint')
          return !!hint && getComputedStyle(hint).display !== 'none'
        },
        null,
        { timeout: 12000 }
      )
      // 必须真正越过 10 秒这一关再判断，否则测不出旧行为
      const elapsed = Date.now() - loadedAt
      if (elapsed < 11000) {
        await page.waitForTimeout(11000 - elapsed)
      }
      const atEleven = await page.evaluate(() => ({
        failure:
          getComputedStyle(document.getElementById('fs-startup-failure')).display !== 'none',
        starting: document.documentElement.hasAttribute('data-fs-starting'),
      }))
      assert.equal(atEleven.failure, false, 'slow load must not fail the startup')
      assert.equal(atEleven.starting, true, 'still loading after 11s')
      // 放开限速后应当自己完成，不需要用户手动重试
      await cdp.send('Network.emulateNetworkConditions', {
        offline: false,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1,
      })
      await slow
      await page.waitForFunction(() => !!window.__audit?.store.useChatStore.getState().ready, null, {
        timeout: 60000,
      })
      await page.locator('#fs-startup').waitFor({ state: 'hidden', timeout: 30000 })
    }
  )
}
