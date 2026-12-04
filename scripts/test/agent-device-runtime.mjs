import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { chromium } from 'playwright'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'

const assets = path.resolve('android/runtime/build/guest-v1')
const operation = process.argv[2] ?? 'python'
assert.ok(['python', 'node'].includes(operation), 'Specify python or node')
const entry = operation === 'node' ? 'test.mjs' : 'test_example.py'
const source =
  operation === 'node'
    ? "import test from 'node:test'; import assert from 'node:assert/strict'; import { value } from './value.mjs'; test('value',()=>assert.equal(value,42))"
    : 'import unittest\nfrom value import value\nclass Check(unittest.TestCase):\n def test_value(self): self.assertEqual(value,42)\n'
const input = process.argv[3]
  ? await readFile(process.argv[3])
  : zipSync({
      'request.json': strToU8(JSON.stringify({ operation, entry, tests: true })),
      ['project/' + entry]: strToU8(source),
      'project/value.py': strToU8('value = 42'),
      'project/value.mjs': strToU8('export const value = 42'),
    })
if (process.env.FREESEEK_GUEST_TEST_ZIP) {
  await writeFile(process.env.FREESEEK_GUEST_TEST_ZIP, input)
}
const web = createServer(async (req, res) => {
  const n = (req.url ?? '/').split('?')[0].slice(1)
  if (!n || n.includes('..') || !/^[\w./-]+$/.test(n)) {
    res.writeHead(404).end()
    return
  }
  try {
    const b = n === 'request.zip' ? input : await readFile(path.join(assets, n))
    res.writeHead(200, {
      'Content-Type': n.endsWith('.js')
        ? 'application/javascript'
        : n.endsWith('.wasm')
          ? 'application/wasm'
          : n.endsWith('.html')
            ? 'text/html'
            : 'application/octet-stream',
      'Content-Length': b.length,
    })
    res.end(b)
  } catch {
    console.error('unavailable asset', n)
    res.writeHead(404).end()
  }
})
await new Promise((resolve) => web.listen(0, '127.0.0.1', resolve))
const browser = await chromium.launch({ headless: true })
try {
  const page = await browser.newPage()
  const output = []
  const start = Date.now()
  const result = new Promise((resolve, reject) => {
    page.on('pageerror', reject)
    page.on('crash', () => reject(Error('guest renderer exited')))
    page
      .exposeFunction('recordGuest', ({ op, args }) => {
        if (op === 'trace') {
          if (process.env.FREESEEK_GUEST_TRACE) console.log(args[0])
          return
        }
        if (op === 'write') output.push(Buffer.from(args[1], 'base64'))
        if (op === 'phase') console.log(args[0], Date.now() - start)
        if (op === 'log' && process.env.FREESEEK_GUEST_TRACE) console.log(args[0])
        if (op === 'done') resolve(unzipSync(Buffer.concat(output)))
        if (op === 'fail') reject(Error(String(args[0])))
      })
      .catch(reject)
  })
  await page.addInitScript((operation) => {
    window.FreeSeekJob = Object.fromEntries(
      ['trace', 'phase', 'log', 'write', 'done', 'fail'].map((op) => [
        op,
        (...args) => window.recordGuest({ op, args }),
      ])
    )
    window.FreeSeekJob.operation = () => operation
  }, operation)
  await page.goto('http://127.0.0.1:' + web.address().port + '/index.html')
  const timer = setTimeout(
    () => void browser.close(),
    Number(process.env.FREESEEK_GUEST_TEST_TIMEOUT) || 420000
  )
  try {
    const packed = await result
    const receipt = JSON.parse(strFromU8(packed['result.json']))
    assert.equal(receipt.exitCode, 0, receipt.output)
    assert.equal(receipt.assertions, 1, receipt.output)
    console.log(operation, 'verified', Date.now() - start, 'ms')
  } finally {
    clearTimeout(timer)
  }
} finally {
  await browser.close()
  web.closeAllConnections()
  web.close()
}
