import { currentMark } from './appIcon.js'
import sea from '../assets/share-whales.webp'
import download from '../assets/share-download-qr.png'
import { translate, type TranslationKey } from '../i18n/index.js'
import { REPO } from './update.js'

const load = async (src: string) => {
  const image = new Image()
  image.src = src
  if (image.decode) { await image.decode() }
  else if (!image.complete) {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = reject
    })
  }
  return image
}

// The poster is a local illustration. No conversation, settings or device data
// is rendered. Draw the lettering and bundled release QR at export resolution.
export const makeAppPoster = async () => {
  const [background, logo, qr] = await Promise.all([load(sea), load(currentMark()), load(download)])
  const canvas = document.createElement('canvas')
  canvas.width = 1024
  canvas.height = 1536
  const context = canvas.getContext('2d', { alpha: false })
  if (!context) { throw new Error('Canvas unavailable') }
  try {
    context.drawImage(background, 0, 0, canvas.width, canvas.height)
    const ink = '#1b3058'
    const blue = '#345dcc'
    const muted = '#544c62'
    const font = '"Segoe UI", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif'
    const line = (text: string, x: number, y: number, max: number, size: number, weight: number, color: string) => {
      context.font = weight + ' ' + size + 'px ' + font
      const width = context.measureText(text).width
      if (width > max) { context.font = weight + ' ' + Math.floor(size * max / width) + 'px ' + font }
      context.fillStyle = color
      context.fillText(text, x, y, max)
    }
    const title = (key: TranslationKey) => translate(key)
    context.font = '700 53px "Segoe UI", sans-serif'
    const wordmark = (canvas.width - context.measureText('FreeSeek').width - 92) / 2
    context.drawImage(logo, wordmark, 63, 84, 84)
    context.fillStyle = blue
    context.fillText('FreeSeek', wordmark + 92, 123)
    context.textAlign = 'center'
    line(title('posterHeadline'), 512, 280, 888, 98, 800, ink)
    line(title('posterFeatures'), 512, 371, 890, 36, 500, muted)
    context.textAlign = 'left'
    line(title('posterIntro'), 66, 1320, 628, 46, 700, ink)
    line(title('posterPlatforms'), 66, 1386, 628, 32, 500, muted)
    line(title('posterPrivacy'), 66, 1437, 628, 32, 500, muted)
    line('github.com/' + REPO, 66, 1491, 628, 29, 600, blue)
    context.imageSmoothingEnabled = false
    context.drawImage(qr, 733, 1237, 228, 228)
    context.textAlign = 'center'
    line(title('posterScan'), 847, 1491, 255, 27, 500, muted)
    const png = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Poster unavailable')), 'image/png')
    })
    return new File([png], 'FreeSeek.png', { type: png.type })
  } finally {
    canvas.width = canvas.height = 0
  }
}
