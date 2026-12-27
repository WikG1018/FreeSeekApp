import { memoryPacket, receiveMemoryPacket, syncEnabled } from '../assistants/library.js'
import { openCatalogue, parseVersion } from './catalogue.js'
import type { LocalCatalogue, Version } from './catalogue.js'
import {
  aesKey,
  base64,
  binary,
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
  validEndpoint,
} from './common.js'
import { nativeSync } from './transport.js'
import { rememberDevice, type TrustedDevice } from './devices.js'
import type { LanOptions, SyncReport } from './types.js'

const frameBytes = 256 * 1024
const indexLimit = 16 * 1024 * 1024
const capable = 'f53c0002'
type Reconnect = {
  device: TrustedDevice
  ticket: string
  offer?: (port: number) => Promise<void>
  target?: { address: string; port: number }
}

/** The invitation secret stays off the wire. New nonces, directional keys and
 * authenticated sequence numbers bind every frame to this connection. */
const pair = async (id: string, options: LanOptions, invite?: string, reconnect?: Reconnect) => {
  check(options.signal)
  const transport = nativeSync()
  const { signal, onConfirm, onInvite, onProgress } = options
  const host = reconnect ? reconnect.device.host : invite === undefined
  let secret: string
  let hint: string | undefined
  if (host) {
    const { address, port } = await transport.listen({ id, automatic: !!reconnect })
    check(signal)
    requireSync(validEndpoint(address, port), 'SYNC_NO_LAN')
    secret = reconnect ? reconnect.device.key + reconnect.ticket : randomId()
    onProgress({ phase: 'waiting' })
    if (reconnect) {
      requireSync(reconnect.offer)
      await reconnect.offer(port)
    } else {
      onInvite('FreeSeek1:' + address + ':' + port + ':' + secret)
    }
    check(signal)
    await transport.accept({ id })
  } else if (reconnect) {
    const target = reconnect.target
    requireSync(target && validEndpoint(target.address, target.port), 'SYNC_PAIRING')
    secret = reconnect.device.key + reconnect.ticket
    await transport.connect({ id, ...target, automatic: true })
  } else {
    const parts = (invite ?? '').trim().split(':')
    const port = Number(parts[2])
    requireSync(
      parts.length === 4 &&
        parts[0] === 'FreeSeek1' &&
        /^\d{4,5}$/.test(parts[2]) &&
        validEndpoint(parts[1], port) &&
        hexId(parts[3]),
      'SYNC_PAIRING'
    )
    secret = parts[3]
    hint = parts[1]
    check(signal)
    await transport.connect({ id, address: parts[1], port })
  }
  check(signal)
  // Older clients exchange plain random nonces and still support one-time pairing.
  const negotiate =
    !reconnect && !!options.trustRequested && typeof transport.discover === 'function'
  const advertise = syncEnabled()
  const marker = 'f5a3c701'
  const rawNonce = negotiate ? capable + randomId().slice(capable.length) : randomId()
  const nonce = advertise ? rawNonce.slice(0, -marker.length) + marker : rawNonce
  await transport.send({ id, data: nonce })
  const other = (await transport.receive({ id })).data
  requireSync(hexId(other) && other !== nonce, 'SYNC_PAIRING')
  const seed = await crypto.subtle.importKey('raw', encoder.encode(secret), 'HKDF', false, [
    'deriveBits',
  ])
  const key = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        info: encoder.encode(reconnect ? 'FreeSeek1/reconnect' : 'FreeSeek1/LAN'),
        salt: encoder.encode(host ? nonce + other : other + nonce),
      },
      seed,
      544
    )
  )
  const first = await aesKey(key.slice(0, 32)),
    second = await aesKey(key.slice(32, 64))
  const pin = String(new DataView(key.buffer).getUint32(64) % 1_000_000).padStart(6, '0')
  key.fill(0)
  let sent = 0,
    received = 0
  const send = async (value: Uint8Array<ArrayBuffer>) => {
    check(signal)
    requireSync(value.byteLength <= frameBytes)
    const data = await seal(host ? first : second, value, 'frame/' + sent++)
    check(signal)
    await transport.send({ id, data })
  }
  const receive = async () => {
    check(signal)
    const { data } = await transport.receive({ id })
    check(signal)
    const bytes = await unseal(host ? second : first, data, 'frame/' + received++)
    requireSync(bytes.length <= frameBytes)
    return bytes
  }
  const sendJson = (value: unknown) => send(encoder.encode(JSON.stringify(value)))
  const receiveJson = async () => parseJson(decode(await receive()))
  try {
    await sendJson('pair')
    requireSync((await receiveJson()) === 'pair')
  } catch {
    check(signal)
    return fail('SYNC_PAIRING')
  }
  check(signal)
  const supported = negotiate && other.startsWith(capable)
  if (!reconnect) {
    await confirmWithin(onConfirm(pin, supported), signal)
  }
  const offerMemory = advertise && other.endsWith(marker) && syncEnabled()
  await sendJson(offerMemory ? 'confirmed-memory-v1' : 'confirmed')
  const reply = await receiveJson()
  requireSync(reply === 'confirmed' || reply === 'confirmed-memory-v1', 'SYNC_PAIRING')
  let trusted: TrustedDevice | undefined
  let declined = false
  if (supported) {
    const allow = options.trustRequested?.() === true
    await sendJson({ allow, platform: window.freeseekSync ? 'Windows' : 'Android' })
    const remote = await receiveJson()
    requireSync(
      isObject(remote) &&
        typeof remote.allow === 'boolean' &&
        (remote.platform === 'Windows' || remote.platform === 'Android')
    )
    declined = allow && !remote.allow
    if (allow && remote.allow) {
      // Never retain the invitation or derive future access from the QR alone.
      const algorithm = { name: 'ECDH', namedCurve: 'P-256' }
      const keys = await crypto.subtle.generateKey(algorithm, false, ['deriveBits'])
      await sendJson(base64(new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey))))
      const offered = await receiveJson()
      requireSync(typeof offered === 'string' && offered.length === 88, 'SYNC_PAIRING')
      const publicKey = await crypto.subtle.importKey('raw', binary(offered), algorithm, false, [])
      const shared = new Uint8Array(
        await crypto.subtle.deriveBits({ name: 'ECDH', public: publicKey }, keys.privateKey, 256)
      )
      const material = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveBits'])
      shared.fill(0)
      const key = base64(
        new Uint8Array(
          await crypto.subtle.deriveBits(
            {
              name: 'HKDF',
              hash: 'SHA-256',
              info: encoder.encode('FreeSeek1/trust'),
              salt: encoder.encode(host ? nonce + other : other + nonce),
            },
            material,
            256
          )
        )
      )
      trusted = {
        id: (await hash('device/' + key)).slice(0, 32),
        key,
        host,
        address: hint,
        platform: remote.platform,
        added: Date.now(),
      }
    }
  }
  const sendFile = async (file: Blob) => {
    await sendJson(file.size)
    for (let offset = 0; offset < file.size; offset += frameBytes) {
      await send(new Uint8Array(await file.slice(offset, offset + frameBytes).arrayBuffer()))
    }
  }
  const readFile = async (limit: number) => {
    const size = await receiveJson()
    if (size === 'skip') {
      return fail('SYNC_INCOMPLETE')
    }
    requireSync(
      typeof size === 'number' && Number.isSafeInteger(size) && size > 0 && size <= limit,
      'SYNC_TOO_LARGE'
    )
    const chunks: Blob[] = []
    for (let offset = 0; offset < size; offset += frameBytes) {
      const chunk = await receive()
      requireSync(chunk.length === Math.min(frameBytes, size - offset))
      chunks.push(new Blob([chunk]))
    }
    return new Blob(chunks, { type: 'application/zip' })
  }
  return {
    sendJson,
    receiveJson,
    sendFile,
    readFile,
    host,
    trusted,
    declined,
    shareMemory: offerMemory && reply === 'confirmed-memory-v1',
  }
}

