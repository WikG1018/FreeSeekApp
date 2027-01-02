import { aesKey, binary, decode, encoder, hexId, isObject, randomId, seal, unseal, validEndpoint } from './common.js'
import { trustedDevices, type TrustedDevice } from './devices.js'
import { nativeSync, type Beacon } from './transport.js'
import { perform, syncErrorCode } from './index.js'
import type { SyncReport } from './types.js'
import { noteSync, showStatus } from './signals.js'

type Peer = { device: TrustedDevice; key: CryptoKey; sent?: string; remote?: string; offerAt?: number; knock?: string }
type Target = { address: string; port: number }
type Options = { available: () => boolean; received: () => void }
const purpose = 'FreeSeek1/discovery'
const heartbeat = 30_000
const afterEdit = 4000
const maxSeenNonces = 512

// The joining device knocks. The original host only listens on a temporary TCP
// port after receiving an authenticated knock and only while it has work to do.
export const startNearby = ({ available, received }: Options) => {
  const id = randomId()
  const bridge = nativeSync()
  let peers: Peer[] = []
  let epoch = randomId()
  let retries = 1
  let stopped = false
  let connected = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let controller: AbortController | undefined
  let running: Promise<void> | undefined
  const seenNonces = new Set<string>()
  const rememberNonce = (key: string) => {
    if (seenNonces.has(key)) { return false }
    if (seenNonces.size >= maxSeenNonces) {
      const oldest = seenNonces.values().next().value
      if (oldest !== undefined) { seenNonces.delete(oldest) }
    }
    seenNonces.add(key)
    return true
  }
  const close = () => bridge.close({ id }).catch(() => {})
  const send = async (peer: Peer, type: 'wake' | 'knock' | 'offer', ticket: string, target?: Target, port?: number) => {
    const envelope = encoder.encode(JSON.stringify({ type, ticket, port, nonce: randomId() }))
    const data = await seal(peer.key, envelope, purpose)
    if (stopped || !connected) { return }
    if (type === 'knock') { peer.knock = ticket }
    if (target) {
      await bridge.beacon({ id, data, ...target })
    } else {
      // The last paired address is only a hint. Multicast still works after
      // DHCP reassignment. Both paths require the same session proof.
      if (peer.device.address) {
        await bridge.beacon({ id, data, address: peer.device.address }).catch(() => {})
      }
      await bridge.beacon({ id, data })
    }
  }

  const connect = async (peer: Peer, ticket: string, endpoint: Target) => {
    const version = peer.device.host ? epoch : ticket
    const control = controller = new AbortController()
    const timeout = setTimeout(() => control.abort(), 14_000)
    const host = peer.device.host
    // A lost UDP offer should not hold the TCP listener until the full connection
    // timeout. Reuse this listener and ticket, never start another exchange.
    const reminders: ReturnType<typeof setTimeout>[] = []
    const stopOffering = () => {
      clearTimeout(timeout)
      reminders.forEach(timer => clearTimeout(timer))
    }
    const offer = async (port: number) => {
      for (const delay of [1300, 3500]) {
        reminders.push(setTimeout(() => {
          if (!control.signal.aborted) { void send(peer, 'offer', ticket, endpoint, port).catch(() => {}) }
        }, delay))
      }
      await send(peer, 'offer', ticket, endpoint, port)
    }
    try {
      const options = {
        signal: control.signal, automatic: true,
        onProgress: ({ phase }: { phase: string }) => {
          if (phase === 'comparing') {
            stopOffering()
            showStatus('syncLan', { phase: 'running' })
          }
        },
        onConfirm: async () => false, onInvite: () => {},
      }
      const report: SyncReport = await perform(options, async (session, result) =>
        (await import('./lan.js')).exchange(session, options, result, undefined, {
          device: peer.device, ticket,
          offer: host ? offer : undefined,
          target: host ? undefined : endpoint,
        }))
      if (stopped) { return }
      peer.sent = version
      peer.remote = ticket
      noteSync('syncLan', report)
      if (report.received) {
        received()
        if (peers.length > 1) { changed() }
      }
    } catch (error) {
      if (stopped) { return }
      const code = syncErrorCode(error)
      showStatus('syncLan', code === 'SYNC_BUSY' || code === 'SYNC_CLOSED'
        ? { phase: 'waiting' } : { error: code })
    } finally {
      stopOffering()
      controller = undefined
      running = undefined
      if (!stopped && version !== epoch) { schedule(afterEdit) }
    }
  }

  const handle = async ({ address, port, data }: Partial<Beacon>) => {
    if (!data || !address || !port || !validEndpoint(address, port) || data.length > 512 ||
      running || stopped || !available()) { return }
    for (const peer of peers) {
      let message: unknown
      try {
        message = JSON.parse(decode(await unseal(peer.key, data, purpose)))
      } catch { continue }
      if (!isObject(message) || !hexId(message.ticket) || !hexId(message.nonce) || stopped || !available()) { return }
      if (!rememberNonce(peer.device.id + ':' + message.nonce)) { return }
      const { ticket, type } = message
      if (type === 'wake' && !peer.device.host) {
        await send(peer, 'knock', epoch, { address, port })
      } else if (type === 'knock' && peer.device.host) {
        if (peer.sent === epoch && peer.remote === ticket) { return }
        if (Date.now() - (peer.offerAt ?? 0) < 3000) { return }
        peer.offerAt = Date.now()
        running = connect(peer, ticket, { address, port })
      } else if (type === 'offer' && !peer.device.host && ticket === peer.knock &&
        typeof message.port === 'number' && validEndpoint(address, message.port)) {
        // An edit while waiting for the reply must not invalidate an outstanding knock.
        peer.knock = undefined
        running = connect(peer, ticket, { address, port: message.port })
      }
      return
    }
  }

  const schedule = (ms: number) => {
    clearTimeout(timer)
    if (!stopped) { timer = setTimeout(() => { void announce() }, ms) }
  }
  const changed = () => {
    epoch = randomId()
    retries = 1
    if (connected) { schedule(afterEdit) }
  }
  const announce = async () => {
    if (stopped || !connected) { return }
    const version = epoch
    try {
      if (!running && available()) {
        for (const peer of peers) {
          if (peer.device.host && peer.sent === epoch) { continue }
          await send(peer, peer.device.host ? 'wake' : 'knock', epoch)
        }
      }
    } catch {
      if (!stopped) { showStatus('syncLan', { error: 'SYNC_NETWORK' }) }
    } finally {
      // Don't overwrite a new edit's timer. Retry a missed first announcement
      // once before resuming the low-frequency discovery interval.
      if (version === epoch && connected) {
        const retry = retries > 0 && peers.some(peer => peer.sent !== epoch)
        if (retry) { retries-- }
        schedule(retry ? afterEdit : heartbeat)
      }
    }
  }

  const watch = async () => {
    try {
      const devices = await trustedDevices()
      if (stopped || !devices.length) { return }
      peers = await Promise.all(devices.map(async device => ({ device, key: await aesKey(binary(device.key)) })))
      if (stopped) { return }
      await bridge.discover({ id })
      if (stopped) { await close(); return }
      connected = true
      showStatus('syncLan', { phase: 'waiting' })
      schedule(250)
      while (!stopped) {
        const packet = await bridge.nextBeacon({ id })
        if (!stopped) { await handle(packet) }
      }
    } catch (error) {
      connected = false
      if (stopped) { return }
      const code = syncErrorCode(error)
      showStatus('syncLan', { error: code })
      await close()
      clearTimeout(timer)
      if (!stopped && code !== 'SYNC_PERMISSION' && code !== 'SYNC_SECRET') {
        timer = setTimeout(() => { void watch() }, heartbeat)
      }
    }
  }
  void watch()
  return {
    changed,
    async stop() {
      stopped = true
      clearTimeout(timer)
      controller?.abort()
      peers = []
      await Promise.all([close(), running])
    },
  }
}
