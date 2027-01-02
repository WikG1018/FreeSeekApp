const assert = require('node:assert/strict')
const { test } = require('node:test')
const { EventEmitter, once } = require('node:events')
const { PassThrough } = require('node:stream')
const fs = require('node:fs/promises')
const net = require('node:net')
const https = require('node:https')
const os = require('node:os')
const path = require('node:path')
const {
  createSyncTransport,
  createSecretStore,
  planDav,
  localAddress,
} = require('../../desktop/syncTransport.cjs')

const id = 'a'.repeat(32)
const base = {
  id,
  baseUrl: 'https://storage.example.test:8443/dav/user/',
  username: 'test-account',
  password: 'test-password',
}
const name = 'data/' + '0'.repeat(64) + '.fs'
const index = id + '.fs'
const fault = (code) => ({ code, message: code })

test('only names inside the fixed versioned DAV directory are exposed', () => {
  const plan = planDav({ ...base, method: 'MKCOL' })
  assert.deepEqual(
    plan.urls.map((u) => u.pathname),
    ['/dav/user/FreeSeekSync/', '/dav/user/FreeSeekSync/v1/', '/dav/user/FreeSeekSync/v1/data/']
  )
  assert.equal(
    plan.headers.Authorization,
    'Basic ' + Buffer.from(base.username + ':' + base.password).toString('base64')
  )
  const props = planDav({ ...base, method: 'PROPFIND' })
  assert.equal(props.headers.Depth, '1')
  assert.equal(props.urls[0].pathname, '/dav/user/FreeSeekSync/v1/')
  const put = planDav({ ...base, method: 'PUT', name, data: 'encrypted', condition: '*' })
  assert.equal(put.headers['If-None-Match'], '*')
  assert.equal(put.urls[0].pathname, '/dav/user/FreeSeekSync/v1/' + name)
  assert.equal(
    planDav({ ...base, name: index, method: 'PUT', data: 'x', condition: '"1"' }).headers[
      'If-Match'
    ],
    '"1"'
  )
  assert.equal(
    planDav({ ...base, baseUrl: 'https://192.168.0.2:9999/我的同步', name: index, method: 'GET' })
      .urls[0].hostname,
    '192.168.0.2'
  )
  for (const bad of [
    { method: 'DELETE' },
    { name: '../file.fs' },
    { name: 'data//a.fs' },
    { name: '/other' },
    { name: index + '?x' },
    { name: index.toUpperCase() },
    { name: 'data/' + index },
    { baseUrl: 'http://app.test' },
    { baseUrl: 'https://admin@app.test' },
    { baseUrl: 'https://app.test/?secret' },
    { baseUrl: 'https://app.test/#secret' },
    { baseUrl: 'https://app.test/a%2Fb' },
    { baseUrl: 'https:///app.test' },
    { username: 'guest:secret' },
    { password: 'x\r\nX:' },
    { condition: '"a"\n' },
    { method: 'PUT', data: '中文' },
    { method: 'PUT', data: 'x', condition: 'W/"tag"' },
    { method: 'PROPFIND' },
    { method: 'MKCOL' },
  ]) {
    assert.throws(() => planDav({ ...base, method: 'GET', name, ...bad }), fault('SYNC_INVALID'))
  }
  assert.throws(
    () => planDav({ ...base, method: 'PUT', name, data: 'x'.repeat(4194305) }),
    fault('SYNC_TOO_LARGE')
  )
})

test('DAV limits both streamed and declared sizes and never follows redirects or exposes error pages', async (t) => {
  const replies = [
    [405],
    [201],
    [204],
    [207, '<根/>'],
    [302, 'private HTML', { location: 'https://other.test' }],
    [404, 'error page'],
    [200, 'opaque', { etag: '"strong"' }],
    [200, '', { 'content-length': '4194305' }],
    [200, Buffer.alloc(4194305)],
    [200, Buffer.of(255)],
    [200, 'x', { 'content-encoding': 'gzip' }],
  ]
  const seen = []
  t.mock.method(https, 'request', (url, options, respond) => {
    assert.equal(url.origin, 'https://storage.example.test:8443')
    const req = new EventEmitter()
    req.end = (body) => {
      seen.push([url.pathname, options.method, body])
      const [statusCode, bytes = '', headers = {}] = replies.shift()
      const response = Object.assign(new PassThrough(), { statusCode, headers, complete: true })
      respond(response)
      response.end(bytes)
    }
    return req
  })
  const transport = createSyncTransport()
  const run = (options = { method: 'GET', name }) => transport.call('dav', { ...base, ...options })
  assert.deepEqual(await run({ method: 'MKCOL' }), { status: 200 })
  assert.deepEqual(await run({ method: 'PROPFIND' }), { status: 207, data: '<根/>' })
  assert.deepEqual(await run(), { status: 302 })
  assert.deepEqual(await run(), { status: 404 })
  assert.deepEqual(await run(), { status: 200, data: 'opaque', etag: '"strong"' })
  await assert.rejects(run(), fault('SYNC_TOO_LARGE'))
  await assert.rejects(run(), fault('SYNC_TOO_LARGE'))
  await assert.rejects(run(), fault('SYNC_PROTOCOL'))
  await assert.rejects(run(), fault('SYNC_PROTOCOL'))
  assert.equal(seen.length, 11)
  assert.equal(replies.length, 0)
})

test('closing an active DAV request cancels it and releases its id', async () => {
  let attempts = 0
  const dav = async (_url, _plan, signal) => {
    if (++attempts === 1) {
      await once(signal, 'abort')
    }
    signal.throwIfAborted()
    return { status: 200 }
  }
  const transport = createSyncTransport({ dav })
  const start = () => transport.call('dav', { ...base, method: 'MKCOL' })
  const pending = start()
  await assert.rejects(start(), fault('SYNC_BUSY'))
  await transport.call('close', { id })
  await assert.rejects(pending, fault('SYNC_CLOSED'))
  assert.deepEqual(await start(), { status: 200 })
  assert.equal(attempts, 4)
})

