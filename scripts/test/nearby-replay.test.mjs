import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { build } from 'esbuild'

const require = createRequire(import.meta.url)

const loadNearbyHarness = async () => {
  const state = {
    sentBeacons: [],
    receivers: [],
    devices: [],
  }
  const result = await build({
    entryPoints: ['src/services/sync/nearby.ts', 'src/services/sync/common.ts'],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'node24',
    outdir: 'out',
    plugins: [
      {
        name: 'stub-sync-deps',
        setup(build) {
          build.onResolve({ filter: /^\.\/(devices|transport|index|signals|lan)\.js$/ }, (args) => ({
            path: args.path,
            namespace: 'stub',
          }))
          build.onLoad({ filter: /^\.\/devices\.js$/, namespace: 'stub' }, () => ({
            contents: 'export const trustedDevices = async () => globalThis.__nearbyHarness.devices',
          }))
          build.onLoad({ filter: /^\.\/transport\.js$/, namespace: 'stub' }, () => ({
            contents: `
              export const nativeSync = () => ({
                discover: async () => {},
                close: async () => {
                  const list = globalThis.__nearbyHarness.receivers.splice(0)
                  for (const resolve of list) resolve({})
                },
                beacon: async (args) => {
                  globalThis.__nearbyHarness.sentBeacons.push(args)
                },
                nextBeacon: async () => new Promise((resolve) => {
                  globalThis.__nearbyHarness.receivers.push(resolve)
                }),
              })
            `,
          }))
          build.onLoad({ filter: /^\.\/index\.js$/, namespace: 'stub' }, () => ({
            contents: `
              export const perform = async () => ({ sent: 0, received: 0 })
              export const syncErrorCode = () => 'SYNC_NETWORK'
            `,
          }))
          build.onLoad({ filter: /^\.\/signals\.js$/, namespace: 'stub' }, () => ({
            contents: 'export const noteSync = () => {}; export const showStatus = () => {}',
          }))
          build.onLoad({ filter: /^\.\/lan\.js$/, namespace: 'stub' }, () => ({
            contents: 'export const exchange = async () => ({ sent: 0, received: 0 })',
          }))
        },
      },
    ],
  })
  const loadFile = (suffix) => {
    const file = result.outputFiles.find((item) => item.path.endsWith(suffix))
    const mod = { exports: {} }
    new Function('exports', 'require', 'module', file.text)(mod.exports, require, mod)
    return mod.exports
  }
  return {
    state,
    nearby: loadFile('nearby.js'),
    common: loadFile('common.js'),
  }
}

const waitFor = async (predicate, timeoutMs = 2000) => {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error('Timed out waiting for condition')
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

test('startNearby drops replayed discovery beacons and beacons missing a valid nonce', async () => {
  const { state, nearby, common } = await loadNearbyHarness()
  const rawKey = new Uint8Array(32)
  crypto.getRandomValues(rawKey)
  const keyBase64 = common.base64(rawKey)
  const cryptoKey = await common.aesKey(rawKey)
  state.devices = [{ id: 'peer-host-1', key: keyBase64, host: false, name: 'Host' }]
  globalThis.__nearbyHarness = state

  const runner = nearby.startNearby({
    available: () => true,
    received: () => {},
  })
  try {
    await waitFor(() => state.receivers.length > 0)
    const deliver = async (payload) => {
      const data = await common.seal(
        cryptoKey,
        common.encoder.encode(JSON.stringify(payload)),
        'FreeSeek1/discovery'
      )
      await waitFor(() => state.receivers.length > 0)
      const resolve = state.receivers.shift()
      resolve({ address: '192.168.1.10', port: 45839, data })
      await waitFor(() => state.receivers.length > 0)
      return data
    }

    const initialCount = state.sentBeacons.length
    const validTicket = common.randomId()
    const validNonce = common.randomId()

    // 1. Missing nonce must be ignored.
    await deliver({ type: 'wake', ticket: validTicket })
    assert.equal(state.sentBeacons.length, initialCount)

    // 2. First valid wake with nonce produces a unicast knock reply.
    const capturedData = await deliver({ type: 'wake', ticket: validTicket, nonce: validNonce })
    await waitFor(() => state.sentBeacons.length === initialCount + 1)

    // 3. Replaying the exact same encrypted packet (same nonce) must be dropped.
    const replayResolve = state.receivers.shift()
    replayResolve({ address: '192.168.1.10', port: 45839, data: capturedData })
    await waitFor(() => state.receivers.length > 0)
    assert.equal(state.sentBeacons.length, initialCount + 1)

    // 4. A fresh wake with a new nonce must be accepted.
    await deliver({ type: 'wake', ticket: validTicket, nonce: common.randomId() })
    await waitFor(() => state.sentBeacons.length === initialCount + 2)
  } finally {
    await runner.stop()
    delete globalThis.__nearbyHarness
  }
})
