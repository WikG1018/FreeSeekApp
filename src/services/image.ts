import { logEvent } from './diagnostics/log.js'
import { readLocalBytes } from '../utils/readLocalBytes.js'
import { abortReason } from '../utils/abort.js'

const MAX_IMAGE_EDGE = 4096
export const imagePolicy = { decodeTimeoutMs: 30_000 }
export class ImageDecodeTimeoutError extends Error {
  constructor() {
    super('Image decode timeout')
    this.name = 'ImageDecodeTimeoutError'
  }
}
const boundedDecode = <T>(
  task: Promise<T>,
  signal: AbortSignal | undefined,
  discard: (value: T) => void
): Promise<T> =>
  new Promise((resolve, reject) => {
    let settled = false
    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    }
    const fail = (error: unknown) => {
      if (!settled) {
        settled = true
        cleanup()
        reject(error)
      }
    }
    const abort = () => fail(abortReason(signal))
    const timer = setTimeout(() => fail(new ImageDecodeTimeoutError()), imagePolicy.decodeTimeoutMs)
    task.then((value) => {
      if (settled) {
        discard(value)
      } else {
        settled = true
        cleanup()
        resolve(value)
      }
    }, fail)
    if (signal?.aborted) {
      abort()
    } else {
      signal?.addEventListener('abort', abort, { once: true })
    }
  })
/**
 * 图片格式规范化。
 *
 * 接口只接受 PNG / JPEG / GIF / WEBP 这几种图片本体；但相册里的图可能是
 * BMP、TIFF、SVG、AVIF、HEIC，甚至扩展名写错的文件。这类文件上传接口会收下，
 * 到了发消息时才报 `uploaded an unsupported image`，而且该会话之后每次都会失败。
 *
 * 所以上传前统一处理：
 * - 按文件头识别真实格式（不信扩展名和 file.type）
 * - 支持的格式原样放行，顺手把 MIME 纠正过来
 * - 不支持的用 canvas 解码后重新编码成 PNG
 * - 解码不了（损坏、HEIC 等）直接抛错，界面上给出可读原因
 */

/** 接口支持的图片 MIME */
const SUPPORTED = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

/** 图片内容无法转换时抛出，界面按 uploadImageUnsupported 展示 */
export class UnsupportedImageError extends Error {
  constructor() {
    super('Unsupported image')
    this.name = 'UnsupportedImageError'
  }
}

const startsWith = (bytes: Uint8Array, prefix: number[]) =>
  prefix.every((byte, index) => bytes[index] === byte)

/** 按文件头判断图片格式；不认识返回 null */
export const sniffImageMime = (bytes: Uint8Array): string | null => {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return 'image/png'
  }
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) {
    return 'image/jpeg'
  }
  const ascii = new TextDecoder('ascii').decode(bytes.subarray(0, 12))
  if (ascii.startsWith('GIF87a') || ascii.startsWith('GIF89a')) {
    return 'image/gif'
  }
  if (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP') {
    return 'image/webp'
  }
  if (startsWith(bytes, [0x42, 0x4d])) {
    return 'image/bmp'
  }
  if (startsWith(bytes, [0x49, 0x49, 0x2a, 0]) || startsWith(bytes, [0x4d, 0x4d, 0, 0x2a])) {
    return 'image/tiff'
  }
  if (ascii.slice(4, 8) === 'ftyp') {
    const brand = ascii.slice(8, 12)
    if (brand === 'avif' || brand === 'avis') {
      return 'image/avif'
    }
    if (['heic', 'heix', 'hevc', 'mif1'].includes(brand)) {
      return 'image/heic'
    }
  }
  // SVG 是文本，取开头忽略 BOM 与空白
  const head = new TextDecoder('utf-8').decode(bytes.subarray(0, 64)).trimStart()
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) {
    return 'image/svg+xml'
  }
  return null
}

const replaceExt = (name: string, ext: string) => {
  const dot = name.lastIndexOf('.')
  return `${dot > 0 ? name.slice(0, dot) : name}.${ext}`
}

// A photo picker can convert the bytes but leave the original suffix. Correct only the upload copy.
const originalImage = (file: File, mime: string) => {
  const ext = mime === 'image/jpeg' ? 'jpg' : mime.slice('image/'.length)
  const suffix = file.name.split('.').at(-1)?.toLowerCase()
  const name = suffix === ext || (ext === 'jpg' && suffix === 'jpeg')
    ? file.name
    : replaceExt(file.name, ext)
  return file.type === mime && file.name === name
    ? file
    : new File([file], name, { type: mime, lastModified: file.lastModified })
}

