import {
  markCloudMemory,
  memoryPacket,
  receiveMemoryPacket,
  syncEnabled,
} from '../assistants/library.js'
import { openCatalogue, parseVersion, sameVersion, type Version } from './catalogue.js'
import {
  aesKey,
  base64,
  binary,
  bytes,
  check,
  confirmWithin,
  decode,
  deferredConversation,
  encoder,
  fail,
  hash,
  hexId,
  isObject,
  maxBytes,
  parseJson,
  randomId,
  requireSync,
  seal,
  unseal,
} from './common.js'
import { webDav } from './transport.js'
import type { CloudConfig, CloudOptions, SyncReport } from './types.js'

type Dav = ReturnType<typeof webDav>
type Remote = { version: Version; key: string; address: string; size: number; slot: number }
type FileList = { owner: string; salt: string; items: Remote[]; packet: string; etag?: string }
const chunkBytes = 2 * 1024 * 1024
// Save progress well before a drive's request limit can interrupt a large import.
const checkpointFiles = 48
const prefix = 'FreeSeek1'
const urlFor = async (address: string, part: number) =>
  'data/' + (await hash(address + '/' + part)) + '.fs'

const deviceFiles = (text: string) => {
  requireSync(!/<!DOCTYPE/i.test(text))
  const doc = new DOMParser().parseFromString(text, 'application/xml')
  requireSync(doc.documentElement.localName === 'multistatus' && !doc.querySelector('parsererror'))
  const names = new Set<string>()
  const responses = doc.getElementsByTagNameNS('DAV:', 'response')
  requireSync(responses.length > 0 && responses.length < 750)
  for (const item of responses) {
    const href = item.getElementsByTagNameNS('DAV:', 'href')[0]?.textContent?.trim()
    requireSync(href)
    const file = href.split('/').at(-1) ?? ''
    if (/^[0-9a-f]{32}\.fs$/.test(file)) {
      names.add(file.slice(0, -3))
    }
  }
  requireSync(names.size <= 128, 'SYNC_TOO_LARGE')
  return [...names].sort()
}

const parseRemote = (value: unknown): Remote => {
  requireSync(
    isObject(value) &&
      typeof value.key === 'string' &&
      /^[A-Za-z0-9+/]{43}=$/.test(value.key) &&
      typeof value.address === 'string' &&
      /^[0-9a-f]{64}$/.test(value.address) &&
      (value.slot === 0 || value.slot === 1) &&
      typeof value.size === 'number' &&
      Number.isSafeInteger(value.size) &&
      value.size > 0 &&
      value.size <= maxBytes
  )
  return {
    version: parseVersion(value.version),
    key: value.key,
    address: value.address,
    slot: value.slot,
    size: value.size,
  }
}

// Each device publishes its own index. No central file is overwritten by other devices.
// A key is retained only for this operation, even if the user opts to save credentials.
const keyring = (passphrase: string) => {
  const keys = new Map<string, CryptoKey>()
  return async (salt: string) => {
    const cached = keys.get(salt)
    if (cached) {
      return cached
    }
    requireSync(hexId(salt))
    const material = await crypto.subtle.importKey(
      'raw',
      encoder.encode(passphrase),
      'PBKDF2',
      false,
      ['deriveKey']
    )
    const key = await crypto.subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: encoder.encode(salt),
        iterations: 600_000,
        hash: 'SHA-256',
      },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    )
    keys.set(salt, key)
    return key
  }
}

const readIndex = async (
  dav: Dav,
  owner: string,
  keyFor: ReturnType<typeof keyring>
): Promise<FileList> => {
  const response = await dav.getIndex(owner + '.fs')
  const packet = response.data ?? ''
  const [format, salt, iv, cipher, extra] = packet.split('.')
  requireSync(format === prefix && hexId(salt) && !!cipher && !extra)
  const key = await keyFor(salt)
  const plain = await unseal(key, iv + '.' + cipher, prefix + '/' + owner).catch(() =>
    fail('SYNC_PASSWORD')
  )
  const values = parseJson(decode(plain))
  requireSync(Array.isArray(values) && values.length <= 50_000)
  const items = values.map(parseRemote)
  requireSync(new Set(items.map((item) => item.version.id)).size === items.length)
  return { owner, salt, items, packet, etag: response.etag }
}

const transfer = async (dav: Dav, remote: Remote, upload?: Blob) => {
  const { size, address, key } = remote
  const fileKey = await aesKey(binary(key))
  const parts: Blob[] = []
  for (let offset = 0, part = 0; offset < size; offset += chunkBytes, part++) {
    const name = await urlFor(address, part)
    const context = prefix + '/' + name + '/' + remote.version.token + '/' + size
    if (upload) {
      const slice = new Uint8Array(await upload.slice(offset, offset + chunkBytes).arrayBuffer())
      await dav.put(name, await seal(fileKey, slice, context))
    } else {
      const data = await unseal(fileKey, await dav.get(name), context)
      requireSync(data.byteLength === Math.min(size - offset, chunkBytes))
      parts.push(new Blob([data]))
    }
  }
  return new Blob(parts, { type: 'application/zip' })
}

