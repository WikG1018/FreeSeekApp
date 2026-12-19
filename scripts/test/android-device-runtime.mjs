import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { strFromU8, unzipSync } from 'fflate'

// The caller forwards a debug test WebView. This test touches only its synthetic job.
const [endpoint, file, outputDir] = process.argv.slice(2)
const jobFile = file && !file.startsWith('--') ? file : undefined
const pages = await (await fetch(new URL('/json/list', endpoint))).json()
const ws = new WebSocket(
  pages.find((t) => t.type === 'page' && t.url.startsWith('https://localhost')).webSocketDebuggerUrl
)
await new Promise((resolve, reject) => {
  ws.onopen = resolve
  ws.onerror = reject
})
let seq = 0
const pending = new Map()
ws.onmessage = ({ data }) => {
  const r = JSON.parse(data)
  if (r.id && pending.has(r.id)) {
    const { resolve, reject } = pending.get(r.id)
    pending.delete(r.id)
    if (r.error || r.result.exceptionDetails)
      reject(Error(JSON.stringify(r.error || r.result.exceptionDetails)))
    else resolve(r.result.result.value)
  }
}
const evaluate = (expression) =>
  new Promise((resolve, reject) => {
    pending.set(++seq, { resolve, reject })
    ws.send(
      JSON.stringify({
        id: seq,
        method: 'Runtime.evaluate',
        params: { expression, awaitPromise: true, returnByValue: true },
      })
    )
  })
const invoke = (method, args = {}) =>
  evaluate(
    'window.Capacitor.nativePromise("DeviceRuntime",' +
      JSON.stringify(method) +
      ',' +
      JSON.stringify(args) +
      ')'
  )
const id = 'test-' + randomUUID()
const started = Date.now()
try {
  const info = await invoke('status')
  console.log(JSON.stringify(info))
  if (file === '--choose') {
    await invoke('choosePackage')
  } else if (file === '--install') {
    await invoke('install')
  } else if (file === '--dependencies') {
    assert.ok(info.installed)
    for (const spec of [
      { manager: 'npm', name: 'is-number', version: '7.0.0' },
      { manager: 'pip', name: 'six', version: '1.17.0' },
    ]) {
      const downloaded = await invoke('dependency', { ...spec, network: true })
      const cached = await invoke('dependency', { ...spec, network: false })
      assert.ok(cached.cached)
      assert.equal(cached.name, downloaded.name)
      console.log(spec.manager, cached.name, 'verified offline cache')
    }
  } else if (jobFile) {
    assert.ok(info.installed)
    assert.equal((await invoke('job', { id })).state, 'new')
    assert.equal((await invoke('checkConnection')).connected, true)
    const input = await readFile(jobFile)
    for (let i = 0; i < input.length; i += 49152)
      await invoke('chunk', {
        id,
        offset: i,
        data: input.subarray(i, i + 49152).toString('base64'),
      })
    const submit = await invoke('submit', { id })
    assert.ok(['starting', 'running', 'done'].includes(submit.state), submit.state)
    assert.ok(['starting', 'running', 'done'].includes((await invoke('submit', { id })).state))
    let result, stage, output
    let lastProgress = Date.now()
    do {
      await new Promise((r) => setTimeout(r, 500))
      result = await invoke('job', { id })
      if (result.stage !== stage) {
        stage = result.stage
        lastProgress = Date.now()
        if (stage) console.log(stage, lastProgress - started, 'ms')
      }
      if (result.output !== output) {
        output = result.output
        lastProgress = Date.now()
      }
    } while (
      ['starting', 'running'].includes(result.state) &&
      Date.now() - lastProgress < 330000 &&
      Date.now() - started < 900000
    )
    assert.equal(result.state, 'done')
    const payload = await evaluate(
      '(async()=>{const r=await fetch(window.Capacitor.convertFileSrc(' +
        JSON.stringify(result.path) +
        '));return await new Promise((ok,fail)=>{const f=new FileReader();f.onload=()=>ok(f.result.split(",")[1]);f.onerror=fail;r.blob().then(b=>f.readAsDataURL(b),fail)})})()'
    )
    const entries = unzipSync(Buffer.from(payload, 'base64'))
    const data = JSON.parse(strFromU8(entries['result.json']))
    assert.equal(data.exitCode, 0, data.output)
    if (data.receipt) {
      assert.equal(data.receipt.differenceCents, 60000)
      assert.deepEqual(
        data.receipt.sources.map((source) => source.cents),
        [800000, 860000]
      )
      assert.ok(data.receipt.sources.every((source) => source.controlVerified))
      assert.equal(Object.keys(entries).length, 5)
      for (const [extension, sha256] of Object.entries(data.receipt.outputs)) {
        const name = Object.keys(entries).find((name) => name.endsWith('.' + extension))
        assert.ok(name)
        assert.equal(createHash('sha256').update(entries[name]).digest('hex'), sha256)
      }
    } else {
      assert.equal(data.assertions, 1, data.output)
    }
    if (outputDir) {
      await mkdir(outputDir, { recursive: true })
      for (const [name, bytes] of Object.entries(entries)) {
        assert.match(name, /^[^/\\]+$/)
        await writeFile(join(outputDir, name), bytes)
      }
    }
    console.log('verified', Date.now() - started, 'ms', Object.keys(entries).length, 'entries')
  }
} finally {
  if (jobFile) await invoke('release', { id, cancel: true }).catch(() => {})
  ws.close()
}
