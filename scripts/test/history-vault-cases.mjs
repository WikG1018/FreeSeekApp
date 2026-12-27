import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

const chunkSize = 256 * 1024
const mime = 'application/octet-stream'
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const rejected = (code) => Object.assign(new Error(`Synthetic native fault ${code}`), { code })
const fileRoute = '/__history-vault-test/'
const methods = {
  HistoryVault: [
    'status', 'begin', 'putSession', 'putOriginal', 'append', 'finishEntry',
    'prepare', 'commit', 'cancel', 'deleteSession', 'listSessions', 'listOriginals',
    'readSession', 'restoreOriginal', 'rebuild', 'discardDamaged',
  ],
  HistoryFiles: ['begin', 'append', 'finish', 'locate', 'prune', 'remove'],
  Backup: ['create', 'beginArchiveEntry', 'write', 'finish', 'cancel', 'addListener', 'removeListener'],
  Diagnostics: ['checkHistory', 'retainClientEvents'],
}

// Keep the simulated native state outside the page, just as it survives WebView loss on Android.
class VaultFixture {
  sessions = new Map()
  originals = new Map()
  disk = new Map()
  diskWrites = new Map()
  diskFaults = new Map()
  generation = 0
  retainedCopies = 0
  sequence = 0
  calls = []
  faults = new Map()
  pageSize = 1

  async install(context) {
    await context.exposeBinding('__vaultTestCall', async (_, plugin, method, args = {}) => {
      try {
        return { value: await this.invoke(plugin, method, args) }
      } catch (error) {
        return { error: { code: error.code, message: error.message } }
      }
    })
    await context.addInitScript((methods) => {
      window.CapacitorCustomPlatform = { name: 'android' }
      window.Capacitor = {
        PluginHeaders: Object.entries(methods).map(([name, members]) => ({
          name,
          methods: members.map((name) => ({ name, rtype: name.endsWith('Listener') ? 'callback' : 'promise' })),
        })),
        nativeCallback: () => 'backup-listener',
        nativePromise: async (plugin, method, args) => {
          const result = await window.__vaultTestCall(plugin, method, args)
          if (result.error) throw Object.assign(new Error(result.error.message), result.error)
          return result.value
        },
      }
      // 生产环境的交互期延迟是 12 秒（合并连续编辑，避免高频磁盘写入）。
      // 用例需要原来的 180ms 时序；addInitScript 早于模块加载，所以轮询到 __audit 出现后再设置，
      // 这样 page.reload() 之后接缝依然生效。
      const applySeam = () => {
        const vault = window.__audit && window.__audit.historyVault
        if (vault && vault.historyVaultProtectionDelayMs) {
          vault.historyVaultProtectionDelayMs.value = 180
          return true
        }
        return false
      }
      if (!applySeam()) {
        const timer = setInterval(() => {
          if (applySeam()) clearInterval(timer)
        }, 10)
        setTimeout(() => clearInterval(timer), 10000)
      }
    }, methods)
    await context.route(`**${fileRoute}*`, async (route) => {
      const key = decodeURIComponent(new URL(route.request().url()).pathname.slice(fileRoute.length))
      const bytes = this.disk.get(key)
      await route.fulfill(bytes ? { body: bytes, contentType: mime } : { status: 404 })
    })
  }

  async invoke(plugin, method, args) {
    if (plugin === 'Diagnostics') return { present: false }
    if (plugin === 'Backup') {
      if (method === 'create') {
        this.archive = new Map()
        return { id: 'recovery-zip' }
      }
      assert.equal(args.id, 'recovery-zip')
      if (method === 'beginArchiveEntry') {
        this.archiveEntry = args.name
        this.archive.set(args.name, args.key ? Buffer.from(this.disk.get(args.key)) : Buffer.alloc(0))
      }
      if (method === 'write') {
        const prior = this.archive.get(this.archiveEntry)
        this.archive.set(this.archiveEntry, Buffer.concat([prior, Buffer.from(args.data, 'base64')]))
      }
      return {}
    }
    if (plugin === 'HistoryFiles') {
      if (method === 'begin') {
        this.diskWrites.set(args.key, { size: args.size, chunks: [] })
        return {}
      }
      if (method === 'append') {
        this.diskWrites.get(args.key).chunks.push(Buffer.from(args.data, 'base64'))
        return {}
      }
      if (method === 'finish') {
        const { size, chunks } = this.diskWrites.get(args.key)
        const bytes = Buffer.concat(chunks)
        assert.equal(bytes.length, size)
        this.disk.set(args.key, bytes)
        this.diskWrites.delete(args.key)
        return {}
      }
      if (method === 'locate') {
        if (this.diskFaults.has(args.key)) throw rejected(this.diskFaults.get(args.key))
        if (this.disk.get(args.key)?.length !== args.size) throw rejected('MISSING_ORIGINAL')
        return { path: fileRoute + encodeURIComponent(args.key) }
      }
      const keys = method === 'prune'
        ? [...this.disk.keys()].filter((key) => !args.keep.includes(key))
        : args.keys
      for (const key of keys) this.disk.delete(key)
      return {}
    }

    const chunk = method === 'append' ? Buffer.from(args.data, 'base64') : undefined
    this.calls.push({ method, args: chunk ? {
      id: args.id, bytes: chunk.length, entryId: this.batch?.entry?.row.id,
    } : args })
    if (this.faults.has(method)) throw rejected(this.faults.get(method))
    if (method === 'rebuild') {
      assert.equal(args.confirmed, true)
      if (this.faults.get('status') !== 'UNREADABLE') throw rejected('CHANGED')
      this.faults.delete('status')
      this.retainedCopies++
      this.sessions.clear()
      this.originals.clear()
      this.generation = 0
      return this.status()
    }
    if (method === 'discardDamaged') {
      assert.equal(args.confirmed, true)
      this.retainedCopies = 0
      return { retainedCopies: 0 }
    }
    if (method === 'status') {
      const status = this.status()
      await this.waitOnPause(method)
      return status
    }
    if ('generation' in args && args.generation !== this.generation) throw rejected('CHANGED')
    if (method === 'begin') {
      if (this.batch) throw rejected('BUSY')
      this.batch = {
        id: `batch-${++this.sequence}`, sessions: new Map(), originals: new Map(),
        deleted: [], replace: args.mode === 'replace',
      }
      return { id: this.batch.id }
    }
    if (method === 'listSessions' || method === 'listOriginals') {
      await this.waitOnPause(method)
      const source = method === 'listSessions' ? this.sessions : this.originals
      const keys = [...source.keys()].sort().filter((id) => args.after === undefined || id > args.after)
      const count = Math.min(args.limit, this.pageSize)
      return {
        items: keys.slice(0, count).map((id) => this.describe(source.get(id))),
        ...(keys.length > count && { next: keys[count - 1] }),
      }
    }
    if (method === 'readSession') {
      const bytes = this.checked(this.sessions.get(args.sessionId))
      assert(args.limit <= chunkSize)
      const part = bytes.subarray(args.offset, args.offset + args.limit)
      const nextOffset = args.offset + part.length
      return { data: part.toString('base64'), nextOffset, eof: nextOffset === bytes.length }
    }
    if (method === 'restoreOriginal') {
      const row = this.originals.get(args.fileId)
      // The Android object store verifies an existing target before reusing it.
      if (this.disk.has(args.key)) {
        if (digest(this.disk.get(args.key)) !== row.sha256) throw rejected('UNREADABLE')
      } else {
        this.disk.set(args.key, Buffer.from(this.checked(row)))
      }
      return { ...this.describe(row), key: args.key }
    }
    const batch = this.batch
    assert(batch && batch.id === args.id, `Unknown fixture batch for ${method}`)
    if (method === 'cancel') {
      this.batch = undefined
      return {}
    }
    if (method === 'prepare') {
      assert(!batch.entry)
      batch.prepared = true
      await this.waitOnPause(method)
      return {}
    }
    if (method === 'commit') {
      assert(!batch.entry)
      await this.waitOnPause(method)
      const sessions = batch.replace ? new Map() : new Map(this.sessions)
      for (const id of batch.deleted) sessions.delete(id)
      for (const [id, entry] of batch.sessions) sessions.set(id, entry)
      const originals = new Map()
      for (const entry of sessions.values()) {
        for (const id of entry.originalIds) {
          const original = batch.originals.get(id) ?? this.originals.get(id)
          assert(original && (!batch.replace || batch.originals.has(id)), `Unstaged original ${id}`)
          originals.set(id, original)
        }
      }
      this.sessions = sessions
      this.originals = originals
      this.generation++
      this.batch = undefined
      return this.status()
    }
    assert(!batch.prepared, `Cannot change a prepared batch through ${method}`)
    if (method === 'deleteSession') batch.deleted.push(args.sessionId)
    if (method === 'putSession') {
      assert(!batch.entry)
      const { sessionId: id, size, revision, originalIds, missingIds } = args
      batch.entry = { row: { id, size, revision, originalIds, missingIds }, chunks: [], to: batch.sessions }
    }
    if (method === 'putOriginal') {
      assert(!batch.entry)
      const { fileId: id, size, type, diskKey, sourceRevision, verifyExisting, sha256 } = args
      const previous = batch.originals.get(id) ?? this.originals.get(id)
      const sameRevision = sourceRevision && previous?.sourceRevision === sourceRevision
      let expected = sha256
      if (sameRevision) {
        if (previous.size !== size || (sha256 && sha256 !== previous.sha256)) throw rejected('CHANGED')
        expected = previous.sha256
      }
      if (sameRevision && previous.type === type && (!verifyExisting || digest(previous.bytes) === expected)) {
        batch.originals.set(id, previous)
        return { needsAppend: false }
      }
      const row = { id, size, type, sourceRevision }
      if (diskKey) {
        const bytes = this.disk.get(diskKey)
        if (bytes?.length !== size) throw rejected('UNREADABLE')
        this.write(batch.originals, row, bytes, expected)
        return { needsAppend: false }
      }
      if (expected && previous?.sha256 === expected && previous.size === size && digest(previous.bytes) === expected) {
        batch.originals.set(id, { ...previous, sourceRevision })
        return { needsAppend: false }
      }
      batch.entry = { row, chunks: [], to: batch.originals, expected }
      return { needsAppend: true }
    }
    if (method === 'append') {
      assert(chunk.length > 0 && chunk.length <= chunkSize)
      batch.entry.chunks.push(chunk)
    }
    if (method === 'finishEntry') {
      const { row, chunks, to, expected } = batch.entry
      batch.entry = undefined
      return this.write(to, row, Buffer.concat(chunks), expected)
    }
    return {}
  }