export const runCloud = async (
  id: string,
  config: CloudConfig,
  options: CloudOptions,
  report: SyncReport
) => {
  const { signal, onProgress, onCreate } = options
  const dav = webDav(id, config, signal, options.automatic)
  await dav.prepare()
  const names = deviceFiles(await dav.list())
  const keyFor = keyring(config.passphrase)
  if (!names.length) {
    check(signal)
    requireSync(!options.automatic, 'SYNC_SETUP')
    await confirmWithin(onCreate(), signal)
  }
  const libraries: FileList[] = []
  for (const owner of names) {
    libraries.push(await readIndex(dav, owner, keyFor))
  }
  const local = await openCatalogue(options, report)
  try {
    let mine = libraries.find((index) => index.owner === local.site)
    const salt = mine?.salt ?? libraries[0]?.salt ?? randomId()
    const current = new Map(mine?.items.map((file) => [file.version.id, file]))
    const available = new Map<string, Remote[]>()
    const remote = libraries.flatMap((index) => index.items)
    for (const file of remote) {
      const versions = available.get(file.version.id) ?? []
      versions.push(file)
      available.set(file.version.id, versions)
    }
    await local.merge(
      remote.map((ref) => ({ version: ref.version, ref })),
      (item) => transfer(dav, item)
    )
    const send = local
      .list()
      .filter(
        (version) => !available.get(version.id)?.some((file) => sameVersion(version, file.version))
      )
    // Publish new conflict copies before advancing the original on any device.
    send.sort((a, b) => Number(available.has(a.id)) - Number(available.has(b.id)))
    let changed = !names.length || (!mine && syncEnabled())
    const publish = async () => {
      check(signal)
      onProgress({ phase: 'saving' })
      const items = [...current.values()]
      const payload = encoder.encode(JSON.stringify(items))
      const ciphertext = await seal(await keyFor(salt), payload, prefix + '/' + local.site)
      const packet = prefix + '.' + salt + '.' + ciphertext
      const name = local.site + '.fs'
      // Without a strong ETag, compare the previous ciphertext before replacing it.
      const etag = mine?.etag && /^"[^"\r\n]+"$/.test(mine.etag) ? mine.etag : undefined
      if (mine && !etag) {
        requireSync((await dav.get(name)) === mine.packet, 'SYNC_CHANGED')
      }
      await dav.put(name, packet, mine ? etag : '*')
      const verified = await dav.getIndex(name)
      requireSync(verified.data === packet, 'SYNC_CHANGED')
      mine = { owner: local.site, salt, items, packet, etag: verified.etag }
      changed = false
    }
    const deferred = new Set<string>()
    for (const version of send) {
      check(signal)
      if (deferred.has(version.id)) {
        report.skipped++
        continue
      }
      onProgress({ phase: 'sending', completed: report.sent, total: send.length })
      const blob = await local.read(version).catch((error: unknown) => {
        if (deferredConversation(error)) {
          return null
        }
        throw error
      })
      if (!blob) {
        report.skipped++
        // A missing ordinary attachment shouldn't stop unrelated conversations.
        // A conflict copy shares the original's token with the losing remote edit.
        for (const file of remote) {
          if (file.version.token === version.token) {
            deferred.add(file.version.id)
          }
        }
        continue
      }
      requireSync(blob.size > 0 && blob.size <= maxBytes, 'SYNC_TOO_LARGE')
      // Rotate between two private slots. Interrupted uploads cannot invalidate the published copy.
      const slot = current.get(version.id)?.slot === 0 ? 1 : 0
      const address = await hash(local.site + '/' + slot + '/' + version.id)
      const item = { version, key: base64(bytes(32)), address, size: blob.size, slot }
      await transfer(dav, item, blob)
      current.set(version.id, item)
      report.sent++
      changed = true
      if (report.sent % checkpointFiles === 0) {
        await publish()
      }
    }
    if (changed) {
      await publish()
    }
    // Separate encrypted device files. Old clients only enumerate the chat indexes.
    if (syncEnabled()) {
      try {
        const path = async (site: string) =>
          'data/' + (await hash('FreeSeekMemory1/' + site)) + '.fs'
        for (const index of libraries) {
          if (!syncEnabled()) {
            return
          }
          if (index.owner === local.site) {
            continue
          }
          const file = await path(index.owner)
          const response = await dav.optional(file)
          if (response.status === 404) {
            continue
          }
          requireSync(!!response.data)
          await receiveMemoryPacket(
            decode(await unseal(await keyFor(index.salt), response.data, file))
          )
        }
        const packet = await memoryPacket()
        if (packet) {
          const file = await path(local.site)
          const value = await seal(await keyFor(salt), encoder.encode(packet), file)
          if (syncEnabled()) {
            await dav.put(file, value)
            requireSync((await dav.get(file)) === value, 'SYNC_CHANGED')
            await markCloudMemory(true)
          }
        }
      } catch {
        check(signal)
        report.memoryFailed = 'yes'
      }
    }
  } finally {
    local.close()
  }
}

// Only the current device's memory snapshot, never the chat index or another device.
export async function clearCloudMemory(id: string, config: CloudConfig, signal: AbortSignal) {
  requireSync(!syncEnabled(), 'SYNC_BUSY')
  const { openDB } = await import('idb')
  const ledger = await openDB('freeseek-device-sync')
  let site
  try {
    site = await ledger.get('settings', 'site')
  } finally {
    ledger.close()
  }
  requireSync(hexId(site))
  const dav = webDav(id, config, signal)
  const keyFor = keyring(config.passphrase)
  const index = await readIndex(dav, site, keyFor)
  const file = 'data/' + (await hash('FreeSeekMemory1/' + site)) + '.fs'
  const old = await dav.optional(file)
  if (old.status !== 404) {
    const key = await keyFor(index.salt)
    requireSync(!!old.data)
    await unseal(key, old.data, file)
    const value = await seal(
      key,
      encoder.encode(
        JSON.stringify({ format: 'freeseek-memory-sync', version: 1, memories: [], deleted: [] })
      ),
      file
    )
    requireSync(!syncEnabled(), 'SYNC_BUSY')
    await dav.put(file, value, old.etag?.startsWith('"') ? old.etag : undefined)
    requireSync((await dav.get(file)) === value, 'SYNC_CHANGED')
  }
  await markCloudMemory(false)
}
