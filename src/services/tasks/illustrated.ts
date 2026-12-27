import { strToU8, strFromU8, zipSync, unzipSync } from 'fflate'
import { taskFileName, taskFileMime, makeTaskFileBytes } from './artifacts.js'
import {
  pictureLink,
  retainProjectPicture,
  readPicture,
  renderSelection,
} from '../api/pictureMedia.js'
import type { PictureHit } from '../chat/pictures.js'
import { prepareHtmlArtifact } from './htmlArtifact.js'

const escape = (s: string) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
const read = (v: unknown, n: number) => {
  if (typeof v !== 'string' || !v.trim() || v.length > n) {
    throw Error('Check text length')
  }
  return v.trim()
}
type Page = {
  title: string
  text: string
  source: string
  pic: { width: number; height: number; image: Uint8Array; uri: string }
}
const base64 = async (file: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(Error('Invalid image'))
    reader.readAsDataURL(file)
  })
export async function inspectPicture(hit: PictureHit, signal: AbortSignal) {
  const file = await readPicture(hit.id, hit.source, true, signal)
  return (await base64(file)).split(',')[1]
}
async function asset(hit: PictureHit, edge: number, signal: AbortSignal) {
  const saved = (await pictureLink(hit.id, hit.source))?.project
  const file = saved?.file ?? (await readPicture(hit.id, hit.source, false, signal))
  const selected =
    saved?.file ??
    (await renderSelection(new File([file], 'photo', { type: file.type }), undefined, 1600, signal))
  if (!saved) {
    const dimensions = await createImageBitmap(selected)
    const { width, height } = dimensions
    dimensions.close()
    signal.throwIfAborted()
    await retainProjectPicture(hit.id, {
      file: selected,
      width,
      height,
      license: 'unverified',
      source: hit.source,
      caption: hit.alt,
      createdAt: Date.now(),
    }).catch(() => {
      /* Storage pressure should not discard a verified in-memory file. */
    })
  }
  const photo = edge < 1600 ? await renderSelection(selected, undefined, edge, signal) : selected
  const bitmap = await createImageBitmap(photo)
  const { width, height } = bitmap
  bitmap.close()
  if (!width || !height) {
    throw Error('Invalid dimensions')
  }
  const image = new Uint8Array(await photo.arrayBuffer())
  return { width, height, image, uri: await base64(photo) }
}
function docx(title: string, pages: Page[]) {
  const files = unzipSync(
    makeTaskFileBytes('docx', {
      title,
      file_name: title.slice(0, 65),
      sections: pages.map((p, i) => ({ heading: p.title, text: 'FSPHOTO_' + i })),
    }).bytes
  )
  const readXml = (name: string) => strFromU8(files[name])
  files['[Content_Types].xml'] = strToU8(
    readXml('[Content_Types].xml').replace(
      '</Types>',
      '<Default Extension="jpg" ContentType="image/jpeg"/></Types>'
    )
  )
  const xml = 'http://schemas.openxmlformats.org/'
  const graphic = xml + 'drawingml/2006/'
  const rel = xml + 'officeDocument/2006/relationships'
  let document = readXml('word/document.xml').replace(
    '<w:document ',
    '<w:document xmlns:r="' +
      rel +
      '" xmlns:wp="' +
      graphic +
      'wordprocessingDrawing" xmlns:a="' +
      graphic +
      'main" xmlns:pic="' +
      graphic +
      'picture" '
  )
  let relations = readXml('word/_rels/document.xml.rels')
  const p = (text: string) =>
    '<w:p><w:r><w:t xml:space="preserve">' + escape(text) + '</w:t></w:r></w:p>'
  pages.forEach(({ pic, text, source }, i) => {
    const scale = Math.min(5.9 / pic.width, 4.15 / pic.height) * 914400
    const dims =
      'cx="' + Math.round(scale * pic.width) + '" cy="' + Math.round(scale * pic.height) + '"'
    const target = 'media/image' + i + '.jpg'
    files['word/' + target] = pic.image.slice()
    relations = relations.replace(
      '</Relationships>',
      '<Relationship Id="photo' +
        i +
        '" Type="' +
        rel +
        '/image" Target="' +
        target +
        '"/></Relationships>'
    )
    const mark = document.indexOf('FSPHOTO_' + i + '</w:t>')
    if (mark < 0) {
      throw Error('Missing image placeholder')
    }
    const start = document.lastIndexOf('<w:p>', mark),
      end = document.indexOf('</w:p>', mark)
    if (start < 0 || end < 0) {
      throw Error('Invalid paragraph')
    }
    const drawing =
      '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing><wp:inline><wp:extent ' +
      dims +
      '/><wp:docPr id="' +
      (i + 1) +
      '" name="Photo ' +
      (i + 1) +
      '"/><a:graphic><a:graphicData uri="' +
      graphic +
      'picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="image.jpg"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="photo' +
      i +
      '"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ' +
      dims +
      '/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>'
    document =
      document.slice(0, start) +
      drawing +
      text.split(/\r?\n/).map(p).join('') +
      p(source) +
      document.slice(end + 6)
  })
  files['word/document.xml'] = strToU8(document)
  files['word/_rels/document.xml.rels'] = strToU8(relations)
  return new Blob([zipSync(files, { level: 3 }) as Uint8Array<ArrayBuffer>], {
    type: taskFileMime.docx,
  })
}
// Office wraps CJK by character. Some embedded viewers break only at spaces.
// Choose explicit line breaks from the measured text box for consistent offline layout.
function fitText(value: string, width: number, height: number, initial: number) {
  const c = document.createElement('canvas').getContext('2d')
  if (!c) {
    return { value, size: initial }
  }
  for (let size = initial; size >= 10; size--) {
    c.font = size + 'px "Microsoft YaHei",sans-serif'
    const lines: string[] = []
    for (const line of value.split(/\r?\n/)) {
      let row = ''
      for (const token of line.match(/[a-z0-9]{1,16}|./giu) ?? []) {
        if (row && c.measureText(row + token).width > width * 68) {
          lines.push(row.trim())
          row = ''
        }
        row += token
      }
      lines.push(row.trim())
    }
    if (lines.length * Math.max(18, size) * 1.25 <= height * 72 || size === 10) {
      return { value: lines.join('\n'), size }
    }
  }
  return { value, size: initial }
}
async function pptx(title: string, pages: Page[]) {
  const { default: Pptx } = await import('pptxgenjs')
  const deck = new (Pptx as unknown as typeof Pptx.default)()
  deck.layout = 'LAYOUT_WIDE'
  deck.author = 'FreeSeek'
  deck.title = title
  pages.forEach(({ pic, title: heading, text, source }, i) => {
    const slide = deck.addSlide()
    slide.background = { color: 'F7F8FC' }
    const headingFit = fitText(heading, 5.25, 1.36, 25),
      bodyFit = fitText(text, 5.15, 3.6, 16)
    const type = {
      isTextBox: true,
      fontFace: 'Microsoft YaHei',
      margin: 0,
      fit: 'shrink' as const,
      align: 'center' as const,
      valign: 'middle' as const,
    }
    slide.addText(title, {
      ...type,
      x: 0.6,
      y: 0.24,
      w: 11.25,
      h: 0.5,
      fontSize: 15,
      color: '3E5994',
      align: 'left',
    })
    slide.addText(i + 1 + ' / ' + pages.length, {
      ...type,
      x: 11.9,
      y: 0.24,
      w: 0.9,
      h: 0.5,
      fontSize: 12,
      color: '51617A',
    })
    const scale = Math.min(6.52 / pic.width, 5.25 / pic.height),
      w = scale * pic.width,
      h = scale * pic.height
    slide.addImage({
      data: pic.uri,
      x: 0.55 + (6.52 - w) / 2,
      y: 1.02 + (5.25 - h) / 2,
      w,
      h,
      altText: heading,
    })
    slide.addText(headingFit.value, {
      ...type,
      x: 7.46,
      y: bodyFit.value.split('\n').length < 5 ? 1.82 : 1.08,
      w: 5.25,
      h: 1.36,
      fontSize: headingFit.size,
      bold: true,
      color: '19263D',
    })
    slide.addText(bodyFit.value, {
      ...type,
      x: 7.5,
      y: bodyFit.value.split('\n').length < 5 ? 3.26 : 2.6,
      w: 5.15,
      h: bodyFit.value.split('\n').length < 5 ? 1.95 : 3.6,
      fontSize: bodyFit.size,
      color: '34445D',
      breakLine: false,
    })
    slide.addText(new URL(source).hostname, {
      ...type,
      x: 0.6,
      y: 6.62,
      w: 12,
      h: 0.48,
      fontSize: 12,
      color: '445A86',
      hyperlink: { url: source },
    })
  })
  const result = await deck.write({ outputType: 'arraybuffer', compression: true })
  return new Blob([result as ArrayBuffer], { type: taskFileMime.pptx })
}
export async function illustratedFile(
  input: Record<string, unknown>,
  pictures: Map<string, PictureHit>,
  signal: AbortSignal
) {
  const title = read(input.title, 100)
  const filename = read(input.file_name, 100)
  const kind = /\.zip$/i.test(filename)
    ? 'zip'
    : /\.pptx$/i.test(filename)
      ? 'pptx'
      : /\.docx$/i.test(filename)
        ? 'docx'
        : /\.html$/i.test(filename)
          ? 'html'
          : null
  if (!kind || !Array.isArray(input.pages) || !input.pages.length || input.pages.length > 24) {
    throw Error('Invalid image pages')
  }
  const pages: Page[] = []
  const seen = new Map<string, Page['pic']>()
  let bytes = 0
  for (const spec of input.pages) {
    signal.throwIfAborted()
    const hit = pictures.get(spec?.image_id)
    if (!hit) {
      throw Error('Unknown image')
    }
    const pic = seen.get(hit.id) ?? (await asset(hit, kind === 'html' ? 840 : 1600, signal))
    seen.set(hit.id, pic)
    bytes += pic.image.byteLength
    if (bytes > 12 * 1024 * 1024) {
      throw Error('Reduce the image selection')
    }
    pages.push({
      title: read(spec.title, 65),
      text: read(spec.text, kind === 'pptx' ? 240 : 4000),
      source: hit.source,
      pic,
    })
  }
  const name = taskFileName(filename, kind)
  if (kind === 'html' || kind === 'zip') {
    const files: Record<string, Uint8Array> = {}
    const paths = new Map<Page['pic'], string>()
    if (kind === 'zip') {
      const credits = []
      for (const [id, pic] of seen) {
        const location = 'images/figure-' + (paths.size + 1) + '.jpg'
        files[location] = pic.image
        paths.set(pic, location)
        const hit = pictures.get(id)
        credits.push({
          file: location,
          source: hit?.source,
          caption: hit?.alt,
          width: pic.width,
          height: pic.height,
          license: 'unverified',
        })
      }
      files['sources.json'] = strToU8(JSON.stringify(credits, null, 2))
    }
    const content =
      '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
      escape(title) +
      '</title><style>body{max-width:840px;margin:40px auto;padding:0 22px;font:17px/1.72 system-ui;color:#17213c}figure{margin:0 0 45px}img{width:100%;max-height:65vh;object-fit:contain;background:#f5f6fa;border-radius:12px}p{white-space:pre-wrap}a{color:#345bb2;font-size:14px}h1,h2,p{overflow-wrap:anywhere}</style></head><body><h1>' +
      escape(title) +
      '</h1>' +
      pages
        .map(
          (p) =>
            '<figure><img src="' +
            (paths.get(p.pic) ?? p.pic.uri) +
            '" alt="' +
            escape(p.title) +
            '"><figcaption><h2>' +
            escape(p.title) +
            '</h2><p>' +
            escape(p.text) +
            '</p><a target="_blank" rel="noreferrer" href="' +
            escape(p.source) +
            '">' +
            escape(new URL(p.source).hostname) +
            '</a></figcaption></figure>'
        )
        .join('') +
      '</body></html>'
    if (kind === 'zip') {
      files['index.html'] = strToU8(content)
      const packed = zipSync(files, { level: 0 })
      const check = unzipSync(packed)
      if (
        ![...paths.values()].every(
          (path) =>
            check[path]?.length === files[path].length && content.includes('src="' + path + '"')
        )
      ) {
        throw Error('Missing project image')
      }
      signal.throwIfAborted()
      return {
        name,
        blob: new Blob([packed as Uint8Array<ArrayBuffer>], { type: taskFileMime.zip }),
      }
    }
    return prepareHtmlArtifact({ file_name: name, content }, [], signal, false, true)
  }
  const blob = kind === 'pptx' ? await pptx(title, pages) : docx(title, pages)
  signal.throwIfAborted()
  const files = unzipSync(new Uint8Array(await blob.arrayBuffer()))
  const media = Object.keys(files).filter((path) => /^(ppt|word)\/media\/.*\.jpe?g$/i.test(path))
  if (media.length < seen.size || media.some((path) => files[path].length < 32)) {
    throw Error('Missing photo in document')
  }
  for (const [path, data] of Object.entries(files)) {
    if (!/\.(xml|rels)$/.test(path)) {
      continue
    }
    const doc = new DOMParser().parseFromString(strFromU8(data), 'application/xml')
    if (doc.querySelector('parsererror')) {
      throw Error('Invalid Office XML')
    }
    for (const r of doc.querySelectorAll('Relationship')) {
      if (!r.getAttribute('Type')?.endsWith('/image')) {
        continue
      }
      const ref = new URL(
        r.getAttribute('Target') ?? '',
        'https://package.invalid/' + path.replace('_rels/', '')
      ).pathname.slice(1)
      if (!files[decodeURIComponent(ref)]) {
        throw Error('Missing relationship target')
      }
    }
  }
  return { name, blob }
}
