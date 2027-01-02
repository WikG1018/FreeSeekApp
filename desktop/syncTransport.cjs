const { once } = require('node:events')
const https = require('node:https')
const net = require('node:net')
const os = require('node:os')
const { TextDecoder } = require('node:util')
const discovery = require('./syncDiscovery.cjs')

const DAV_LIMIT = 4 * 1024 * 1024
const FRAME_LIMIT = 512 * 1024
const IDLE_MS = 120_000
const modes = [
  'dav',
  'listen',
  'accept',
  'connect',
  'send',
  'receive',
  'close',
  'discover',
  'nextBeacon',
  'beacon',
  'saveSecret',
  'hasSecret',
  'readSecret',
  'clearSecret',
]
const failure = (code) => Object.assign(new Error(code), { code })
const invalid = () => {
  throw failure('SYNC_INVALID')
}
const isId = (id) => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id)
const etag = (s) => typeof s === 'string' && /^"[\x21\x23-\x7e]{0,512}"$/.test(s)
const hasControl = (s) => /[^\x20-\x7e\u0080-\uffff]/.test(s)
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const text = (bytes) => {
  try {
    return utf8.decode(bytes)
  } catch {
    throw failure('SYNC_PROTOCOL')
  }
}
const privateIp = (ip) =>
  typeof ip === 'string' &&
  net.isIPv4(ip) &&
  /^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/.test(ip)

const virtualAdapter =
  /virtual|vmware|vbox|hyper-v|vethernet|tun\d*|tap\d*|wintun|utun|vpn|tailscale|zerotier|wireguard|docker|clash|mihomo|sing-box|loopback|npcap|radmin/i

const localAddress = (interfaces = os.networkInterfaces()) => {
  // Bind one LAN interface, never a wildcard or an adapter used for a VPN/VM.
  const entries = Object.entries(interfaces)
    .filter(([name]) => !virtualAdapter.test(name))
    .sort(([a], [b]) => Number(/wi-?fi|wlan|无线/i.test(b)) - Number(/wi-?fi|wlan|无线/i.test(a)))
  for (const [, addresses] of entries) {
    const address = addresses?.find((item) => !item.internal && privateIp(item.address))
    if (address) {
      return address.address
    }
  }
  throw failure('SYNC_NO_LAN')
}