  write(to, row, bytes, expected) {
    assert.equal(bytes.length, row.size, `fixture size ${row.id}`)
    const sha256 = digest(bytes)
    if (expected && expected !== sha256) throw rejected('UNREADABLE')
    to.set(row.id, { ...row, bytes: Buffer.from(bytes), sha256 })
    return { sha256 }
  }

  describe({ bytes: _, ...row }) {
    return row
  }

  checked(row) {
    if (!row || row.bytes.length !== row.size || digest(row.bytes) !== row.sha256) {
      throw rejected('UNREADABLE')
    }
    return row.bytes
  }

  status() {
    const records = [...this.sessions.values(), ...this.originals.values()]
    return {
      generation: this.generation,
      retainedCopies: this.retainedCopies,
      sessionCount: this.sessions.size,
      originalCount: this.originals.size,
      missingOriginalCount: new Set([...this.sessions.values()].flatMap(row => row.missingIds)
        .filter(id => !this.originals.has(id))).size,
      bytes: records.reduce((sum, row) => sum + row.size, 0),
      ...(this.batch?.prepared && { pendingId: this.batch.id }),
    }
  }

  pauseNext(method) {
    let entered, release
    const deadline = AbortSignal.timeout(10000)
    const reached = new Promise((resolve, reject) => {
      entered = resolve
      deadline.addEventListener('abort', () => reject(deadline.reason), { once: true })
    })
    const wait = new Promise((resolve) => { release = resolve })
    this.pause = { method, entered, wait }
    return { reached, release }
  }

  async waitOnPause(method) {
    const gate = this.pause
    if (gate?.method === method) {
      this.pause = undefined
      gate.entered()
      await gate.wait
    }
  }
}

const body = (fixture, id) => JSON.parse(fixture.sessions.get(id).bytes.toString()).messages[0].content
const nativeApp = (run, description, test) => {
  const fixture = new VaultFixture()
  return run(`history vault service ${description}`, async (page) => {
    await page.evaluate(() => window.__audit.historyVault.protectAllHistory(false))
    // 生产环境的交互期延迟是 12 秒（合并连续编辑，避免高频磁盘写入）。
    // 这里压回原来的 180ms，保持各用例既有的时序断言。
    await page.evaluate(() => {
      window.__audit.historyVault.historyVaultProtectionDelayMs.value = 180
    })
    await test(page, fixture)
  }, (context) => fixture.install(context))
}

const localState = (page) => page.evaluate(async () => {
  const { db } = window.__audit
  const rows = await db.vaultSessionIndex()
  return Object.fromEntries(await Promise.all(rows.map(async ({ id }) => [
    id, (await db.loadSession(id)).messages[0].content,
  ])))
})

const saveChats = (page, values) => page.evaluate(async (values) => {
  const { db, fixtures } = window.__audit
  for (const [id, text] of Object.entries(values)) {
    await db.saveSession(fixtures.session({ id, messages: [fixtures.user('u', text)] }))
  }
}, values)

const inspectAfterReload = async (page) => {
  await page.reload()
  await page.waitForFunction(() => window.__audit?.store.useChatStore.getState().ready)
  await page.evaluate(() => window.__audit.historyVault.refreshHistoryVault())
}

const losePrimaryHistory = (page, confirmedEmpty = false) => page.evaluate(async (confirmedEmpty) => {
  const opening = indexedDB.open('freeseek')
  const primary = await new Promise((resolve, reject) => {
    opening.onsuccess = () => resolve(opening.result)
    opening.onerror = () => reject(opening.error)
  })
  const names = ['sessions', 'sessionsStaging', 'sessionSummaries', 'files', 'filesStaging', 'historyState']
  const tx = primary.transaction(names, 'readwrite')
  for (const name of names) tx.objectStore(name).clear()
  if (confirmedEmpty) tx.objectStore('historyState').put(true, 'confirmedEmpty')
  await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error) })
  primary.close()
}, confirmedEmpty)

const digestLocalOriginal = (page, fileId) => page.evaluate(async (fileId) => {
  const original = await window.__audit.db.loadFile(fileId)
  if (!original) return null
  const hash = await crypto.subtle.digest('SHA-256', await original.arrayBuffer())
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('')
}, fileId)

const removePrimaryOriginalRecord = (page, fileId) => page.evaluate((fileId) => new Promise((resolve, reject) => {
  const request = indexedDB.open('freeseek')
  request.onerror = () => reject(request.error)
  request.onsuccess = () => {
    const database = request.result
    const tx = database.transaction(['files', 'filesStaging'], 'readwrite')
    for (const name of tx.objectStoreNames) tx.objectStore(name).delete(fileId)
    tx.oncomplete = () => {
      database.close()
      resolve()
    }
    tx.onabort = () => {
      database.close()
      reject(tx.error)
    }
  }
}), fileId)

