import { Capacitor, registerPlugin } from '@capacitor/core'
import type { PDFPageProxy } from 'pdfjs-dist'
import { strToU8, zipSync } from 'fflate'
import { blobBase64 } from '../../utils/blobBase64.js'
import { archiveSize, readArchive, readEntry, skipEntry } from '../chat/history/zipReader.js'
import { diagnosticError, logEvent } from '../diagnostics/log.js'
import type { InlineImageParam, TextBlockParam } from '../api/types.js'

export type PageImage = { url: string; width: number; height: number; dispose?: () => void }
export type PagedDocument = {
  mode: 'pdf' | 'office' | 'slides'
  count: number
  render: (index: number, width: number, signal: AbortSignal) => Promise<PageImage>
  text?: (index: number) => Promise<string>
  close: () => void
}
export type LaidOutDocument =
  | { kind: 'pages'; document: PagedDocument }
  | { kind: 'word-layout'; document: Blob }

declare global {
  interface Window {
    freeseekPdfRuntime?: typeof import('pdfjs-dist')
    freeseekOfficePreview?: (options: {
      kind: 'docx' | 'pptx'
      bytes: Uint8Array
    }) => Promise<Uint8Array | null>
  }
}

let pdfRuntime: Promise<typeof import('pdfjs-dist')> | undefined
const loadPdfRuntime = (assets: URL) =>
  (pdfRuntime ??= new Promise<typeof import('pdfjs-dist')>((resolve, reject) => {
    const script = document.createElement('script')
    script.type = 'module'
    script.src = new URL('runtime.mjs', assets).href
    const cleanup = () => {
      clearTimeout(timeout)
      script.remove()
    }
    const fail = () => {
      cleanup()
      pdfRuntime = undefined
      reject(new DocumentPreviewError('format'))
    }
    const timeout = window.setTimeout(fail, 12_000)
    script.onerror = fail
    script.onload = () => {
      if (window.freeseekPdfRuntime) {
        cleanup()
        resolve(window.freeseekPdfRuntime)
      } else {
        fail()
      }
    }
    document.head.appendChild(script)
  }))

const AndroidPdf = registerPlugin<{
  create(options: { size: number }): Promise<{ id: string }>
  write(options: { id: string; data: string }): Promise<void>
  open(options: { id: string }): Promise<{ pages: number; searchable: boolean }>
  page(options: { id: string; index: number; width?: number; text?: boolean }): Promise<{
    url?: string
    text?: string
    width: number
    height: number
  }>
  close(options: { id: string }): Promise<void>
}>('PdfPreview')

export class DocumentPreviewError extends Error {
  constructor(readonly reason: 'limit' | 'password' | 'format' | 'storage') {
    super('Document preview: ' + reason)
    this.name = 'DocumentPreviewError'
  }
}

export const documentPreviewLimit = (extension: string) =>
  extension === 'pdf' ? 128 * 1024 * 1024 : 32 * 1024 * 1024

const imageFromCanvas = async (
  canvas: HTMLCanvasElement,
  signal: AbortSignal
): Promise<PageImage> => {
  signal.throwIfAborted()
  try {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    signal.throwIfAborted()
    if (!blob) {
      throw new DocumentPreviewError('format')
    }
    const url = URL.createObjectURL(blob)
    return {
      url,
      width: canvas.width,
      height: canvas.height,
      dispose: () => URL.revokeObjectURL(url),
    }
  } finally {
    canvas.width = 0
    canvas.height = 0
  }
}

const androidPDF = async (file: Blob, signal: AbortSignal): Promise<PagedDocument> => {
  const { id } = await AndroidPdf.create({ size: file.size })
  const close = () => {
    void AndroidPdf.close({ id }).catch(() => {})
  }
  try {
    for (let start = 0; start < file.size; start += 256 * 1024) {
      signal.throwIfAborted()
      await AndroidPdf.write({ id, data: await blobBase64(file.slice(start, start + 256 * 1024)) })
    }
    const opened = await AndroidPdf.open({ id })
    signal.throwIfAborted()
    if (opened.pages < 1) {
      throw new DocumentPreviewError('format')
    }
    return {
      mode: 'pdf',
      count: opened.pages,
      render: async (index, width, pageSignal) => {
        const page = await AndroidPdf.page({ id, index, width })
        pageSignal.throwIfAborted()
        if (!page.url) {
          throw new DocumentPreviewError('format')
        }
        return { ...page, url: Capacitor.convertFileSrc(page.url) }
      },
      text: opened.searchable
        ? async (index) => (await AndroidPdf.page({ id, index, text: true })).text ?? ''
        : undefined,
      close,
    }
  } catch (error) {
    close()
    if ((error as { code?: string })?.code === 'preview-password') {
      throw new DocumentPreviewError('password')
    }
    if ((error as { code?: string })?.code === 'preview-storage') {
      throw new DocumentPreviewError('storage')
    }
    throw error
  }
}