const imageHeader = async (blob: Blob, length: number, signal?: AbortSignal) => {
  signal?.throwIfAborted()
  const buffer = await readLocalBytes(blob.slice(0, length), signal, (bytes) =>
    logEvent('upload', 'image.read-recovered', { bytes })
  )
  return new Uint8Array(buffer)
}

/** 用 <img> 解码：SVG 这类 createImageBitmap 不支持的格式靠它兜底 */
const decodeWithImg = (blob: Blob, signal?: AbortSignal): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob)
    const image = new Image()
    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      image.onload = null
      image.onerror = null
      URL.revokeObjectURL(url)
    }
    const fail = (error: unknown) => {
      cleanup()
      image.src = ''
      reject(error)
    }
    const abort = () => fail(abortReason(signal))
    const timer = setTimeout(() => fail(new ImageDecodeTimeoutError()), imagePolicy.decodeTimeoutMs)
    image.onload = () => {
      cleanup()
      resolve(image)
    }
    image.onerror = () => {
      fail(new UnsupportedImageError())
    }
    if (signal?.aborted) {
      abort()
      return
    }
    signal?.addEventListener('abort', abort, { once: true })
    image.src = url
  })

const resizeForUpload = async (
  source: CanvasImageSource,
  width: number,
  height: number,
  actual: string | null,
  compact = false
): Promise<Blob | null> => {
  const scale = Math.min(1, (compact ? 1920 : MAX_IMAGE_EDGE) / Math.max(width, height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  try {
    const context = canvas.getContext('2d')
    if (!context) {
      return null
    }
    context.drawImage(source, 0, 0, canvas.width, canvas.height)
    // 照片缩放后避免转成体积更大的 PNG。以浏览器实际编码的类型命名。
    const type = actual === 'image/jpeg' || actual === 'image/webp' ? actual : 'image/png'
    return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, compact ? 0.88 : 0.96))
  } finally {
    canvas.width = canvas.height = 0
  }
}

/** 图片尺寸从轻量文件头读取，JPEG 等在解码时直接缩小，避免同时展开多张巨图。 */
const readDimensions = (bytes: Uint8Array): { width: number; height: number } | null => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const type = sniffImageMime(bytes)
  if (type === 'image/png' && bytes.length >= 24) {
    return { width: view.getUint32(16), height: view.getUint32(20) }
  }
  if (type === 'image/gif' && bytes.length >= 10) {
    return { width: view.getUint16(6, true), height: view.getUint16(8, true) }
  }
  if (type === 'image/bmp' && bytes.length >= 26) {
    return view.getUint32(14, true) === 12
      ? { width: view.getUint16(18, true), height: view.getUint16(20, true) }
      : { width: Math.abs(view.getInt32(18, true)), height: Math.abs(view.getInt32(22, true)) }
  }
  const ascii = new TextDecoder('ascii').decode(bytes.subarray(12, 16))
  if (type === 'image/webp' && bytes.length >= 30) {
    if (ascii === 'VP8X') {
      const n = (i: number) => bytes[i] + (bytes[i + 1] << 8) + (bytes[i + 2] << 16) + 1
      return { width: n(24), height: n(27) }
    }
    if (ascii === 'VP8L') {
      const bits = view.getUint32(21, true)
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }
    }
    if (ascii === 'VP8 ' && bytes[23] === 0x9d && bytes[24] === 1 && bytes[25] === 0x2a) {
      return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff }
    }
  }
  if (type === 'image/jpeg') {
    let offset = 2
    while (offset + 8 < bytes.length) {
      if (bytes[offset++] !== 0xff) {
        continue
      }
      while (bytes[offset] === 0xff) {
        offset++
      }
      const marker = bytes[offset++]
      if (offset + 7 >= bytes.length) {
        break
      }
      if (marker === 0xda || marker === 0xd9) {
        break
      }
      const size = view.getUint16(offset)
      if (size < 2 || offset + size > bytes.length) {
        break
      }
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { width: view.getUint16(offset + 5), height: view.getUint16(offset + 3) }
      }
      offset += size
    }
  }
  return null
}
/** 旧上传记录优先只读文件头。缺少尺寸信息时才解码，用户停止生成也会停止检查。 */
export const isOversizedUpload = async (blob: Blob, signal: AbortSignal): Promise<boolean> => {
  signal.throwIfAborted()
  const header = await imageHeader(blob, 32, signal)
  signal.throwIfAborted()
  // 常用位图尺寸都在开头。JPEG 尺寸可能跟在相机元数据后面。
  const bytes = sniffImageMime(header) === 'image/jpeg'
    ? await imageHeader(blob, 256 * 1024, signal)
    : header
  signal.throwIfAborted()
  const dimensions = readDimensions(bytes)
  if (dimensions) {
    return Math.max(dimensions.width, dimensions.height) > MAX_IMAGE_EDGE
  }
  const image = await decodeWithImg(blob, signal)
  return Math.max(image.naturalWidth, image.naturalHeight) > MAX_IMAGE_EDGE
}