// Exercise real sockets locally. The bridge's address validation remains enabled.
const loopback = () =>
  createSyncTransport({
    address: () => '127.0.0.1',
    tcp: {
      createServer: (accept) =>
        net.createServer((socket) => {
          Object.defineProperty(socket, 'remoteAddress', { value: '192.168.0.2' })
          accept(socket)
        }),
      createConnection: (options) => net.createConnection({ ...options, host: '127.0.0.1' }),
    },
  })
const session = (t) => {
  const transport = loopback()
  t.after(transport.closeAll)
  return (method, options) => transport.call(method, { id, ...options })
}

test('paired devices exchange fragmented and consecutive UTF-8 frames on one connection', async (t) => {
  const host = session(t),
    guest = session(t)
  const { port } = await host('listen')
  const listening = host('accept')
  await guest('connect', { address: '192.168.0.1', port })
  await listening
  const received = host('receive')
  await assert.rejects(host('receive'), fault('SYNC_BUSY'))
  const size = 512 * 1024
  await guest('send', { data: 'a'.repeat(size) })
  await guest('send', { data: '第二包' })
  assert.equal((await received).data.length, size)
  assert.deepEqual(await host('receive'), { data: '第二包' })
  await host('send', { data: '{"ok":true}' })
  assert.deepEqual(await guest('receive'), { data: '{"ok":true}' })
  const cancelled = host('receive')
  await host('close')
  await assert.rejects(cancelled, fault('SYNC_CLOSED'))
  await host('close')
})

test('LAN rejects nonprivate and ambiguous addresses, busy listeners and oversize frames', async (t) => {
  const host = session(t)
  for (const address of [
    '0.0.0.0',
    'localhost',
    '127.0.0.1',
    '172.32.1.1',
    '10.01.02.03',
    '10.0.0.256',
    '192.169.1.2',
    '::1',
  ]) {
    await assert.rejects(host('connect', { address, port: 40000 }), fault('SYNC_INVALID'))
  }
  await assert.rejects(host('connect', { address: '10.1.1.2', port: 443 }), fault('SYNC_INVALID'))
  await assert.rejects(host('listen', { id: '../id' }), fault('SYNC_INVALID'))
  const { port } = await host('listen')
  await assert.rejects(host('listen', { id: 'b'.repeat(32) }), fault('SYNC_BUSY'))
  const socket = net.createConnection({ host: '127.0.0.1', port })
  t.after(() => socket.destroy())
  await host('accept')
  socket.write(Buffer.from([0, 8, 0, 1]))
  await assert.rejects(host('receive'), fault('SYNC_TOO_LARGE'))
  await host('listen')
  const waiting = host('accept')
  await host('close')
  await assert.rejects(waiting, fault('SYNC_CLOSED'))
})

test('encrypted credential slot serializes changes and refuses unavailable or unreadable storage', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'sync-secrets-'))
  const disk = path.join(directory, 'sync-credentials.bin')
  t.after(async () => {
    await fs.rm(disk, { force: true })
    await fs.rm(disk + '.new', { force: true })
    await fs.rmdir(directory)
  })
  const fake = {
    available: false,
    isAsyncEncryptionAvailable: async () => fake.available,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptStringAsync: async (value) => {
      fake.value = value
      return Buffer.from('opaque-test-bytes')
    },
    decryptStringAsync: async (cipher) => {
      if (cipher.toString() !== 'opaque-test-bytes') {
        throw new Error('unreadable')
      }
      return { result: fake.value }
    },
  }
  const transport = createSyncTransport({ secrets: createSecretStore(directory, fake) })
  const save = (value) => transport.call('saveSecret', { value })
  const read = () => transport.call('readSecret')
  const hasSecret = async () => (await transport.call('hasSecret')).present
  assert.equal(await hasSecret(), false)
  assert.deepEqual(await read(), {})
  await assert.rejects(save('synthetic'), fault('SYNC_SECRET'))
  assert.deepEqual(await fs.readdir(directory), [])
  fake.available = true
  await Promise.all([save('first'), save('second')])
  assert.deepEqual(await read(), { value: 'second' })
  assert.equal((await fs.readFile(disk)).toString(), 'opaque-test-bytes')
  await fs.writeFile(disk, 'bad')
  await assert.rejects(read(), fault('SYNC_SECRET'))
  assert.equal(await hasSecret(), true)
  await transport.call('clearSecret')
  assert.equal(await hasSecret(), false)
  assert.deepEqual(await read(), {})
})

test('LAN adapter selection skips common TUN and loopback virtual interfaces', () => {
  const virtual = {
    Clash: [{ address: '172.19.0.1', internal: false }],
    Mihomo: [{ address: '10.0.0.2', internal: false }],
    'sing-box': [{ address: '172.20.0.1', internal: false }],
    Wintun: [{ address: '10.1.0.2', internal: false }],
    'Npcap Loopback Adapter': [{ address: '192.168.56.1', internal: false }],
  }
  assert.throws(() => localAddress(virtual), fault('SYNC_NO_LAN'))
  const ethernet = { Ethernet: [{ address: '192.168.1.28', internal: false }] }
  assert.equal(localAddress({ ...virtual, ...ethernet }), '192.168.1.28')
  const ip = localAddress({
    ...virtual,
    ...ethernet,
    'Wi-Fi': [{ address: '192.168.1.42', internal: false }],
  })
  assert.equal(ip, '192.168.1.42')
})