const openWebPDF = async (file: Blob, signal: AbortSignal, strict = false) => {
  const assets = new URL('static/pdfjs/', document.baseURI)
  const pdfjs = await loadPdfRuntime(assets)
  signal.throwIfAborted()
  const data = new Uint8Array(await file.arrayBuffer())
  signal.throwIfAborted()
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.min.mjs', assets).href
  const loading = pdfjs.getDocument({
    data,
    cMapUrl: new URL('cmaps/', assets).href,
    standardFontDataUrl: new URL('standard_fonts/', assets).href,
    wasmUrl: new URL('wasm/', assets).href,
    iccUrl: new URL('iccs/', assets).href,
    enableXfa: false,
    maxImageSize: 16_000_000,
    stopAtErrors: strict,
  })
  let closed = false
  const close = () => {
    if (closed) {
      return
    }
    closed = true
    signal.removeEventListener('abort', close)
    void loading.destroy().catch(() => {})
  }
  signal.addEventListener('abort', close, { once: true })
  try {
    const pdf = await loading.promise
    signal.throwIfAborted()
    return { pdf, ops: pdfjs.OPS, close }
  } catch (error) {
    close()
    if ((error as Error)?.name === 'PasswordException') {
      throw new DocumentPreviewError('password')
    }
    throw error
  }
}

const renderPDFPage = async <T>(
  page: PDFPageProxy,
  width: number,
  signal: AbortSignal,
  result: (canvas: HTMLCanvasElement, signal: AbortSignal) => Promise<T>
) => {
  signal.throwIfAborted()
  const initial = page.getViewport({ scale: 1 })
  const viewport = page.getViewport({ scale: Math.min(width / initial.width, 2200 / initial.height) })
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(viewport.width))
  canvas.height = Math.max(1, Math.round(viewport.height))
  const task = page.render({ canvas, viewport, background: '#ffffff' })
  const cancel = () => task.cancel()
  signal.addEventListener('abort', cancel, { once: true })
  try {
    await task.promise
    signal.throwIfAborted()
    return await result(canvas, signal)
  } finally {
    signal.removeEventListener('abort', cancel)
    canvas.width = 0
    canvas.height = 0
    page.cleanup()
  }
}

const webPDF = async (
  file: Blob,
  mode: 'pdf' | 'office',
  signal: AbortSignal,
  strict = false
): Promise<PagedDocument> => {
  const { pdf, close } = await openWebPDF(file, signal, strict)
  return {
    mode,
    count: pdf.numPages,
    render: async (index, width, pageSignal) =>
      renderPDFPage(await pdf.getPage(index + 1), width, pageSignal, imageFromCanvas),
    text: async (index) => {
      const page = await pdf.getPage(index + 1)
      const content = await page.getTextContent()
      return content.items
        .map((item) => ('str' in item ? item.str : ''))
        .join(' ')
        .slice(0, 16_000)
    },
    close,
  }
}

/** Confirm a complete container and an actual first-page render, without retaining the preview. */
export const verifyPdfOpening = async (file: Blob, signal: AbortSignal) => {
  signal.throwIfAborted()
  if (!file.size || file.size > documentPreviewLimit('pdf') ||
      !/^%PDF-\d\.\d/.test(await file.slice(0, 8).text()) ||
      !/startxref\s+\d+\s+%%EOF\s*$/.test(await file.slice(-2048).text())) {
    return false
  }
  const pdf = Capacitor.getPlatform() === 'android'
    ? await androidPDF(file, signal)
    : await webPDF(file, 'pdf', signal, true)
  try {
    if (!pdf.count) { return false }
    const image = await pdf.render(0, 320, signal)
    image.dispose?.()
    return image.width > 0 && image.height > 0
  } finally {
    pdf.close()
  }
}

