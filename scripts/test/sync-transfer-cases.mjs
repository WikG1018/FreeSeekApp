import assert from 'node:assert/strict'
import net from 'node:net'
import { createSyncTransport } from '../../desktop/syncTransport.cjs'

const withPeer = async (page, test) => {
  const context = await page.context().browser().newContext({ locale: 'zh-CN', viewport: { width: 390, height: 844 } })
  context.setDefaultTimeout(9000)
  try {
    const origin = new URL(page.url()).origin
    await context.route('**/*', route =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
    const peer = await context.newPage()
    await peer.goto(page.url())
    await peer.waitForFunction(() => window.__audit?.store.useChatStore.getState().ready)
    await test(peer)
  } finally {
    await context.close()
  }
}

const write = (page, title, id = 'item', size = 0) =>
  page.evaluate(async ({ title, id, size }) => {
    const app = window.__audit, f = app.fixtures
    const file = { id: 'file', name: '原件.txt', serverId: null, size, isImage: false, mimeType: 'text/plain' }
    await app.db.saveSession(f.session({
      id, title, createdAt: 10, updatedAt: 20,
      messages: [f.user('ask-' + id, title + ' 合成正文', { createdAt: 10, files: size ? [file] : [] })],
    }), size ? [{ id: file.id, blob: new Blob(['a'.repeat(size - 3) + 'end']) }] : [])
  }, { title, id, size })

const titles = page => page.evaluate(async () => (await window.__audit.syncArchive.inventory())
  .map(item => item.title).sort())
const noChange = { sent: 0, received: 0, copies: 0, skipped: 0 }
const cloud = (page, password = 'sample-sync-password') => page.evaluate(async passphrase => {
  try {
    return await window.__audit.sync.syncCloud({
      baseUrl: 'https://example.invalid/dav/', username: 'test', password: 'sample-app-password', passphrase,
    }, {
      signal: new AbortController().signal, onProgress: () => {}, onCreate: async () => true,
    })
  } catch (error) {
    return error.message
  }
}, password)

const drive = async (...pages) => {
  const data = new Map()
  const stats = { failIndex: false, writes: 0, limit: Infinity, data }
  for (const page of pages) {
    await page.exposeFunction('testDav', async params => {
      const { method, name, condition } = params
      assert.equal('passphrase' in params, false)
      if (method === 'MKCOL') return { status: 200 }
      if (method === 'PROPFIND') {
        const files = ['', ...[...data.keys()].filter(file => !file.startsWith('data/'))]
        return { status: 207, data: '<d:multistatus xmlns:d="DAV:">' +
          files.map(file => '<d:response><d:href>/dav/FreeSeekSync/v1/' + file + '</d:href></d:response>').join('') +
          '</d:multistatus>' }
      }
      const old = data.get(name)
      if (method === 'GET') return old ?? { status: 404 }
      assert.equal(method, 'PUT')
      if (stats.writes >= stats.limit) return { status: 429 }
      assert.doesNotMatch(params.data, /合成正文|sample-sync-password|原件\.txt/)
      if (condition && (condition === '*' ? old : old?.etag !== condition)) return { status: 412 }
      if (stats.failIndex && !name.startsWith('data/')) return { status: 507 }
      data.set(name, { data: params.data, status: 200, etag: '"' + (++stats.writes) + '"' })
      return { status: 201 }
    })
    await page.evaluate(() => {
      window.freeseekSync = { dav: window.testDav, close: async () => {} }
    })
  }
  return stats
}

// Use the desktop transport and real TCP frames, scoped to loopback. Each browser
// has its own persistent data, WebCrypto, task queue and service implementation.
const echo = async (host, guest, test) => {
  const bridges = []
  const receivers = new Map()
  const packets = []
  try {
    for (const page of [host, guest]) {
      const transport = createSyncTransport({
        address: () => '127.0.0.1',
        tcp: {
          createServer: accept => net.createServer(socket => {
            Object.defineProperty(socket, 'remoteAddress', { value: '192.168.0.2' })
            accept(socket)
          }),
          createConnection: options => net.createConnection({ ...options, host: '127.0.0.1' }),
        },
      })
      bridges.push(transport)
      await page.exposeFunction('testSocket', async (name, args) => {
        if (name === 'send') assert.doesNotMatch(args.data, /FreeSeek1:|合成正文/)
        if (name === 'discover') return
        if (name === 'nextBeacon') return new Promise(resolve => receivers.set(page, { id: args.id, resolve }))
        if (name === 'close' && args.id === receivers.get(page)?.id) {
          receivers.get(page).resolve({})
          receivers.delete(page)
          return
        }
        if (name === 'beacon') {
          assert.match(args.data, /^[a-zA-Z0-9+/.=]{56,512}$/)
          packets.push(args.data)
          const dest = page === host ? guest : host
          receivers.get(dest)?.resolve({ data: args.data, address: page === host ? '192.168.0.1' : '192.168.0.2', port: 45839 })
          receivers.delete(dest)
          return
        }
        const response = await transport.call(name, args)
        return name === 'listen' ? { ...response, address: '192.168.0.1' } : response
      })
      await page.evaluate(() => {
        window.freeseekSync = Object.fromEntries(['listen', 'accept', 'connect', 'send', 'receive', 'close', 'beacon', 'discover', 'nextBeacon']
          .map(name => [name, args => window.testSocket(name, args)]))
        window.freeseekSync.readSecret = async () => ({ value: window.testPeers })
        window.freeseekSync.saveSecret = async ({ value, slot }) => {
          if (slot !== 'peers') throw Error('wrong storage')
          window.testPeers = value
        }
        window.freeseekSync.clearSecret = async () => { delete window.testPeers }
      })
    }
    await test(packets)
  } finally {
    receivers.forEach(entry => entry.resolve({}))
    for (const bridge of bridges) bridge.closeAll()
  }
}

const exchange = async (host, guest, allow = true) => {
  const start = (page, code, confirm) => page.evaluate(async ({ code, confirm }) => {
    window.pairCode = null
    window.pin = null
    const sync = window.__audit.sync
    const options = {
      signal: new AbortController().signal, onInvite: code => { window.pairCode = code },
      onConfirm: async pin => { window.pin = pin; return confirm }, onProgress: () => {},
    }
    try {
      return await (code ? sync.joinLan(code, options) : sync.hostLan(options))
    } catch (e) {
      return e.message
    }
  }, { code, confirm })
  await host.evaluate(() => { window.pairCode = null })
  const waiting = start(host, null, true)
  await host.waitForFunction(() => window.pairCode, undefined, { timeout: 8000 })
  const result = await Promise.all([waiting, start(guest, await host.evaluate(() => window.pairCode), allow)])
  const pins = await Promise.all([host, guest].map(page => page.evaluate(() => window.pin)))
  assert.match(pins[0], /^\d{6}$/)
  assert.equal(pins[0], pins[1])
  return result
}

export const runSyncTransferCases = async run => {
  for (const method of ['cloud','LAN']) {
    await run('memory sync '+method+' requires consent, preserves conflicts and honors deletion', page=>withPeer(page,async peer=>{
      const enable=(tab,share)=>tab.evaluate(async share=>{
        const l=window.__audit.assistantLibrary
        await l.setAutomaticMemory(true)
        await l.setMemorySync(share)
      },share)
      const notes=tab=>tab.evaluate(async()=>{
        const s=await window.__audit.assistantLibrary.readAssistantLibrary()
        return [s.memories.map(n=>n.text),s.conflicts.map(n=>n.text)]
      })
      const update=(tab,text)=>tab.evaluate(async text=>{
        const l=window.__audit.assistantLibrary
        await l.saveMemory({text,pinned:false},(await l.readAssistantLibrary()).memories[0])
      },text)
      const transfer=async()=>{
        const results=method==='LAN'?await exchange(page,peer):[await cloud(page),await cloud(peer),await cloud(page)]
        for(const result of results)assert.equal(typeof result,'object',String(result))
      }
      const check=async()=>{
        await enable(page,true)
        await enable(peer,false)
        await update(page,'周报默认用表格')
        await transfer()
        assert.deepEqual(await notes(peer),[[],[]])
        await enable(peer,true)
        await transfer()
        assert.deepEqual(await notes(peer),[['周报默认用表格'],[]])
        await update(page,'周报改用 Word')
        await update(peer,'周报改用 PDF')
        await transfer()
        assert.deepEqual(await notes(peer),[['周报改用 PDF'],['周报改用 Word']])
        await peer.evaluate(async()=>{
          const l=window.__audit.assistantLibrary
          const s=await l.readAssistantLibrary()
          await l.resolveMemoryConflict(s.memories[0],s.conflicts[0],true)
        })
        await transfer()
        assert.deepEqual(await notes(page),[['周报改用 Word'],[]])
        await page.evaluate(async()=>{
          const l=window.__audit.assistantLibrary
          await l.removeMemory((await l.readAssistantLibrary()).memories[0])
        })
        await transfer()
        assert.deepEqual(await notes(peer),[[],[]])
      }
      if(method==='LAN')await echo(page,peer,check)
      else{await drive(page,peer);await check()}
    }))
  }
  for (const method of ['cloud', 'LAN']) {
    await run('sync ' + method + ' postpones only busy chats and retains local reminders on rename',
      page => withPeer(page, async peer => {
        const transfer = async () => {
          if (method === 'cloud') {
            return [await cloud(page), await cloud(peer), await cloud(page)]
          }
          return exchange(page, peer)
        }
        const check = async () => {
          await write(page, '待发一', 'A')
          await write(page, '正常会话', 'B')
          await write(page, '待发二', 'Z')
          const queue = active => page.evaluate(async active => {
            const a = window.__audit
            for (const id of ['A', 'Z']) {
              const item = { id: 'queued', text: '待发送', files: [], connection: { providerId: 'deepseek' }, model: 'deepseek-flash' }
              const record = { sessionId: id, revision: 'r1', items: [item] }
              await a.db.savePendingSends(id, active ? undefined : record, active ? record : undefined, item)
            }
          }, active)
          await queue(true)
          const first = await transfer()
          assert.equal(first[0].skipped, 2)
          assert.deepEqual(await titles(peer), ['正常会话'])
          await queue(false)
          await transfer()
          assert.deepEqual(await titles(peer), ['待发一', '待发二', '正常会话'].sort())
          await peer.evaluate(() => window.__audit.db.renameSession('B', '改名'))
          await transfer()
          assert.deepEqual(await titles(page), ['待发一', '待发二', '改名'].sort())
          assert.deepEqual(await page.evaluate(() => window.cancelledReminders), [])
          await queue(true)
          await page.evaluate(() => window.__audit.db.renameSession('A', '本机修改'))
          await peer.evaluate(() => window.__audit.db.renameSession('A', '其他修改'))
          await peer.evaluate(() => window.__audit.db.renameSession('B', '继续修改'))
          await transfer()
          assert.deepEqual(await titles(page), ['本机修改', '待发二', '继续修改'].sort())
          await queue(false)
          await transfer()
          await transfer()
          assert.equal((await titles(page)).length, 4)
          assert.deepEqual(await titles(peer), await titles(page))
          assert.ok((await transfer()).every(report => report.sent === 0 && report.received === 0))
          assert.ok(await page.evaluate(() => window.__audit.store.removeSession('B')))
          assert.deepEqual(await page.evaluate(() => window.cancelledReminders), ['B'])
        }
        if (method === 'cloud') {
          await drive(page, peer)
          await check()
        } else {
          await echo(page, peer, check)
        }
      }), context => context.addInitScript(() => {
        window.CapacitorCustomPlatform = { name: 'android' }
        window.cancelledReminders = []
        window.Capacitor = {
          PluginHeaders: [{ name: 'WorkspaceFiles', methods: [
            { name: 'cancelReminder', rtype: 'promise' }, { name: 'addListener', rtype: 'callback' },
            { name: 'removeListener', rtype: 'promise' },
          ] }],
          nativeCallback: () => 'test',
          nativePromise: async (_, method, args) => {
            if (method === 'cancelReminder') window.cancelledReminders.push(args.sessionId)
            return {}
          },
        }
      }))
  }

  await run('sync counts shared reply and compression charges once while retaining independent turns', page =>
    withPeer(page, async peer => {
      await drive(page, peer)
      await page.evaluate(async () => {
        const a = window.__audit, f = a.fixtures
        const usage = { input_tokens: 12000, output_tokens: 1000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
        const model = 'deepseek-flash'
        await a.db.saveSession(f.session({ id: 'origin', title: '标题',
          messages: [f.user('1', '你好'), f.assistant('2', '收到', { model, usage })],
          compressionUsage: [{ requestId: 'compression', createdAt: 30, model, usage, connection: { providerId: 'deepseek' } }],
        }))
      })
      const totals = p => p.evaluate(async () => {
        const a = window.__audit, stats = await a.usage.collectUsage(), models = await a.usage.collectModelUsage()
        return [stats.total.requests, stats.total.outputTokens,
          models.flatMap(m => m.days).reduce((n, day) => n + day.requests, 0)]
      })
      await cloud(page)
      await cloud(peer)
      for (const [index, device] of [page, peer].entries()) {
        await device.evaluate(i => window.__audit.db.renameSession('origin', '标题' + i), index)
      }
      await cloud(page)
      await cloud(peer)
      await cloud(page)
      for (const device of [page, peer]) {
        assert.equal((await titles(device)).length, 2)
        assert.deepEqual(await totals(device), [2, 2000, 2])
      }
      // Simulate a pre-upgrade copy. The sync ledger still proves its source.
      await peer.evaluate(async () => {
        const a = window.__audit
        const copy = (await a.syncArchive.inventory()).find(row => row.id !== 'origin')
        const session = await a.db.loadSession(copy.id)
        delete session.usageOriginId
        await a.db.saveSession(session)
      })
      assert.deepEqual(await totals(peer), [2, 2000, 2])
      // Same title, time, ordinary message IDs and usage are insufficient proof.
      await peer.evaluate(async () => {
        const a = window.__audit
        const copy = (await a.syncArchive.inventory()).find(row => row.id !== 'origin')
        await a.db.saveSession({ ...await a.db.loadSession(copy.id), id: 'e'.repeat(32) })
      })
      assert.deepEqual(await totals(peer), [4, 4000, 4])
      await page.evaluate(async () => {
        const a = window.__audit, f = a.fixtures
        for (const { id } of await a.syncArchive.inventory()) {
          const chat = await a.db.loadSession(id)
          const usage = chat.messages[1].usage
          const extra = f.assistant('regenerate-' + id, '答复', { createdAt: 100, usage,
            usageHistory: [{ createdAt: 100, requestId: 'new-' + id, usage }] })
          await a.db.saveSession(a.branches.appendBranch(chat, '1', [extra]))
        }
      })
      assert.deepEqual(await totals(page), [4, 4000, 4])
      await page.evaluate(() => window.__audit.db.deleteSession('origin'))
      assert.deepEqual(await totals(page), [3, 3000, 3])
    }))

  await run('sync automatic cloud waits for setup, resumes from offline and only transfers committed edits', page =>
    withPeer(page, async peer => {
      const driveState = await drive(page, peer)
      await write(page, '初始对话')
      await page.evaluate(() => {
        window.secretsRead = 0
        window.freeseekSync.readSecret = async () => {
          window.secretsRead++
          return { value: JSON.stringify({ baseUrl: 'https://example.invalid/dav/', username: 'test',
            password: 'sample-app-password', passphrase: 'sample-sync-password' }) }
        }
        localStorage.setItem('freeseek:syncCloud-enabled', '1')
        window.dispatchEvent(new Event('freeseek:sync-settings'))
      })
      await page.waitForTimeout(1800)
      assert.equal(await page.evaluate(() => window.secretsRead), 0)
      await page.evaluate(() => {
        localStorage.setItem('freeseek:syncCloud-auto', '1')
        window.dispatchEvent(new Event('freeseek:sync-settings'))
      })
      await page.waitForFunction(() => window.secretsRead > 0)
      await page.waitForTimeout(350)
      assert.equal(driveState.writes, 0)
      assert.equal((await cloud(peer)).sent, 0)
      await page.evaluate(() => window.dispatchEvent(new Event('freeseek:native-foreground')))
      await page.waitForFunction(() => !!localStorage.getItem('freeseek:syncCloud-status'))
      assert.equal((await cloud(peer)).received, 1)
      assert.deepEqual(await titles(peer), ['初始对话'])
      await page.evaluate(() => {
        Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
        window.dispatchEvent(new Event('offline'))
      })
      await write(page, '离线修改')
      const before = driveState.writes
      await page.waitForTimeout(1900)
      assert.equal(driveState.writes, before)
      await page.evaluate(() => {
        delete navigator.onLine
        window.dispatchEvent(new Event('online'))
      })
      await page.waitForFunction(() => window.secretsRead >= 3)
      await page.waitForTimeout(700)
      assert.equal((await cloud(peer)).received, 1)
      assert.deepEqual(await titles(peer), ['离线修改'])
      await page.evaluate(() => {
        localStorage.setItem('freeseek:syncCloud-enabled', '0')
        window.dispatchEvent(new Event('freeseek:sync-settings'))
      })
      const reads = await page.evaluate(() => window.secretsRead)
      await write(page, '只保留在本机')
      await page.evaluate(() => window.dispatchEvent(new Event('online')))
      await page.waitForTimeout(1900)
      assert.equal(await page.evaluate(() => window.secretsRead), reads)
    }))

  await run('sync automatic LAN requires mutual trust, sends later changes without a prompt and revokes pairing',
    page => withPeer(page, peer => echo(page, peer, async packets => {
      const button = (p, name) => p.getByRole('button', { name, exact: true })
      for (const device of [page, peer]) {
        await device.evaluate(() => window.__audit.settingsDialog.openSettings('syncLan'))
        await device.getByRole('switch', { name: '启用局域网同步' }).click()
      }
      const pair = async mutual => {
        await button(page, '发起同步').click()
        const invite = await page.locator('[data-settings-page=syncLan] code').textContent()
        await peer.getByLabel('一次性配对码').fill(invite)
        await button(peer, '加入同步').click()
        for (const device of mutual ? [page, peer] : [page]) {
          await device.getByRole('checkbox', { name: /信任此设备/ }).check()
        }
        for (const device of [page, peer]) await button(device, '数字一致').click()
      }
      await pair(false)
      await page.getByText('对方未勾选信任，仅完成本次同步。').waitFor()
      for (const device of [page, peer]) assert.equal(await device.evaluate(() => window.testPeers), undefined)
      // The first automatic handshake may still be transferring when pairing
      // finishes. Let it close before editing, otherwise it can carry the edit
      // before the packet-loss fixture has intercepted a single announcement.
      await peer.evaluate(() => {
        const bridge = window.freeseekSync
        const { connect, close } = bridge
        let initial
        bridge.connect = async args => {
          if (args.automatic) initial = args.id
          return connect(args)
        }
        bridge.close = async args => {
          const result = await close(args)
          if (initial && args.id === initial) {
            window.initialSyncClosed = true
            Object.assign(bridge, { connect, close })
          }
          return result
        }
      })
      await pair(true)
      for (const device of [page, peer]) {
        await device.getByText('已配对。下次两边都打开应用时会自动同步。').waitFor()
        assert.ok(await device.evaluate(() => {
          const link = JSON.parse(window.testPeers)[0]
          return link.key && !JSON.stringify(localStorage).includes(link.key) && !window.testPeers.includes('FreeSeek1:')
        }))
        await device.evaluate(() => {
          window.importLocked = false
          window.__audit.store.useChatStore.subscribe(state => { if (state.importingHistory) window.importLocked = true })
        })
      }
      await peer.waitForFunction(() => window.initialSyncClosed, null, { timeout: 13000 })
      // Lose a whole discovery burst (unicast hint and multicast) after editing.
      // The next authenticated burst must recover before the 30s idle heartbeat.
      await peer.evaluate(() => {
        const send = window.freeseekSync.beacon
        window.freeseekSync.beacon = async args => {
          if (!window.lostBurst) window.lostBurst = Date.now()
          if (Date.now() - window.lostBurst < 700) return
          return send(args)
        }
      })
      await write(peer, '新的旅行', 'travel', 300000)
      await peer.evaluate(() => window.__audit.db.renameSession('travel', '自动同步到电脑'))
      await page.waitForFunction(() => window.__audit.store.useChatStore.getState().sessions.some(s =>
        s.title === '自动同步到电脑'), null, { timeout: 13000 })
      assert.equal(await page.evaluate(() => window.importLocked), false)
      assert.ok(await peer.evaluate(() => !!window.lostBurst))
      assert.ok(packets.length > 1)
      await page.getByText('取消信任', { exact: true }).click()
      await page.getByRole('dialog').last().getByRole('button', { name: '取消信任', exact: true }).click()
      await page.waitForFunction(() => !window.testPeers)
      await write(peer, '撤销后新增', 'private')
      await peer.evaluate(() => window.dispatchEvent(new Event('online')))
      await page.waitForTimeout(1500)
      assert.deepEqual(await titles(page), ['自动同步到电脑'])
    })))

  await run('sync cloud joins three device histories and converges concurrent edits without resurrecting local deletions',
    page => withPeer(page, peer => withPeer(page, async third => {
      const remote = await drive(page, peer, third)
      await write(page, '相同记录')
      await write(peer, '相同记录')
      assert.equal((await cloud(page)).sent, 1)
      assert.equal((await cloud(peer)).copies, 0)
      assert.deepEqual(await titles(peer), ['相同记录'])
      await cloud(page)
      await write(page, '甲地修改')
      await write(peer, '乙地修改')
      assert.equal((await cloud(page)).sent, 1)
      assert.equal((await cloud(peer)).copies, 1)
      await cloud(page)
      assert.equal((await cloud(third)).received, 2)
      const found = await titles(third)
      assert.deepEqual(found.map(name => name.replace('（副本）', '')), ['乙地修改', '甲地修改'])
      assert.deepEqual(await titles(page), found)
      assert.deepEqual(await titles(peer), found)
      const before = remote.writes
      for (const device of [page, peer, third]) assert.deepEqual(await cloud(device), noChange)
      assert.equal(remote.writes, before)
      await peer.evaluate(() => window.__audit.db.deleteSession('item'))
      assert.deepEqual(await cloud(peer), noChange)
      assert.equal((await titles(peer)).length, 1)
      assert.deepEqual(await cloud(page), noChange)
      assert.deepEqual(await titles(page), found)
    })))

  await run('sync cloud rejects wrong passwords, altered files and failed index commits while preserving readable data',
    page => withPeer(page, async peer => {
      const remote = await drive(page, peer)
      await write(page, '原始文件', 'item', 2 * 1024 * 1024 + 37)
      assert.equal(await cloud(page, 'sample-app-password'), 'SYNC_INVALID')
      assert.equal(remote.writes, 0)
      assert.equal((await cloud(page)).sent, 1)
      assert.equal(remote.writes, 3)
      assert.equal(await cloud(peer, 'wrong-password'), 'SYNC_PASSWORD')
      const chunk = [...remote.data].find(([name]) => name.startsWith('data/'))[1]
      const saved = chunk.data
      chunk.data = '!' + saved.slice(1)
      assert.equal(await cloud(peer), 'SYNC_PROTOCOL')
      assert.deepEqual(await titles(peer), [])
      chunk.data = saved
      remote.failIndex = true
      await write(page, '第二次修改')
      assert.equal(await cloud(page), 'SYNC_QUOTA')
      assert.equal((await cloud(peer)).received, 1)
      assert.deepEqual(await titles(peer), ['原始文件'])
      const tail = await peer.evaluate(async () => {
        const db = window.__audit.db
        const file = (await db.loadSession('item')).messages[0].files[0]
        return (await db.loadFile(file.id)).slice(-3).text()
      })
      assert.equal(tail, 'end')
      remote.failIndex = false
      assert.equal((await cloud(page)).sent, 1)
      assert.equal((await cloud(peer)).received, 1)
      assert.deepEqual(await titles(peer), ['第二次修改'])
    }))

  await run('sync cloud resumes large histories after the provider rate limit without repeating committed batches',
    async page => {
      const remote = await drive(page)
      for (let i = 0; i < 51; i++) await write(page, '旅行记录' + i, 'batch' + i)
      remote.limit = 50
      assert.equal(await cloud(page), 'SYNC_RATE_LIMIT')
      remote.limit = Infinity
      assert.equal((await cloud(page)).sent, 3)
      assert.deepEqual(await cloud(page), noChange)
    })

  await run('sync cloud recovers a stopped ledger write without duplicating a committed chat', page =>
    withPeer(page, async peer => {
      await drive(page, peer)
      await write(page, '原始对话')
      await cloud(page)
      await peer.evaluate(() => {
        const save = IDBObjectStore.prototype.put
        IDBObjectStore.prototype.put = function (...args) {
          if (this.transaction.db.name === 'freeseek-device-sync' && this.name === 'sessions') {
            IDBObjectStore.prototype.put = save
            throw new DOMException('fixture', 'QuotaExceededError')
          }
          return save.apply(this, args)
        }
      })
      assert.equal(await cloud(peer), 'SYNC_STORAGE')
      assert.deepEqual(await titles(peer), ['原始对话'])
      assert.equal((await cloud(peer)).copies, 0)
      assert.deepEqual(await titles(peer), ['原始对话'])
      await cloud(page)
      assert.deepEqual(await cloud(peer), noChange)
    }))

  await run('sync LAN requires mutual approval and transports encrypted attachments, then reuses the same cloud ledger',
    page => withPeer(page, peer => echo(page, peer, async () => {
      await write(page, '电脑', 'item', 300000)
      await write(peer, '手机', 'other')
      const refusal = await exchange(page, peer, false)
      assert.equal(refusal[1], 'SYNC_CLOSED')
      assert.deepEqual(await titles(peer), ['手机'])
      assert.deepEqual(await titles(page), ['电脑'])
      const results = await exchange(page, peer)
      for (const report of results) assert.deepEqual(report, { ...noChange, sent: 1, received: 1 })
      assert.deepEqual(await titles(peer), ['手机', '电脑'])
      assert.deepEqual(await titles(page), ['手机', '电脑'])
      assert.deepEqual(await exchange(peer, page), [noChange, noChange])
      await write(page, '电脑更新')
      await write(peer, '手机更新')
      await exchange(page, peer)
      assert.equal((await titles(page)).length, 3)
      assert.deepEqual(await titles(peer), await titles(page))
      assert.deepEqual(await exchange(page, peer), [noChange, noChange])
      await drive(page, peer)
      assert.equal((await cloud(peer)).sent, 3)
      assert.deepEqual(await cloud(page), noChange)
    })))
}