export class ImageDimensionsError extends UnsupportedImageError {
  constructor() {
    super()
    this.name = 'ImageDimensionsError'
  }
}
const normalize = async (file: File, signal?: AbortSignal, compactHistory = false): Promise<File> => {
  signal?.throwIfAborted()
  const bytes = await imageHeader(file, 256 * 1024, signal)
  signal?.throwIfAborted()
  const actual = sniffImageMime(bytes),
    dimensions = readDimensions(bytes)
  if (dimensions && dimensions.width * dimensions.height > 100_000_000) {
    throw new ImageDimensionsError()
  }
  // Do not turn animated files into a single frame to save space.
  const compact = compactHistory && (actual === 'image/jpeg' ||
    (actual === 'image/png' && !new TextDecoder('ascii').decode(bytes).includes('acTL')))
  const edge = compact ? 1920 : MAX_IMAGE_EDGE
  const scale = dimensions ? Math.min(1, edge / Math.max(dimensions.width, dimensions.height)) : 1
  let source: ImageBitmap | HTMLImageElement, width: number, height: number
  try {
    source = await boundedDecode(
      createImageBitmap(
        file,
        dimensions && scale < 1
          ? {
              resizeWidth: Math.max(1, Math.round(dimensions.width * scale)),
              resizeHeight: Math.max(1, Math.round(dimensions.height * scale)),
              resizeQuality: 'high',
            }
          : {}
      ),
      signal,
      (bitmap) => bitmap.close()
    )
    width = source.width
    height = source.height
  } catch (error) {
    if (signal?.aborted) {
      throw abortReason(signal)
    }
    if (error instanceof ImageDecodeTimeoutError) {
      throw error
    }
    try {
      source = await decodeWithImg(file, signal)
      width = source.naturalWidth || 1024
      height = source.naturalHeight || 1024
    } catch (error) {
      if (signal?.aborted) {
        throw abortReason(signal)
      }
      if (error instanceof ImageDecodeTimeoutError) {
        throw error
      }
      throw new UnsupportedImageError()
    }
  }
  try {
    signal?.throwIfAborted()
    const fits = scale === 1 && Math.max(width, height) <= MAX_IMAGE_EDGE
    if (!compact && actual && SUPPORTED.has(actual) && fits) {
      return originalImage(file, actual)
    }
    const output = await resizeForUpload(source, width, height, actual, compact)
    if (compact && fits && actual && (!output || output.size >= file.size)) {
      return originalImage(file, actual)
    }
    if (!output) {
      throw new UnsupportedImageError()
    }
    signal?.throwIfAborted()
    logEvent('upload', 'image.normalized', {
      inputBytes: file.size,
      outputBytes: output.size,
      originalWidth: dimensions?.width,
      originalHeight: dimensions?.height,
      resized: scale < 1,
    })
    const ext = output.type === 'image/jpeg' ? 'jpg' : output.type === 'image/webp' ? 'webp' : 'png'
    return new File([output], replaceExt(file.name, ext), { type: output.type, lastModified: file.lastModified })
  } finally {
    if ('close' in source) {
      source.close()
    }
  }
}

let imageQueue = Promise.resolve()
/** 解码串行、网络上传仍可并行；失败和取消不会堵住后续图片。 */
export const normalizeImageFile = (file: File, signal?: AbortSignal, compactHistory = false): Promise<File> => {
  const task = imageQueue.then(() => normalize(file, signal, compactHistory))
  imageQueue = task.then(
    () => {},
    () => {}
  )
  return task
}
