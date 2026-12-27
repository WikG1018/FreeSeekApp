import { currentMark } from '../appIcon.js'
import downloadQr from '../../assets/share-download-qr.png'
import { translate } from '../../i18n/index.js'
import { REPO } from '../update.js'
import { shareMessageBlocks, shareRoleKey, type ShareMessage } from './conversationShare.js'
import { compactOpaquePng } from './opaquePng.js'

const WIDTH = 420
const MARGIN = 27
const HEADER_HEIGHT = 47
const BODY_TOP = HEADER_HEIGHT + 23
const BODY_BOTTOM = 18
const FOOTER_HEIGHT = 107
const QR_SIZE = 82
const DOWNLOAD_ADDRESS = 'github.com/' + REPO + '/releases/latest'
const SCALE = 3
const MAX_HEIGHT = 4_096
const FALLBACK_HEIGHT = Math.floor(4_096 / SCALE)
const MAX_PAGES = 12
const MAX_LAYOUT_CHARACTERS = 120_000
const MAX_LAYOUT_LINES = 780

type Line = { text: string; font: string; height: number; photos?: ShareMessage['pictures'] }
type Section = { labels: string[]; role: ShareMessage['role']; lines: Line[]; height: number }
type Page = { sections: Section[]; height: number }

export class ShareImageLimitError extends Error {
  constructor() {
    super('Selected messages exceed the share image limit')
    this.name = 'ShareImageLimitError'
  }
}

function* wrap(context: CanvasRenderingContext2D, value: string, width: number) {
  for (const part of value.replace(/\t/g, '    ').split('\n')) {
    let row = ''
    // Keep Latin words together and avoid starting CJK lines with closing punctuation.
    const tokens = part.match(/(?:[A-Za-z0-9_./-]+|.)[、。，！？：；…）】》」』”’]*/gu) ?? []
    for (const token of tokens) {
      if (row && context.measureText(row + token).width > width) {
        yield row
        row = ''
      }
      if (context.measureText(token).width <= width) {
        row += token
        continue
      }
      for (const char of Array.from(token)) {
        if (row && context.measureText(row + char).width > width) {
          yield row
          row = ''
        }
        row += char
      }
    }
    yield row
  }
}

const buildPages = (
  context: CanvasRenderingContext2D,
  entries: readonly ShareMessage[],
  font: string,
  maximumHeight: number
) => {
  const pages: Page[] = [{ sections: [], height: BODY_TOP }]
  const contentLimit = maximumHeight - BODY_BOTTOM - FOOTER_HEIGHT
  let lineCount = 0
  for (const entry of entries) {
    const inset = entry.role === 'user' ? 12 : 0
    const label =
      translate(shareRoleKey(entry.role)) +
      (entry.model ? translate('shareConversationModelName', { model: entry.model }) : '')
    const lines: Line[] = []
    const bodyFont = (inset ? '17px ' : '16px ') + font
    for (const [index, block] of shareMessageBlocks(entry).entries()) {
      const heading = block.kind === 'heading'
      const face = heading
        ? '600 21px ' + font
        : block.kind === 'code'
          ? '15px monospace, ' + font
          : bodyFont
      context.font = face
      if (index > 0) {
        lines.push({ text: '', font: face, height: 8 })
      }
      for (const text of wrap(context, block.text, WIDTH - 2 * (MARGIN + inset))) {
        if (++lineCount > MAX_LAYOUT_LINES) {
          throw new ShareImageLimitError()
        }
        lines.push({ text, font: face, height: heading ? 28 : 26 })
      }
    }
    const photos = entry.pictures?.slice(0, 4)
    if (photos) {
      for (let i = 0; i < photos.length; i += 2) {
        lines.push({ text: '', photos: photos.slice(i, i + 2), font: '12px ' + font, height: 146 })
      }
    }
    if (!lines.length) {
      continue
    }
    context.font = '600 13px ' + font
    const labels = Array.from(wrap(context, label, WIDTH - 2 * MARGIN))
    const overhead = labels.length * 18 + 17 + inset * 2
    let index = 0
    while (index < lines.length) {
      let page = pages[pages.length - 1]
      if (page.height + overhead + lines[index].height > contentLimit) {
        if (pages.length >= MAX_PAGES) {
          throw new ShareImageLimitError()
        }
        page = { sections: [], height: BODY_TOP }
        pages.push(page)
      }
      const start = index
      let height = overhead
      while (index < lines.length && page.height + height + lines[index].height <= contentLimit) {
        height += lines[index++].height
      }
      if (start === index) {
        throw new ShareImageLimitError()
      }
      page.sections.push({ role: entry.role, labels, lines: lines.slice(start, index), height })
      page.height += height
    }
  }
  return pages
}

