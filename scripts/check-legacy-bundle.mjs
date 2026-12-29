import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parse } from 'acorn'

// 对最终产物（含第三方依赖和懒加载包）检查，避免只转换 src 后旧机仍报语法错误。
for (const name of ['CHANGELOG.md', 'CHANGELOG.en.md']) {
  // Only inspect release notes. API billing information belongs in the product documentation.
  const notes = await readFile(resolve(name), 'utf8')
  assert.doesNotMatch(notes, /打赏|赞赏|收款码|彩蛋|买杯咖啡|donat(?:e|ing|ion)|buy me a coffee|tip jar|easter egg/i,
    name + ' contains private release-note content')
}
const root = resolve('dist')
const page = (await readFile(resolve(root, 'index.html'), 'utf8')).replace(/\r\n?/g, '\n')
const tags = [...page.matchAll(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"\s*\/?>/gi)]
assert.equal(tags.length, 1, 'production CSP missing or duplicated')
assert.ok(tags[0].index < page.search(/<script\b/i), 'CSP must precede the bootstrap')
const scripts = tags[0][1].split('; ').find((rule) => rule.startsWith('script-src '))?.split(' ')
assert.ok(scripts?.includes("'self'") && scripts.includes("'wasm-unsafe-eval'"))
assert.ok(!scripts.includes("'unsafe-inline'") && !scripts.includes("'unsafe-eval'"))
for (const [, attrs, source] of page.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
  if (/\bsrc\s*=/i.test(attrs)) continue
  assert.ok(scripts.includes("'sha256-" + createHash('sha256').update(source).digest('base64') + "'"),
    'A startup script would be blocked')
}
const sidecar = resolve(root, 'static/pdfjs')
let count = 0
let modern = 0
async function inspect(directory) {
  for (const file of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, file.name)
    if (file.isDirectory()) {
      await inspect(path)
    } else if (directory.startsWith(sidecar) && /\.[cm]?js$/.test(file.name)) {
      // Loaded through the document viewer only. Android PDF preview uses the native renderer.
      parse(await readFile(path, 'utf8'), { ecmaVersion: 'latest', sourceType: 'module' })
      modern++
    } else if (file.name.endsWith('.js')) {
      const source = await readFile(path, 'utf8')
      if (/file:\/\/\/[^"'\s]*\/node_modules\//i.test(source)) {
        throw new Error('Build-time dependency URL found in ' + file.name)
      }
      try {
        parse(source, { ecmaVersion: 2019, sourceType: 'script' })
      } catch (error) {
        throw new Error(`Legacy JavaScript parse failed: ${path}`, { cause: error })
      }
      count++
    }
  }
}
await inspect(root)
const html = await readFile(resolve(root, 'index.html'), 'utf8')
for (const match of html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)) {
  if (match[1].trim()) {
    parse(match[1], { ecmaVersion: 5, sourceType: 'script' })
  }
}
console.log(
  `legacy syntax: ${count} JavaScript bundles pass ES2019; inline startup guard passes ES5; ${modern} lazy PDF modules checked separately`
)
