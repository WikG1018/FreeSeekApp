import assert from 'node:assert/strict'

export const runSyncArchiveCases = async (run) => {
  await run('sync freezes inherited streams without stopping the source, including preexisting snapshots', async page => {
    const result = await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures
      const parent = f.session({ id: 'parent', messages: [
        f.user('q', '问题'), f.assistant('a', '已收到部分', { status: 'streaming' }),
      ] })
      await a.seed([parent])
      a.store.startInheritSession('parent')
      const snapshot = a.store.useChatStore.getState().inheritFrom
      const child = f.session({ id: 'child', inherited: { ...snapshot, messages: parent.messages },
        messages: [f.user('next', '继续'), f.assistant('done', '完成')] })
      await a.db.saveSession(child)
      const check = async id => a.syncArchive.exportOne(id, await a.db.syncConversationRevision(id)).then(
        blob => blob.size > 0, e => e.message)
      return [parent.messages[1].status, snapshot.messages[1].status, snapshot.messages[1].blocks[0].text,
        await check('child'), await check('parent')]
    })
    assert.deepEqual(result, ['streaming', 'stopped', '已收到部分', true, 'SYNC_BUSY'])
    await page.reload()
    await page.waitForFunction(() => window.__audit?.store.useChatStore.getState().ready)
    assert.equal(await page.evaluate(async () => {
      const a = window.__audit
      await a.syncArchive.exportOne('child', await a.db.syncConversationRevision('child'))
      return (await a.db.loadSession('child')).inherited.messages[1].status
    }), 'stopped')
  })

  await run('sync keeps live review gates but retires prior plans and stopped runtime or tool jobs', async page => {
    const result = await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures
      const answer = (id, status, extra = {}) => f.assistant(id, '计划', { task: {
        plan: [], artifacts: [], steps: [], ...extra,
        run: { id, mode: 'plan', status, revision: 1, criteria: [], met: [], budgetMinutes: 5, budgetRequests: 12,
          segmentRequests: 1, totalRequests: 1, startedAt: 20, elapsedMs: 5,
          ...(status === 'awaiting-input' && { question: '何时执行？' }),
          ...(status === 'paused' && { reason: 'waiting-runtime', requestInFlight: true }) },
      } })
      const check = async id => a.syncArchive.exportOne(id, await a.db.syncConversationRevision(id)).then(
        blob => blob.size > 0, e => e.message)
      const plan = f.session({ id: 'plan', mode: 'agent', messages: [f.user('q', '开始'), answer('a', 'awaiting-review')] })
      await a.db.saveSession(plan)
      const review = await check('plan')
      const question = a.branches.appendBranch(plan, 'a', [f.user('q2', '修改'), answer('a2', 'awaiting-input')])
      await a.db.saveSession(question)
      const needsInput = await check('plan')
      const final = a.branches.appendBranch(question, 'a2', [f.user('q3', '现在'), answer('a3', 'completed')])
      await a.db.saveSession(final)
      const task = f.session({ id: 'job', mode: 'agent', messages: [f.user('j', '等待'),
        answer('step', 'paused', { pendingRuntime: { id: 'install', tool: 'run_project_script', args: { path: 'demo.py' },
          sourceIds: [], installRequested: true }, pendingMcp: { id: 'tool', tool: 'sample', args: {}, endpoint: 'fixture', submitted: true } })] })
      await a.seed([task])
      const waiting = await check('job')
      await a.store.requestAgentRuntime('job', 'step', true)
      const ended = a.store.endAgentRun('job', 'step')
      await a.store.saveChatsBeforeRestart()
      const saved = await a.db.loadSession('job')
      const stopped = saved.messages[1].task
      const legacy = a.readNativeSession({ ...task, messages: [task.messages[0], answer('step', 'stopped', {
        pendingRuntime: { id: 'old' } })] })
      return [review, needsInput, await check('plan'), waiting, ended, await check('job'),
        stopped.run.status, !!stopped.pendingRuntime, !!stopped.pendingMcp, !!stopped.run.requestInFlight,
        legacy.messages[1].task.run.status, localStorage.getItem('freeseek:agent-runtime-installs')]
    })
    assert.deepEqual(result, ['SYNC_BUSY', 'SYNC_BUSY', true, 'SYNC_BUSY', true, true, 'stopped', false, false, false, 'stopped', null])
  })

  await run('sync transfers one committed conversation with branches, artifacts and voice originals only', async (page) => {
    const result = await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures, sync = a.syncArchive
      const empty = await sync.inventory()
      a.settings.setApiKey('fixture-settings-secret')
      a.personas.addPersona('全局角色', 'fixture-persona-secret')
      const file = { id: 'input', serverId: 'fixture-remote-id', name: 'route.txt', size: 5, isImage: false, mimeType: 'text/plain' }
      const artifact = { ...file, id: 'output', serverId: null, name: 'answer.md', mimeType: 'text/markdown', size: 6 }
      const session = a.branches.appendBranch(f.session({
        id: 'source', title: '规划', pinned: true, mode: 'agent',
        apiKey: 'fixture-extra-secret', workspaceId: 'fixture-workspace',
        persona: { name: '向导', prompt: '熟悉城市路线' },
        voiceRoles: [{
          id: 'host', name: '向导', aliases: [], description: '温和', nature: '活泼', importance: 'lead',
          source: 'user', createdAt: 10, voiceSample: { id: 'voice', size: 60 },
        }],
        messages: [
          f.user('ask', '规划路线', { files: [file] }),
          f.assistant('first', '第一版', {
            connection: { providerId: 'deepseek', apiKey: 'fixture-provider-secret' },
            task: { plan: [], steps: [], artifacts: [artifact], workspaceId: 'fixture-workspace' },
          }),
        ],
      }), 'ask', [f.assistant('second', '第二版')])
      await a.db.saveSession(session, [
        { id: 'input', blob: new Blob(['route']) },
        { id: 'output', blob: new Blob(['answer']) },
        { id: 'voice', blob: new Blob(['a'.repeat(60)]) },
      ])
      await a.db.saveSession(f.session({ id: 'other', messages: [f.user('private', 'fixture-other-secret')] }))
      const rows = await sync.inventory()
      const { revision } = rows.find((row) => row.id === 'source')
      const archive = await sync.exportOne('source', revision)
      const zip = await archive.text()
      const committed = await sync.importOne(archive, 'source', 'copy', null)
      const copy = await a.db.loadSession('copy')
      const copyArchive = await sync.exportOne('copy', committed)
      const copiedFiles = [copy.messages[0].files[0], copy.messages[1].task.artifacts[0], copy.voiceRoles[0].voiceSample]
      const originals = await Promise.all(copiedFiles.map(async ({ id }) => (await a.db.loadFile(id)).text()))
      const current = await sync.inventory()
      return {
        empty, title: copy.title, pinned: copy.pinned, role: copy.persona.name,
        all: copy.messages.map(({ id }) => id),
        visible: a.branches.getVisibleMessages(copy).map(({ id }) => id),
        originals, isolated: copiedFiles.every(({ id }) => !['input', 'output', 'voice'].includes(id)),
        remote: copy.messages[0].files[0].serverId, leaked: zip.includes('fixture-'),
        othersUnchanged: rows.every((row) => current.find(({ id }) => id === row.id).revision === row.revision),
        versionMatches: current.find(({ id }) => id === 'copy').revision === committed,
        sameCopy: await sync.archiveFingerprint(archive, 'copy') === await sync.archiveFingerprint(copyArchive),
      }
    })
    assert.deepEqual(result, {
      empty: [], title: '规划（副本）', pinned: true, role: '向导', all: ['ask', 'first', 'second'],
      visible: ['ask', 'second'], originals: ['route', 'answer', 'a'.repeat(60)],
      isolated: true, remote: null, leaked: false, othersUnchanged: true, versionMatches: true, sameCopy: true,
    })
  })

  await run('sync revision guards cover same-time edits, title, pin, selected branch and original replacement', async (page) => {
    const result = await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures, sync = a.syncArchive
      const file = { id: 'original', serverId: null, name: 'a.txt', size: 3, isImage: false, mimeType: 'text/plain' }
      const first = a.branches.appendBranch(f.session({
        id: 'thread', title: '春游', updatedAt: 50,
        messages: [f.user('q', '问题', { files: [file] }), f.assistant('a', '版本甲')],
      }), 'q', [f.assistant('b', '版本乙')])
      const row = async () => (await sync.inventory()).find(({ id }) => id === 'thread')
      const code = (promise) => promise.then(() => 'unexpected', (error) => error.message)
      await a.db.saveSession(first, [{ id: 'original', blob: new Blob(['old']) }])
      const states = [await row()]
      const archive = await sync.exportOne('thread', states[0].revision)
      await a.db.renameSession('thread', '新标题')
      states.push(await row())
      await a.db.saveSession({ ...await a.db.loadSession('thread'), pinned: true })
      states.push(await row())
      await a.db.saveSession(a.branches.selectVersion(await a.db.loadSession('thread'), 'a'))
      states.push(await row())
      await a.db.saveFiles([{ id: 'original', blob: new Blob(['new']) }])
      states.push(await row())
      const failures = [
        await code(sync.exportOne('thread', states[3].revision)),
        await code(sync.importOne(archive, 'thread', 'thread', states[3].revision)),
        await code(sync.importOne(archive, 'thread', 'thread', null)),
      ]
      const before = await a.db.loadSession('thread')
      const applied = await sync.importOne(archive, 'thread', 'thread', states[4].revision)
      const after = await a.db.loadSession('thread')
      const stored = await a.db.loadFile(after.messages[0].files[0].id)
      return {
        versions: new Set(states.map(({ revision }) => revision)).size,
        times: new Set(states.map(({ updatedAt }) => updatedAt)).size,
        failures, before: before.title, after: after.title, file: await stored.text(),
        selected: a.branches.getVisibleMessages(after).at(-1).id, committed: applied === (await row()).revision,
      }
    })
    assert.deepEqual(result, {
      versions: 5, times: 1, failures: Array(3).fill('SYNC_CHANGED'),
      before: '新标题', after: '春游', file: 'old', selected: 'b', committed: true,
    })
  })

  await run('sync rejects foreign, mixed, incomplete or live archives and rolls back staged originals', async (page) => {
    const result = await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures, sync = a.syncArchive
      await a.db.saveSession(f.session({ id: 'local', title: '完整保留' }))
      const initial = await sync.inventory()
      const manifest = { freeseek_backup_version: 9, sessions: ['remote'], splitSessions: [], files: [] }
      const session = f.session({ id: 'remote', title: '同步测试', messages: [f.user('u', '出行')] })
      const zip = (meta = {}, body = session, other = []) => a.writeArchive([
        { name: 'manifest.json', blob: new Blob([JSON.stringify({ ...manifest, ...meta })]) },
        { name: 'freeseek/sessions/remote.json', blob: new Blob([JSON.stringify(body)]) },
        ...other,
      ])
      const receive = async (data, source = 'remote') =>
        sync.importOne(await data, source, 'copy', null).then(() => 'unexpected', (e) => e.message)
      const file = { id: 'remote-file', serverId: null, name: 'f.txt', size: 2, isImage: false, mimeType: 'text/plain' }
      const meta = { files: [{ id: file.id, type: 'text/plain', size: 2 }] }
      const body = { ...session, messages: [f.user('u', '出行', { files: [file] })] }
      const huge = new Blob()
      Object.defineProperty(huge, 'size', { value: 2 ** 31 + 1 })
      const errors = [
        await receive(zip(), 'other'),
        await receive(zip({ sessions: ['remote', 'other'] })),
        await receive(zip({ defaultPersonaId: 'modified' })),
        await receive(zip({ partial: { kind: 'unreadable', skippedSessions: 0, missingOriginals: 1 } }, body)),
        await receive(zip(meta, body)),
        await receive(zip(meta, body, [
          { name: 'freeseek/files/remote-file.bin', blob: new Blob(['ok']) },
          { name: 'freeseek/sessions/other.json', blob: new Blob(['{}']) },
        ])),
        await receive(zip({}, { ...session, messages: [...session.messages, f.assistant('live', '', { status: 'streaming' })] })),
        await receive(huge),
      ]
      return {
        errors, retained: JSON.stringify(initial) === JSON.stringify(await sync.inventory()),
        orphan: !!await a.db.loadFile(file.id), staging: await a.db.vaultSessionIndex(true),
      }
    })
    assert.deepEqual(result, {
      errors: ['SYNC_INVALID', 'SYNC_INCOMPLETE', 'SYNC_INVALID', ...Array(4).fill('SYNC_INCOMPLETE'), 'SYNC_TOO_LARGE'],
      retained: true, orphan: false, staging: [],
    })
  })

  await run('sync refuses missing originals, pending sends and active chats without discarding local work', async (page) => {
    const result = await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures, sync = a.syncArchive
      const file = { id: 'lost', serverId: 'old', name: 'missing.txt', size: 4, isImage: false, mimeType: 'text/plain' }
      await a.db.saveSession(f.session({ id: 'local', messages: [f.user('u', '原文', { files: [file] })] }))
      const revision = async () => (await sync.inventory())[0].revision
      const code = (promise) => promise.then(() => 'unexpected', (e) => e.message)
      const missing = await code(sync.exportOne('local', await revision()))
      await a.db.saveFiles([{ id: 'lost', blob: new Blob(['text']) }])
      const version = await revision()
      const archive = await sync.exportOne('local', version)
      a.store.useChatStore.setState({ streaming: { local: new AbortController() } })
      const busy = await code(sync.importOne(archive, 'local', 'local', version))
      a.store.useChatStore.setState({ streaming: {} })
      const item = { id: 'queued', text: '保留待发送内容', files: [], connection: { providerId: 'deepseek' }, model: 'deepseek-flash' }
      await a.db.savePendingSends('local', undefined, { sessionId: 'local', revision: 'r1', items: [item] }, item)
      const blocked = await code(sync.importOne(archive, 'local', 'local', version))
      return { missing, busy, blocked, queued: (await a.db.loadPendingSends())[0].items[0].text }
    })
    assert.deepEqual(result, {
      missing: 'SYNC_INCOMPLETE', busy: 'SYNC_BUSY', blocked: 'SYNC_BUSY', queued: '保留待发送内容',
    })
  })

  await run('single sync transaction rejects another window inserting the target after preview', async (page) => {
    const peer = await page.context().newPage()
    try {
      await peer.goto(page.url())
      await peer.waitForFunction(() => window.__audit?.store.useChatStore.getState().ready)
      const preview = await page.evaluate(async () => {
        const a = window.__audit
        await a.db.prepareHistoryMerge()
        await a.db.addStagingSession(a.fixtures.session({ id: 'race', title: '远端内容' }))
        return a.db.previewHistoryMerge()
      })
      await peer.evaluate(async () => {
        const a = window.__audit
        await a.db.saveSession(a.fixtures.session({ id: 'race', title: '另一窗口刚保存' }))
      })
      const result = await page.evaluate(async (preview) => {
        const { db } = window.__audit
        const error = await db.commitHistoryMerge(
          preview, new Set(['race']), undefined, undefined, { id: 'race', revision: null }
        ).then(() => 'unexpected', (e) => e.key)
        await db.clearStaging()
        return { error, title: (await db.loadSession('race')).title }
      }, preview)
      assert.deepEqual(result, { error: 'backupMergeChanged', title: '另一窗口刚保存' })
    } finally {
      await peer.close()
    }
  })

  await run('sync fingerprints ignore ZIP timestamps and local file IDs but include every original byte and branch', async (page) => {
    const result = await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures, sync = a.syncArchive
      const bytes = new Uint8Array(2 * 1024 * 1024 + 1)
      const attachment = { id: 'input', serverId: 'stale', name: 'sample.bin', size: bytes.length, isImage: false, mimeType: '' }
      const session = a.branches.appendBranch(f.session({
        id: 'scene', title: '山景', messages: [
          f.user('u', '描述这个场景', { files: [attachment] }), f.assistant('v1', '松树'),
        ],
      }), 'u', [f.assistant('v2', '溪流')])
      await a.db.saveSession(session, [{ id: attachment.id, blob: new Blob([bytes]) }])
      const exportCurrent = async () => sync.exportOne('scene', (await sync.inventory())[0].revision)
      const archive = await exportCurrent()
      const baseline = await sync.archiveFingerprint(archive)
      const retimed = new Uint8Array(await archive.arrayBuffer())
      new DataView(retimed.buffer).setUint16(10, 12345, true)
      const time = await sync.archiveFingerprint(new Blob([retimed]))
      const replaced = await sync.importOne(archive, 'scene', 'scene', (await sync.inventory())[0].revision)
      const fresh = await a.db.loadSession('scene')
      const nextFile = fresh.messages[0].files[0].id
      const mapped = await sync.archiveFingerprint(await sync.exportOne('scene', replaced))
      bytes[bytes.length - 1] = 1
      await a.db.saveFiles([{ id: nextFile, blob: new Blob([bytes]) }])
      const changed = await sync.archiveFingerprint(await exportCurrent())
      bytes[bytes.length - 1] = 0
      await a.db.saveFiles([{ id: nextFile, blob: new Blob([bytes]) }])
      await a.db.saveSession(a.branches.selectVersion(fresh, 'v1'))
      const selected = await sync.archiveFingerprint(await exportCurrent())
      await a.db.renameSession('scene', '秋日山景')
      const renamed = await sync.archiveFingerprint(await exportCurrent())
      return {
        baseline, mapped, time, remapped: nextFile !== attachment.id,
        distinct: new Set([baseline, changed, selected, renamed]).size,
        staging: await a.db.vaultSessionIndex(true),
      }
    })
    assert.match(result.baseline, /^[a-f0-9]{64}$/)
    assert.equal(result.mapped, result.baseline)
    assert.equal(result.time, result.baseline)
    assert.equal(result.remapped, true)
    assert.equal(result.distinct, 4)
    assert.deepEqual(result.staging, [])
  })

  await run('sync isolates hidden device fields across inherited snapshots without changing ordinary backups', async (page) => {
    const result = await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures, sync = a.syncArchive
      const reply = (id) => f.assistant(id, '保留答复', {
        latestReminder: 'device-hidden-location',
        systemPrompt: 'device-hidden-rules',
        agent: { id: 'assistant', name: '本机助手', search: true, attachments: true, memory: 'private' },
        memoryUse: { tokens: 4, references: [{ id: 'device-hidden-note', revision: 'r1' }] },
        task: {
          plan: [], steps: [], artifacts: [],
          project: [{ path: 'index.html', text: 'device-hidden-project' }],
        },
      })
      const original = { id: 'source-file', serverId: 'device-hidden-upload', name: 'a.txt', mimeType: 'text/plain', isImage: false, size: 4 }
      const saved = f.session({
        id: 'continued', title: '接续计划',
        messages: [f.user('q', '下一步'), reply('a')],
        inherited: {
          fromId: 'parent', fromTitle: '原计划',
          messages: [f.user('old-q', '此前计划', { files: [original] }), reply('old-a')],
        },
      })
      await a.db.saveSession(f.session({ id: 'parent', messages: [f.user('q', 'device-hidden-newer-parent')] }))
      await a.db.saveSession(saved, [{ id: original.id, blob: new Blob(['plan']) }])
      const source = (await sync.inventory()).find((row) => row.id === saved.id)
      const ordinary = await (await a.exportArchive([saved])).text()
      const archive = await sync.exportOne(source.id, source.revision)
      await sync.importOne(archive, source.id, 'copied', null)
      const copy = await a.db.loadSession('copied')
      const incoming = f.session({ id: 'fresh', messages: [f.user('new-u', '内容'), reply('new-a')] })
      const injected = await a.writeArchive([
        { name: 'manifest.json', blob: new Blob([JSON.stringify({
          freeseek_backup_version: 9, sessions: ['fresh'], splitSessions: [], files: [],
        })]) },
        { name: 'freeseek/sessions/fresh.json', blob: new Blob([JSON.stringify(incoming)]) },
      ])
      await sync.importOne(injected, 'fresh', 'fresh', null)
      const fresh = await a.db.loadSession('fresh')
      await a.db.saveSession({ ...saved, messages: [f.user('waiting', '进行中'), f.assistant('live', '', { status: 'streaming' })] })
      const changed = (await sync.inventory()).find((row) => row.id === saved.id)
      const protectedWrite = await sync.importOne(archive, 'continued', 'continued', changed.revision)
        .then(() => 'unexpected', (error) => error.message)
      return {
        ordinary: ordinary.includes('device-hidden-project') && ordinary.includes('device-hidden-location'),
        leaked: (await archive.text()).includes('device-hidden-') || JSON.stringify([copy, fresh]).includes('device-hidden-'),
        inherited: copy.inherited.messages[0].content,
        inheritedFile: await (await a.db.loadFile(copy.inherited.messages[0].files[0].id)).text(),
        reply: copy.messages[1].blocks[0].text, protectedWrite,
      }
    })
    assert.deepEqual(result, {
      ordinary: true, leaked: false, inherited: '此前计划', inheritedFile: 'plan', reply: '保留答复', protectedWrite: 'SYNC_BUSY',
    })
  })

  await run('sync keeps original device projects on rename and blocks deleted, reused or changed linked messages', async (page) => {
    const result = await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures, sync = a.syncArchive
      const artifact = {
        id: 'generated', serverId: null, name: 'report.md', size: 4, isImage: false, mimeType: 'text/markdown',
      }
      const session = (device) => {
        const answer = (id, files) => f.assistant(id, '工作成果', {
          createdAt: 9, latestReminder: device + '-location', systemPrompt: device + '-rules',
          agent: { id: device, name: device, search: true, attachments: true, memory: 'private' },
          task: {
            workspaceId: device + '-workspace', plan: [], steps: [], artifacts: files,
            project: [{ path: 'index.html', text: device + '-' + id + '-project' }],
          },
        })
        return f.session({
          id: 'project', mode: 'agent', title: device + '-title', createdAt: 5, updatedAt: 10,
          workspaceId: device + '-workspace', agent: { id: device, name: device },
          messages: [f.user('q', '制作报告', { createdAt: 7 }), answer('a', [artifact])],
          inherited: {
            fromId: 'prior', fromTitle: '上次计划',
            messages: [f.user('before', '上次问题', { createdAt: 6 }), answer('snapshot', [])],
          },
        })
      }
      const original = session('local')
      await a.db.saveSession(original, [{ id: artifact.id, blob: new Blob(['DATA']) }])
      const send = (revision, content, data = 'DATA') => {
        const attached = content.messages.some((message) => message.task?.artifacts.length)
        const files = attached ? [{ id: artifact.id, size: 4, type: '' }] : []
        return a.writeArchive([
          { name: 'manifest.json', blob: new Blob([JSON.stringify({
            freeseek_backup_version: 9, sessions: ['project'], splitSessions: [], files,
          })]) },
          { name: 'freeseek/sessions/project.json', blob: new Blob([JSON.stringify(content)]) },
          ...(attached ? [{ name: 'freeseek/files/generated.bin', blob: new Blob([data]) }] : []),
        ]).then((zip) => sync.importOne(zip, 'project', 'project', revision))
      }
      const readVersion = async () => (await sync.inventory())[0].revision
      const incoming = session('remote')
      const revision = await send(await readVersion(), incoming)
      const reused = session('remote')
      reused.messages[1].blocks[0].text = '不同答复'
      const removed = session('remote')
      removed.messages.pop()
      const replacedSnapshot = session('remote')
      replacedSnapshot.inherited.messages.pop()
      const conflicts = []
      for (const changed of [removed, reused, replacedSnapshot, incoming]) {
        conflicts.push(await send(revision, changed, changed === incoming ? 'EDIT' : 'DATA')
          .then(() => 'unexpected', (error) => error.message))
      }
      const saved = await a.db.loadSession('project')
      const answer = saved.messages[1], prior = saved.inherited.messages[1]
      const output = await a.db.loadFile(answer.task.artifacts[0].id)
      return {
        title: saved.title, workspace: saved.workspaceId, agent: saved.agent.id,
        project: answer.task.project[0].text, previous: prior.task.project[0].text,
        hidden: answer.latestReminder, rule: answer.systemPrompt,
        file: await output.text(), remapped: answer.task.artifacts[0].id !== artifact.id,
        conflicts, stable: await readVersion() === revision, staging: await a.db.vaultSessionIndex(true),
      }
    })
    assert.deepEqual(result, {
      title: 'remote-title', workspace: 'local-workspace', agent: 'local',
      project: 'local-a-project', previous: 'local-snapshot-project',
      hidden: 'local-location', rule: 'local-rules', file: 'DATA', remapped: true,
      conflicts: Array(4).fill('SYNC_CHANGED'), stable: true, staging: [],
    })
  })
}
