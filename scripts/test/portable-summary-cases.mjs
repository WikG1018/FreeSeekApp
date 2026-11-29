import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'

// Optional fixture capture for running the unmodified 3.1.18 reader against these exact archives.
export const capturePortableSummary = Boolean(process.env.FREESEEK_TEST_PORTABLE_DIR)

export const savePortableSummaryArchive = async (page, name) => {
  if (!capturePortableSummary) return
  const target = resolve(process.env.FREESEEK_TEST_PORTABLE_DIR)
  await mkdir(target, { recursive: true })
  const pending = page.waitForEvent('download')
  await page.evaluate((name) => {
    const url = URL.createObjectURL(window.__portableSummaryArchive)
    const link = Object.assign(document.createElement('a'), { href: url, download: name })
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1_000)
    delete window.__portableSummaryArchive
  }, name)
  await (await pending).saveAs(resolve(target, name))
}

export const runPortableSummaryCases = async (run) => {
  await run(
    'portable ZIP restores full long and boundary-length summaries together after ID collision',
    async (page) => {
      const result = await page.evaluate(async (capture) => {
        const a = window.__audit
        const f = a.fixtures
        const attachment = {
          id: 'colliding-file',
          serverId: null,
          name: '原件.txt',
          size: 12,
          mimeType: 'text/plain',
          isImage: false,
        }
        const turn = (id, content, files = []) => [
          f.user(id + '-u', content, { files }),
          f.assistant(id + '-a', id + ' ORIGINAL REPLY'),
        ]
        const inherited = {
          fromId: 'ancestor',
          fromTitle: '祖先会话',
          messages: turn('ancestor', 'INHERITED ORIGINAL', [attachment]),
        }
        const usage = {
          input_tokens: 77,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 28,
          output_tokens: 21,
        }
        const charge = {
          requestId: 'synthetic-charge',
          model: 'deepseek-flash',
          connection: { providerId: 'deepseek' },
          createdAt: 1_700_000_000_000,
          usage,
          phase: 'merge',
          stopReason: 'end_turn',
          requestedOutputTokens: 8192,
          sourceChars: 24_000,
        }
        const inFlight = {
          scope: 'unfinished-work',
          text: 'DO_NOT_EXPORT',
          offset: 5,
          segmentLimit: 128,
          outputTokens: 128,
          windowTokens: 4096,
        }
        const verified = (messages, ancestor, text) => {
          const rounds = a.compression.contextRounds(messages, ancestor)
          return {
            ...a.compression.recentChatContext(rounds, undefined, 0),
            text,
            recentOnly: undefined,
          }
        }
        const shortOwn = 'OWN BOUNDARY'.padEnd(16_000, '界')
        const shortInherited = 'INHERITED BOUNDARY'.padEnd(16_000, '限')
        const longOwn = 'OWN EDITED SUMMARY'.padEnd(16_001, '编')
        const longInherited = 'INHERITED LONG SUMMARY'.padEnd(16_001, '继')
        const make = (id, ownText, inheritedText) => {
          const messages = turn(id, id + ' ORIGINAL', [attachment])
          return f.session({
            id,
            messages,
            compressionCheckpoint: inFlight,
            compressionUsage: [charge],
            contextSummary: verified(messages, inherited, ownText),
            inherited: {
              ...inherited,
              contextSummary: verified(inherited.messages, undefined, inheritedText),
            },
          })
        }
        const own = make('own-long', '早期摘要，后续由用户手工编辑。', shortInherited)
        const ancestor = make('ancestor-long', shortOwn, longInherited)
        const archiveBytes = new Blob(['archive data'], { type: 'text/plain' })
        await a.seed([own, ancestor], [{ id: attachment.id, blob: archiveBytes }])
        const active = a.store.currentContextSummary(own)
        const originalEdited = await a.store.editContextSummary(own.id, active, longOwn)
        // Export from the same product path as the full-history backup button.
        const { blob: zip } = await a.backup.exportHistory()
        if (capture) window.__portableSummaryArchive = zip
        const file = new File([zip], 'summary-flat.zip')
        const headers = new Map()
        let manifest
        for await (const entry of a.readArchive(file)) {
          const contents = await a.readEntry(entry)
          if (entry.path.startsWith('freeseek/sessions/')) {
            const header = JSON.parse(await contents.text())
            headers.set(header.id, header)
          } else if (entry.path === 'manifest.json') {
            manifest = JSON.parse(await contents.text())
          }
        }
        const local = f.session({
          id: 'local-owner',
          messages: turn('local', 'LOCAL ORIGINAL', [attachment]),
        })
        await a.backup.clearHistory()
        await a.seed(
          [local],
          [{ id: attachment.id, blob: new Blob(['local bytes!'], { type: 'text/plain' }) }]
        )
        const imported = await a.backup.importHistory(file)
        const rawOwn = headers.get(own.id)
        const rawAncestor = headers.get(ancestor.id)
        const restoredOwn = await a.db.loadSession(own.id)
        const restoredAncestor = await a.db.loadSession(ancestor.id)
        const mappedId = restoredOwn.messages[0].files[0].id
        const repeated = await a.exportArchive([restoredOwn, restoredAncestor], (id) =>
          a.db.loadFile(id)
        )
        const repeatHeader = new Map()
        for await (const entry of a.readArchive(new File([repeated], 'summary-repeat.zip'))) {
          const contents = await a.readEntry(entry)
          if (entry.path.startsWith('freeseek/sessions/')) {
            const value = JSON.parse(await contents.text())
            repeatHeader.set(value.id, value)
          }
        }
        const inheritedSummaryStillApplies = (session) =>
          Boolean(
            a.compression.applicableSummary(
              session.inherited.contextSummary,
              a.compression.contextRounds(session.inherited.messages)
            )
          )
        const mapped = [restoredOwn, restoredAncestor].every(
          (session) =>
            session.messages[0].files[0].id === mappedId &&
            session.inherited.messages[0].files[0].id === mappedId
        )
        return {
          originalEdited,
          version: manifest.freeseek_backup_version,
          fileCount: manifest.files.length,
          legacyOwnAbsent: !Object.hasOwn(rawOwn, 'contextSummary'),
          legacyInheritedAbsent: !Object.hasOwn(rawAncestor.inherited, 'contextSummary'),
          compatOwnShort: rawAncestor.contextSummary.text === shortOwn,
          compatInheritedShort: rawOwn.inherited.contextSummary.text === shortInherited,
          extendedOwn:
            rawOwn.extendedContextSummaries.version === 1 &&
            rawOwn.extendedContextSummaries.contextSummary.text === longOwn &&
            !Object.hasOwn(rawOwn.extendedContextSummaries, 'inherited'),
          extendedInherited:
            rawAncestor.extendedContextSummaries.version === 1 &&
            rawAncestor.extendedContextSummaries.inherited.text === longInherited &&
            !Object.hasOwn(rawAncestor.extendedContextSummaries, 'contextSummary'),
          portableCheckpointAbsent: [...headers.values()].every(
            (header) => !Object.hasOwn(header, 'compressionCheckpoint')
          ),
          restoredCheckpointAbsent: [restoredOwn, restoredAncestor].every(
            (session) => !session.compressionCheckpoint
          ),
          importedCount: imported.added,
          contentPreserved: [restoredOwn, restoredAncestor].every(
            (session) =>
              session.messages[0].content === session.id + ' ORIGINAL' &&
              session.inherited.messages[0].content === 'INHERITED ORIGINAL'
          ),
          activeOwnSummary: a.store.currentContextSummary(restoredOwn)?.text === longOwn,
          activeOtherSummary: a.store.currentContextSummary(restoredAncestor)?.text === shortOwn,
          activeInheritedSummaries:
            inheritedSummaryStillApplies(restoredOwn) &&
            inheritedSummaryStillApplies(restoredAncestor),
          fullInheritedSummary: restoredAncestor.inherited.contextSummary.text === longInherited,
          changedSignature:
            rawOwn.extendedContextSummaries.contextSummary.signature !==
              restoredOwn.contextSummary.signature &&
            rawAncestor.extendedContextSummaries.inherited.signature !==
              restoredAncestor.inherited.contextSummary.signature,
          mapped: mapped && mappedId !== attachment.id,
          localBytes: await (await a.db.loadFile(attachment.id)).text(),
          archiveBytes: await (await a.db.loadFile(mappedId)).text(),
          reexportHasBothLongTexts:
            repeatHeader.get(own.id).extendedContextSummaries.contextSummary.text === longOwn &&
            repeatHeader.get(ancestor.id).extendedContextSummaries.inherited.text === longInherited,
          charge: restoredOwn.compressionUsage[0],
        }
      }, capturePortableSummary)
      await savePortableSummaryArchive(page, 'summary-flat.zip')
      assert.deepEqual(result, {
        originalEdited: true,
        version: 2,
        fileCount: 1,
        legacyOwnAbsent: true,
        legacyInheritedAbsent: true,
        compatOwnShort: true,
        compatInheritedShort: true,
        extendedOwn: true,
        extendedInherited: true,
        portableCheckpointAbsent: true,
        restoredCheckpointAbsent: true,
        importedCount: 2,
        contentPreserved: true,
        activeOwnSummary: true,
        activeOtherSummary: true,
        activeInheritedSummaries: true,
        fullInheritedSummary: true,
        changedSignature: true,
        mapped: true,
        localBytes: 'local bytes!',
        archiveBytes: 'archive data',
        reexportHasBothLongTexts: true,
        charge: {
          requestId: 'synthetic-charge',
          model: 'deepseek-flash',
          connection: { providerId: 'deepseek', revision: undefined },
          createdAt: 1_700_000_000_000,
          phase: 'merge',
          stopReason: 'end_turn',
          requestedOutputTokens: 8192,
          sourceChars: 24_000,
          usage: {
            input_tokens: 77,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 28,
            output_tokens: 21,
            standalone_search_requests: undefined,
          },
        },
      })
    }
  )

  await run(
    'portable ZIP validates long summary capacity and extension structure',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        const session = a.fixtures.session({ id: 'extension-boundary' })
        const summary = (chars) => ({
          text: '文'.repeat(chars),
          signature: '1-2',
          coveredRounds: 1,
          updatedAt: 4,
        })
        const valid = { version: 1, contextSummary: summary(262_144) }
        const packed = await a.exportArchive([{ ...session, contextSummary: valid.contextSummary }])
        let exported
        for await (const entry of a.readArchive(new File([packed], 'capacity.zip'))) {
          const contents = await a.readEntry(entry)
          if (entry.path === 'freeseek/sessions/extension-boundary.json') {
            exported = a.readNativeSession(JSON.parse(await contents.text()))
          }
        }
        const malformed = (input) => {
          try {
            a.readNativeSession(input)
            return 'accepted'
          } catch (error) {
            return error.key
          }
        }
        const malformedArchives = [
          { contextSummary: summary(16_001) }, // Legacy field cannot contain a newer-only value.
          { extendedContextSummaries: { ...valid, version: 2 } },
          { extendedContextSummaries: { version: 1 } },
          { extendedContextSummaries: { version: 1, contextSummary: summary(16_000) } },
          { extendedContextSummaries: { version: 1, contextSummary: summary(262_145) } },
          { extendedContextSummaries: valid, contextSummary: summary(3) },
          { extendedContextSummaries: { version: 1, inherited: summary(16_001) } },
        ]
        return {
          validLength: exported.contextSummary.text.length,
          malformed: malformedArchives.map((fields) => malformed({ ...session, ...fields })),
        }
      })
      assert.equal(result.validLength, 262_144)
      assert.deepEqual(result.malformed, Array(7).fill('backupIncomplete'))
    }
  )
}