const roundedBox = (
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number
) => {
  const r = 13
  context.beginPath()
  context.moveTo(x + r, y)
  context.arcTo(x + width, y, x + width, y + height, r)
  context.arcTo(x + width, y + height, x, y + height, r)
  context.arcTo(x, y + height, x, y, r)
  context.arcTo(x, y, x + width, y, r)
  context.closePath()
  context.fill()
}

const drawDownloadFooter = (
  context: CanvasRenderingContext2D,
  qr: HTMLImageElement,
  font: string,
  y: number
) => {
  const qrX = WIDTH - MARGIN - QR_SIZE
  const textWidth = qrX - MARGIN - 12
  context.fillStyle = '#f0f4fb'
  context.fillRect(0, y, WIDTH, FOOTER_HEIGHT)
  context.fillStyle = '#dce5f4'
  context.fillRect(0, y, WIDTH, 1)

  context.textAlign = 'left'
  context.textBaseline = 'middle'
  context.fillStyle = '#172135'
  context.font = '600 16px ' + font
  context.fillText(translate('shareConversationDownloadHeadline'), MARGIN, y + 33, textWidth)
  context.fillStyle = '#465673'
  context.font = '12px ' + font
  context.fillText(translate('shareConversationDownloadFeatures'), MARGIN, y + 56, textWidth)
  context.fillStyle = '#33559a'
  context.font = '11px ' + font
  context.fillText(DOWNLOAD_ADDRESS, MARGIN, y + 78, textWidth)

  // The bundled QR has a transparent quiet zone so the footer remains continuous.
  context.save()
  context.imageSmoothingEnabled = false
  context.drawImage(qr, qrX, y + 6, QR_SIZE, QR_SIZE)
  context.restore()
  context.textAlign = 'center'
  context.font = '10.5px ' + font
  context.fillStyle = '#627086'
  context.fillText(translate('shareConversationScanToDownload'), qrX + QR_SIZE / 2, y + 95, QR_SIZE)
}

