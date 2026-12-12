import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { chromium } from 'playwright'
import {
  nativeColors,
  nativeHexColor,
  prepareNativeAppearance,
} from '../../src/app/nativeAppearance.ts'

test('native colors accept the source and production formats and reject ambiguous values', () => {
  assert.equal(nativeHexColor('#fff'), '#ffffff')
  assert.equal(nativeHexColor('#3Ab'), '#33aabb')
  assert.equal(nativeHexColor(' RGB(21, 21, 23) '), '#151517')
  assert.equal(nativeHexColor('rgb(21 21 23)'), '#151517')
  for (const invalid of ['transparent', '#0000', '#00000000', 'rgb(256, 1, 2)', 'url(file)', '']) {
    assert.equal(nativeHexColor(invalid), undefined)
  }
})

test('Android launch cover, native preview, and desktop receive all six page palettes', async () => {
  const source = (name) => readFile(new URL('../../src/' + name, import.meta.url), 'utf8')
  const launch = (await source('index.html')).match(/<style>([\s\S]*?)<\/style>/)[1]
  const css = [
    launch,
    await source('app/theme.css'),
    await source('app/global.css'),
    await source('app/theme-fs.css'),
  ].join('\n')
  const browser = await chromium.launch({ headless: true })
  try {
    const page = await browser.newPage({ locale: 'zh-CN' })
    await page.route('**/*', (route) => route.abort())
    await page.setContent('<!doctype html><style>' + css + '</style><body></body>')
    for (const [style, dark, background, foreground, mark] of [
      ['classic', false, '#ffffff', '#0f1115', '#345dcc'],
      ['classic', true, '#151517', '#f9fafb', '#adc4ff'],
      ['dawn', false, '#f6f1ea', '#2b2622', '#c8613a'],
      ['dawn', true, '#1f1b18', '#f3ebe2', '#d9744a'],
      ['dusk', true, '#2a2226', '#f3e6da', '#e88a5a'],
      ['firefly', true, '#131a17', '#e4efe6', '#d9d36a'],
    ]) {
      const values = await page.evaluate(
        ([style, dark]) => {
          const root = document.documentElement,
            body = document.body
          root.dataset.fsTheme = body.dataset.fsTheme = style
          root.dataset.fsStartupTheme = dark ? 'dark' : 'light'
          body.className = dark ? 'dark' : 'light'
          if (dark) {
            body.dataset.dsDarkTheme = 'dark'
          } else {
            delete body.dataset.dsDarkTheme
          }
          const tokens = [
            '--dsw-alias-bg-base',
            '--dsw-alias-label-primary',
            '--fs-launch-mark',
            '--fs-launch-rgb',
          ]
          return Object.fromEntries(
            tokens.map((token) => [token, getComputedStyle(body).getPropertyValue(token)])
          )
        },
        [style, dark]
      )
      assert.deepEqual(nativeColors({ getPropertyValue: (key) => values[key] }), {
        background,
        foreground,
        mark,
      })
      assert.equal(nativeHexColor('rgb(' + values['--fs-launch-rgb'] + ')'), background)
    }
  } finally {
    await browser.close()
  }
})

test('failed native theme writes do not block system bars or remove a newer successful theme', async () => {
  const ref = { current: undefined }
  let attempts = 0
  await prepareNativeAppearance(ref, 'dawn', async () => {
    attempts++
    throw new Error('unavailable')
  })
  assert.equal(ref.current, undefined)
  const apply = () =>
    prepareNativeAppearance(ref, 'dawn', async () => {
      attempts++
    })
  await Promise.all([apply(), apply()])
  await apply()
  assert.equal(attempts, 2)
  let reject
  const pending = new Promise((_, fail) => {
    reject = fail
  })
  const earlier = prepareNativeAppearance(ref, 'dusk', () => pending)
  await prepareNativeAppearance(ref, 'firefly', async () => {})
  reject(new Error('old'))
  await earlier
  assert.equal(ref.current.key, 'firefly')
})
