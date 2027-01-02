import assert from 'node:assert/strict'
import { unzipSync, zipSync, strToU8 } from 'fflate'
import { mkdir, unlink, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { capturePortableSummary, runPortableSummaryCases, savePortableSummaryArchive } from './portable-summary-cases.mjs'

const zip64Fixture = (entries) => {
  const archive = Buffer.from(zipSync(entries, { level: 0 }))
  const end = Buffer.from(archive.subarray(-22))
  const count = end.readUInt16LE(10)
  const offset = end.readUInt32LE(16)
  const records = []
  let cursor = offset
  for (let i = 0; i < count; i++) {
    const header = Buffer.from(archive.subarray(cursor, cursor + 46))
    const name = header.readUInt16LE(28)
    const extra = header.readUInt16LE(30)
    const comment = header.readUInt16LE(32)
    const zip64 = Buffer.alloc(28)
    zip64.writeUInt16LE(1)
    zip64.writeUInt16LE(24, 2)
    zip64.writeBigUInt64LE(BigInt(header.readUInt32LE(24)), 4)
    zip64.writeBigUInt64LE(BigInt(header.readUInt32LE(20)), 12)
    zip64.writeBigUInt64LE(BigInt(header.readUInt32LE(42)), 20)
    header.writeUInt16LE(45, 6)
    header.writeUInt32LE(0xffffffff, 20)
    header.writeUInt32LE(0xffffffff, 24)
    header.writeUInt16LE(extra + zip64.length, 30)
    header.writeUInt32LE(0xffffffff, 42)
    const next = cursor + 46 + name + extra
    records.push(
      header,
      archive.subarray(cursor + 46, next),
      zip64,
      archive.subarray(next, next + comment)
    )
    cursor = next + comment
  }
  const directory = Buffer.concat(records)
  const end64 = Buffer.alloc(56)
  end64.writeUInt32LE(0x06064b50)
  end64.writeBigUInt64LE(44n, 4)
  end64.writeUInt16LE(45, 12)
  end64.writeUInt16LE(45, 14)
  end64.writeBigUInt64LE(BigInt(count), 24)
  end64.writeBigUInt64LE(BigInt(count), 32)
  end64.writeBigUInt64LE(BigInt(directory.length), 40)
  end64.writeBigUInt64LE(BigInt(offset), 48)
  const locator = Buffer.alloc(20)
  locator.writeUInt32LE(0x07064b50)
  locator.writeBigUInt64LE(BigInt(offset + directory.length), 8)
  locator.writeUInt32LE(1, 16)
  end.writeUInt16LE(0xffff, 8)
  end.writeUInt16LE(0xffff, 10)
  end.writeUInt32LE(0xffffffff, 12)
  end.writeUInt32LE(0xffffffff, 16)
  return Buffer.concat([archive.subarray(0, offset), directory, end64, locator, end])
}

// 官方格式的合成数据：含长中文、emoji、转义和末尾校验标记，不含任何用户内容。
export const officialFixture = (megabytes = 64, sessions = 1) => {
  const part = '长会话兼容性测试 📚 abcdefghijklmnopqrstuvwxyz\n',
    content =
      part.repeat(Math.ceil((megabytes * 1024 * 1024) / Buffer.byteLength(part))) +
      '末尾完整保留 🌏 "引号" \\ 路径',
    date = '2026-11-18T00:00:00.000000Z',
    entries = { 'manifest.json': strToU8('{"export_format_version":3}') },
    index = []
  let jsonBytes = 0
  for (let i = 0; i < sessions; i++) {
    const id = `official-large-${i}`,
      record = {
        id,
        title: i === 0 ? '官方长会话测试' : `会话 ${i}`,
        pinned: i === 0,
        current_message_id: 2,
        inserted_at: date,
        updated_at: date,
        messages: [
          {
            id: 1,
            parent_id: null,
            role: 'USER',
            status: 'FINISHED',
            thinking_enabled: false,
            search_enabled: false,
            accumulated_token_usage: 0,
            inserted_at: date,
            fragments: [{ type: 'REQUEST', content: i === 0 ? content : '小会话内容' }],
          },
          {
            id: 2,
            parent_id: 1,
            role: 'ASSISTANT',
            status: 'FINISHED',
            thinking_enabled: false,
            search_enabled: false,
            accumulated_token_usage: 4,
            inserted_at: date,
            fragments: [{ type: 'RESPONSE', content: '回答也完整保留' }],
          },
        ],
      }
    entries[`chat_sessions/${id}.json`] = strToU8(JSON.stringify(record))
    if (i === 0) jsonBytes = entries[`chat_sessions/${id}.json`].length
    index.push({
      id,
      title: record.title,
      pinned: record.pinned,
      message_count: 2,
      inserted_at: date,
      updated_at: date,
    })
  }
  entries['chat_session_index.json'] = strToU8(JSON.stringify(index))
  return {
    buffer: Buffer.from(zipSync(entries, { level: 6 })),
    jsonBytes,
    length: content.length,
    tail: content.slice(-60),
  }
}

const branchTime = '2026-11-18T00:00:00Z'
const branchMessage = (id, parent_id, role, content) => ({
  id,
  parent_id,
  role,
  status: 'FINISHED',
  thinking_enabled: false,
  search_enabled: false,
  accumulated_token_usage: 0,
  inserted_at: branchTime,
  fragments: [{ type: role === 'USER' ? 'REQUEST' : 'RESPONSE', content }],
})
const branchSession = (id, messages, current_message_id) => ({
  id,
  title: '备份会话 ' + id,
  inserted_at: branchTime,
  updated_at: branchTime,
  messages,
  current_message_id,
})
const branchBackup = (sessions, images = {}) => {
  const json = (value) => strToU8(JSON.stringify(value))
  return Buffer.from(zipSync({
    'manifest.json': json({ export_format_version: 3 }),
    ...Object.fromEntries(sessions.map((session) => [`chat_sessions/${session.id}.json`, json(session)])),
    'chat_session_index.json': json(sessions.map(({ messages, current_message_id, ...entry }) => ({
      ...entry, message_count: messages.length,
    }))),
    ...images,
  }, { level: 0 }))
}

export const runImportCases = async ({ run }) => {
  await run('Android can review a returned ZIP after process loss without silently importing or reusing the grant', async (page) => {
    await page.waitForFunction(() => !!window.interruptedPicker)
    // A failed first load must release the temporary read grant and allow a later retry.
    await page.evaluate(() => window.interruptedPicker({ selection: 'failed-load', readable: true }))
    await page.waitForFunction(() => window.releasedPickers.includes('failed-load'))
    assert.deepEqual(await page.evaluate(() => window.releasedPickers), ['failed-load'])
    await page.evaluate(() => { window.__blockSettingsChunk = false })
    await page.evaluate(() => window.interruptedPicker({ selection: 'cancel', readable: true }))
    const resume = page.getByRole('dialog', { name: '选文件时，系统重启了 FreeSeek' })
    await resume.getByRole('button', { name: '取消' }).click()
    await page.waitForFunction(() => window.releasedPickers.includes('cancel'))
    await page.evaluate(() => window.interruptedPicker({ selection: 'recover', readable: true }))
    const chosen = page.waitForEvent('filechooser')
    await resume.getByRole('button', { name: '继续查看' }).click()
    const chooser = await chosen
    assert.equal(await page.evaluate(() => window.lastPickerType), 'application/x-freeseek-resume-recover')
    await chooser.setFiles({
      name: '选中的备份.zip', mimeType: 'application/zip',
      buffer: branchBackup([branchSession('returned', [branchMessage(0, null, 'USER', '只是预览')], 0)]),
    })
    await page.getByText('选中的备份.zip', { exact: true }).waitFor()
    await page.getByRole('button', { name: '开始导入' }).waitFor()
    assert.ok(!await page.evaluate(() => window.__audit.db.loadSession('returned')))
    await page.getByRole('button', { name: '取消', exact: true }).click()
    const ordinary = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: '导入历史对话' }).click()
    await (await ordinary).setFiles([])
    assert.equal(await page.evaluate(() => window.lastPickerType), '.zip,application/zip,application/x-zip-compressed')
    await page.evaluate(() => window.interruptedPicker({ selection: 'gone', readable: false }))
    await resume.getByRole('button', { name: '重新选择备份' }).waitFor()
    await resume.getByRole('button', { name: '取消' }).click()
    await page.waitForFunction(() => window.releasedPickers.includes('gone'))
  }, async (context) => {
    let blockSettings = true
    await context.route('**/dialog-settings.*.js', async route => {
      if (blockSettings) {
        const stillBlocked = await route.request().frame()?.page()?.evaluate(() => window.__blockSettingsChunk).catch(() => true)
        if (stillBlocked !== false) {
          await route.abort('failed')
          return
        }
        blockSettings = false
      }
      await route.continue()
    })
    await context.addInitScript(() => {
      window.__blockSettingsChunk = true
      window.releasedPickers = []
      document.addEventListener('click', e => {
        if (e.target.type === 'file') window.lastPickerType = e.target.accept
      }, true)
      window.CapacitorCustomPlatform = { name: 'android' }
      window.Capacitor = {
        PluginHeaders: [{ name: 'Backup', methods: [
          { name: 'addListener', rtype: 'callback' },
          { name: 'removeListener', rtype: 'promise' },
          { name: 'releaseImportSource', rtype: 'promise' },
        ] }],
        nativeCallback: (plugin, method, args, callback) => {
          if (plugin === 'Backup' && method === 'addListener' && args.eventName === 'interruptedImport') {
            window.interruptedPicker = callback
          }
          return 'backup-listener'
        },
        nativePromise: async (plugin, method, args) => {
          if (method === 'releaseImportSource') window.releasedPickers.push(args.selection)
          return {}
        },
      }
    })
  })
  await runPortableSummaryCases(run)

  await run('history protects pending sends and their originals even when added after ZIP preview', async page => {
    const result = await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures, id = 'queued-chat'
      const chat = f.session({ id, title: '本机', messages: [f.user('q', '你好'), f.assistant('a', '答复')] })
      await a.seed([chat])
      const zip = new File([await a.exportArchive([{ ...chat, title: '旧版' }])], 'test.zip')
      const blob = new Blob(['pending attachment'])
      const item = { id: 'pending-1', text: '未发送', model: 'deepseek-flash', connection: { providerId: 'deepseek' },
        anchorId: 'a', files: [{ id: 'file', name: 'test.txt', size: blob.size, mimeType: 'text/plain', serverId: null, isImage: false }] }
      const record = { sessionId: id, revision: 'r1', items: [item] }
      const attempt = () => a.backup.importHistory(zip, undefined, async () => {
        if (!(await a.db.loadPendingSends()).length) {
          await a.db.savePendingSends(id, undefined, record, { id: item.id, files: [{ id: 'file', blob }] })
        }
        return new Set([id])
      }).then(() => 'replaced', e => e.key)
      const late = await attempt()
      a.store.useChatStore.setState({ sendQueues: new Map([[id, { saved: record, pause: { kind: 'restored' } }]]) })
      return [late, await attempt(), (await a.backup.importHistory(zip, undefined, async () => new Set())).kept,
        (await a.db.loadSession(id)).title, (await a.db.loadPendingSends())[0].items[0].text,
        await (await a.db.readPendingOriginals(id, item))[0].blob.text()]
    })
    assert.deepEqual(result, ['backupPendingSend', 'backupPendingSend', 1, '本机', '未发送', 'pending attachment'])
    await page.reload()
    await page.waitForFunction(() => window.__audit?.store.useChatStore.getState().ready)
    assert.equal(await page.evaluate(() => window.__audit.store.useChatStore.getState().sendQueues.get('queued-chat')?.saved.items[0].text), '未发送')
  })

  await run('history appends after unanswered official questions and round trips through ZIP and sync', async page => {
    const bytes = branchBackup([branchSession('tail', [branchMessage(1, null, 'USER', '原问题')], 1)])
    const result = await page.evaluate(async bytes => {
      const a = window.__audit
      await a.backup.importHistory(new File([Uint8Array.from(atob(bytes), c => c.charCodeAt(0))], 'official.zip'))
      const saved = await a.db.loadSession('tail')
      await a.seed([saved])
      a.settings.setApiKey('fixture-key')
      window.fetch = async () => a.response('新回答')
      a.drafts.setDraftText('tail', '新问题')
      if (!a.store.sendMessage('tail')) throw Error('did not send')
      await a.waitIdle()
      await a.store.saveChatsBeforeRestart()
      const archive = await a.backup.exportHistory()
      await a.backup.importHistory(new File([archive.blob], 'native.zip'), undefined, async () => new Set(['tail']))
      const version = await a.db.syncConversationRevision('tail')
      await a.syncArchive.importOne(await a.syncArchive.exportOne('tail', version), 'tail', 'new-copy', null)
      const read = async id => a.branches.getVisibleMessages(await a.db.loadSession(id))
        .map(m => m.role === 'user' ? m.content : m.blocks[0]?.text ?? m.status)
      return [archive.skipped, await read('tail'), await read('new-copy')]
    }, bytes.toString('base64'))
    const turns = ['原问题', 'stopped', '新问题', '新回答']
    assert.deepEqual(result, [0, turns, turns])
  })

  await run('history can reveal successors of an imported internal cursor without sending a message', async page => {
    const bytes = branchBackup([branchSession('middle', [
      branchMessage(1, null, 'USER', '原问题'), branchMessage(2, 1, 'ASSISTANT', '后续回答'),
      branchMessage(3, 2, 'USER', '后续问题'), branchMessage(4, 2, 'USER', '另一分支'),
    ], 1)])
    await page.evaluate(async bytes => {
      const a = window.__audit
      await a.backup.importHistory(new File([Uint8Array.from(atob(bytes), c => c.charCodeAt(0))], 'official.zip'))
      a.store.selectSession('middle')
    }, bytes.toString('base64'))
    await page.getByRole('button', { name: '查看后续消息' }).click()
    await page.getByText('后续回答', { exact: true }).first().waitFor()
    await page.getByText('另一分支', { exact: true }).first().waitFor()
    await page.evaluate(async () => {
      const a = window.__audit
      a.store.selectMessageVersion('middle', '3')
      await a.store.saveChatsBeforeRestart()
      const { blob } = await a.backup.exportHistory()
      await a.backup.importHistory(new File([blob], 'native.zip'), undefined, async () => new Set(['middle']))
    })
    await page.reload()
    await page.waitForFunction(() => window.__audit?.store.useChatStore.getState().ready)
    assert.deepEqual(await page.evaluate(async () => {
      const a = window.__audit, restored = await a.db.loadSession('middle')
      return [restored.messages.length, a.branches.getVisibleMessages(restored).map(m => m.id)]
    }), [4, ['1', '2', '3']])
  })
  await run('history import batches small chats and originals and resolves late shared images', async (page) => {
    const images = {}
    const sessions = Array.from({ length: 96 }, (_, i) => {
      const chat = branchSession('batch-' + i, [branchMessage(1, null, 'USER', '正文' + i)], 1)
      if (i < 32 || i === 95) {
        const id = i === 95 ? 'photo-0' : 'photo-' + i
        const path = 'chat_sessions/' + chat.id + '_files/' + id + '_test.png'
        chat.messages[0].fragments.push({ type: 'FILE', files: [{
          id, file_name: 'test.png', file_size: 9, token_usage: null, inserted_at: branchTime,
          export_path: path, is_image: true, width: 1, height: 1,
        }] })
        // The first chat references a missing original found later in another chat.
        if (i) images[path] = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, i)
      }
      return chat
    })
    const result = await page.evaluate(async (bytes) => {
      const a = window.__audit
      const writes = { sessionsStaging: new Set(), filesStaging: new Set() }
      const methods = ['add', 'put'].map((op) => {
        const original = IDBObjectStore.prototype[op]
        IDBObjectStore.prototype[op] = function (...args) {
          writes[this.name]?.add(this.transaction)
          return original.apply(this, args)
        }
        return () => { IDBObjectStore.prototype[op] = original }
      })
      let counts
      try {
        const file = new File([Uint8Array.from(bytes)], 'batched.zip')
        await a.importArchive(file, id => id, (_i, _n, _read, progress) => { counts = progress })
      } finally {
        methods.forEach(restore => restore())
      }
      const db = [...writes.sessionsStaging][0].db
      const tx = db.transaction(['sessionsStaging', 'filesStaging'])
      const all = name => new Promise((resolve, reject) => {
        const request = tx.objectStore(name).getAll()
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      const [chats, files] = await Promise.all([all('sessionsStaging'), all('filesStaging')])
      const types = chats.flatMap(s => s.messages[0].files.map(f => f.mimeType))
      return {
        valid: chats.filter(s => s.messages[0].content === '正文' + s.id.slice(6)).length,
        images: types.filter(type => type === 'image/png').length,
        files: files.length,
        firstByte: new Uint8Array(await files.find(f => f.id === 'photo-0').blob.arrayBuffer())[8],
        counts,
        sessionWrites: writes.sessionsStaging.size, fileWrites: writes.filesStaging.size,
      }
    }, Array.from(branchBackup(sessions, images)))
    assert.deepEqual(result, {
      valid: 96, images: 33, files: 32, firstByte: 95,
      counts: { processed: 96, total: 96 }, sessionWrites: 4, fileWrites: 2,
    })
  })

  await run('history import rolls back a partially queued batch and can retry the same ZIP', async page => {
    const bytes = branchBackup(Array.from({ length: 36 }, (_, i) =>
      branchSession('quota-' + i, [branchMessage(1, null, 'USER', '备份内容' + i)], 1)))
    const result = await page.evaluate(async bytes => {
      const a = window.__audit
      const file = new File([Uint8Array.from(bytes)], 'test.zip')
      await a.seed([a.fixtures.session({ id: 'keep', messages: [a.fixtures.user('old', '本机记录')] })])
      const add = IDBObjectStore.prototype.add
      let count = 0
      let failure
      const rejected = []
      window.addEventListener('unhandledrejection', e => rejected.push(e.reason?.name))
      try {
        IDBObjectStore.prototype.add = function (...args) {
          if (this.name === 'sessionsStaging' && ++count === 34) {
            throw new DOMException('No space', 'QuotaExceededError')
          }
          return add.apply(this, args)
        }
        await a.backup.importHistory(file)
      } catch (error) {
        failure = error.key
      } finally {
        IDBObjectStore.prototype.add = add
      }
      const existing = (await a.db.loadSession('keep')).messages[0].content
      const leaked = Boolean(await a.db.loadSession('quota-0') || await a.db.loadSession('quota-32'))
      const retried = await a.backup.importHistory(file)
      return { existing, leaked, failure, rejected, added: retried.added }
    }, Array.from(bytes))
    assert.deepEqual(result, {
      existing: '本机记录', leaked: false, failure: 'backupStorageFull', rejected: [], added: 36,
    })
  })

  await run('history import survives hiding progress and reopening settings before a duplicate choice', async (page) => {
    const bytes = branchBackup(['duplicate', 'fresh'].map(id =>
      branchSession(id, [branchMessage(1, null, 'USER', '来自备份')], 1)))
    await page.evaluate(async () => {
      const a = window.__audit
      await a.seed([a.fixtures.session({ id: 'duplicate', messages: [a.fixtures.user('u', '原记录')] })])
      a.settingsDialog.openSettings('data')
      const slice = File.prototype.slice
      const barrier = new Promise(resolve => { window.resumeImport = resolve })
      File.prototype.slice = function (...args) {
        const part = slice.apply(this, args)
        if (this.name === 'wait.zip') {
          const read = part.arrayBuffer.bind(part)
          part.arrayBuffer = async () => { await barrier; return read() }
        }
        return part
      }
    })
    await page.locator('input[accept*="application/zip"]').setInputFiles({
      name: 'wait.zip', mimeType: 'application/zip', buffer: bytes,
    })
    await page.getByRole('button', { name: '开始导入' }).click()
    const busy = page.getByRole('dialog', { name: '正在导入' })
    await busy.getByRole('button', { name: '收起', exact: true }).click()
    await page.getByText('查看进度', { exact: true }).waitFor()
    await page.evaluate(() => window.__audit.settingsDialog.closeSettings())
    await page.waitForFunction(() => !window.__audit.settingsDialog.useSettingsDialog.getState().open)
    await page.getByTestId('chat-composer').getByRole('button', { name: /正在导入.*查看进度/ }).click()
    await busy.getByRole('button', { name: '收起', exact: true }).click()
    await page.getByText('查看进度', { exact: true }).waitFor()
    await page.evaluate(() => window.__audit.settingsDialog.closeSettings())
    await page.waitForFunction(() => !window.__audit.settingsDialog.useSettingsDialog.getState().open)
    await page.evaluate(() => window.__audit.settingsDialog.openSettings('data'))
    await page.getByText('查看进度', { exact: true }).waitFor()
    await page.getByText('导入历史对话', { exact: true }).click()
    await busy.getByRole('progressbar').waitFor()
    await page.evaluate(() => window.resumeImport())
    const keep = page.getByRole('radio', { name: /保留本机/ })
    await keep.waitFor()
    assert.equal(await keep.isChecked(), true)
    await page.getByRole('button', { name: '合并导入', exact: true }).click()
    await page.getByRole('dialog', { name: '导入完成', exact: true }).waitFor()
    assert.deepEqual(await page.evaluate(async () => {
      const a = window.__audit
      return Promise.all(['duplicate', 'fresh'].map(async id => (await a.db.loadSession(id)).messages[0].content))
    }), ['原记录', '来自备份'])
  })

  await run('history import reopens the picker when a selected backup becomes unreadable', async (page) => {
    const path = resolve('tmp/regression', `selected-history-${process.pid}.zip`)
    const bytes = branchBackup([branchSession('from-backup', [
      branchMessage(1, null, 'USER', '备份里的正文'),
    ], 1)])
    await writeFile(path, bytes)
    try {
      await page.evaluate(async () => {
        const a = window.__audit
        await a.seed([a.fixtures.session({ id: 'local', messages: [a.fixtures.user('1', '本机原文')] })])
        a.settingsDialog.openSettings('data')
      })
      const input = page.locator('input[type="file"][accept*="application/zip"]')
      await input.setInputFiles(path)
      const start = page.getByRole('button', { name: '开始导入', exact: true })
      await start.waitFor()
      // Returning from Android's picker can deliver queued progress after the File change.
      await page.evaluate(() => {
        for (const state of ['opening', 'copying', 'ready']) {
          window.dispatchEvent(Object.assign(new Event('freeseekBackupSource'), {
            selection: 'synthetic-source', state, bytes: 1, total: 1,
          }))
        }
      })
      assert.ok(await start.isVisible())
      await unlink(path)
      await start.click()
      const failure = page.getByRole('dialog', { name: '导入失败', exact: true })
      await failure.waitFor()
      assert.match(await failure.innerText(), /无法读取所选备份/)
      const state = await page.evaluate(async () => {
        const { db, diagnostics } = window.__audit
        const event = (await diagnostics.readDiagnosticLogs()).events.findLast((e) => e.event === 'import.failed')
        return {
          present: (await db.loadSession('local')).messages[0].content,
          added: Boolean(await db.loadSession('from-backup')),
          failureKey: event?.details?.failureKey,
          phase: event?.details?.phase,
        }
      })
      assert.deepEqual(state, { present: '本机原文', added: false, failureKey: 'backupSourceUnreadable', phase: 'check-archive' })
      await writeFile(path, bytes)
      const [picker] = await Promise.all([
        page.waitForEvent('filechooser'),
        failure.getByRole('button', { name: '重新选择备份', exact: true }).click(),
      ])
      await picker.setFiles(path)
      await start.click()
      await page.getByRole('dialog', { name: '导入完成', exact: true }).waitFor()
      assert.deepEqual(await page.evaluate(async () =>
        Promise.all(['local', 'from-backup'].map(async (id) =>
          (await window.__audit.db.loadSession(id)).messages[0].content
        ))
      ), ['本机原文', '备份里的正文'])
    } finally {
      await unlink(path).catch((error) => { if (error.code !== 'ENOENT') throw error })
    }
  })
  await run('history import distinguishes an invalid deflate block from a local storage failure', async (page) => {
    const corrupt = Buffer.from(zipSync({
      'manifest.json': strToU8('{"export_format_version":3}'),
    }, { level: 6 }))
    assert.equal(corrupt.readUInt16LE(8), 8)
    const data = 30 + corrupt.readUInt16LE(26) + corrupt.readUInt16LE(28)
    corrupt[data] |= 6 // Reserved DEFLATE block type in the manifest.
    const result = await page.evaluate(async (encoded) => {
      const a = window.__audit
      await a.seed([a.fixtures.session({ id: 'keep', messages: [a.fixtures.user('m', '原有正文')] })])
      const errorFor = async (file) => {
        try { await a.backup.importHistory(file); return null }
        catch (error) { return error.key }
      }
      const invalid = await errorFor(new File([Uint8Array.from(atob(encoded), c => c.charCodeAt(0))], 'broken.zip'))
      const valid = new File([await a.exportArchive([a.fixtures.session({ id: 'incoming' })])], 'valid.zip')
      const add = IDBObjectStore.prototype.add
      let storage
      try {
        IDBObjectStore.prototype.add = function (...args) {
          if (this.name === 'sessionsStaging') throw new DOMException('Test database unavailable', 'InvalidStateError')
          return add.apply(this, args)
        }
        storage = await errorFor(valid)
      } finally { IDBObjectStore.prototype.add = add }
      const { events } = await a.diagnostics.readDiagnosticLogs()
      const report = events.filter(e => e.event === 'import.failed').map(e => [
        e.details.failureKey, e.details.phase,
      ]).sort()
      const before = await a.db.getStorageSummary()
      const retried = await a.backup.importHistory(valid)
      return { invalid, storage, report, staged: before.alternateSessionCount, added: retried.added,
        original: (await a.db.loadSession('keep')).messages[0].content }
    }, corrupt.toString('base64'))
    assert.deepEqual(result, {
      invalid: 'backupIncomplete', storage: 'backupLocalStorageFailed',
      report: [['backupIncomplete', 'check-archive'], ['backupLocalStorageFailed', 'read-archive']],
      staged: 0, added: 1, original: '原有正文',
    })
  })
  await run('merge import selects duplicate versions and keeps both sets of attachment bytes', async (page) => {
    const encoded = await page.evaluate(async () => {
      const a = window.__audit
      const f = a.fixtures
      const attachment = {
        id: 'same-file',
        name: '原件.txt',
        size: 6,
        serverId: null,
        mimeType: 'text/plain',
        isImage: false,
      }
      const chat = (id, title, body, updatedAt) => f.session({
        id,
        title,
        updatedAt,
        messages: [f.user('question', body, { files: [attachment] })],
      })
      const stamp = Date.UTC(2026, 10, 24, 10)
      const local = chat('keep-version', '保留的聊天', '本机保留', stamp)
      await a.seed([
        local,
        chat('replace-version', '待更新的聊天', '本机旧版', stamp),
        f.session({ id: 'same-title-local', title: '同名会话' }),
      ], [{ id: attachment.id, blob: new Blob(['local!'], { type: 'text/plain' }) }])
      const archive = await a.exportArchive([
        chat(local.id, local.title, '备份版本未选', stamp + 86_400_000),
        chat('replace-version', '备份中的新标题', '备份版本已选', stamp + 86_400_000),
        chat('same-title-backup', '同名会话', '这是另一条会话', stamp + 86_400_000),
      ], async () => new Blob(['backup'], { type: 'text/plain' }))
      a.settingsDialog.openSettings('data')
      return btoa(String.fromCharCode(...new Uint8Array(await archive.arrayBuffer())))
    })
    await page.setViewportSize({ width: 320, height: 680 })
    const input = page.locator('input[type="file"][accept*="application/zip"]')
    await input.setInputFiles({
      name: '聊天备份.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from(encoded, 'base64'),
    })
    await page.getByRole('button', { name: '开始导入', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '选择保留哪一份', exact: true })
    await dialog.waitFor()
    assert.match(await dialog.innerText(), /1 个新会话，2 个重复会话/)
    assert.equal(await dialog.getByRole('radio', { name: /保留本机/ }).count(), 2)
    for (const radio of await dialog.getByRole('radio', { name: /保留本机/ }).all()) {
      assert.equal(await radio.isChecked(), true)
    }
    await dialog.getByRole('button', { name: '全部使用备份', exact: true }).click()
    for (const radio of await dialog.getByRole('radio', { name: /使用备份/ }).all()) {
      assert.equal(await radio.isChecked(), true)
    }
    await dialog.getByRole('button', { name: '全部保留本机', exact: true }).click()
    const group = dialog.getByRole('group', { name: '待更新的聊天', exact: true })
    await group.getByRole('radio', { name: /使用备份/ }).check()
    assert.match(await dialog.innerText(), /将用备份替换 1 个重复会话/)
    if (process.env.FREESEEK_TASK_PREVIEWS) {
      await page.screenshot({ path: 'tmp/regression/task/import-conflicts-zh.png', animations: 'disabled' })
    }
    await dialog.getByRole('button', { name: '合并导入', exact: true }).click()
    const done = page.getByRole('dialog', { name: '导入完成', exact: true })
    await done.waitFor()
    assert.match(await done.innerText(), /新增 1 个 · 替换 1 个 · 保留 1 个/)
    const stored = await page.evaluate(async () => {
      const a = window.__audit
      const ids = (await a.db.loadSessionSummaries()).map(({ id }) => id).sort()
      const content = async (id) => {
        const [message] = (await a.db.loadSession(id)).messages
        const fileId = message.files[0].id
        return { body: message.content, fileId, bytes: await (await a.db.loadFile(fileId)).text() }
      }
      return {
        ids,
        kept: await content('keep-version'),
        replaced: await content('replace-version'),
        added: await content('same-title-backup'),
      }
    })
    assert.deepEqual(stored.ids, ['keep-version', 'replace-version', 'same-title-backup', 'same-title-local'])
    assert.deepEqual(stored.kept, { body: '本机保留', fileId: 'same-file', bytes: 'local!' })
    assert.equal(stored.replaced.body, '备份版本已选')
    assert.equal(stored.added.body, '这是另一条会话')
    assert.notEqual(stored.replaced.fileId, stored.kept.fileId)
    assert.equal(stored.replaced.fileId, stored.added.fileId)
    assert.equal(stored.replaced.bytes, 'backup')
    assert.equal(stored.added.bytes, 'backup')
    await done.getByRole('button', { name: '查看已导入的对话', exact: true }).click()
    await page.getByText(/备份版本已选|这是另一条会话/).first().waitFor()
  })

  await run('merge import keeps the newer local version if it changes while reviewing', async (page) => {
    const state = await page.evaluate(async () => {
      const a = window.__audit
      const f = a.fixtures
      const original = f.session({ id: 'local-edit', messages: [f.user('u', '原版')] })
      await a.seed([original])
      const archive = await a.exportArchive([
        { ...original, messages: [f.user('u', '备份版本')] },
        f.session({ id: 'only-backup', messages: [f.user('u', '新会话')] }),
      ])
      const file = new File([archive], 'merge.zip')
      let reason
      try {
        await a.backup.importHistory(file, undefined, async ({ conflicts }) => {
          if (conflicts.length !== 1) throw new Error('Expected one duplicate chat')
          await a.db.saveSession({ ...original, messages: [f.user('u', '刚保存的版本')] })
          return new Set([original.id])
        })
      } catch (error) {
        reason = error.key
      }
      const add = IDBObjectStore.prototype.add
      let spaceError
      try {
        await a.backup.importHistory(file, undefined, async () => {
          IDBObjectStore.prototype.add = function (value, ...args) {
            if (value.id === original.id) {
              throw new DOMException('Simulated storage limit during merge', 'QuotaExceededError')
            }
            return add.call(this, value, ...args)
          }
          return new Set()
        })
      } catch (error) {
        spaceError = error.key
      } finally {
        IDBObjectStore.prototype.add = add
      }
      return {
        reason,
        spaceError,
        kept: (await a.db.loadSession(original.id)).messages[0].content,
        added: Boolean(await a.db.loadSession('only-backup')),
        staged: (await a.db.getStorageSummary()).alternateSessionCount,
      }
    })
    assert.deepEqual(state, {
      reason: 'backupMergeChanged',
      spaceError: 'backupStorageFull',
      kept: '刚保存的版本',
      added: false,
      staged: 0,
    })
  })

  await run('official backup imports new chats and detects the same official conversation on reimport', async (page) => {
    const fixture = officialFixture(0, 2)
    const result = await page.evaluate(async (encoded) => {
      const a = window.__audit
      await a.seed([a.fixtures.session({ id: 'local-only', title: '官方长会话测试' })])
      const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0))
      const file = new File([bytes], 'official.zip')
      const first = await a.backup.importHistory(file)
      const again = await a.backup.importHistory(file)
      return { first, again, ids: (await a.db.loadSessionSummaries()).map(({ id }) => id).sort() }
    }, fixture.buffer.toString('base64'))
    assert.equal(result.first.added, 2)
    assert.equal(result.first.kept, 0)
    assert.equal(result.again.added, 0)
    assert.equal(result.again.kept, 2)
    assert.deepEqual(result.ids, ['local-only', 'official-large-0', 'official-large-1'])
  })

  await run('official backup restores missing branch selections and preserves every resolvable branch', async (page) => {
    const tree = [
      branchMessage(5, 1, 'ASSISTANT', '最后一版回复'),
      branchMessage(1, null, 'USER', '原始提问'),
      branchMessage(2, 1, 'ASSISTANT', '旧回复版本'),
    ]
    const reordered = [
      branchMessage(2, 40, 'ASSISTANT', '旧回复版本'),
      branchMessage(7, 40, 'ASSISTANT', '最后一版回复'),
      branchMessage(40, null, 'USER', '原始提问'),
      branchMessage(9, 2, 'USER', '后续仍保留'),
    ]
    const sessions = [
      branchSession('outdated', tree, 999),
      branchSession('no-cursor', tree),
      branchSession('null-cursor', tree, null),
      branchSession('zero-cursor', tree, 0),
      branchSession('older-cursor', reordered, 2),
      branchSession('latest-leaf', reordered, 999),
    ]
    const result = await page.evaluate(async ({ data, ids }) => {
      const a = window.__audit
      const file = new File([Uint8Array.from(atob(data), (char) => char.charCodeAt(0))], 'official-branches.zip')
      const imported = await a.backup.importHistory(file)
      const actual = []
      for (const id of ids) {
        const session = await a.db.loadSession(id)
        const visible = a.branches.getVisibleMessages(session).map(({ id }) => id)
        const switched = a.branches.getVisibleMessages(a.branches.selectVersion(session, visible[0] === '1' ? '2' : '7'))
        actual.push({ visible, total: session.messages.length, alternate: switched.at(-1).blocks[0].text })
      }
      const diagnostic = (await a.diagnostics.readDiagnosticLogs()).events.find(({ event }) => event === 'import.branches-checked')
      return { added: imported.added, skipped: imported.skipped, actual, diagnostic: diagnostic?.details }
    }, { data: branchBackup(sessions).toString('base64'), ids: sessions.map(({ id }) => id) })
    assert.deepEqual(result, {
      added: 6,
      skipped: 0,
      actual: [
        ...Array.from({ length: 4 }, () => ({ visible: ['1', '5'], total: 3, alternate: '旧回复版本' })),
        { visible: ['40', '2'], total: 4, alternate: '最后一版回复' },
        { visible: ['40', '2', '9'], total: 4, alternate: '最后一版回复' },
      ],
      diagnostic: { recoveredSelections: 5, skippedSessions: 0 },
    })
  })

  await run('official backup skips unresolvable branches only after review and preserves local duplicates', async (page) => {
    const healthy = branchSession('readable', [branchMessage(1, null, 'USER', '可以导入的正文')], 1)
    const duplicate = branchSession('existing-version', [branchMessage(1, null, 'USER', '备份里的旧版')], 1)
    const bad = branchSession('missing-parent', [
      branchMessage(1, null, 'USER', '不可导入的分支'),
      branchMessage(2, 99, 'ASSISTANT', '找不到对应提问'),
    ], 2)
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/k3sAAAAASUVORK5CYII=', 'base64')
    const attach = (session, id) => {
      const path = `chat_sessions/${session.id}_files/${id}_fixture.png`
      session.messages[0].fragments.push({
        type: 'FILE',
        files: [{
          id, file_name: 'fixture.png', file_size: png.length, token_usage: null,
          inserted_at: branchTime, export_path: path, is_image: true, width: 1, height: 1,
        }],
      })
      return path
    }
    const cycle = branchSession('loop', [
      branchMessage(1, 2, 'USER', '环中的提问'),
      branchMessage(2, 1, 'ASSISTANT', '环中的回复'),
    ], 2)
    const archived = branchBackup([healthy, duplicate, bad, cycle], {
      [attach(healthy, 'readable-image')]: png,
      [attach(bad, 'broken-image')]: png,
    })
    // A ZIP's physical order does not define its contents. Keep the same entry bytes
    // and put the images and index first, with the manifest last.
    const pack = {
      name: '聊天迁移.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from(zipSync(Object.fromEntries(Object.entries(unzipSync(archived)).reverse()))),
    }
    await page.setViewportSize({ width: 320, height: 680 })
    await page.evaluate(async () => {
      const a = window.__audit
      const f = a.fixtures
      await a.seed(['missing-parent', 'existing-version'].map((id) =>
        f.session({ id, title: '本机 ' + id, messages: [f.user('u', '本机保留的正文')] })
      ))
      a.settingsDialog.openSettings('data')
    })
    const input = page.locator('input[type="file"][accept*="application/zip"]')
    const review = page.getByRole('dialog', { name: '选择保留哪一份', exact: true })
    const start = async () => {
      await input.setInputFiles(pack)
      await page.getByRole('button', { name: '开始导入', exact: true }).click()
      await review.getByText(/2 个会话的消息顺序无法还原/).waitFor({ timeout: 3500 })
    }
    await start()
    assert.equal(await review.getByRole('radio', { name: /保留本机/ }).isChecked(), true)
    await review.getByRole('button', { name: '取消', exact: true }).click()
    await page.waitForFunction(() => window.__audit?.store.useChatStore.getState().importingHistory === false)
    await review.waitFor({ state: 'hidden' })
    assert.equal(await page.evaluate(() => window.__audit.db.loadSession('readable')), undefined)
    await start()
    if (process.env.FREESEEK_TASK_PREVIEWS) {
      await page.screenshot({ path: 'tmp/regression/task/import-branch-review-zh.png', animations: 'disabled' })
    }
    await review.getByRole('button', { name: '合并导入', exact: true }).click()
    const done = page.getByRole('dialog', { name: '导入完成', exact: true })
    await done.getByText('已跳过 2 个无法恢复的会话。').waitFor()
    assert.match(await done.innerText(), /新增 1 个 · 替换 0 个 · 保留 1 个/)
    const stored = await page.evaluate(async () => {
      const a = window.__audit
      const contents = await Promise.all(['missing-parent', 'existing-version', 'readable'].map(async (id) =>
        (await a.db.loadSession(id)).messages[0].content
      ))
      const storage = await a.db.getStorageSummary()
      const file = await a.db.loadFile('readable-image')
      const original = btoa(String.fromCharCode(...new Uint8Array(await file.arrayBuffer())))
      const repair = (await a.diagnostics.readDiagnosticLogs()).events.find(({ event }) => event === 'import.branches-checked')
      return { contents, count: storage.sessionCount, originals: storage.fileCount, original, diagnostic: repair?.details }
    })
    assert.deepEqual(stored, {
      contents: ['本机保留的正文', '本机保留的正文', '可以导入的正文'],
      count: 3,
      originals: 1,
      original: png.toString('base64'),
      diagnostic: { recoveredSelections: 0, skippedSessions: 2, missingParent: 1, cycle: 1 },
    })
  })

  await run('official backup leaves history intact when no message tree can be recovered or the ZIP is damaged', async (page) => {
    const bad = branchSession('duplicate-ids', [
      branchMessage(1, null, 'USER', '第一个提问'),
      branchMessage(1, null, 'USER', '重复的消息编号'),
    ], 1)
    const invalid = branchBackup([bad])
    const valid = branchSession('good-before-bad-zip', [branchMessage(1, null, 'USER', '不应部分写入')], 1)
    const corrupt = branchBackup([valid, bad])
    const lastEntry = corrupt.indexOf(Buffer.from('[{"id":"good-before-bad-zip"'))
    const titleOffset = corrupt.indexOf(Buffer.from('备份会话 good-before-bad-zip'), lastEntry)
    assert.ok(lastEntry > 0 && titleOffset > lastEntry)
    // 改动不参与导入规则的索引标题。JSON 仍可解析，只有 ZIP 校验能发现它被改过。
    corrupt[titleOffset + Buffer.byteLength('备份会话 ')] = 0x62
    const result = await page.evaluate(async (fixtures) => {
      const a = window.__audit
      const f = a.fixtures
      await a.seed([f.session({ id: 'kept', messages: [f.user('u', '原本的记录')] })])
      let reviews = 0
      const errors = []
      for (const data of fixtures) {
        const file = new File([Uint8Array.from(atob(data), (char) => char.charCodeAt(0))], 'backup.zip')
        try {
          await a.backup.importHistory(file, undefined, async () => {
            reviews += 1
            return new Set()
          })
        } catch (error) {
          errors.push(error.key)
        }
      }
      const storage = await a.db.getStorageSummary()
      return { reviews, errors, count: storage.sessionCount, staged: storage.alternateSessionCount }
    }, [invalid.toString('base64'), corrupt.toString('base64')])
    assert.deepEqual(result, {
      reviews: 0,
      errors: ['backupInvalidBranches', 'backupIncomplete'],
      count: 1,
      staged: 0,
    })
    await page.evaluate(() => window.__audit.settingsDialog.openSettings('data'))
    await page.locator('input[type="file"][accept*="application/zip"]').setInputFiles({
      name: '不可还原.zip', mimeType: 'application/zip', buffer: invalid,
    })
    await page.getByRole('button', { name: '开始导入', exact: true }).click()
    const failure = page.getByRole('dialog', { name: '导入失败', exact: true })
    await failure.getByText('无法还原备份里的会话。请重新导出一份备份。', { exact: true }).waitFor()
    assert.equal(await failure.getByRole('button', { name: '重试', exact: true }).count(), 0)
    await failure.getByRole('button', { name: '关闭', exact: true }).click()
    await page.getByRole('button', { name: /导入历史对话/ }).waitFor()
  })

  await run('official backup offers available chats without duplicate choices in English dark mode', async (page) => {
    const pack = branchBackup([
      branchSession('valid-zero', [branchMessage(0, null, 'USER', '原始消息零')], 0),
      branchSession('invalid-root', [branchMessage(1, null, 'ASSISTANT', '不可还原的根')], 1),
      branchSession('same-role', [
        branchMessage(1, null, 'USER', '提问一'),
        branchMessage(2, 1, 'USER', '无法还原的连续提问'),
      ], 2),
    ])
    await page.setViewportSize({ width: 360, height: 640 })
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.evaluate(() => {
      window.__audit.settings.setLocale('en-US')
      window.__audit.settingsDialog.openSettings('data')
    })
    await page.locator('input[type="file"][accept*="application/zip"]').setInputFiles({
      name: 'branch-fixture.zip', mimeType: 'application/zip', buffer: pack,
    })
    await page.getByRole('button', { name: 'Start import', exact: true }).click()
    const review = page.getByRole('dialog', { name: 'Some chats could not be restored', exact: true })
    await review.getByText('Chats available to import · 1', { exact: true }).waitFor()
    await review.getByText('Chats with unreadable message order will be skipped (2).', { exact: true }).waitFor()
    assert.equal(await review.getByRole('radio').count(), 0)
    if (process.env.FREESEEK_TASK_PREVIEWS) {
      await page.screenshot({ path: 'tmp/regression/task/import-available-dark-en.png', animations: 'disabled' })
    }
    await review.getByRole('button', { name: 'Import available chats', exact: true }).click()
    await page.getByRole('dialog', { name: 'Import finished', exact: true }).getByText('Skipped · 2').waitFor()
    assert.equal(await page.evaluate(async () => (await window.__audit.db.loadSession('valid-zero')).rootMessageId), '0')
  })

  await run('legacy staging can only be discarded after confirmation of a verified active history', async (page) => {
    const result = await page.evaluate(async () => {
      const a = window.__audit
      await a.seed([a.fixtures.session({ id: 'active-chat', title: '当前对话' })])
      await a.db.addStagingSession(a.fixtures.session({ id: 'legacy-draft', title: '旧导入副本' }))
      await new Promise((resolve, reject) => {
        const opening = indexedDB.open('freeseek')
        opening.onerror = () => reject(opening.error)
        opening.onsuccess = () => {
          const db = opening.result
          const transaction = db.transaction('historyState', 'readwrite')
          transaction.objectStore('historyState').delete('incompleteStaging')
          transaction.oncomplete = () => { db.close(); resolve() }
          transaction.onabort = () => { db.close(); reject(transaction.error) }
        }
      })
      let errorKey
      try {
        await a.db.prepareHistoryMerge()
      } catch (error) {
        errorKey = error.key
      }
      const before = await a.db.getStorageSummary()
      await a.db.prepareHistoryMerge(true)
      const after = await a.db.getStorageSummary()
      return {
        errorKey, before: before.alternateSessionCount, after: after.alternateSessionCount,
        title: (await a.db.loadSession('active-chat')).title,
      }
    })
    assert.deepEqual(result, { errorKey: 'backupLegacyStaging', before: 1, after: 0, title: '当前对话' })
  })

  await run(
    'a damaged chat list and interrupted import are recovered while empty backups preserve history',
    async (page) => {
      const emptyNative = zipSync({
        'manifest.json': strToU8(
          JSON.stringify({
            freeseek_backup_version: 2,
            sessions: [],
            files: [],
            personas: [],
            defaultPersonaId: 'builtin-default',
          })
        ),
      })
      const emptyOfficial = zipSync({
        'manifest.json': strToU8('{"export_format_version":3}'),
        'chat_session_index.json': strToU8('[]'),
      })
      await page.evaluate(async () => {
        const a = window.__audit,
          f = a.fixtures
        await a.seed([
          f.session({
            id: 'retained',
            title: 'Missing from list',
            messages: [f.user('original', 'Original conversation')],
          }),
        ])
        await a.db.addStagingSession(f.session({ id: 'unfinished', title: 'Interrupted import' }))
        await a.db.saveStagingFiles([{ id: 'unfinished-file', blob: new Blob(['partial import']) }])
        await new Promise((resolve, reject) => {
          const open = indexedDB.open('freeseek')
          open.onerror = () => reject(open.error)
          open.onsuccess = () => {
            const db = open.result
            const tx = db.transaction('sessionSummaries', 'readwrite')
            tx.objectStore('sessionSummaries').delete('retained')
            tx.oncomplete = () => {
              db.close()
              resolve()
            }
            tx.onabort = () => {
              db.close()
              reject(tx.error)
            }
          }
        })
      })
      await page.reload()
      await page.waitForFunction(() => window.__audit?.store.useChatStore.getState().ready)
      await page.waitForFunction(async () =>
        (await window.__audit.db.getStorageSummary()).alternateSessionCount === 0
      )
      const state = await page.evaluate(
        async (archives) => {
          const a = window.__audit
          const before = a.store.useChatStore.getState().sessions.map(({ id }) => id)
          const cleaned = (await a.diagnostics.readDiagnosticLogs()).events.some(
            ({ event, details }) => event === 'history.staging-cleared' && details.originals === 1
          )
          const rejected = []
          for (const b64 of archives) {
            try {
              await a.backup.importHistory(
                new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'empty.zip')
              )
              rejected.push(null)
            } catch (error) {
              rejected.push(error.key)
            }
          }
          return {
            before,
            cleaned,
            rejected,
            after: (await a.db.loadSessionSummaries()).map(({ id }) => id),
            message: (await a.db.loadSession('retained')).messages[0].content,
          }
        },
        [emptyNative, emptyOfficial].map((data) => Buffer.from(data).toString('base64'))
      )
      assert.deepEqual(state, {
        before: ['retained'],
        cleaned: true,
        rejected: ['backupEmptyHistory', 'backupEmptyHistory'],
        after: ['retained'],
        message: 'Original conversation',
      })
    }
  )

  await run(
    'ZIP64 history imports large-format offsets and an invalid CRC keeps the current chat',
    async (page) => {
      const original = 'Original ZIP64 attachment'
      const manifest = {
        freeseek_backup_version: 2,
        sessions: ['zip64'],
        files: [{ id: 'attachment', size: original.length, type: 'text/plain' }],
        personas: [],
        defaultPersonaId: 'builtin-default',
      }
      const session = {
        id: 'zip64',
        title: 'ZIP64 backup',
        createdAt: 1720000000000,
        updatedAt: 1720000001000,
        messages: [
          {
            id: 'question',
            role: 'user',
            content: 'Imported ZIP64 history',
            createdAt: 1720000000000,
            files: [
              {
                id: 'attachment',
                name: 'sample.txt',
                serverId: null,
                size: original.length,
                isImage: false,
                mimeType: 'text/plain',
              },
            ],
          },
        ],
      }
      const bytes = zip64Fixture({
        'manifest.json': strToU8(JSON.stringify(manifest)),
        'freeseek/sessions/zip64.json': strToU8(JSON.stringify(session)),
        'freeseek/files/attachment.bin': strToU8(original),
      })
      const corrupt = Buffer.from(bytes)
      const index = corrupt.indexOf(original)
      assert.ok(index > 0)
      corrupt[index] ^= 1
      const result = await page.evaluate(
        async ({ valid, bad }) => {
          const a = window.__audit,
            f = a.fixtures
          const file = (data) =>
            new File([Uint8Array.from(atob(data), (char) => char.charCodeAt(0))], 'backup.zip')
          await a.seed([
            f.session({ id: 'keep', messages: [f.user('original', 'Keep my original chat')] }),
          ])
          let reason
          try {
            await a.backup.importHistory(file(bad))
          } catch (error) {
            reason = error.key
          }
          const retained = (await a.db.loadSession('keep')).messages[0].content
          const put = IDBObjectStore.prototype.put
          let count
          try {
            IDBObjectStore.prototype.put = function (value, ...args) {
              if (this.name === 'files' || this.name === 'sessions') {
                throw new DOMException(
                  'The final copy exceeds the demo storage limit',
                  'QuotaExceededError'
                )
              }
              return put.call(this, value, ...args)
            }
            count = (await a.backup.importHistory(file(valid))).added
          } finally {
            IDBObjectStore.prototype.put = put
          }
          return {
            reason,
            retained,
            count,
            chat: (await a.db.loadSession('zip64')).messages[0].content,
            attachment: await (await a.db.loadFile('attachment')).text(),
          }
        },
        { valid: bytes.toString('base64'), bad: corrupt.toString('base64') }
      )
      assert.deepEqual(result, {
        reason: 'backupIncomplete',
        retained: 'Keep my original chat',
        count: 1,
        chat: 'Imported ZIP64 history',
        attachment: original,
      })
    }
  )

  await run(
    'history imports a ZIP larger than 64 MB and keeps the attachment after reopening',
    async (page) => {
      const size = 80 * 1024 * 1024
      const bytes = new Uint8Array(size)
      bytes[0] = 42
      bytes[size - 1] = 99
      const session = {
        id: 'big-backup',
        title: '带大附件的备份',
        createdAt: 1720000000000,
        updatedAt: 1720000001000,
        messages: [
          {
            id: 'question',
            role: 'user',
            content: '完整附件',
            createdAt: 1720000000000,
            files: [
              {
                id: 'original',
                name: 'attachment.txt',
                mimeType: 'text/plain',
                size,
                isImage: false,
                serverId: null,
              },
            ],
          },
        ],
      }
      const manifest = {
        freeseek_backup_version: 2,
        sessions: [session.id],
        files: [{ id: 'original', type: 'text/plain', size }],
        personas: [],
        defaultPersonaId: 'builtin-default',
      }
      const zip = zipSync(
        {
          'manifest.json': strToU8(JSON.stringify(manifest)),
          'freeseek/sessions/big-backup.json': strToU8(JSON.stringify(session)),
          'freeseek/files/original.bin': bytes,
        },
        { level: 0 }
      )
      assert.ok(zip.byteLength > 80 * 1024 * 1024)
      const file = resolve('tmp/regression/big-backup.zip')
      await mkdir(resolve('tmp/regression'), { recursive: true })
      await writeFile(file, zip)
      try {
        await page.evaluate(() => window.__audit.settingsDialog.openSettings('data'))
        await page.locator('input[type="file"][accept*="application/zip"]').setInputFiles(file)
        await page.getByRole('button', { name: '开始导入', exact: true }).click()
        await page
          .getByRole('dialog', { name: '导入完成', exact: true })
          .waitFor({ timeout: 120000 })
        await unlink(file)
        await page.reload()
        await page.waitForFunction(() => window.__audit?.store.useChatStore.getState().ready)
        const stored = await page.evaluate(async () => {
          const a = window.__audit,
            chat = await a.db.loadSession('big-backup'),
            attachment = await a.db.loadFile('original')
          return {
            text: chat.messages[0].content,
            bytes: attachment.size,
            first: new Uint8Array(await attachment.slice(0, 1).arrayBuffer())[0],
            last: new Uint8Array(await attachment.slice(-1).arrayBuffer())[0],
          }
        })
        assert.deepEqual(stored, { text: '完整附件', bytes: size, first: 42, last: 99 })
      } finally {
        await unlink(file).catch(() => {})
      }
    }
  )

  await run(
    'history import explains insufficient space and keeps the existing chat',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit,
          f = a.fixtures
        await a.seed([f.session({ id: 'keep', messages: [f.user('old', '原来的聊天')] })])
        const archive = await a.exportArchive([
          f.session({ id: 'incoming', messages: [f.user('new', '新聊天')] }),
        ])
        const add = IDBObjectStore.prototype.add
        try {
          IDBObjectStore.prototype.add = function (value, ...args) {
            if (this.name === 'sessionsStaging')
              throw new DOMException('Fixture storage quota', 'QuotaExceededError')
            return add.call(this, value, ...args)
          }
          await a.backup.importHistory(new File([archive], 'backup.zip'))
          return { failure: null }
        } catch (error) {
          return {
            failure: error.key,
            retained: (await a.db.loadSession('keep')).messages[0].content,
            incoming: Boolean(await a.db.loadSession('incoming')),
          }
        } finally {
          IDBObjectStore.prototype.add = add
        }
      })
      assert.deepEqual(result, {
        failure: 'backupStorageFull',
        retained: '原来的聊天',
        incoming: false,
      })
    }
  )

  await run(
    'partial native backup previews missing chats and originals before merge and can be cancelled',
    async (page) => {
      const id = 'native-partial-v8'
      const original = Buffer.from('COMPLETE ORIGINAL', 'utf8')
      const files = [
        { id: 'present-v8', name: '现有.txt', size: original.length },
        { id: 'missing-v8', name: '缺少.txt', size: 24 },
      ].map((file) => ({ ...file, mimeType: 'text/plain', isImage: false, serverId: null }))
      const session = {
        id, title: '部分备份样本', createdAt: 1795737600000, updatedAt: 1795737600000,
        messages: [{ id: 'partial-question', role: 'user', createdAt: 1795737600000,
          content: '归档中存在的正文', files }],
      }
      const manifest = {
        freeseek_backup_version: 8, sessions: [id], splitSessions: [],
        files: [{ id: 'present-v8', type: 'text/plain', size: original.length }],
        personas: [], defaultPersonaId: 'builtin-default',
        partial: { kind: 'unreadable', skippedSessions: 2, missingOriginals: 1 },
      }
      const zip = Buffer.from(zipSync({
        'manifest.json': strToU8(JSON.stringify(manifest)),
        [`freeseek/sessions/${id}.json`]: strToU8(JSON.stringify(session)),
        'freeseek/files/present-v8.bin': original,
      }))
      await page.evaluate(async () => {
        const a = window.__audit
        const f = a.fixtures
        await a.seed([f.session({ id: 'keep-existing', messages: [f.user('old', '本机原文')] })])
        a.settingsDialog.openSettings('data')
      })
      const start = async () => {
        await page.locator('input[type="file"][accept*="application/zip"]').setInputFiles({
          name: '部分备份.zip', mimeType: 'application/zip', buffer: zip,
        })
        await page.getByRole('button', { name: '开始导入', exact: true }).click()
      }
      const review = page.getByRole('dialog', { name: '备份内容不完整', exact: true })
      await start()
      await review.getByText('此备份缺少 2 个会话。', { exact: true }).waitFor()
      await review.getByText('此备份缺少 1 份附件原件。', { exact: true }).waitFor()
      await review.getByRole('button', { name: '取消', exact: true }).click()
      await page.waitForFunction(() => !window.__audit.store.useChatStore.getState().importingHistory)
      assert.equal(await page.evaluate((key) => window.__audit.db.loadSession(key), id), undefined)
      await start()
      await review.getByRole('button', { name: '导入可用会话', exact: true }).click()
      const done = page.getByRole('dialog', { name: '导入完成', exact: true })
      await done.getByText('此备份缺少 2 个会话。', { exact: true }).waitFor()
      await done.getByText('此备份缺少 1 份附件原件。', { exact: true }).waitFor()
      const stored = await page.evaluate(async (key) => {
        const { db } = window.__audit
        const chat = await db.loadSession(key)
        return {
          old: (await db.loadSession('keep-existing')).messages[0].content,
          text: chat.messages[0].content,
          present: await (await db.loadFile('present-v8')).text(),
          expectedMissing: chat.messages[0].files[1].id,
          missing: Boolean(await db.loadFile('missing-v8')),
        }
      }, id)
      assert.deepEqual(stored, {
        old: '本机原文', text: '归档中存在的正文', present: 'COMPLETE ORIGINAL',
        expectedMissing: 'missing-v8', missing: false,
      })
    }
  )
  await run(
    'large native backup restores split parts and a missing part cannot replace history',
    async (page) => {
      const result = await page.evaluate(async (capture) => {
        const a = window.__audit,
          f = a.fixtures,
          id = 'large-native'
        const usage = {
          input_tokens: 200,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 40,
          output_tokens: 80,
        }
        const messages = Array.from({ length: 12000 }, (_, i) => [
          f.user(
            'q' + i,
            'Original question ' + i,
            i === 0
              ? {
                  files: [
                    {
                      id: 'native-attachment',
                      serverId: null,
                      name: 'sample.txt',
                      size: 14,
                      mimeType: 'text/plain',
                      isImage: false,
                    },
                  ],
                }
              : {}
          ),
          f.assistant('a' + i, 'Original answer ' + i, {
            responseModel: 'deepseek-flash',
            connection: { providerId: 'deepseek' },
            thinking: true,
            reasoning: { adapter: 'deepseek', level: 'high' },
            search: false,
            stopReason: 'end_turn',
            systemPrompt: 'Write a note.',
            blocks: [
              { type: 'thinking', thinking: 'Example reasoning', elapsedSeconds: 1 },
              { type: 'text', text: 'Original answer ' + i },
            ],
            usage,
            usageHistory: [{ createdAt: Date.now(), usage, model: 'deepseek-flash' }],
            ...(i === 0 && { timing: { elapsedMs: 78_000, generation: { tokens: 80, elapsedMs: 4_000 } } }),
          }),
        ]).flat()
        const session = a.branches.appendBranch(
          f.session({
            id,
            messages,
            pinned: true,
            inherited: {
              fromId: 'parent',
              fromTitle: 'Parent',
              messages: [f.user('iq', 'Earlier input'), f.assistant('ia', 'Earlier output')],
            },
            compressionUsage: [
              {
                createdAt: Date.now(),
                model: 'deepseek-flash',
                connection: { providerId: 'deepseek' },
                usage,
              },
            ],
          }),
          messages.at(-2).id,
          [f.assistant('alternative', 'Last alternative')]
        )
        const inheritedRounds = a.compression.contextRounds(session.inherited.messages)
        const rounds = a.compression.contextRounds(a.branches.getVisibleMessages(session), session.inherited)
        const ownText = 'SPLIT OWN SUMMARY'.padEnd(120_000, '整')
        const inheritedText = 'SPLIT INHERITED SUMMARY'.padEnd(90_000, '承')
        const oldRecovered = 'History supplement for the original first turn'
        session.contextSummary = {
          ...a.compression.recentChatContext(rounds, undefined, rounds.length - 2),
          text: ownText,
          recentOnly: undefined,
          supplements: [{
            ranges: [{ start: 0, end: 1 }], text: oldRecovered,
            firstAt: rounds[0][0].createdAt, lastAt: rounds[0][0].createdAt,
          }],
        }
        session.inherited.contextSummary = {
          ...a.compression.recentChatContext(inheritedRounds, undefined, 0),
          text: inheritedText,
          recentOnly: undefined,
        }
        session.compressionCheckpoint = {
          scope: 'local-only', text: 'Unfinished summary', offset: 6,
          segmentLimit: 256, outputTokens: 128, windowTokens: 4096,
        }
        const original = new Blob(['original bytes'], { type: 'text/plain' })
        const zip = await a.exportArchive([session], async () => original)
        if (capture) window.__portableSummaryArchive = zip
        const file = new File([zip], 'native-split.zip')
        const parts = []
        let manifest, head
        for await (const entry of a.readArchive(file)) {
          const blob = await a.readEntry(entry)
          if (entry.path === 'manifest.json') manifest = JSON.parse(await blob.text())
          if (entry.path === 'freeseek/sessions/large-native.json') head = JSON.parse(await blob.text())
          if (entry.path !== 'freeseek/sessions/large-native/2.json')
            parts.push({ name: entry.path, blob })
        }
        await a.backup.importHistory(file)
        const recovered = await a.db.loadSession(id)
        const storedFile = await a.db.loadFile('native-attachment')
        let rejected
        try {
          const incomplete = await a.writeArchive(parts)
          await a.backup.importHistory(new File([incomplete], 'missing-part.zip'))
        } catch (error) {
          rejected = error.key
        }
        const legacyHeader = {
          ...head, messages: session.messages,
          inherited: { ...head.inherited, messages: session.inherited.messages },
        }
        delete legacyHeader.extendedContextSummaries.contextSummary.retainedContextDetails
        const legacySummary = a.readNativeSession(legacyHeader).contextSummary
        const legacyRaw = a.compression.uncompressedRounds(rounds, legacySummary)
        return {
          version: manifest.freeseek_backup_version,
          pieces: manifest.splitSessions[0].parts,
          count: recovered.messages.length,
          last: a.branches.getVisibleMessages(recovered).at(-1).id,
          alternate: recovered.messages.at(-2).blocks.at(-1).text,
          inherited: recovered.inherited.messages[1].blocks[0].text,
          compression: recovered.compressionUsage[0].usage.output_tokens,
          timing: recovered.messages[1].timing,
          extendedHeader: head.extendedContextSummaries.version === 1 &&
            head.extendedContextSummaries.contextSummary.text === ownText &&
            head.extendedContextSummaries.inherited.text === inheritedText &&
            !Object.hasOwn(head, 'contextSummary') && !Object.hasOwn(head.inherited, 'contextSummary') &&
            !Object.hasOwn(head, 'compressionCheckpoint') && !Object.hasOwn(head, 'retainedCompressionCheckpoint'),
          ownSummary: a.store.currentContextSummary(recovered)?.text === ownText,
          recoveredSupplement: a.store.currentContextSummary(recovered)?.supplements?.[0].text === oldRecovered,
          legacySupplementFallsBackToOriginal: Boolean(a.compression.applicableSummary(legacySummary, rounds)) &&
            legacyRaw[0][0].id === 'iq' && legacyRaw[0][1].id === 'ia',
          inheritedSummary: a.compression.applicableSummary(
            recovered.inherited.contextSummary, a.compression.contextRounds(recovered.inherited.messages)
          )?.text === inheritedText,
          original: await storedFile.text(),
          rejected,
          afterFailure: (await a.db.loadSession(id)).messages.length,
        }
      }, capturePortableSummary)
      await savePortableSummaryArchive(page, 'summary-split.zip')
      const { pieces, ...rest } = result
      assert.ok(pieces > 1)
      assert.deepEqual(rest, {
        version: 3,
        count: 24001,
        last: 'alternative',
        alternate: 'Original answer 11999',
        inherited: 'Earlier output',
        compression: 80,
        timing: { elapsedMs: 78_000, generation: { tokens: 80, elapsedMs: 4_000 } },
        extendedHeader: true,
        ownSummary: true,
        recoveredSupplement: true,
        legacySupplementFallsBackToOriginal: true,
        inheritedSummary: true,
        original: 'original bytes',
        rejected: 'backupIncomplete',
        afterFailure: 24001,
      })
    }
  )
  await run(
    'early cursor exhaustion aborts replacement and keeps all original records',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit,
          f = a.fixtures
        const archive = await a.exportArchive([
          f.session({ id: 'new-a' }),
          f.session({ id: 'new-b' }),
        ])
        await a.seed([f.session({ id: 'original-a' }), f.session({ id: 'original-b' })])
        const descriptor = Object.getOwnPropertyDescriptor(IDBCursor.prototype, 'request')
        let rejected = false
        try {
          Object.defineProperty(IDBCursor.prototype, 'request', {
            configurable: true,
            get: () => undefined,
          })
          await a.backup.importHistory(new File([archive], 'cursor-failure.zip'))
        } catch {
          rejected = true
        } finally {
          Object.defineProperty(IDBCursor.prototype, 'request', descriptor)
        }
        return { rejected, ids: (await a.db.loadSessionSummaries()).map((s) => s.id).sort() }
      })
      assert.deepEqual(result, { rejected: true, ids: ['original-a', 'original-b'] })
    }
  )
  await run(
    'thousands of ZIP entries use bounded batched reads on legacy Blob implementations',
    async (page) => {
      const fixture = officialFixture(1, 1300)
      const result = await page.evaluate(async (base64) => {
        const raw = atob(base64),
          data = Uint8Array.from(raw, (c) => c.charCodeAt(0)),
          file = new File([data], 'many.zip')
        let reads = 0
        const slice = file.slice.bind(file)
        file.slice = (...args) => {
          reads++
          return slice(...args)
        }
        let entries = 0
        for await (const entry of window.__audit.readArchive(file)) {
          for await (const chunk of entry.stream) {
            void chunk
          }
          entries++
        }
        return { reads, entries }
      }, fixture.buffer.toString('base64'))
      assert.equal(result.entries, 1302)
      assert.ok(result.reads < 120, JSON.stringify(result))
    }
  )
  await run(
    'large official JSON imports through the UI, stays responsive, and round-trips without truncation',
    async (page) => {
      const fixture = officialFixture(136)
      assert.ok(fixture.jsonBytes > 128 * 1024 * 1024)
      await page.evaluate(async () => {
        const a = window.__audit
        await a.seed([
          a.fixtures.session({ title: '原数据', messages: [a.fixtures.user('old', '原记录')] }),
        ])
        a.settingsDialog.openSettings('data')
        window.__importTicks = 0
        window.__importTimer = setInterval(() => window.__importTicks++, 20)
      })
      await page.locator('input[type="file"][accept*="application/zip"]').setInputFiles({
        name: 'official-large.zip',
        mimeType: 'application/zip',
        buffer: fixture.buffer,
      })
      await page.getByRole('button', { name: '开始导入', exact: true }).click()
      const busy = page.getByRole('dialog', { name: '正在导入', exact: true })
      await busy.waitFor()
      assert.doesNotMatch(await busy.innerText(), /永久删除|确定继续|再次确认覆盖|覆盖并导入/)
      await busy.getByRole('progressbar').waitFor()
      await page.getByText(/正在读取当前文件 .* MB/).waitFor()
      await page.screenshot({ path: 'tmp/regression/import-progress.png' })
      await page.getByRole('dialog', { name: '导入完成', exact: true }).waitFor({ timeout: 120000 })
      const result = await page.evaluate(async () => {
        clearInterval(window.__importTimer)
        const a = window.__audit,
          imported = await a.db.loadSession('official-large-0')
        const backup = await a.backup.exportHistory()
        const file = new File([backup.blob], backup.name)
        const entries = a.readArchive(file)
        const first = await entries.next()
        const manifest = JSON.parse(await (await a.readEntry(first.value)).text())
        await entries.return()
        await a.backup.importHistory(file, undefined, async () => new Set(['official-large-0']))
        await a.db.renameSession('official-large-0', '长会话改名')
        const restored = await a.db.loadSession('official-large-0')
        return {
          count: a.store.useChatStore.getState().sessions.length,
          length: restored.messages[0].content.length,
          tail: restored.messages[0].content.slice(-60),
          identical: restored.messages[0].content === imported.messages[0].content,
          reply: restored.messages[1].blocks[0].text,
          pinned: restored.pinned,
          title: restored.title,
          version: manifest.freeseek_backup_version,
          ticks: window.__importTicks,
        }
      })
      assert.equal(result.count, 2)
      assert.equal(result.length, fixture.length)
      assert.equal(result.tail, fixture.tail)
      assert.equal(result.identical, true)
      assert.equal(result.reply, '回答也完整保留')
      assert.equal(result.pinned, true)
      assert.equal(result.title, '长会话改名')
      assert.equal(result.version, 4)
      assert.ok(result.ticks > 5, 'long parsing must yield to the UI')
    }
  )

  await run(
    'streaming JSON handles split Unicode and rejects malformed tails, nesting and token floods',
    async (page) => {
      const result = await page.evaluate(async () => {
        const read = async (source, chunkSize = 1) => {
          const bytes = new TextEncoder().encode(source)
          return window.__audit.readJsonEntry({
            path: 'record.json',
            size: bytes.length,
            stream: {
              async *[Symbol.asyncIterator]() {
                for (let i = 0; i < bytes.length; i += chunkSize)
                  yield bytes.subarray(i, i + chunkSize)
              },
            },
          })
        }
        const source =
            '{"text":"中文🌏\\uD83D\\uDE00\\ud800\\u0000\\n\\\\","__proto__":{"safe":true},"numbers":[1,-2,3.14e-20]}',
          parsed = await read(source),
          errors = []
        for (const bad of [
          '{"a":1} garbage',
          '{}{}',
          '{"a":',
          '[1,]',
          ' '.repeat(32),
          '['.repeat(65) + '0' + ']'.repeat(65),
          '[' + '0,'.repeat(1_000_001) + '0]',
        ]) {
          try {
            await read(bad, 65536)
            errors.push('accepted')
          } catch (error) {
            errors.push(error.key)
          }
        }
        return {
          equal: JSON.stringify(parsed) === JSON.stringify(JSON.parse(source)),
          own: Object.hasOwn(parsed, '__proto__'),
          safe: Object.prototype.safe === undefined,
          errors,
        }
      })
      assert.equal(result.equal, true)
      assert.equal(result.own, true)
      assert.equal(result.safe, true)
      assert.deepEqual(result.errors, [
        'backupInvalidJson',
        'backupInvalidJson',
        'backupInvalidJson',
        'backupInvalidJson',
        'backupInvalidJson',
        'backupJsonTooLarge',
        'backupJsonTooLarge',
      ])
    }
  )

  await run(
    'JSON CRC and trailing corruption preserve existing data and show only failure recovery',
    async (page) => {
      const fixture = officialFixture(1),
        corrupt = Buffer.from(fixture.buffer)
      // 修改中央目录中的会话 CRC；正文是合法 JSON，也必须完成 ZIP 校验后才提交。
      let offset = 0
      while ((offset = corrupt.indexOf(Buffer.from([0x50, 0x4b, 1, 2]), offset)) !== -1) {
        const nameLength = corrupt.readUInt16LE(offset + 28),
          name = corrupt.subarray(offset + 46, offset + 46 + nameLength).toString()
        if (name.startsWith('chat_sessions/')) {
          corrupt[offset + 16] ^= 1
          break
        }
        offset += 46 + nameLength
      }
      await page.evaluate(async () => {
        const a = window.__audit
        await a.seed([
          a.fixtures.session({
            id: 'keep',
            title: '原数据保留',
            messages: [a.fixtures.user('old', '完整原记录')],
          }),
        ])
        a.settingsDialog.openSettings('data')
      })
      await page
        .locator('input[type="file"][accept*="application/zip"]')
        .setInputFiles({ name: 'bad-crc.zip', mimeType: 'application/zip', buffer: corrupt })
      await page.getByRole('button', { name: '开始导入', exact: true }).click()
      const failed = page.getByRole('dialog', { name: '导入失败', exact: true })
      await failed.waitFor()
      assert.doesNotMatch(await failed.innerText(), /将永久删除|再次确认覆盖|覆盖并导入/)
      assert.match(await failed.innerText(), /本机聊天已保留/)
      assert.equal(
        await page.evaluate(
          async () => (await window.__audit.db.loadSession('keep')).messages[0].content
        ),
        '完整原记录'
      )
      await page.screenshot({ path: 'tmp/regression/import-failed.png' })
    }
  )
}