/** Read text by page. Keep a page image when text alone cannot convey a scan or drawing. */
export const readPDFForChat = async (
  file: Blob,
  signal: AbortSignal,
  includeImages: boolean,
  textLimit: number,
  imageLimit = 64 * 1024 * 1024
): Promise<(TextBlockParam | InlineImageParam)[] | undefined> => {
  if (file.size > documentPreviewLimit('pdf')) {
    throw new DocumentPreviewError('limit')
  }
  const opened = await openWebPDF(file, signal, true).catch((error) => {
    signal.throwIfAborted()
    if (!includeImages || Capacitor.getPlatform() !== 'android' ||
        (error instanceof DocumentPreviewError && error.reason === 'password')) {
      throw error
    }
    return undefined
  })
  if (!opened) {
    // An old Android WebView may not load the PDF worker. The system renderer can still read the pages.
    const native = await androidPDF(file, signal)
    const pages: (TextBlockParam | InlineImageParam)[] = []
    let bytes = 0
    try {
      if (native.count > 600) {
        throw new DocumentPreviewError('limit')
      }
      for (let i = 0; i < native.count; i++) {
        signal.throwIfAborted()
        const page = await native.render(i, 1700, signal)
        const response = await fetch(page.url, {signal})
        if (!response.ok) {
          throw new DocumentPreviewError('format')
        }
        const blob = await response.blob()
        bytes += blob.size
        if (bytes > imageLimit) {
          throw new DocumentPreviewError('limit')
        }
        pages.push({type:'text', text:'[Page ' + (i + 1) + ']'},
          {type:'image', source:{type:'base64', media_type:'image/png', data:await blobBase64(blob)}})
      }
      return pages
    } finally {
      native.close()
    }
  }
  const { pdf, ops, close } = opened
  try {
    const visualOps = new Set([
      ops.shadingFill, ops.stroke, ops.closeStroke, ops.fill, ops.eoFill, ops.fillStroke,
      ops.eoFillStroke, ops.closeFillStroke, ops.closeEOFillStroke, ops.rawFillPath,
      ops.paintImageMaskXObject, ops.paintImageMaskXObjectGroup, ops.paintImageXObject,
      ops.paintInlineImageXObject, ops.paintInlineImageXObjectGroup, ops.paintImageXObjectRepeat,
      ops.paintImageMaskXObjectRepeat, ops.paintSolidColorImageMask,
    ])
    const parts: (TextBlockParam | InlineImageParam)[] = []
    let bytes = 0
    let imageBytes = 0, imageCount = 0
    for (let i = 1; i <= pdf.numPages; i++) {
      signal.throwIfAborted()
      const page = await pdf.getPage(i)
      try {
        const { fnArray, argsArray } = await page.getOperatorList()
        let hasVisuals = fnArray.some(
          (op, index) => visualOps.has(op) ||
            (op === ops.constructPath && argsArray[index]?.[0] !== ops.endPath) ||
            (op === ops.setTextRenderingMode && argsArray[index]?.[0] !== 0)
        ) || (await page.getAnnotations()).length > 0
        if (hasVisuals && !includeImages) {
          return undefined
        }
        const stream = page.streamTextContent() as ReadableStream<
          Awaited<ReturnType<typeof page.getTextContent>>
        >
        const reader = stream.getReader()
        const text: string[] = []
        try {
          for (;;) {
            const { value, done } = await reader.read()
            signal.throwIfAborted()
            if (done) {
              break
            }
            const content = value.items
              .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : ''))
              .join('')
            bytes += new Blob([content]).size
            if (bytes > textLimit) {
              throw new DocumentPreviewError('limit')
            }
            text.push(content)
          }
        } finally {
          void reader.cancel().catch(() => {})
          reader.releaseLock()
        }
        const content = text.join('').trim()
        const readable = content && !content.includes('\0') && !content.includes('\uFFFD')
        hasVisuals ||= !readable && (Boolean(content) || fnArray.includes(ops.showText))
        if (hasVisuals && !includeImages) {
          return undefined
        }
        if (readable || hasVisuals) {
          parts.push({ type: 'text', text: `[Page ${i}]\n${readable ? content : ''}` })
        }
        if (hasVisuals) {
          if (++imageCount > 600) {
            throw new DocumentPreviewError('limit')
          }
          const blob = await renderPDFPage(page, 1800, signal, (canvas) =>
            new Promise<Blob>((resolve, reject) => canvas.toBlob(
              (value) => value ? resolve(value) : reject(new DocumentPreviewError('format')),
              'image/jpeg', 0.9
            )))
          imageBytes += blob.size
          if (imageBytes > imageLimit) {
            throw new DocumentPreviewError('limit')
          }
          parts.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: await blobBase64(blob) } })
          signal.throwIfAborted()
        }
      } finally {
        page.cleanup()
      }
    }
    return parts.length ? parts : undefined
  } finally {
    close()
  }
}