type Channel = Awaited<ReturnType<typeof pair>>
const serve = async (
  channel: Channel,
  local: LocalCatalogue,
  report: SyncReport,
  options: LanOptions
) => {
  const entries = local.list()
  const catalog = new Blob([JSON.stringify(entries)])
  requireSync(catalog.size <= indexLimit, 'SYNC_TOO_LARGE')
  await channel.sendFile(catalog)
  const offered = new Map(entries.map((entry) => [entry.id, entry]))
  for (;;) {
    const request = await channel.receiveJson()
    if (request === 'done') {
      break
    }
    requireSync(isObject(request) && typeof request.id === 'string')
    const entry = offered.get(request.id)
    requireSync(entry && request.token === entry.token)
    offered.delete(request.id)
    options.onProgress({ phase: 'sending', completed: report.sent })
    const blob = await local.read(entry).catch((error: unknown) => {
      if (deferredConversation(error)) {
        return null
      }
      throw error
    })
    if (!blob) {
      await channel.sendJson('skip')
      local.defer(entry.id)
      continue
    }
    requireSync(blob.size > 0 && blob.size <= maxBytes, 'SYNC_TOO_LARGE')
    await channel.sendFile(blob)
    report.sent++
  }
}

const pull = async (channel: Channel, local: LocalCatalogue) => {
  const versions = parseJson(await (await channel.readFile(indexLimit)).text())
  requireSync(Array.isArray(versions) && versions.length <= 50_000)
  const entries = versions.map(parseVersion)
  requireSync(new Set(entries.map((row) => row.id)).size === entries.length)
  await local.merge(
    entries.map((version) => ({ version, ref: version })),
    async (ref: Version) => {
      await channel.sendJson({ id: ref.id, token: ref.token })
      return channel.readFile(maxBytes)
    }
  )
  await channel.sendJson('done')
}

export const exchange = async (
  id: string,
  options: LanOptions,
  report: SyncReport,
  invite?: string,
  reconnect?: Reconnect
) => {
  const channel = await pair(id, options, invite, reconnect)
  const local = await openCatalogue(options, report)
  try {
    // The host combines the two views first. Both endpoints then see the same
    // conflict copies before any replacement of the original on the guest.
    if (channel.host) {
      await pull(channel, local)
      await serve(channel, local, report, options)
      await channel.sendJson('finished')
    } else {
      await serve(channel, local, report, options)
      await pull(channel, local)
      requireSync((await channel.receiveJson()) === 'finished')
    }
    check(options.signal)
    if (channel.shareMemory) {
      const send = async () => {
        const packet = await memoryPacket().catch(() => {
          report.memoryFailed = 'yes'
          return undefined
        })
        await channel.sendFile(new Blob([packet ?? 'null']))
      }
      const receive = async () => {
        const raw = await (await channel.readFile(4 * 1024 * 1024)).text()
        if (raw !== 'null') {
          await receiveMemoryPacket(raw).catch(() => {
            report.memoryFailed = 'yes'
          })
        }
      }
      if (channel.host) {
        await send()
        await receive()
      } else {
        await receive()
        await send()
      }
    }
    if (channel.declined) {
      report.pairing = 'declined'
    }
    if (channel.trusted) {
      try {
        await rememberDevice(channel.trusted)
        report.pairing = 'saved'
      } catch {
        report.pairing = 'failed'
      }
    }
  } finally {
    local.close()
  }
}
