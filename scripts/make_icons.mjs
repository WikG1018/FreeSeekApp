// Export the two local brand marks at the platform sizes used by FreeSeek.
// Run with Node and the Chromium installation used by the project tests.
import { chromium } from 'playwright'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const browser = await chromium.launch()
const save = async (path, bytes) => {
  await mkdir(dirname(root + path), { recursive: true })
  await writeFile(root + path, bytes)
}
const res = 'android/app/src/main/res/'
const pwa = 'src/pwa/'
// Windows shortcuts need a real file outside app.asar, with artwork for each DPI.
function ico(frames) {
  const header = Buffer.alloc(6 + 16 * frames.length)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(frames.length, 4)
  let offset = header.length
  frames.forEach(({ side, bytes }, index) => {
    const pos = 6 + index * 16
    header[pos] = header[pos + 1] = side === 256 ? 0 : side
    header.writeUInt16LE(1, pos + 4)
    header.writeUInt16LE(32, pos + 6)
    header.writeUInt32LE(bytes.length, pos + 8)
    header.writeUInt32LE(offset, pos + 12)
    offset += bytes.length
  })
  return Buffer.concat([header, ...frames.map(frame => frame.bytes)])
}
try {
  const page = await browser.newPage()
  const icon = async (source, side, width, background = 'transparent') => {
    const data = await page.evaluate(async ({ source, side, width, background }) => {
      const mark = new Image()
      mark.src = source
      await mark.decode()
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = side
      const draw = canvas.getContext('2d')
      draw.imageSmoothingQuality = 'high'
      if (background === 'round') {
        draw.arc(side / 2, side / 2, side / 2, 0, Math.PI * 2)
        draw.clip()
      } else if (background === 'tile') {
        draw.roundRect(0, 0, side, side, side * .22)
        draw.clip()
      }
      if (background !== 'transparent' && background !== 'silhouette') {
        draw.fillStyle = '#fff'
        draw.fillRect(0, 0, side, side)
      }
      // The artwork includes a narrow transparent margin on the right.
      const size = side * width
      draw.drawImage(mark, (side - size) / 2 + size * .017, (side - size) / 2 - size * .015, size, size)
      if (background === 'silhouette') {
        draw.globalCompositeOperation = 'source-in'
        draw.fillStyle = '#fff'
        draw.fillRect(0, 0, side, side)
      }
      return canvas.toDataURL().split(',')[1]
    }, { source, side, width, background })
    return Buffer.from(data, 'base64')
  }
  const art = 'data:image/png;base64,' + (await readFile(root + 'assets/icon-source.png')).toString('base64')
  const classic = 'data:image/png;base64,' + (await readFile(root + 'src/assets/logo-classic.png')).toString('base64')
  const store = await icon(art, 1024, .87, 'white')
  await save('assets/icon.png', store)
  await save('assets/icon-only.png', store)
  await save('assets/icon-foreground.png', await icon(art, 1024, .58))
  await save('assets/splash.png', await icon(art, 2732, .24, 'white'))
  const logo = await icon(art, 512, .96)
  await save('src/assets/logo.png', logo)
  await save('assets/logo.png', logo)
  await save('assets/windows-icon.png', await icon(art, 512, .87, 'tile'))
  const frames = []
  for (const side of [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]) {
    frames.push({ side, bytes: await icon(classic, side, .88, 'tile') })
  }
  await save('assets/windows-classic.ico', ico(frames))
  await save(res + 'drawable-xxxhdpi/freeseek_notification_mark.png', await icon(art, 96, .96, 'silhouette'))
  for (const [density, scale] of Object.entries({ ldpi: .75, mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 })) {
    const prefix = res + 'mipmap-' + density + '/ic_launcher'
    await save(prefix + '.png', await icon(art, 48 * scale, .87, 'tile'))
    await save(prefix + '_round.png', await icon(art, 48 * scale, .80, 'round'))
    await save(prefix + '_foreground.png', await icon(art, 108 * scale, .58))
  }
  for (const [name, side, size] of [
    ['apple-touch-icon', 180, .87], ['icons/icon-192', 192, .87],
    ['icons/icon-512', 512, .87], ['icons/icon-maskable-512', 512, .71],
  ]) {
    await save(pwa + name + '.png', await icon(art, side, size, 'white'))
    await save(pwa + name + '-classic.png', await icon(classic, side, size, 'white'))
  }
  const manifest = JSON.parse(await readFile(root + pwa + 'manifest.webmanifest', 'utf8'))
  for (const item of manifest.icons) item.src = item.src.replace('.png', '-classic.png')
  await save(pwa + 'manifest-classic.webmanifest', JSON.stringify(manifest, null, 2) + '\n')
} finally { await browser.close() }