export const renderConversationImages = async (
  entries: readonly ShareMessage[],
  signal: AbortSignal
) => {
  const length = entries.reduce(
    (total, entry) => total + entry.text.length + (entry.model?.length ?? 0),
    0
  )
  if (length > MAX_LAYOUT_CHARACTERS) {
    throw new ShareImageLimitError()
  }
  await document.fonts?.ready
  signal.throwIfAborted()
  const brand = new Image()
  const qr = new Image()
  brand.src = currentMark()
  qr.src = downloadQr
  await Promise.all([brand.decode(), qr.decode()])
  signal.throwIfAborted()
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d', { alpha: false })
  if (!context) {
    throw new Error('Canvas unavailable')
  }
  const font = getComputedStyle(document.body).fontFamily
  const date = new Date().toISOString().replace(/[:.]/g, '-')
  const canvasTooTall = new Error('Share image exceeds the canvas size available on this device')
  const render = async (maximumHeight: number) => {
    const pages = buildPages(context, entries, font, maximumHeight)
    const result: File[] = []
    for (const [index, page] of pages.entries()) {
      signal.throwIfAborted()
      const footerY = page.height + BODY_BOTTOM
      const height = footerY + FOOTER_HEIGHT
      canvas.width = WIDTH * SCALE
      canvas.height = height * SCALE
      context.scale(SCALE, SCALE)
      context.fillStyle = '#fff'
      context.fillRect(0, 0, WIDTH, height)
      context.fillStyle = '#dce5f4'
      context.fillRect(0, HEADER_HEIGHT - 1, WIDTH, 1)
      context.drawImage(brand, MARGIN, 10, 26, 26)
      context.textBaseline = 'middle'
      context.fillStyle = '#345dcc'
      context.font = '600 16px ' + font
      context.fillText('FreeSeek', MARGIN + 33, 23)
      context.textBaseline = 'top'
      let y = BODY_TOP
      for (const section of page.sections) {
        context.font = '600 13px ' + font
        context.fillStyle = '#465673'
        let bodyY = y
        for (const line of section.labels) {
          context.fillText(line, MARGIN, bodyY)
          bodyY += 18
        }
        bodyY += 5
        const inset = section.role === 'user' ? 12 : 0
        if (inset) {
          context.fillStyle = '#ebf1ff'
          roundedBox(context, MARGIN, bodyY, WIDTH - 2 * MARGIN, section.height - (bodyY - y) - 12)
          bodyY += inset
        }
        context.fillStyle = '#172135'
        for (const line of section.lines) {
          context.font = line.font
          if (line.photos) {
            const { pictureLink } = await import('../api/pictureMedia.js')
            const { getSiteName } = await import('./view.js')
            const width = (WIDTH - MARGIN * 2 - 10) / 2
            for (const [position, photo] of line.photos.entries()) {
              signal.throwIfAborted()
              const left = MARGIN + position * (width + 10)
              const preview = (await pictureLink(photo.id, photo.source))?.preview
              const bitmap = preview && (await createImageBitmap(preview).catch(() => undefined))
              if (bitmap) {
                const scale = Math.min(width / bitmap.width, 110 / bitmap.height)
                context.drawImage(
                  bitmap,
                  left + (width - bitmap.width * scale) / 2,
                  bodyY + 5 + (110 - bitmap.height * scale) / 2,
                  bitmap.width * scale,
                  bitmap.height * scale
                )
                bitmap.close()
              } else {
                context.fillText(photo.alt.slice(0, 22), left, bodyY + 54, width)
              }
              context.fillText(getSiteName(photo.source), left, bodyY + 121, width)
            }
          } else {
            context.fillText(line.text, MARGIN + inset, bodyY)
          }
          bodyY += line.height
        }
        y += section.height
      }
      if (pages.length > 1) {
        context.fillStyle = '#526276'
        context.font = '12px ' + font
        context.textAlign = 'right'
        context.fillText(
          String(index + 1) + ' / ' + String(pages.length),
          WIDTH - MARGIN,
          page.height + 1
        )
      }
      drawDownloadFooter(context, qr, font, footerY)
      const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
      signal.throwIfAborted()
      if (!png?.size) {
        if (canvas.height > FALLBACK_HEIGHT * SCALE) {
          throw canvasTooTall
        }
        throw new Error('Unable to render image')
      }
      canvas.width = canvas.height = 0
      const packed = await compactOpaquePng(png, signal).catch(() => png)
      signal.throwIfAborted()
      result.push(
        new File(
          [packed],
          'FreeSeek-' + date + (pages.length > 1 ? '-' + (index + 1) : '') + '.png',
          {
            type: 'image/png',
          }
        )
      )
    }
    return result
  }
  try {
    return await render(MAX_HEIGHT)
  } catch (error) {
    if (error !== canvasTooTall) {
      throw error
    }
    // Keep the same text resolution when a WebView cannot encode a taller canvas.
    canvas.width = canvas.height = 0
    return await render(FALLBACK_HEIGHT)
  } finally {
    canvas.width = canvas.height = 0
  }
}
