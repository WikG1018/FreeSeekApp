const dgram = require('node:dgram')
const { once } = require('node:events')

const group = '239.255.92.36'
const port = 45839
const valid = (data) => typeof data === 'string' && /^[a-zA-Z0-9+/.=]{56,512}$/.test(data)

// Only paired apps open this channel. It carries small encrypted rendezvous
// packets, never a chat, a pairing code, a device name or a stable identifier.
module.exports = function discovery(local, isPrivate, failure, udp = dgram) {
  const socket = udp.createSocket({ type: 'udp4', reuseAddr: true })
  let pending, closed = false, timer
  let budget = 32, since = Date.now()
  const close = () => {
    if (closed) return
    closed = true
    clearTimeout(timer)
    pending?.reject(failure('SYNC_CLOSED'))
    pending = null
    try { socket.close() } catch { /* ignore already-closed socket */ }
  }
  const reset = () => {
    clearTimeout(timer)
    timer = setTimeout(close, 90000)
    timer.unref()
  }
  const finish = (value) => {
    pending?.resolve(value)
    pending = null
  }
  socket.on('error', close)
  socket.on('message', (message, info) => {
    if (!pending || message.length > 512 || !isPrivate(info.address) || info.port < 1024) return
    if (Date.now() - since > 1000) {
      since = Date.now()
      budget = 32
    }
    if (budget <= 0) return
    const data = message.toString('latin1')
    if (!valid(data)) return
    budget--
    finish({ data, address: info.address, port: info.port })
  })
  return {
    close,
    async open() {
      const ready = once(socket, 'listening')
      socket.bind(port)
      await ready
      if (closed) throw failure('SYNC_CLOSED')
      socket.setMulticastInterface(local)
      socket.setMulticastTTL(1)
      socket.addMembership(group, local)
      reset()
    },
    async next() {
      if (closed) throw failure('SYNC_CLOSED')
      if (pending) throw failure('SYNC_BUSY')
      reset()
      let timeout
      return new Promise((resolve, reject) => {
        pending = { resolve, reject }
        timeout = setTimeout(() => finish({}), 30000)
      }).finally(() => clearTimeout(timeout))
    },
    async send({ data, address, port: target = port }) {
      if (closed) throw failure('SYNC_CLOSED')
      if (!valid(data) || (address !== undefined && !isPrivate(address)) ||
        !Number.isInteger(target) || target < 1024 || target > 65535 || (!address && target !== port)) {
        throw failure('SYNC_INVALID')
      }
      await new Promise((resolve, reject) => {
        socket.send(data, target, address ?? group, (error) => error ? reject(error) : resolve())
      })
    },
  }
}
