// Run on a Pages build. Resolve the public URLs locally, even with networking disabled.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve, sep, extname } from 'node:path'
import { chromium } from 'playwright'

const base = 'https://wikg1018.github.io/FreeSeekApp/'
const root = resolve('dist')
function local(url) {
  assert.ok(url.startsWith(base), url)
  const file = resolve(root, url.slice(base.length) + (url.endsWith('/') ? 'index.html' : ''))
  assert.ok(file.startsWith(root + sep), url)
  return file
}
const text = (name) => readFile(name, 'utf8')
const sitemap = await text(local(base + 'sitemap.xml'))
const urls = Array.from(sitemap.matchAll(/<loc>([^<]+)<\/loc>/g), (m) => m[1])
const about = base + 'about/',
  english = base + 'en/'
const languages = [
  'zh-CN',
  'en',
  'zh-TW',
  'ja',
  'ko',
  'es',
  'ru',
  'pt-BR',
  'fr',
  'de',
  'id',
  'vi',
  'ar',
]
const pathFor = (lang, slug = '') =>
  lang === 'zh-CN' ? (slug ? base + slug : about) : base + lang.toLowerCase() + '/' + slug
assert.equal(urls.length, 1 + languages.length * 6)
assert.equal(new Set(urls).size, urls.length)
for (const url of [base, ...languages.map((lang) => pathFor(lang))]) {
  assert.ok(urls.includes(url))
}
const cn = await text('README.md')
const en = await text('README.en.md')
const downloads = ['android', 'windows'].map((name, index) => {
  const line = cn.split(/\r?\n/).find((t) => t.startsWith('[' + name + '-download]: '))
  assert.ok(line && en.includes(line), name + ' download links differ')
  const url = line.split(' ')[1]
  assert.ok(url.startsWith('https://github.com/WikG1018/FreeSeekApp/releases/download/v'))
  assert.ok(url.endsWith(index ? '-windows-x64-setup.exe' : '-release.apk'))
  return url
})
const template = await text('tmp/pages-entry.html')
const original = await text('src/index.html')
const normalize = (s) => s.replaceAll('\r', '').trim()
assert.equal(
  normalize(
    template
      .replace(/<title>[\s\S]*?twitter:description[^>]*>/, '<title>FreeSeek</title>')
      .replace(/\n +<noscript>[\s\S]*?<\/noscript>/, '')
  ),
  normalize(original)
)
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.png': 'image/png',
  '.webp': 'image/webp',
}
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ javaScriptEnabled: false, reducedMotion: 'reduce' })
  const titles = new Set()
  const failures = new Set()
  await page.route('**/*', async (request) => {
    const url = request.request().url()
    try {
      const path = local(url)
      await request.fulfill({ path, contentType: types[extname(path)] })
    } catch {
      failures.add(url)
      await request.abort()
    }
  })
  for (const url of urls) {
    const lang = languages.slice(1).find((l) => url.startsWith(pathFor(l))) ?? 'zh-CN'
    const readme =
      lang === 'zh-CN' ? cn : lang === 'en' ? en : await text('docs/locales/' + lang + '/README.md')
    assert.ok(readme.includes(url), url + ' missing from README')
    await page.goto(url)
    const attr = (selector, key = 'content') =>
      page.locator(selector).getAttribute(key, { timeout: 2000 })
    const title = await page.title()
    assert.ok(title.includes('FreeSeek') && !titles.has(title), title)
    titles.add(title)
    assert.equal(await attr('link[rel=canonical]', 'href'), url)
    assert.equal(await attr('meta[property="og:url"]'), url)
    const summary = await attr('meta[name=description]')
    assert.ok(summary?.length > 20)
    assert.equal(await attr('meta[property="og:description"]'), summary)
    const cover = await attr('meta[property="og:image"]')
    assert.equal(await attr('meta[name="twitter:image"]'), cover)
    const bytes = await readFile(local(cover))
    assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [1200, 630])
    if (url === base) {
      assert.deepEqual(
        await page.locator('noscript a').evaluateAll((links) => links.map((a) => a.href)),
        [about, english]
      )
      assert.deepEqual(
        await page
          .locator('link[rel="help"][hreflang]')
          .evaluateAll((items) => items.map((item) => item.href)),
        languages.map((lang) => pathFor(lang))
      )
      continue
    }
    assert.equal(await page.locator('h1:visible').count(), 1)
    assert.equal(await page.locator('script:not([type="application/ld+json"])').count(), 0)
    const schema = JSON.parse(
      await page.locator('script[type="application/ld+json"]').textContent()
    )
    assert.equal(schema.url, url)
    assert.equal(await attr('html', 'dir'), lang === 'ar' ? 'rtl' : 'ltr')
    assert.ok(cover.endsWith('/cover-' + lang + '.png'))
    assert.doesNotMatch(await page.locator('main').innerText(), /\{\w+\}|\bundefined\b|\uFFFD/)
    assert.equal(schema.inLanguage, lang)
    assert.equal(await attr('html', 'lang'), lang)
    const slug = url.includes('/guides/') ? url.slice(url.indexOf('guides/')) : null
    for (const [locale, target] of [
      ...languages.map((l) => [l, pathFor(l, slug || '')]),
      ['x-default', slug ? base + slug : about],
    ]) {
      assert.equal(await attr('link[rel=alternate][hreflang="' + locale + '"]', 'href'), target)
      assert.ok(urls.includes(target))
    }
    const handbook = 'docs/guides/user-guide' + (lang === 'zh-CN' ? '' : '.' + lang) + '.md'
    const manual = await text(handbook)
    const documentation = await attr('footer a[href*="/docs/guides/user-guide"]', 'href')
    assert.equal(documentation, 'https://github.com/WikG1018/FreeSeekApp/blob/master/' + handbook)
    assert.ok(manual.includes(url), url + ' missing from user guide')
    const support = await page.locator('[data-platform-languages]').innerText()
    assert.ok(
      support.length > 12 && !support.includes('undefined'),
      'Missing language guidance at ' + url
    )
    const choices = page.locator('details.languages')
    assert.deepEqual(
      await choices
        .locator('a')
        .evaluateAll((items) => items.map((item) => [item.hreflang, item.href])),
      languages.map((l) => [l, pathFor(l, slug || '')])
    )
    assert.equal(await choices.locator('a[aria-current]').evaluate((a) => a.href), url)
    await page.setViewportSize({ width: 320, height: 610 })
    await choices.locator('summary').click()
    const menu = await choices.locator('div').boundingBox()
    const brand = await page.locator('nav > .brand').boundingBox()
    assert.ok(
      brand && (lang === 'ar' ? brand.x + brand.width >= 288 : brand.x <= 32),
      url + ' wordmark edge'
    )
    assert.ok(
      menu && menu.x >= -1 && menu.x + menu.width <= 321 && menu.y + menu.height <= 611,
      url + ' language menu'
    )
    await choices.locator('summary').click()
    assert.deepEqual(
      await page.locator('.buttons a').evaluateAll((links) => links.map((a) => a.href)),
      [...downloads, base]
    )
    for (const href of await page.locator('a').evaluateAll((links) => links.map((a) => a.href))) {
      assert.ok(href.startsWith('https://'), href)
      if (!href.startsWith(base)) {
        continue
      }
      const [pageURL, id] = href.split('#')
      if (!pageURL.endsWith('/')) {
        await readFile(local(pageURL))
        continue
      }
      assert.ok(urls.includes(pageURL), href)
      if (id) {
        assert.ok((await text(local(pageURL))).includes('id="' + id + '"'), href)
      }
    }
    for (const width of [320, 390, 800, 1024, 1440]) {
      await page.setViewportSize({ width, height: 850 })
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        url + ' at ' + width
      )
    }
    if (slug) {
      assert.ok((await page.locator('article .steps li').count()) >= 3)
      assert.ok(
        await page
          .locator('article img')
          .evaluate((img) => img.complete && img.naturalWidth > 0 && img.alt.length > 0)
      )
      assert.ok((await attr('article img', 'src')).includes('/' + lang + '-android-'))
    } else {
      assert.equal(await page.locator('#guides li a').count(), 5)
      for (const width of [360, 820, 1080]) {
        await page.setViewportSize({ width, height: 820 })
        for (const radio of await page.locator('fieldset label').all()) {
          await radio.click()
          assert.equal(await page.locator('.scene:visible').count(), 1)
          assert.ok(
            await page.locator('.scene:visible img').evaluate(async (image) => {
              await image.decode()
              return image.naturalWidth > 0
            })
          )
          assert.ok(
            await page.evaluate(
              () =>
                document.querySelector('input:checked+label+.scene figure').getBoundingClientRect()
                  .bottom <= document.querySelector('#demo').getBoundingClientRect().bottom
            ),
            url + ' demo at ' + width
          )
        }
      }
    }
  }
  assert.deepEqual([...failures], [])
  process.stdout.write(
    'PASS ' +
      urls.length +
      ' canonical URLs, ' +
      languages.length +
      ' languages, ' +
      languages.length * 5 +
      ' guides, installer links, share images, mobile and desktop without JavaScript\n'
  )
} finally {
  await browser.close()
}