/** Read only bounded OOXML archives. Related resources are resolved to package parts. */
export const readOfficeParts = async (blob: Blob, signal: AbortSignal) => {
  const file = new File([blob], 'preview.zip')
  const size = await archiveSize(file)
  if (size.total > 4096 || size.expandedBytes > 96 * 1024 * 1024) {
    throw new DocumentPreviewError('limit')
  }
  const parts: Record<string, Uint8Array> = Object.create(null)
  let decoded = 0
  for await (const entry of readArchive(file)) {
    signal.throwIfAborted()
    if (entry.size > 20 * 1024 * 1024 || decoded + entry.size > 96 * 1024 * 1024) {
      throw new DocumentPreviewError('limit')
    }
    if (/(?:^|\/)(?:activeX|embeddings)(?:\/|$)|vbaProject\.bin$/i.test(entry.path)) {
      await skipEntry(entry)
      continue
    }
    const data = await readEntry(entry)
    decoded += data.size
    if (/\.(?:xml|rels)$/i.test(entry.path)) {
      const xml = await data.text()
      if (/<!\s*(?:doctype|entity)\b/i.test(xml)) {
        throw new DocumentPreviewError('format')
      }
      if (entry.path.endsWith('.rels')) {
        const doc = new DOMParser().parseFromString(xml, 'application/xml')
        if (doc.getElementsByTagName('parsererror').length) {
          throw new DocumentPreviewError('format')
        }
        for (const relationship of Array.from(doc.documentElement.children)) {
          const target = relationship.getAttribute('Target') ?? ''
          if (
            relationship.getAttribute('TargetMode')?.toLowerCase() === 'external' ||
            /^(?:[a-z][a-z0-9+.-]*:|\/\/|\\)/i.test(target)
          ) {
            relationship.remove()
          }
        }
        parts[entry.path] = strToU8(new XMLSerializer().serializeToString(doc))
        continue
      }
    }
    parts[entry.path] = new Uint8Array(await data.arrayBuffer())
  }
  return parts
}

export const readLaidOutFile = async (
  kind: 'pdf' | 'docx' | 'pptx',
  blob: Blob,
  signal: AbortSignal
): Promise<LaidOutDocument> => {
  if (!blob.size || blob.size > documentPreviewLimit(kind)) {
    throw new DocumentPreviewError('limit')
  }
  if (kind === 'pdf') {
    const native = Capacitor.getPlatform() === 'android'
    return {
      kind: 'pages',
      document: await (native ? androidPDF(blob, signal) : webPDF(blob, 'pdf', signal)),
    }
  }
  const parts = await readOfficeParts(blob, signal)
  signal.throwIfAborted()
  if (window.freeseekOfficePreview || kind === 'docx') {
    const bytes = zipSync(parts, { level: 0 })
    if (window.freeseekOfficePreview && bytes.byteLength <= 48 * 1024 * 1024) {
      try {
        const pdf = await window.freeseekOfficePreview({ kind, bytes })
        signal.throwIfAborted()
        if (pdf?.byteLength) {
          return {
            kind: 'pages',
            document: await webPDF(new Blob([Uint8Array.from(pdf)]), 'office', signal),
          }
        }
      } catch (error) {
        signal.throwIfAborted()
        logEvent('chat', 'task.office-preview.fallback', { kind, ...diagnosticError(error) })
      }
    }
    if (kind === 'docx') {
      return { kind: 'word-layout', document: new Blob([bytes]) }
    }
  }
  const { PptxRenderer } = await import('pptx-browser')
  const deck = new PptxRenderer()
  try {
    await deck.load(new ArrayBuffer(0), undefined, { files: parts, remoteFonts: false })
    signal.throwIfAborted()
    if (deck.slideCount < 1) {
      throw new DocumentPreviewError('format')
    }
    return {
      kind: 'pages',
      document: {
        mode: 'slides',
        count: deck.slideCount,
        render: async (index, width, pageSignal) => {
          const canvas = window.document.createElement('canvas')
          const { cx, cy } = deck.slideSize
          await deck.renderSlide(
            index,
            canvas,
            Math.max(100, Math.floor(Math.min(width, (2200 * cx) / cy)))
          )
          return imageFromCanvas(canvas, pageSignal)
        },
        text: (index) => deck.extractText(index),
        close: () => deck.destroy(),
      },
    }
  } catch (error) {
    deck.destroy()
    throw error
  }
}