export const runHistoryVaultCases = async (run) => {
  await nativeApp(run, 'lists missing files once, searches by chat, and drops repaired entries', async (page, vault) => {
    await page.evaluate(async () => {
      const a = window.__audit
      const names = ['行程安排.pdf', '海边的日落.jpg', '周末出行清单.xlsx', '路线图.png', '酒店预订.pdf',
        '出发前的准备.txt', '沿途风景.jpg', '骑行攻略.pdf', '手绘地图.png', '旅行计划.docx', '展馆导览.pdf']
      const files = names.map((name, i) => ({
        id: 'ref-' + i, name, size: 3, mimeType: '', serverId: null, isImage: name.endsWith('.jpg'),
      }))
      await a.seed([
        a.fixtures.session({ id: 'first-chat', title: '周末旅行', messages: [
          a.fixtures.user('u', '帮我规划路线', { files: files.slice(0, 10) }),
        ] }),
        a.fixtures.session({ id: 'second-chat', title: '美术馆参观', messages: [
          a.fixtures.user('u', '帮我安排时间', { files: [files[0], files[10]] }),
        ] }),
      ])
      a.settingsDialog.openSettings('historyBackup')
    })
    const check = page.getByRole('button', { name: '检查备份', exact: true })
    const list = page.getByRole('button', { name: '查看缺少的附件', exact: true })
    await check.click()
    await list.waitFor()
    assert.equal(vault.status().missingOriginalCount, 11)
    await page.getByText('11 份附件缺少原文件', { exact: true }).waitFor()
    await list.click()
    const search = page.getByRole('searchbox', { name: '搜索文件名或对话标题' })
    const files = page.getByRole('dialog').locator('fieldset:not([disabled]) ul li')
    assert.equal(await files.count(), 10)
    if (process.env.FREESEEK_VAULT_UI_PROOF) {
      await page.waitForTimeout(260)
      await page.getByRole('dialog').screenshot({
        path: process.env.FREESEEK_VAULT_UI_PROOF + '/backup-attachments.png', animations: 'disabled',
      })
    }
    await page.getByRole('button', { name: '显示更多', exact: true }).click()
    assert.equal(await files.count(), 11)
    await search.fill('美术馆')
    await files.filter({ hasText: '展馆导览.pdf' }).waitFor()
    assert.equal(await files.count(), 2)
    assert.match(await files.filter({ hasText: '行程安排.pdf' }).innerText(), /美术馆参观/)
    await search.fill('行程安排.PDF')
    assert.equal(await files.count(), 1)
    await search.fill('没有这个文件')
    await page.getByText('没有找到匹配的附件', { exact: true }).waitFor()
    await list.click()
    await page.evaluate(async () => window.__audit.db.saveFiles([
      { id: 'ref-0', blob: new Blob(['abc']) },
    ]))
    await check.click()
    await page.getByText('10 份附件缺少原文件', { exact: true }).waitFor()
    await list.click()
    assert.equal(await files.filter({ hasText: '行程安排.pdf' }).count(), 0, 'the repaired file must leave the report')
    assert.equal(await files.count(), 10)
    await page.evaluate(() => window.__audit.db.saveFiles(Array.from({ length: 10 }, (_, i) => (
      { id: 'ref-' + (i + 1), blob: new Blob(['abc']) }
    ))))
    await check.click()
    await page.getByText('已检查，能找到的内容都已备份。', { exact: true }).waitFor()
    assert.equal(await list.count(), 0, 'check details disappear once all files are backed up')
    assert.equal(vault.status().originalCount, 11)
    assert.equal(vault.status().missingOriginalCount, 0)
  })

  await nativeApp(run, 'rebuilds an unreadable vault only from verified local chat and preserves a separate damaged copy', async (page, vault) => {
    await page.evaluate(async () => {
      const a = window.__audit
      await a.seed([a.fixtures.session({
        id: 'rebuild-primary', messages: [a.fixtures.user('u', '保留本机正文')],
      })])
    })
    vault.faults.set('status', 'UNREADABLE')
    const blocked = await page.evaluate(async () => {
      const a = window.__audit
      a.store.useChatStore.setState({ historyMissing: true })
      const result = await a.historyVault.rebuildHistoryVault()
      a.store.useChatStore.setState({ historyMissing: false })
      a.settingsDialog.openSettings('historyBackup')
      return result
    })
    assert.equal(blocked, false)
    const rebuild = page.getByRole('button', { name: /重新备份当前聊天/ })
    await rebuild.click()
    const confirm = page.getByRole('dialog', { name: '重新备份当前聊天', exact: true })
    await confirm.getByRole('button', { name: '取消', exact: true }).click()
    assert.equal(vault.calls.filter(({ method }) => method === 'rebuild').length, 0)
    await rebuild.click()
    await confirm.getByRole('button', { name: '重新备份当前聊天', exact: true }).click()
    await page.getByText('已重新备份当前聊天。', { exact: true }).waitFor()
    assert.equal(body(vault, 'rebuild-primary'), '保留本机正文')
    assert.equal(vault.retainedCopies, 1)
    const discard = page.getByRole('button', { name: /删除损坏的旧备份/ })
    await page.evaluate(() => window.__audit.historyVault.useHistoryVault.setState({ missingOriginals: 1 }))
    assert.equal(await discard.isEnabled(), false)
    assert.equal(await page.evaluate(() => window.__audit.historyVault.discardDamagedHistoryVaultCopies()), false)
    assert.equal(vault.retainedCopies, 1)
    await page.evaluate(() => window.__audit.historyVault.useHistoryVault.setState({ missingOriginals: 0 }))
    await discard.click()
    await page.getByRole('dialog', { name: '删除损坏的旧备份', exact: true })
      .getByRole('button', { name: '删除', exact: true }).click()
    await page.getByText('已删除损坏的旧备份。', { exact: true }).waitFor()
    assert.equal(vault.retainedCopies, 0)
    assert.equal(body(vault, 'rebuild-primary'), '保留本机正文')
    assert.deepEqual(await localState(page), { 'rebuild-primary': '保留本机正文' })
  })

  await nativeApp(run, 'exports verified chat and originals when the WebView history is unreadable', async (page, vault) => {
    const bytes = Buffer.from('TEST ORIGINAL')
    await page.evaluate(async ({ original, mime }) => {
      const { db, fixtures } = window.__audit
      const file = { id: 'vault-original', serverId: null, name: '原件.bin', size: original.length, isImage: false, mimeType: mime }
      await db.saveSession(fixtures.session({
        id: 'vault-export-case',
        messages: [fixtures.user('u', '恢复副本中的正文', { files: [file] })],
      }), [{ id: file.id, blob: new Blob([Uint8Array.from(original)], { type: mime }) }])
    }, { original: [...bytes], mime })
    await page.waitForFunction(() => window.__audit.historyVault.useHistoryVault.getState().protectedSessions === 1)
    const existingKeys = [...vault.disk.keys()].sort()
    await page.context().addInitScript(() => {
      const open = IDBFactory.prototype.open
      IDBFactory.prototype.open = function (name, ...args) {
        if (name === 'freeseek') throw new DOMException('Test database unavailable', 'UnknownError')
        return open.call(this, name, ...args)
      }
    })
    await page.reload()
    const button = page.getByRole('button', { name: '导出本机恢复副本', exact: true })
    await page.getByRole('main').getByText('其他选项', { exact: true }).click()
    await button.click()
    await page.getByText('备份已保存', { exact: true }).waitFor().catch(async (error) => {
      const notices = await page.getByRole('alert').allTextContents()
      assert.fail([error.message, ...notices, 'vault operations: ' + vault.calls.map(({ method }) => method).join(', ')].join('\n'))
    })
    await button.waitFor()
    assert.equal(vault.generation, 1)
    assert.deepEqual([...vault.disk.keys()].sort(), existingKeys)
    const manifest = JSON.parse(vault.archive.get('manifest.json').toString())
    assert.deepEqual(manifest.sessions, ['vault-export-case'])
    assert.equal(manifest.partial.kind, 'recovery')
    assert.ok([...vault.archive.values()].some((entry) => entry.equals(bytes)))
    assert.ok([...vault.archive.values()].some((entry) => entry.toString().includes('恢复副本中的正文')))
  })

  await nativeApp(run, 'reconciles a restart on both sides of a single delete receipt', async (page, vault) => {
    await saveChats(page, { targeted: '已确认删除的会话', retained: '另一个会话' })
    const before = vault.generation
    const gate = vault.pauseNext('prepare')
    const interrupted = page.evaluate(() => window.__audit.db.deleteSession('targeted')).catch(() => {})
    try {
      await gate.reached
      assert(vault.status().pendingId)
      assert.equal(body(vault, 'targeted'), '已确认删除的会话')
      await inspectAfterReload(page)
    } finally {
      gate.release()
      await interrupted
    }
    assert.deepEqual(await localState(page), { retained: '另一个会话', targeted: '已确认删除的会话' })
    assert.equal(vault.generation, before, 'uncommitted main store cancels prepared deletion')
    assert.equal(vault.status().pendingId, undefined)

    vault.faults.set('commit', 'IO')
    await page.evaluate(() => window.__audit.db.deleteSession('targeted'))
    const pending = vault.status().pendingId
    assert(pending)
    assert.equal(body(vault, 'targeted'), '已确认删除的会话', 'old copy is visible before reconciliation')
    assert.deepEqual(await localState(page), { retained: '另一个会话' })
    assert.equal(await page.evaluate(async () => (await window.__audit.db.vaultCommitProof()).id), pending)
    vault.faults.delete('commit')
    await inspectAfterReload(page)
    assert.deepEqual(await localState(page), { retained: '另一个会话' })
    assert.deepEqual([...vault.sessions.keys()], ['retained'])
    assert.equal(vault.status().pendingId, undefined)
  })

  await nativeApp(run, 'honors a confirmed clear after loss of the whole WebView database', async (page, vault) => {
    await saveChats(page, { first: '正文一', second: '正文二' })
    vault.faults.set('prepare', 'NO_SPACE')
    const clear = () => page.evaluate(async () => {
      try {
        await window.__audit.backup.clearHistory()
        return 'resolved'
      } catch (error) {
        return error.key
      }
    })
    assert.equal(await clear(), 'backupProtectionNoSpace')
    assert.deepEqual(await localState(page), { first: '正文一', second: '正文二' })
    assert.equal(vault.sessions.size, 2)
    assert.equal(vault.status().pendingId, undefined)

    vault.faults.delete('prepare')
    vault.faults.set('commit', 'IO')
    assert.equal(await clear(), 'resolved')
    assert.deepEqual(await localState(page), {})
    assert.equal(vault.sessions.size, 2)
    assert(vault.status().pendingId)

    const url = page.url()
    const fresh = await page.context().browser().newContext()
    try {
      await fresh.route('**/*', (route) => new URL(route.request().url()).hostname === '127.0.0.1'
        ? route.continue()
        : route.fulfill({ status: 503, body: '{}' }))
      await vault.install(fresh)
      await page.close()
      vault.faults.delete('commit')
      const restarted = await fresh.newPage()
      await restarted.goto(url)
      await restarted.waitForFunction(() => window.__audit?.store.useChatStore.getState().ready)
      assert.deepEqual(await localState(restarted), {})
      assert.equal(vault.sessions.size, 0)
      assert.equal(vault.originals.size, 0)
      assert.equal(vault.status().pendingId, undefined)
    } finally {
      await fresh.close()
    }
  })

  await nativeApp(run, 'allows deleting the remaining on-device copy after the user skips recovery', async (page, vault) => {
    await page.evaluate(async () => {
      const { db, fixtures } = window.__audit
      const blob = new Blob(['可删除的测试原件'])
      const id = 'remaining-original'
      await db.saveSession(fixtures.session({ id: 'remaining-chat', messages: [fixtures.user('u', '测试', {
        files: [{ id, name: '测试.txt', size: blob.size, mimeType: 'text/plain', isImage: false }],
      })] }), [{ id, blob }])
    })
    await losePrimaryHistory(page)
    vault.faults.set('readSession', 'UNREADABLE')
    await page.reload()
    await page.getByRole('alert').getByText(/没能从备份找回聊天/).waitFor()
    await page.getByRole('main').getByText('其他选项', { exact: true }).click()
    await page.getByRole('main').getByRole('button', { name: '暂不恢复，进入首页', exact: true }).click()
    await page.getByTestId('chat-composer').waitFor()
    await page.evaluate(() => window.__audit.settingsDialog.openSettings('data'))
    const remove = page.getByRole('button', { name: '删除所有对话', exact: true })
    const confirm = page.getByRole('dialog', { name: '删除后，所有对话都将被清空且无法找回', exact: true })
    await remove.click({ timeout: 4000 })
    await confirm.getByRole('button', { name: '取消', exact: true }).click()
    assert.equal(vault.sessions.size, 1)
    assert.equal(vault.originals.size, 1)
    await remove.click()
    await confirm.getByRole('button', { name: '删除所有对话', exact: true }).click()
    await confirm.waitFor({ state: 'hidden' })
    await remove.waitFor({ state: 'hidden' })
    assert.equal(vault.sessions.size, 0)
    assert.equal(vault.originals.size, 0)
    assert.equal(vault.calls.some((call) => call.method === 'restoreOriginal'), false)
  })

  await nativeApp(run, 'automatically restores both message text and original bytes after primary history disappears', async (page, vault) => {
    const fileId = 'auto-recovery-original'
    const originalText = '这份附件要逐字找回来。'
    await page.evaluate(async ({ fileId, originalText }) => {
      const { db, fixtures } = window.__audit
      const blob = new Blob([originalText], { type: 'text/plain' })
      await db.saveSession(fixtures.session({
        id: 'auto-recovery-chat', pinned: true, title: '自动找回的对话',
        messages: [fixtures.user('u', '这段正文也要找回来。', {
          files: [{ id: fileId, name: '原件.txt', size: blob.size, mimeType: blob.type, isImage: false }],
        })],
      }), [{ id: fileId, blob }])
    }, { fileId, originalText })
    assert.equal(vault.originals.get(fileId).sha256, digest(Buffer.from(originalText)))
    await losePrimaryHistory(page)
    await inspectAfterReload(page)
    assert.deepEqual(await localState(page), { 'auto-recovery-chat': '这段正文也要找回来。' })
    assert.equal(await digestLocalOriginal(page, fileId), digest(Buffer.from(originalText)))
    assert.equal(await page.evaluate(async () => (await window.__audit.db.loadSession('auto-recovery-chat')).pinned), true)
    assert.equal(vault.calls.filter(({ method }) => method === 'restoreOriginal').length, 1)
    await inspectAfterReload(page)
    assert.equal(vault.calls.filter(({ method }) => method === 'restoreOriginal').length, 1)
  })

  await nativeApp(run, 'rechecks history after the first read races a live database reset', async (page, vault) => {
    await saveChats(page, { retained: '连接意外关闭后还能看到的原文' })
    await inspectAfterReload(page)
    await losePrimaryHistory(page)
    const before = vault.calls.filter(({ method }) => method === 'readSession').length
    await page.evaluate(() => {
      const real = IDBDatabase.prototype.transaction
      IDBDatabase.prototype.transaction = function (stores, mode, ...rest) {
        if (this.name === 'freeseek' && (mode ?? 'readonly') === 'readonly' && stores.includes('historyState')) {
          IDBDatabase.prototype.transaction = real
          window.__resetReadFailed = true
          throw new DOMException('Reset in progress', 'UnknownError')
        }
        return real.call(this, stores, mode, ...rest)
      }
      const unsubscribe = window.__audit.store.useChatStore.subscribe((now, previous) => {
        if (previous.historyMissing && !now.historyMissing) {
          window.__reconnected = true
          unsubscribe()
        }
      })
      window.dispatchEvent(new Event('freeseek:history-terminated'))
    })
    await page.waitForFunction(() => window.__resetReadFailed, null, { timeout: 3000 })
    await page.waitForFunction(() => window.__reconnected, null, { timeout: 6000 })
    assert.deepEqual(await localState(page), { retained: '连接意外关闭后还能看到的原文' })
    assert.equal(vault.calls.filter(({ method }) => method === 'readSession').length, before + 1)
  })

  await nativeApp(run, 'resumes a killed full recovery with a zero primary index and interrupted staged chats', async (page, vault) => {
    await saveChats(page, { 'one': '保留正文一', 'two': '保留正文二' })
    await losePrimaryHistory(page)
    const pause = vault.pauseNext('listOriginals')
    try {
      await page.reload()
      await pause.reached
      const data = await page.evaluate(() => window.__audit.db.getStorageSummary())
      assert.equal(data.sessionCount, 0)
      assert.equal(data.indexCount, 0)
      assert.equal(data.alternateSessionCount, 2)
      assert.equal(data.interruptedImport, true)
      assert.equal(data.selectionConfirmed, true)
      await page.reload()
    } finally {
      pause.release()
    }
    await page.waitForFunction(() => {
      const state = window.__audit?.store.useChatStore.getState()
      return state?.ready || state?.historyRecoveryReason === 'unreadable'
    })
    const after = await page.evaluate(async () => {
      const a = window.__audit
      const state = a.store.useChatStore.getState()
      return { ...await a.db.getStorageSummary(), ready: state.ready, reason: state.historyRecoveryReason }
    })
    assert.equal(after.ready, true, JSON.stringify(after))
    assert.equal(after.interruptedImport, false)
    assert.equal(after.alternateSessionCount, 0)
    assert.deepEqual(await localState(page), { one: '保留正文一', two: '保留正文二' })
    await inspectAfterReload(page)
    assert.deepEqual(await localState(page), { one: '保留正文一', two: '保留正文二' })
    const added = await page.evaluate(async () => {
      const { backup, fixtures, writeArchive } = window.__audit
      const item = fixtures.session({ id: 'zip', messages: [fixtures.user('u', '另外导入的正文')] })
      const json = (name, value) => ({ name, blob: new Blob([JSON.stringify(value)]) })
      const zip = await writeArchive([
        json('manifest.json', {
          freeseek_backup_version: 2, sessions: [item.id], files: [],
          personas: [], defaultPersonaId: 'builtin-default',
        }),
        json('freeseek/sessions/zip.json', item),
      ])
      return (await backup.importHistory(new File([zip], 'chats.zip'))).added
    })
    assert.equal(added, 1)
    assert.deepEqual(await localState(page), { one: '保留正文一', two: '保留正文二', zip: '另外导入的正文' })
  })

  await nativeApp(run, 'resumes an old interrupted recovery of 300 chats without copying verified originals twice', async (page, vault) => {
    vault.pageSize = 96
    const data = await page.evaluate(async (mime) => {
      const { fixtures, db } = window.__audit
      const chats = Array.from({ length: 300 }, (_, i) => {
        const files = []
        for (let n = i; n < 1332; n += 300) {
          files.push({ id: 'file-' + n, serverId: null, name: '资料' + n, mimeType: mime, size: 4, isImage: false })
        }
        return fixtures.session({ id: 'row-' + i, title: '测试对话 ' + i, pinned: i === 7,
          messages: [fixtures.user('u-' + i, '测试正文 ' + i, { files })] })
      })
      // A previous client wrote the two selectors and the interruption bit, but
      // didn't finish moving the verified bank into view before it was closed.
      await db.prepareHistoryMerge()
      await db.addStagingSessions(chats)
      await db.saveStagingDiskFile('file-0', { key: 'existing', size: 4, type: mime })
      localStorage.setItem('freeseek:history-had-conversations', '1')
      return chats
    }, mime)
    for (let i = 0; i < 1018; i++) {
      const bytes = Buffer.from(String(i).padStart(4, '0'))
      vault.write(vault.originals, { id: 'file-' + i, size: bytes.length, type: mime }, bytes)
    }
    vault.disk.set('existing', Buffer.from('0000'))
    for (const chat of data) {
      const bytes = Buffer.from(JSON.stringify(chat))
      const ids = chat.messages[0].files.map(f => f.id)
      vault.write(vault.sessions, { id: chat.id, revision: 'saved-' + chat.id, size: bytes.length,
        originalIds: ids.filter(id => vault.originals.has(id)),
        missingIds: ids.filter(id => !vault.originals.has(id)) }, bytes)
    }
    vault.generation++
    await page.reload()
    await page.waitForFunction(() => window.__audit?.store.useChatStore.getState().ready, null, { timeout: 60000 })
    const db = await page.evaluate(async () => {
      const { db } = window.__audit
      const before = await db.getStorageSummary()
      const rows = await db.loadSessionSummaries()
      const contents = []
      for (let i = 0; i < 300; i++) {
        contents.push((await db.loadSession('row-' + i)).messages[0].content)
      }
      return { ...before, contents, pinned: rows.filter(row => row.pinned).map(row => row.id) }
    })
    assert.equal(db.sessionCount, 300)
    assert.equal(db.indexCount, 300)
    assert.equal(db.fileCount, 1018)
    assert.equal(db.alternateSessionCount, 0)
    assert.equal(db.interruptedImport, false)
    assert.deepEqual(db.pinned, ['row-7'])
    assert.deepEqual(db.contents, data.map(chat => chat.messages[0].content))
    assert.equal(vault.status().missingOriginalCount, 314)
    assert.equal(vault.disk.size, 1018)
    assert(vault.disk.has('existing'))
    for (const id of ['file-0', 'file-510', 'file-1017']) {
      assert.equal(await digestLocalOriginal(page, id), vault.originals.get(id).sha256)
    }
    assert.equal(await digestLocalOriginal(page, 'file-1018'), null)
    assert.equal(vault.calls.some(({ method }) => method === 'putSession'), false)
    await inspectAfterReload(page)
    assert.equal(vault.calls.filter(({ method }) => method === 'restoreOriginal').length, 1018)
    const saved = await page.evaluate(() => window.__audit.historyVault.saveHistoryVaultCopy())
    assert.equal(saved.missing, 314)
    const manifest = JSON.parse(vault.archive.get('manifest.json').toString())
    assert.equal(manifest.sessions.length, 300)
    assert.equal(manifest.partial.missingOriginals, 314)
    const hashes = new Set(Array.from(vault.archive.values(), digest))
    for (const file of vault.originals.values()) assert.ok(hashes.has(file.sha256))
  })

  await nativeApp(run, 'does not publish a same-id unconfirmed ZIP body during full recovery', async (page, vault) => {
    await saveChats(page, { trusted: '本机备份' })
    await losePrimaryHistory(page)
    await page.evaluate(async () => {
      const { db, fixtures } = window.__audit
      await db.prepareHistoryMerge()
      await db.addStagingSession(fixtures.session({ id: 'trusted', messages: [fixtures.user('u', '未经确认的导入')] }))
    })
    await page.reload()
    await page.waitForFunction(() => window.__audit?.historyVault.useHistoryVault.getState().phase === 'error')
    const state = await page.evaluate(async () => {
      const { db, store } = window.__audit
      return { ...await db.getStorageSummary(), ready: store.useChatStore.getState().ready,
        staged: (await db.vaultSession('trusted', true)).session.messages[0].content }
    })
    assert.equal(state.ready, false)
    assert.equal(state.sessionCount, 0)
    assert.equal(state.alternateSessionCount, 1)
    assert.equal(state.staged, '未经确认的导入')
    assert.equal(body(vault, 'trusted'), '本机备份')
  })

  await nativeApp(run, 'a cancelled first-time ZIP with no prior history does not trigger native recovery', async (page, vault) => {
    await page.evaluate(async () => {
      const { db, fixtures } = window.__audit
      await db.prepareHistoryMerge()
      await db.addStagingSession(fixtures.session({ id: 'never-confirmed', messages: [fixtures.user('q', '未确认')] }))
    })
    await inspectAfterReload(page)
    assert.deepEqual(await localState(page), {})
    assert.equal(vault.calls.some(call => call.method === 'readSession'), false)
    await page.waitForFunction(async () => !(await window.__audit.db.getStorageSummary()).interruptedImport)
  })

  await nativeApp(run, 'a previous partial restore survives another interruption before confirmation', async (page, vault) => {
    await saveChats(page, { a: '第一份正文', b: '第二份正文' })
    await losePrimaryHistory(page)
    await page.evaluate(async (chat) => {
      const { db } = window.__audit
      await db.prepareHistoryMerge()
      await db.addStagingSession(chat)
    }, JSON.parse(vault.sessions.get('a').bytes.toString()))
    const pause = vault.pauseNext('listOriginals')
    try {
      await page.reload()
      await pause.reached
      const pending = await page.evaluate(() => window.__audit.db.getStorageSummary())
      assert.equal(pending.alternateSessionCount, 2)
      assert.equal(pending.sessionCount, 0)
      await page.reload()
    } finally {
      pause.release()
    }
    await page.waitForFunction(() => window.__audit?.store.useChatStore.getState().ready)
    assert.deepEqual(await localState(page), { a: '第一份正文', b: '第二份正文' })
    assert.equal(vault.generation, 2)
  })

  await nativeApp(run, 'keeps text available when disk space runs out and restores originals on retry', async (page, vault) => {
    await page.evaluate(async () => {
      const { fixtures, db } = window.__audit
      const files = ['a', 'b'].map(id => ({ id, serverId: null, name: id + '.txt', size: 1, mimeType: 'text/plain', isImage: false }))
      await db.saveSession(fixtures.session({ id: 'readable',
        messages: [fixtures.user('q', '先显示聊天正文', { files })],
      }), files.map(({ id }) => ({ id, blob: new Blob([id], { type: 'text/plain' }) })))
    })
    const generation = vault.generation
    await losePrimaryHistory(page)
    vault.faults.set('restoreOriginal', 'NO_SPACE')
    await inspectAfterReload(page)
    assert.deepEqual(await localState(page), { readable: '先显示聊天正文' })
    assert.equal(vault.generation, generation)
    assert.equal(vault.calls.filter(call => call.method === 'restoreOriginal').length, 1)
    assert.equal(vault.originals.size, 2)
    assert.equal(await digestLocalOriginal(page, 'a'), null)
    vault.faults.delete('restoreOriginal')
    const result = await page.evaluate(() => window.__audit.historyVault.restoreHistoryVault())
    assert.equal(result.originals, 2)
    assert.equal(result.sessions, 0)
    assert.equal(await digestLocalOriginal(page, 'a'), digest(Buffer.from('a')))
    assert.equal(await digestLocalOriginal(page, 'b'), digest(Buffer.from('b')))
    assert.deepEqual(await localState(page), { readable: '先显示聊天正文' })
  })

  await nativeApp(run, 'replaces a corrupt interrupted disk target only from a verified original', async (page, vault) => {
    const file = await page.evaluate(async () => {
      const { fixtures, db } = window.__audit
      const file = { id: 'photo', serverId: null, name: '资料.txt', size: 4, mimeType: 'text/plain', isImage: false }
      await db.saveSession(fixtures.session({ id: 'safe',
        messages: [fixtures.user('q', '已核对的正文', { files: [file] })],
      }), [{ id: file.id, blob: new Blob(['GOOD'], { type: file.mimeType }) }])
      return file
    })
    await losePrimaryHistory(page)
    const chat = JSON.parse(vault.sessions.get('safe').bytes.toString())
    await page.evaluate(async ({ chat, file }) => {
      const { db } = window.__audit
      await db.prepareHistoryMerge()
      await db.addStagingSession(chat)
      await db.saveStagingDiskFile(file.id, { key: 'damaged', size: file.size, type: file.mimeType })
    }, { chat, file })
    vault.disk.set('damaged', Buffer.from('BAD!'))
    await inspectAfterReload(page)
    assert.deepEqual(await localState(page), { safe: '已核对的正文' })
    assert.equal(await digestLocalOriginal(page, 'photo'), digest(Buffer.from('GOOD')))
  })

  await nativeApp(run, 'recovers after live history loss with a reply still being written', async (page, vault) => {
    const id = 'live-history-chat'
    const original = '备份里仍有这份原件。'
    await page.evaluate(async ({ id, original }) => {
      const a = window.__audit
      const blob = new Blob([original], { type: 'text/plain' })
      const { user, assistant, session } = a.fixtures
      await a.db.saveSession(session({
        id, title: '正在使用的对话', messages: [
          user('u1', '恢复副本里的原问题', { files: [{
            id: 'live-history-original', name: '资料.txt', size: blob.size, mimeType: blob.type, isImage: false,
          }] }),
          assistant('a1', '之前的回复'),
        ],
      }), [{ id: 'live-history-original', blob }])
      a.historyVault.historyVaultProtectionDelayMs.value = 60_000
    }, { id, original })
    await inspectAfterReload(page)
    const previousRevision = vault.sessions.get(id).revision
    await page.evaluate(async (id) => {
      const a = window.__audit
      a.store.selectSession(id)
      a.historyVault.historyVaultProtectionDelayMs.value = 60_000
      a.settings.setApiKey('synthetic-chat-key')
      const response = a.response('已经收到的半段回复')
      const frames = (await response.text()).split('\n\n').slice(0, 2).join('\n\n') + '\n\n'
      const fetch = window.fetch
      window.fetch = (input, init) => {
        if (!String(input).endsWith('/messages')) return fetch(input, init)
        return Promise.resolve(new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(frames))
            init.signal?.addEventListener('abort', () => controller.error(init.signal.reason), { once: true })
          },
        }), { headers: response.headers }))
      }
    }, id)
    await page.waitForFunction(id => window.__audit.store.useChatStore.getState().sessionCache[id], id)
    assert(await page.evaluate((id) => {
      const a = window.__audit
      a.drafts.setDraftText(id, '本轮尚在生成的问题')
      return a.store.sendMessage(id)
    }, id))
    await page.getByText('已经收到的半段回复', { exact: true }).waitFor()
    assert.equal(vault.sessions.get(id).revision, previousRevision)
    await page.evaluate((id) => window.__audit.drafts.setDraftText(id, '我还没有发的草稿'), id)
    await losePrimaryHistory(page)
    await page.evaluate(() => window.dispatchEvent(new Event('freeseek:history-terminated')))
    await page.waitForFunction(() => {
      const state = window.__audit.store.useChatStore.getState()
      return !state.historyMissing && state.sessions.length === 2 && !state.importingHistory
    })
    const recovered = await page.evaluate(async (id) => {
      const a = window.__audit
      const state = a.store.useChatStore.getState()
      const backup = await a.db.loadSession(id)
      const live = await a.db.loadSession(state.sessions.find((session) => session.id !== id).id)
      const messages = a.branches.getVisibleMessages(live)
      return {
        previous: backup.messages[0].content,
        title: live.title,
        current: messages.at(-2).content,
        partial: messages.at(-1).blocks[0].text,
        status: messages.at(-1).status,
        errors: Object.keys(state.sessionSaveErrors).length,
        draft: a.drafts.getDraft(id).text,
        fileId: messages[0].files[0].id,
      }
    }, id)
    assert.deepEqual(recovered, {
      previous: '恢复副本里的原问题', title: '正在使用的对话（恢复前的版本）',
      current: '本轮尚在生成的问题', partial: '已经收到的半段回复', status: 'stopped',
      errors: 0, draft: '我还没有发的草稿', fileId: 'live-history-original',
    })
    assert.equal(await digestLocalOriginal(page, recovered.fileId), digest(Buffer.from(original)))
  })

  await nativeApp(run, 'stages a pending original when its conversation can no longer be written', async (page, vault) => {
    const id = 'pending-original-chat'
    const original = '这是第一次保存失败的附件。'
    await page.evaluate(async ({ id, original }) => {
      const a = window.__audit
      const { user, assistant, session } = a.fixtures
      await a.seed([session({ id, title: '附件恢复测试', messages: [user('u', '先前问题'), assistant('a', '先前回答')] })])
      a.settings.setApiKey('synthetic-chat-key')
      const fetch = window.fetch
      window.fetch = async (input, init) => String(input).endsWith('/files')
        ? new Response(JSON.stringify({ id: 'file-api-recovery' }))
        : String(input).endsWith('/messages') ? a.response('收到新附件。') : fetch(input, init)
      a.drafts.addDraftFiles(id, [new File([original], '资料.txt', { type: 'text/plain' })], 'synthetic-chat-key')
      a.drafts.setDraftText(id, '请读新附件。')
    }, { id, original })
    await page.waitForFunction((id) => {
      const a = window.__audit
      return a.drafts.getDraft(id).attachments.length === 1 &&
        Object.values(a.uploads.useUploads.getState().tasks).every((task) => task.status === 'done')
    }, id)
    await losePrimaryHistory(page)
    assert(await page.evaluate(id => window.__audit.store.sendMessage(id), id))
    await page.evaluate(() => window.__audit.waitIdle())
    await page.getByTestId('chat-save-warning').waitFor()
    const gate = vault.pauseNext('listSessions')
    try {
      await page.evaluate(() => window.dispatchEvent(new Event('freeseek:history-terminated')))
      await gate.reached
      await page.getByRole('region', { name: '正在找回你的聊天' }).getByRole('progressbar').waitFor()
      assert.equal(await page.getByTestId('chat-save-warning').count(), 0)
    } finally {
      gate.release()
    }
    await page.waitForFunction((id) => {
      const state = window.__audit.store.useChatStore.getState()
      return !state.historyMissing && !state.importingHistory && !state.sessionSaveErrors[id] && state.sessionCache[id]
    }, id)
    assert.deepEqual(await localState(page), { [id]: '先前问题' })
    const state = await page.evaluate(async (id) => {
      const a = window.__audit
      const session = await a.db.loadSession(id)
      const question = a.branches.getVisibleMessages(session).at(-2)
      return { question: question.content, file: question.files[0].id, draft: a.drafts.getDraft(id).text }
    }, id)
    assert.equal(state.question, '请读新附件。')
    assert.equal(state.draft, '')
    assert.equal(await digestLocalOriginal(page, state.file), digest(Buffer.from(original)))
    assert.equal(await page.evaluate(async (id) => {
      const a = window.__audit
      a.drafts.setDraftText(id, '恢复后接着聊。')
      if (!a.store.sendMessage(id)) throw new Error('The recovered chat could not continue')
      await a.waitIdle()
      const saved = await a.db.loadSession(id)
      return a.branches.getVisibleMessages(saved).at(-2).content
    }, id), '恢复后接着聊。')
  })

  await nativeApp(run, 'restores only missing chats when new chats have concealed partial primary loss', async (page, vault) => {
    await saveChats(page, { gone: '应当找回', survivor: '旧内容', deleted: '主动删除' })
    await page.evaluate(async () => {
      const { db, fixtures } = window.__audit
      const blob = new Blob(['附件原文'])
      await db.saveSession(fixtures.session({ id: 'with-file', messages: [fixtures.user('u', '带附件', {
        files: [{ id: 'partial-file', name: '附件.txt', size: blob.size, isImage: false, mimeType: 'text/plain' }],
      })] }), [{ id: 'partial-file', blob }])
      await db.deleteSession('deleted')
    })
    assert.equal(vault.sessions.size, 3)
    await page.evaluate(async () => {
      const db = await new Promise(resolve => {
        const open = indexedDB.open('freeseek')
        open.onsuccess = () => resolve(open.result)
      })
      const tx = db.transaction(['sessions', 'sessionsStaging', 'sessionSummaries', 'files', 'filesStaging'], 'readwrite')
      for (const name of ['sessions', 'sessionsStaging', 'sessionSummaries']) {
        for (const id of ['gone', 'with-file']) tx.objectStore(name).delete(id)
      }
      for (const name of ['files', 'filesStaging']) tx.objectStore(name).delete('partial-file')
      await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error) })
      db.close()
    })
    await saveChats(page, { survivor: '保留本机修改', fresh: '刚写的新对话' })
    const baseline = await page.evaluate(async () => {
      await window.__audit.db.loadSessionSummaries()
      return window.__audit.historyCheckpoint.readLocalCheckpoint().sessionCount
    })
    assert.equal(baseline, 3)
    const before = vault.calls.length
    await inspectAfterReload(page)
    await page.waitForFunction(() => window.__audit.store.useChatStore.getState().sessions.length === 4, null, { timeout: 6000 })
    assert.deepEqual(await localState(page), {
      gone: '应当找回', survivor: '保留本机修改', 'with-file': '带附件', fresh: '刚写的新对话',
    })
    assert.equal(await digestLocalOriginal(page, 'partial-file'), digest(Buffer.from('附件原文')))
    assert.deepEqual(vault.calls.slice(before).filter(({ method }) => method === 'readSession')
      .map(({ args }) => args.sessionId).sort(), ['gone', 'with-file'])
    assert.equal(vault.calls.slice(before).filter(({ method }) => method === 'restoreOriginal').length, 1)
    await inspectAfterReload(page)
    assert.equal(vault.calls.slice(before).filter(({ method }) => method === 'restoreOriginal').length, 1)
  })

  await nativeApp(run, 'deleting the last visible chat does not confirm deletion of invisible chats', async (page, vault) => {
    await saveChats(page, { absent: '仍要保留', visible: '确认删除这一条' })
    await losePrimaryHistory(page)
    await saveChats(page, { visible: '确认删除这一条' })
    await page.evaluate(async () => {
      for (const key of ['history-had-conversations', 'history-count', 'history-verified']) {
        localStorage.removeItem('freeseek:' + key)
      }
      await window.__audit.db.deleteSession('visible')
    })
    assert.deepEqual([...vault.sessions.keys()], ['absent'])
    await inspectAfterReload(page)
    assert.deepEqual(await localState(page), { absent: '仍要保留' })
  })

  await nativeApp(run, 'keeps a surviving chat usable and retries only the unavailable history', async (page, vault) => {
    await saveChats(page, { missing: '稍后能找回', survivor: '仍然可读' })
    await losePrimaryHistory(page)
    await saveChats(page, { survivor: '留在首页的正文' })
    vault.faults.set('readSession', 'UNREADABLE')
    await inspectAfterReload(page)
    await page.waitForFunction(() => window.__audit.store.useChatStore.getState().historyRecoveryReason === 'partial-loss')
    assert.deepEqual(await localState(page), { survivor: '留在首页的正文' })
    vault.faults.delete('readSession')
    await page.evaluate(() => window.__audit.store.retryInitChat())
    await page.waitForFunction(() => window.__audit.store.useChatStore.getState().sessions.length === 2)
    assert.deepEqual(await localState(page), { survivor: '留在首页的正文', missing: '稍后能找回' })
    assert.equal(await page.evaluate(() => window.__audit.store.useChatStore.getState().historyMissing), false)
  })

  await nativeApp(run, 'honors a confirmed empty marker even with an older on-device copy still present', async (page, vault) => {
    await saveChats(page, { former: '用户删除前的正文' })
    assert.equal(vault.sessions.size, 1)
    await losePrimaryHistory(page, true)
    await inspectAfterReload(page)
    assert.deepEqual(await localState(page), {})
    assert.equal(vault.calls.some(({ method }) => method === 'readSession' || method === 'restoreOriginal'), false)
  })

  await nativeApp(run, 'keeps a conversation branch and its attachment after source deletion and device recovery', async (page, vault) => {
    const sourceId = 'branch-vault-source'
    const fileId = 'branch-vault-file'
    const text = '分支独立保存后的附件。'
    await page.evaluate(async ({ sourceId, fileId, text }) => {
      const { db, fixtures } = window.__audit
      const blob = new Blob([text], { type: 'text/plain' })
      const file = { id: fileId, name: '清单.txt', mimeType: blob.type, size: blob.size, serverId: null, isImage: false }
      await db.saveSession(fixtures.session({
        id: sourceId, title: '整理清单',
        messages: [
          fixtures.user('u', '看看清单', { files: [file] }),
          fixtures.assistant('ready-to-branch', '我已经看完清单。'),
        ],
      }), [{ id: fileId, blob }])
    }, { sourceId, fileId, text })
    await inspectAfterReload(page)
    await page.evaluate((id) => window.__audit.store.selectSession(id), sourceId)
    await page.getByRole('button', { name: '从这条回复开分支', exact: true }).click()
    await page.getByRole('button', { name: '创建分支', exact: true }).click()
    await page.getByTestId('chat-header').getByText('分支 · 看看清单', { exact: true }).waitFor()
    const branchId = await page.evaluate(() => window.__audit.store.useChatStore.getState().activeId)
    assert.equal(vault.sessions.size, 2)
    assert.equal(vault.originals.size, 1)
    assert.equal(await page.evaluate((id) => window.__audit.store.removeSession(id), sourceId), true)
    assert.deepEqual([...vault.sessions.keys()], [branchId])
    assert.equal(vault.originals.get(fileId).sha256, digest(Buffer.from(text)))
    await losePrimaryHistory(page)
    await inspectAfterReload(page)
    assert.deepEqual(await localState(page), { [branchId]: '看看清单' })
    assert.equal(await digestLocalOriginal(page, fileId), digest(Buffer.from(text)))
    assert.deepEqual(
      await page.evaluate(async (id) => (await window.__audit.db.loadSession(id)).branchFrom, branchId),
      { sessionId: sourceId, messageId: 'ready-to-branch' }
    )
  })

  await nativeApp(run, 'sends and settles a long chat while its recovery copy waits, then copies only the latest queued revision', async (page, vault) => {
    const id = 'long-chat-with-versions'
    await page.evaluate(async (id) => {
      const a = window.__audit
      const { fixtures: f } = a
      await a.seed([f.session({
        id, rootMessageId: 'start',
        messages: [
          f.user('start', '开始一条对话', { selectedChildId: 'selected' }),
          ...Array.from({ length: 8280 }, (_, i) => f.assistant(`old-${i}`, 'A'.repeat(2200), { parentId: 'start' })),
          f.assistant('selected', '继续聊吧。', { parentId: 'start' }),
        ],
      })])
      a.settings.setApiKey('synthetic-chat-key')
      const originalFetch = window.fetch
      window.__requestCount = 0
      window.fetch = (input, init) => String(input).endsWith('/messages')
        ? Promise.resolve(a.response(`回复 ${++window.__requestCount} 已完成。`))
        : originalFetch(input, init)
    }, id)
    assert(vault.sessions.get(id).size > 16 * 1024 * 1024)
    const firstGeneration = vault.generation
    const gate = vault.pauseNext('commit')
    try {
      await page.evaluate((id) => {
        const a = window.__audit
        a.drafts.setDraftText(id, '发送新的问题。')
        if (!a.store.sendMessage(id)) throw new Error('The chat did not start')
      }, id)
      await gate.reached
      const continued = await page.evaluate(async (id) => {
        const a = window.__audit
        await a.waitIdle()
        for (const question of ['修改第一次。', '保留最后的修改。']) {
          const session = a.store.useChatStore.getState().sessionCache[id]
          const target = a.branches.getVisibleMessages(session).at(-2)
          if (!a.store.editMessage(id, target.id, question)) throw new Error('The edit did not start')
          await a.waitIdle()
        }
        const saved = await a.db.loadSession(id)
        return {
          requests: window.__requestCount,
          question: a.branches.getVisibleMessages(saved).at(-2).content,
          answer: a.branches.getVisibleMessages(saved).at(-1).blocks[0].text,
        }
      }, id)
      assert.deepEqual(continued, { requests: 3, question: '保留最后的修改。', answer: '回复 3 已完成。' })
      assert.equal(vault.generation, firstGeneration, 'the primary chat can continue before the first copy finishes')
    } finally {
      gate.release()
    }
    await page.waitForFunction(() => window.__audit.historyVault.useHistoryVault.getState().phase === 'idle')
    assert.equal(vault.generation, firstGeneration + 2, 'one in-flight copy and one coalesced latest copy')
    const final = JSON.parse(vault.sessions.get(id).bytes.toString())
    assert(final.messages.some(({ blocks }) => blocks?.[0]?.text === '回复 3 已完成。'))
    assert.equal(final.messages.find(({ id }) => id === 'old-8279').blocks[0].text.length, 2200)
  })

  await nativeApp(run, 'lets recent typing finish before copying and starts immediately when hidden', async (page, vault) => {
    const id = 'copy-while-typing'
    await saveChats(page, { [id]: '原来的正文。' })
    const previous = vault.generation
    await page.clock.install()
    await page.clock.pauseAt(new Date(Date.now() + 1000))
    await page.evaluate(async (id) => {
      const { db } = window.__audit
      const chat = await db.loadSession(id)
      document.querySelector('textarea').dispatchEvent(new Event('input', { bubbles: true }))
      await db.saveSession({
        ...chat,
        messages: [{ ...chat.messages[0], content: '已保存的新正文。' }],
      }, [], undefined, { queueProtection: true })
    }, id)
    await page.clock.runFor(250)
    assert.equal(vault.generation, previous, 'typing defers the queued copy past the normal delay')
    assert.equal(await page.evaluate(async id => (await window.__audit.db.loadSession(id)).messages[0].content, id), '已保存的新正文。')
    const commit = vault.pauseNext('commit')
    try {
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await commit.reached
    } finally {
      commit.release()
      await page.clock.resume()
    }
    await page.waitForFunction(() => window.__audit.historyVault.useHistoryVault.getState().phase === 'idle')
    assert.equal(vault.generation, previous + 1)
    assert.equal(body(vault, id), '已保存的新正文。')
  })

  await nativeApp(run, 'recopies a committed chat on startup after a deferred protection failure', async (page, vault) => {
    const id = 'retry-after-reopen'
    await saveChats(page, { [id]: '原对话。' })
    await inspectAfterReload(page)
    await page.evaluate((id) => window.__audit.store.selectSession(id), id)
    await page.waitForFunction((id) => !!window.__audit.store.useChatStore.getState().sessionCache[id], id)
    const protectedBefore = vault.sessions.get(id).revision
    vault.faults.set('commit', 'IO')
    const saved = await page.evaluate(async (id) => {
      const a = window.__audit
      a.settings.setApiKey('synthetic-chat-key')
      const originalFetch = window.fetch
      window.fetch = (input, init) => String(input).endsWith('/messages')
        ? Promise.resolve(a.response('副本失败仍然正常回复。'))
        : originalFetch(input, init)
      a.drafts.setDraftText(id, '新内容已留在本机。')
      if (!a.store.sendMessage(id)) throw new Error('The chat did not start')
      await a.waitIdle()
      return (await a.db.loadSession(id)).messages.at(-1).blocks[0].text
    }, id)
    assert.equal(saved, '副本失败仍然正常回复。')
    await page.waitForFunction(() => window.__audit.historyVault.useHistoryVault.getState().phase === 'error')
    assert.equal(vault.sessions.get(id).revision, protectedBefore)
    vault.faults.delete('commit')
    const gate = vault.pauseNext('commit')
    try {
      await page.reload()
      await gate.reached
    } finally {
      gate.release()
    }
    await page.waitForFunction(() => window.__audit.historyVault.useHistoryVault.getState().phase === 'idle')
    assert.notEqual(vault.sessions.get(id).revision, protectedBefore)
    assert.equal(JSON.parse(vault.sessions.get(id).bytes.toString()).messages.at(-1).blocks[0].text, saved)
  })

  await nativeApp(run, 'commits ZIP conflict choices and disk-backed originals across a retry', async (page, vault) => {
    await saveChats(page, { duplicate: '本机旧正文', unaffected: '无关会话' })
    const reduceImport = (choice) => page.evaluate(async (choice) => {
      const { backup, writeArchive, fixtures } = window.__audit
      const chat = (id, text) => fixtures.session({ id, messages: [fixtures.user('u', text)] })
      const records = [chat('duplicate', '选用 ZIP 正文'), chat('new-chat', '新增 ZIP 会话')]
      const json = (name, value) => ({ name, blob: new Blob([JSON.stringify(value)]) })
      const archive = await writeArchive([
        json('manifest.json', {
          freeseek_backup_version: 2, sessions: records.map(({ id }) => id), files: [],
          personas: [], defaultPersonaId: 'builtin-default',
        }),
        ...records.map((record) => json(`freeseek/sessions/${record.id}.json`, record)),
      ])
      let conflicts
      try {
        const result = await backup.importHistory(new File([archive], 'synthetic.zip'), undefined, (preview) => {
          conflicts = preview.conflicts.map(({ local }) => local.id)
          return Promise.resolve(choice ? new Set(conflicts) : null)
        })
        return { result, conflicts }
      } catch (error) {
        return { error: error.key, conflicts }
      }
    }, choice)
    assert.deepEqual(await reduceImport(false), { result: null, conflicts: ['duplicate'] })
    const original = { duplicate: '本机旧正文', unaffected: '无关会话' }
    assert.deepEqual(await localState(page), original)
    vault.faults.set('prepare', 'NO_SPACE')
    assert.deepEqual(await reduceImport(true), { error: 'backupProtectionNoSpace', conflicts: ['duplicate'] })
    assert.deepEqual(await localState(page), original)
    assert.equal(body(vault, 'duplicate'), original.duplicate)
    assert.equal(vault.sessions.has('new-chat'), false)

    vault.faults.delete('prepare')
    vault.faults.set('commit', 'BUSY')
    const accepted = await reduceImport(true)
    assert.equal(accepted.result.added, 1)
    assert.equal(accepted.result.replaced, 1)
    assert.deepEqual(await localState(page), {
      duplicate: '选用 ZIP 正文', 'new-chat': '新增 ZIP 会话', unaffected: '无关会话',
    })
    assert(vault.status().pendingId)
    assert.equal(body(vault, 'duplicate'), original.duplicate)
    vault.faults.delete('commit')
    await inspectAfterReload(page)
    assert.equal(body(vault, 'duplicate'), '选用 ZIP 正文')
    assert.equal(body(vault, 'new-chat'), '新增 ZIP 会话')
    assert.equal(body(vault, 'unaffected'), '无关会话')

    const diskBytes = Buffer.from('由原生文件直接复制📎')
    const diskKey = await page.evaluate(async ({ base64, mime }) => {
      const { db, store, stageArchiveFile, fixtures } = window.__audit
      const bytes = Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0))
      await store.mergeHistory(async () => {
        const file = { id: 'disk-only', name: '原件.bin', size: bytes.length, mimeType: mime, isImage: false }
        await db.addStagingSession(fixtures.session({
          id: 'disk-chat', messages: [fixtures.user('u', '带磁盘原件', { files: [file] })],
        }))
        await stageArchiveFile({ path: 'original.bin', size: bytes.length, stream: (async function* () {
          yield bytes.subarray(0, 7)
          yield bytes.subarray(7)
        })() }, file.id, mime, () => {}, true)
      }, async () => new Set(), async () => {})
      return (await db.loadDiskOriginalRef('disk-only')).key
    }, { base64: diskBytes.toString('base64'), mime })
    assert.equal(vault.originals.get('disk-only').sha256, digest(diskBytes))
    assert.equal(await digestLocalOriginal(page, 'disk-only'), digest(diskBytes))
    assert(vault.calls.some(({ method, args }) => method === 'putOriginal' && args.diskKey === diskKey))
    assert(!vault.calls.some(({ method, args }) => method === 'append' && args.entryId === 'disk-only'))

    vault.originals.get('disk-only').bytes[0] ^= 1
    vault.disk.get(diskKey)[0] ^= 1
    const beforeDamage = vault.originals.get('disk-only').sha256
    const verify = () => page.evaluate(() => window.__audit.historyVault.protectAllHistory(true))
    const [, verified] = await page.evaluate(() => Promise.all([
      window.__audit.historyVault.protectAllHistory(false),
      window.__audit.historyVault.protectAllHistory(true),
    ]))
    assert.equal(verified, false, 'a simultaneous automatic scan cannot mark two damaged copies as verified')
    assert.equal(vault.originals.get('disk-only').sha256, beforeDamage)
    assert.equal(body(vault, 'disk-chat'), '带磁盘原件')
    vault.disk.set(diskKey, Buffer.from(diskBytes))
    assert.equal(await verify(), true)
    assert.equal(digest(vault.originals.get('disk-only').bytes), beforeDamage)
  })

  await nativeApp(run, 'verifies originals on demand and repairs originals with no missing conversation', async (page, vault) => {
    const size = chunkSize * 2 + 31
    const fileId = 'manual-original'
    const expected = digest(Buffer.from(Uint8Array.from({ length: size }, (_, i) => (i * 17 + 123) & 255)))
    await page.evaluate(async ({ size, fileId, mime }) => {
      const { db, fixtures } = window.__audit
      const bytes = Uint8Array.from({ length: size }, (_, i) => (i * 17 + 123) & 255)
      const file = { id: fileId, name: '原件.bin', size, mimeType: mime, isImage: false }
      await db.saveSession(fixtures.session({
        id: 'manual-chat', messages: [fixtures.user('u', '始终保留的正文', { files: [file] })],
      }), [{ id: fileId, blob: new Blob([bytes], { type: mime }) }])
    }, { size, fileId, mime })
    const chunks = () => vault.calls.filter(({ method, args }) => method === 'append' && args.entryId === fileId)
      .map(({ args }) => args.bytes)
    assert.deepEqual(chunks(), [chunkSize, chunkSize, 31])
    assert.equal(vault.originals.get(fileId).sha256, expected)
    const revision = vault.originals.get(fileId).sourceRevision

    await page.evaluate(() => window.__audit.db.renameSession('manual-chat', '原件不变'))
    assert.deepEqual(chunks(), [chunkSize, chunkSize, 31], 'normal save reuses the immutable original')
    vault.originals.get(fileId).bytes[0] ^= 1
    assert.notEqual(digest(vault.originals.get(fileId).bytes), expected)
    assert.equal(await page.evaluate(() => window.__audit.historyVault.protectAllHistory(true)), true)
    assert(vault.calls.some(({ method, args }) => method === 'putOriginal' && args.fileId === fileId && args.verifyExisting))
    assert.equal(vault.originals.get(fileId).sourceRevision, revision)
    assert.equal(digest(vault.originals.get(fileId).bytes), expected)
    assert.deepEqual(chunks(), [chunkSize, chunkSize, 31, chunkSize, chunkSize, 31])

    const restore = () => page.evaluate(() => window.__audit.historyVault.restoreHistoryVault())
    await removePrimaryOriginalRecord(page, fileId)
    assert.equal(await digestLocalOriginal(page, fileId), null)
    assert.equal(await page.evaluate(() => window.__audit.historyVault.protectAllHistory(true)), true)
    assert.deepEqual(chunks(), [chunkSize, chunkSize, 31, chunkSize, chunkSize, 31], 'the native-only original needs no retransmission')
    vault.originals.get(fileId).bytes[0] ^= 1
    const beforeFailedCheck = vault.generation
    assert.equal(await page.evaluate(() => window.__audit.historyVault.protectAllHistory(true)), false)
    assert.equal(vault.generation, beforeFailedCheck, 'a corrupt native-only original cannot be verified')
    assert.equal(await restore(), null)
    assert.equal(await page.evaluate(() => window.__audit.historyVault.useHistoryVault.getState().issue), 'unreadable')
    assert.equal(await digestLocalOriginal(page, fileId), null)
    assert.deepEqual(await localState(page), { 'manual-chat': '始终保留的正文' })

    vault.originals.get(fileId).bytes[0] ^= 1
    assert.deepEqual(await restore(), { sessions: 0, originals: 1, kept: 1, missing: 0 })
    assert.equal(await digestLocalOriginal(page, fileId), expected)
    const key = () => page.evaluate(async (fileId) => (await window.__audit.db.loadDiskOriginalRef(fileId)).key, fileId)
    const brokenKey = await key()
    assert(vault.disk.delete(brokenKey), 'simulate missing private original with a surviving database reference')
    assert.deepEqual(await restore(), { sessions: 0, originals: 1, kept: 1, missing: 0 })
    assert.notEqual(await key(), brokenKey)
    assert.equal(await digestLocalOriginal(page, fileId), expected)
    assert.deepEqual(await restore(), { sessions: 0, originals: 0, kept: 1, missing: 0 })
    assert.deepEqual(await localState(page), { 'manual-chat': '始终保留的正文' })

    await page.evaluate(async ({ size, fileId, mime }) => {
      const bytes = new Uint8Array(size).fill(7)
      await window.__audit.db.saveFiles([{ id: fileId, blob: new Blob([bytes], { type: mime }) }])
    }, { size, fileId, mime })
    const replacement = digest(Buffer.alloc(size, 7))
    assert.equal(await digestLocalOriginal(page, fileId), replacement)
    assert.equal(vault.originals.get(fileId).sha256, replacement, 'a new source revision updates the same original ID')
    assert.deepEqual(vault.sessions.get('manual-chat').originalIds, [fileId])
  })

  await nativeApp(run, 'repairs a missing original after a concurrent conversation deletion', async (page, vault) => {
    const fileId = 'recoverable-original'
    const original = '找回附件时同时删除另一个会话'
    await saveChats(page, { 'delete-during-recovery': '用户已确认删除' })
    await page.evaluate(async ({ fileId, original }) => {
      const { db, fixtures } = window.__audit
      const blob = new Blob([original])
      const file = { id: fileId, name: '附件.txt', size: blob.size, mimeType: blob.type, isImage: false }
      await db.saveSession(fixtures.session({
        id: 'retain-during-recovery',
        messages: [fixtures.user('u', '保留', { files: [file] })],
      }), [{ id: fileId, blob }])
    }, { fileId, original })
    await removePrimaryOriginalRecord(page, fileId)

    const gate = vault.pauseNext('status')
    const restore = page.evaluate(() => window.__audit.historyVault.restoreHistoryVault())
    try {
      await gate.reached
      await page.evaluate(() => {
        window.__deletionDuringRestore = window.__audit.store.removeSession('delete-during-recovery')
      })
    } finally {
      gate.release()
    }

    assert.equal(await page.evaluate(() => window.__deletionDuringRestore), true)
    assert.deepEqual(await restore, { sessions: 0, originals: 1, kept: 1, missing: 0 })
    assert.deepEqual(await localState(page), { 'retain-during-recovery': '保留' })
    assert(!vault.sessions.has('delete-during-recovery'))
    assert.equal(await digestLocalOriginal(page, fileId), digest(Buffer.from(original)))
  })

  await nativeApp(run, 'recovers intact chats beside one unreadable local chat without replacing its copy', async (page, vault) => {
    const backups = await page.evaluate(async () => {
      const { db, fixtures } = window.__audit
      const damaged = fixtures.session({ id: 'damaged', messages: [fixtures.user('u', '原有副本')] })
      await db.saveSession(damaged)
      const opening = indexedDB.open('freeseek')
      const database = await new Promise((resolve, reject) => {
        opening.onsuccess = () => resolve(opening.result)
        opening.onerror = () => reject(opening.error)
      })
      try {
        const tx = database.transaction('sessions', 'readwrite')
        tx.objectStore('sessions').put({ id: damaged.id, title: '正文无法读取', createdAt: 1, updatedAt: 1 })
        await new Promise((resolve, reject) => {
          tx.oncomplete = resolve
          tx.onabort = () => reject(tx.error)
        })
      } finally {
        database.close()
      }
      return [damaged, fixtures.session({ id: 'restorable', messages: [fixtures.user('u', '完整的可恢复会话')] })]
    })
    for (const chat of backups) {
      const bytes = Buffer.from(JSON.stringify(chat))
      vault.write(vault.sessions, { id: chat.id, size: bytes.length, revision: 'saved', originalIds: [], missingIds: [] }, bytes)
    }
    vault.generation++
    const restored = await page.evaluate(async () => {
      const { db, historyVault } = window.__audit
      const result = await historyVault.restoreHistoryVault()
      return { result, index: (await db.vaultSessionIndex()).map(({ id }) => id).sort(),
        text: (await db.loadSession('restorable')).messages[0].content }
    })
    assert.deepEqual(restored, { result: { sessions: 1, originals: 0, kept: 0, missing: 0, skipped: 1 },
      index: ['damaged', 'restorable'], text: '完整的可恢复会话' })
    assert.equal(body(vault, 'damaged'), '原有副本')
  })

  await nativeApp(run, 'restores paged snapshots with a colliding original ID and preserves both byte streams', async (page, vault) => {
    const local = '本机已有附件'
    const fromCopy = '另一设备的原件 📎'
    const fileId = 'same-external-file-id'
    const longText = '中文及 emoji 🌊 检查边界\n'.repeat(17000) + '完整结尾 ✔️'
    const copied = await page.evaluate(async ({ local, fromCopy, fileId, longText, mime }) => {
      const { db, fixtures } = window.__audit
      const withFile = (id, text, original) => fixtures.session({ id, messages: [fixtures.user('u', text, {
        files: [{ id: fileId, name: '同名.bin', size: new Blob([original]).size, mimeType: mime, isImage: false }],
      })] })
      await db.saveSession(withFile('local-chat', '本机对话', local), [
        { id: fileId, blob: new Blob([local], { type: mime }) },
      ])
      return withFile('copy-chat', longText, fromCopy)
    }, { local, fromCopy, fileId, longText, mime })
    const document = Buffer.from(JSON.stringify(copied))
    const bytes = Buffer.from(fromCopy)
    vault.write(vault.sessions, { id: copied.id, size: document.length, revision: 'old-zip-collision', originalIds: [fileId], missingIds: [] }, document)
    vault.write(vault.originals, { id: fileId, size: bytes.length, type: mime, sourceRevision: 'old-zip-collision' }, bytes)
    vault.generation++

    const result = await page.evaluate(() => window.__audit.historyVault.restoreHistoryVault())
    assert.deepEqual(result, { sessions: 1, originals: 1, kept: 1, missing: 0 })
    assert.deepEqual(await localState(page), { 'copy-chat': longText, 'local-chat': '本机对话' })
    const copiedId = await page.evaluate(async () => (await window.__audit.db.loadSession('copy-chat')).messages[0].files[0].id)
    assert.notEqual(copiedId, fileId)
    assert.equal(await digestLocalOriginal(page, copiedId), digest(bytes))
    assert.equal(await digestLocalOriginal(page, fileId), digest(Buffer.from(local)))
    assert(vault.calls.some(({ method, args }) => method === 'listSessions' && args.after === 'copy-chat'))
    assert.deepEqual(vault.calls.filter(({ method }) => method === 'readSession').map(({ args }) => args.offset),
      Array.from({ length: Math.ceil(document.length / chunkSize) }, (_, i) => i * chunkSize))
  })

  await nativeApp(run, 'keeps old disk-backed conversations and surviving originals when a file has disappeared', async (page, vault) => {
    const keys = await page.evaluate(async (mime) => {
      const { db, store, stageArchiveFile, fixtures } = window.__audit
      const files = [
        { id: 'intact-original', name: '健康原件.bin', mimeType: mime, size: 4, isImage: false },
        { id: 'missing-original', name: '缺失原件.bin', mimeType: mime, size: 4, isImage: false },
      ]
      // Save through the normal import storage path as an earlier Android version without the vault would.
      const pluginAvailable = window.Capacitor.isPluginAvailable
      window.Capacitor.isPluginAvailable = (name) => name !== 'HistoryVault' && pluginAvailable(name)
      try {
        await store.mergeHistory(async () => {
          await db.addStagingSession(fixtures.session({
            id: 'legacy-disk-chat', messages: [fixtures.user('u', '早期版本磁盘原件正文', { files })],
          }))
          for (const file of files) {
            await stageArchiveFile({ path: file.name, size: file.size, stream: (async function* () {
              yield new TextEncoder().encode(file.id === 'intact-original' ? 'GOOD' : 'GONE')
            })() }, file.id, mime, () => {}, true)
          }
        }, async () => new Set(), async () => {})
      } finally {
        window.Capacitor.isPluginAvailable = pluginAvailable
      }
      return Object.fromEntries(await Promise.all(files.map(async ({ id }) => [id, (await db.loadDiskOriginalRef(id)).key])))
    }, mime)
    assert.equal(vault.sessions.size, 0, 'the primary files were saved before the recovery copy existed')
    const intact = 'intact-original'
    const missing = 'missing-original'
    assert(vault.disk.delete(keys[missing]))
    const verify = () => page.evaluate(() => window.__audit.historyVault.protectAllHistory(true))
    assert.equal(await verify(), true)
    assert.equal(body(vault, 'legacy-disk-chat'), '早期版本磁盘原件正文')
    assert.deepEqual(vault.sessions.get('legacy-disk-chat').missingIds, [missing])
    assert.equal(vault.status().missingOriginalCount, 1)
    assert.equal(vault.originals.get(intact).sha256, digest(Buffer.from('GOOD')))

    vault.diskFaults.set(keys[intact], 'IO')
    const generation = vault.generation
    assert.equal(await verify(), false, 'an unexpected disk failure is not treated as a missing file')
    assert.equal(vault.generation, generation)
    vault.diskFaults.delete(keys[intact])
    assert(vault.disk.delete(keys[intact]))
    assert.equal(await verify(), true, 'the healthy original survives in the native vault')
    assert.equal(vault.status().missingOriginalCount, 1)
    assert.deepEqual(await page.evaluate(() => window.__audit.historyVault.restoreHistoryVault()), {
      sessions: 0, originals: 1, kept: 1, missing: 1,
    })
    assert.equal(await digestLocalOriginal(page, intact), digest(Buffer.from('GOOD')))
    assert.deepEqual(await localState(page), { 'legacy-disk-chat': '早期版本磁盘原件正文' })
  })
}