const planDav = ({ baseUrl, username, password, method, name, data, condition }) => {
  if (
    typeof baseUrl !== 'string' ||
    baseUrl.length > 2048 ||
    !/^https:\/\/[^/?#\\]/i.test(baseUrl) ||
    hasControl(baseUrl) ||
    /[\\?#]|%(?:2f|5c|00)/i.test(baseUrl) ||
    baseUrl.trim() !== baseUrl ||
    /^https:\/\/[^/]*@/i.test(baseUrl) ||
    typeof username !== 'string' ||
    !username ||
    username.length > 512 ||
    username.includes(':') ||
    hasControl(username) ||
    typeof password !== 'string' ||
    !password ||
    password.length > 8192 ||
    hasControl(password) ||
    !['MKCOL', 'PROPFIND', 'GET', 'PUT'].includes(method)
  ) {
    invalid()
  }
  let root
  try {
    root = new URL(baseUrl)
  } catch {
    invalid()
  }
  if (!root.hostname || root.username || root.password || root.port === '0') {
    invalid()
  }
  if (method === 'GET' || method === 'PUT') {
    if (typeof name !== 'string' || !/^(?:[a-f0-9]{32}|data\/[a-f0-9]{64})\.fs$/.test(name)) {
      invalid()
    }
  } else if (name !== undefined) {
    invalid()
  }
  const headers = {
    Authorization: 'Basic ' + Buffer.from(username + ':' + password).toString('base64'),
    'Accept-Encoding': 'identity',
    'Cache-Control': 'no-store',
  }
  let body
  if (method === 'PUT') {
    if (typeof data !== 'string' || !data || /[^\x20-\x7e\t\r\n]/.test(data)) {
      invalid()
    }
    if (data.length > DAV_LIMIT) {
      throw failure('SYNC_TOO_LARGE')
    }
    if (condition === '*') {
      headers['If-None-Match'] = '*'
    } else if (condition !== undefined) {
      if (!etag(condition)) {
        invalid()
      }
      headers['If-Match'] = condition
    }
    headers['Content-Type'] = 'application/octet-stream'
    body = data
  } else {
    if (condition !== undefined || data !== undefined) {
      invalid()
    }
    if (method === 'PROPFIND') {
      headers.Depth = '1'
      headers['Content-Type'] = 'application/xml; charset=utf-8'
      body =
        '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:getetag/><d:getcontentlength/></d:prop></d:propfind>'
    }
  }
  if (body !== undefined || method === 'MKCOL') {
    headers['Content-Length'] = body?.length ?? 0
  }
  const base = root.href.replace(/\/+$/, '') + '/FreeSeekSync/'
  const urls = (method === 'MKCOL' ? ['', 'v1/', 'v1/data/'] : ['v1/' + (name ?? '')]).map(
    (path) => new URL(base + path)
  )
  return { urls, method, headers, body }
}

// The transport has no cookie store, redirect support, or user-supplied headers.
const davRequest = (url, { method, headers, body }, signal) =>
  new Promise((resolve, reject) => {
    const req = https.request(url, { method, headers, agent: false, signal }, (res) => {
      const status = res.statusCode
      const result = { status }
      const tag = res.headers.etag
      if (etag(tag)) {
        result.etag = tag
      }
      res.once('error', () => reject(failure('SYNC_NETWORK')))
      if (!['GET', 'PROPFIND'].includes(method) || status < 200 || status >= 300) {
        resolve(result)
        res.destroy()
        return
      }
      if (res.headers['content-encoding'] && res.headers['content-encoding'] !== 'identity') {
        reject(failure('SYNC_PROTOCOL'))
        res.destroy()
        return
      }
      if (Number(res.headers['content-length']) > DAV_LIMIT) {
        reject(failure('SYNC_TOO_LARGE'))
        res.destroy()
        return
      }
      const chunks = []
      let total = 0
      res.on('data', (chunk) => {
        total += chunk.length
        if (total > DAV_LIMIT) {
          reject(failure('SYNC_TOO_LARGE'))
          res.destroy()
        } else {
          chunks.push(chunk)
        }
      })
      res.once('end', () => {
        if (!res.complete) {
          return reject(failure('SYNC_NETWORK'))
        }
        try {
          resolve({ ...result, data: text(Buffer.concat(chunks, total)) })
        } catch (error) {
          reject(error)
        }
      })
    })
    req.once('error', () => reject(failure('SYNC_NETWORK')))
    req.end(body)
  })

const readBytes = async (socket, size, signal) => {
  const buffer = Buffer.allocUnsafe(size)
  let offset = 0
  while (offset < size) {
    signal.throwIfAborted()
    // Consume partial reads before re-arming 'readable', including split headers.
    const chunk = socket.read(Math.min(size - offset, socket.readableLength || 1))
    if (chunk) {
      offset += chunk.copy(buffer, offset)
      continue
    }
    if (socket.readableEnded || socket.destroyed) {
      throw failure('SYNC_CLOSED')
    }
    await once(socket, 'readable', { signal })
  }
  return buffer
}

// Network state exists only between explicit renderer calls. Every operation owns
// its cancellation signal, sockets and idle timer; no listener runs at startup.
const createSyncTransport = ({
  address = localAddress,
  tcp = net,
  dav = davRequest,
  secrets,
  peers,
  udp,
} = {}) => {
  const active = new Map()
  let nearby
  const stopDiscovery = () => {
    nearby?.channel.close()
    nearby = undefined
  }
  const stop = (task, code = 'SYNC_CLOSED') => {
    if (task.signal.aborted) {
      return
    }
    active.delete(task.id)
    clearTimeout(task.timer)
    task.controller.abort(failure(code))
    task.server?.close()
    task.socket?.destroy()
  }
  const reset = (task, ms = IDLE_MS) => {
    if (task.signal.aborted) {
      return
    }
    clearTimeout(task.timer)
    task.timer = setTimeout(() => stop(task, 'SYNC_TIMEOUT'), ms)
    task.timer.unref()
  }
  const start = (id, kind) => {
    if (
      active.has(id) ||
      active.size >= 5 ||
      (kind !== 'dav' && [...active.values()].some((t) => t.kind !== 'dav'))
    ) {
      throw failure('SYNC_BUSY')
    }
    const controller = new AbortController()
    const task = { id, kind, controller, signal: controller.signal }
    active.set(id, task)
    reset(task, kind === 'dav' ? 60_000 : IDLE_MS)
    return task
  }
  const attach = (task, socket) => {
    task.socket = socket
    socket.setNoDelay(true)
    socket.on('error', () => stop(task, 'SYNC_NETWORK'))
    socket.once('close', () => stop(task))
  }
  const call = async (method, options = {}) => {
    if (!modes.includes(method) || !options || typeof options !== 'object') {
      invalid()
    }
    if (['saveSecret', 'hasSecret', 'readSecret', 'clearSecret'].includes(method)) {
      try {
        return await (options.slot === 'peers' ? peers : secrets)[method](options)
      } catch {
        throw failure('SYNC_SECRET')
      }
    }
    const { id, data, port } = options
    if (!isId(id)) {
      invalid()
    }
    let task = active.get(id)
    if (method === 'close') {
      if (nearby?.id === id) stopDiscovery()
      if (task) {
        stop(task)
      }
      return
    }
    if (method === 'discover') {
      if (nearby) throw failure('SYNC_BUSY')
      const channel = discovery(address(), privateIp, failure, udp)
      nearby = { id, channel }
      try {
        await channel.open()
      } catch (error) {
        if (nearby?.id === id) stopDiscovery()
        throw error
      }
      return
    }
    if (method === 'nextBeacon' || method === 'beacon') {
      if (nearby?.id !== id) throw failure('SYNC_CLOSED')
      return method === 'beacon' ? nearby.channel.send(options) : nearby.channel.next()
    }
    if (method === 'dav') {
      const plan = planDav(options)
      task = start(id, 'dav')
      try {
        for (const url of plan.urls) {
          task.signal.throwIfAborted()
          const result = await dav(url, plan, task.signal)
          if (plan.method !== 'MKCOL' || ![200, 201, 204, 405].includes(result.status)) {
            return result
          }
        }
        return { status: 200 }
      } catch (error) {
        throw task.signal.reason ?? error
      } finally {
        stop(task)
      }
    }
    if (method === 'listen' || method === 'connect') {
      if (
        method === 'connect' &&
        (!privateIp(options.address) || !Number.isInteger(port) || port < 1024 || port > 65535)
      ) {
        invalid()
      }
      task = start(id, method)
      try {
        const local = address()
        if (method === 'listen') {
          const server = (task.server = tcp.createServer((socket) => {
            if (task.socket || task.signal.aborted || !privateIp(socket.remoteAddress)) {
              socket.destroy()
              return
            }
            attach(task, socket)
            server.close()
            task.server = null
            task.accept?.()
          }))
          server.on('error', () => stop(task, 'SYNC_NETWORK'))
          const ready = once(server, 'listening', { signal: task.signal })
          server.listen({ host: local, port: 0, backlog: 1, exclusive: true, signal: task.signal })
          await ready
          return { address: local, port: server.address().port }
        }
        reset(task, 15_000)
        const socket = tcp.createConnection({
          host: options.address,
          port,
          localAddress: local,
          family: 4,
        })
        attach(task, socket)
        await once(socket, 'connect', { signal: task.signal })
        task.ready = true
        reset(task)
        return
      } catch (error) {
        const cause = task.signal.reason ?? error
        stop(task)
        throw cause
      }
    }
    if (!task || task.kind === 'dav') {
      throw failure('SYNC_CLOSED')
    }
    if (method === 'accept') {
      if (task.kind !== 'listen' || task.ready || task.accept) {
        invalid()
      }
      if (!task.socket) {
        await new Promise((resolve, reject) => {
          const cancel = () => reject(task.signal.reason)
          task.signal.addEventListener('abort', cancel, { once: true })
          task.accept = () => {
            task.signal.removeEventListener('abort', cancel)
            resolve()
          }
        })
      }
      task.signal.throwIfAborted()
      task.ready = true
      reset(task)
      return
    }
    if (!task.ready) {
      throw failure('SYNC_CLOSED')
    }
    if (task[method]) {
      throw failure('SYNC_BUSY')
    }
    task[method] = true
    try {
      if (method === 'send') {
        if (typeof data !== 'string' || !data) {
          invalid()
        }
        const size = Buffer.byteLength(data)
        if (size > FRAME_LIMIT) {
          throw failure('SYNC_TOO_LARGE')
        }
        const frame = Buffer.allocUnsafe(4 + size)
        frame.writeUInt32BE(size, 0)
        frame.write(data, 4, size)
        await new Promise((resolve, reject) => {
          task.socket.write(frame, (error) => (error ? reject(error) : resolve()))
        })
        task.signal.throwIfAborted()
        reset(task)
        return
      }
      const header = await readBytes(task.socket, 4, task.signal)
      const size = header.readUInt32BE(0)
      if (!size) {
        throw failure('SYNC_PROTOCOL')
      }
      if (size > FRAME_LIMIT) {
        throw failure('SYNC_TOO_LARGE')
      }
      const bytes = await readBytes(task.socket, size, task.signal)
      reset(task)
      return { data: text(bytes) }
    } catch (error) {
      const cause = task.signal.reason ?? error
      stop(task)
      throw cause
    } finally {
      task[method] = false
    }
  }
  return {
    async call(method, options) {
      try {
        return await call(method, options)
      } catch (error) {
        if (
          error instanceof Error &&
          error.message === error.code &&
          /^SYNC_[A-Z_]+$/.test(error.code)
        ) {
          throw error
        }
        throw failure('SYNC_NETWORK')
      }
    },
    closeAll() {
      stopDiscovery()
      for (const task of active.values()) {
        stop(task)
      }
    },
  }
}

const createSecretStore = (directory, storage, paired = false) => {
  const fs = require('node:fs/promises')
  const file = require('node:path').join(directory, paired ? 'sync-devices.bin' : 'sync-credentials.bin')
  const stage = file + '.new'
  const prefix = paired ? 'freeseek-peers:v1:' : 'freeseek-sync:v1:'
  let queue = Promise.resolve()
  const serial = (operation) => (options) => {
    const result = queue.then(() => operation(options))
    queue = result.catch(() => {})
    return result
  }
  const requireEncryption = async () => {
    if (
      !(await storage.isAsyncEncryptionAvailable()) ||
      (process.platform === 'linux' &&
        ['basic_text', 'unknown'].includes(storage.getSelectedStorageBackend()))
    ) {
      throw failure('SYNC_SECRET')
    }
  }
  return {
    saveSecret: serial(async ({ value }) => {
      if (typeof value !== 'string' || !value || Buffer.byteLength(value) > 32 * 1024) {
        invalid()
      }
      await requireEncryption()
      const bytes = await storage.encryptStringAsync(prefix + value)
      if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > 64 * 1024) {
        throw failure('SYNC_SECRET')
      }
      await fs.rm(stage, { force: true })
      try {
        await fs.writeFile(stage, bytes, { flag: 'wx', mode: 0o600, flush: true })
        await fs.rename(stage, file)
      } finally {
        await fs.rm(stage, { force: true })
      }
    }),
    hasSecret: serial(async () => {
      try {
        await fs.lstat(file)
        return { present: true }
      } catch (error) {
        if (error.code === 'ENOENT') return { present: false }
        throw error
      }
    }),
    readSecret: serial(async () => {
      let stat
      try {
        stat = await fs.lstat(file)
      } catch (error) {
        if (error.code === 'ENOENT') {
          return {}
        }
        throw error
      }
      if (!stat.isFile() || !stat.size || stat.size > 64 * 1024) {
        throw failure('SYNC_SECRET')
      }
      await requireEncryption()
      const { result } = await storage.decryptStringAsync(await fs.readFile(file))
      if (!result.startsWith(prefix)) {
        throw failure('SYNC_SECRET')
      }
      return { value: result.slice(prefix.length) }
    }),
    clearSecret: serial(async () => {
      await fs.rm(file, { force: true })
      await fs.rm(stage, { force: true })
    }),
  }
}

const registerSyncTransport = (isMainFrame) => {
  const { app, ipcMain, safeStorage } = require('electron')
  const transport = createSyncTransport({
    secrets: createSecretStore(app.getPath('userData'), safeStorage),
    peers: createSecretStore(app.getPath('userData'), safeStorage, true),
  })
  const watched = new WeakSet()
  app.on('before-quit', transport.closeAll)
  for (const method of modes) {
    ipcMain.handle('freeseek:sync:' + method, async (event, options) => {
      if (!isMainFrame(event)) {
        return { error: 'SYNC_INVALID' }
      }
      if (!watched.has(event.sender)) {
        watched.add(event.sender)
        event.sender.once('destroyed', transport.closeAll)
        event.sender.on('render-process-gone', transport.closeAll)
        event.sender.on('did-start-navigation', (details) => {
          if (details.isMainFrame && !details.isSameDocument) {
            transport.closeAll()
          }
        })
      }
      try {
        return { value: await transport.call(method, options) }
      } catch (error) {
        return { error: error.code }
      }
    })
  }
}

module.exports = { registerSyncTransport, createSyncTransport, createSecretStore, planDav, localAddress }
