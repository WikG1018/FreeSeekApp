import { taskFileName, taskFileMime } from './artifacts.js'

// All-intra VP8 from Android's lossy WebP encoder. The longest recording is
// eight seconds, so a single cluster with millisecond offsets is sufficient.
const number = (n: number) => {
  const bytes = [n & 255]
  while ((n >>>= 8)) {
    bytes.unshift(n & 255)
  }
  return Uint8Array.from(bytes)
}
const text = (value: string) => new TextEncoder().encode(value)
const element = (id: number, ...parts: Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const tag = number(id)
  const size = parts.reduce((sum, bytes) => sum + bytes.length, 0)
  if (size > 12_000_000) {
    throw new Error('Video too large')
  }
  const length = number(size + 0x10000000)
  const out = new Uint8Array(tag.length + length.length + size)
  let offset = 0
  for (const part of [tag, length, ...parts]) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}
const vp8 = (frame: string, width: number, height: number) => {
  const bytes = Uint8Array.from(atob(frame), (c) => c.charCodeAt(0))
  const v = new DataView(bytes.buffer)
  if (v.getUint32(0) !== 0x52494646 || v.getUint32(8) !== 0x57454250) {
    throw new Error('Invalid frame')
  }
  for (let i = 12; i + 8 <= bytes.length; ) {
    const len = v.getUint32(i + 4, true)
    if (i + 8 + len > bytes.length) {
      break
    }
    if (
      v.getUint32(i) === 0x56503820 &&
      len > 10 &&
      !(bytes[i + 8] & 1) &&
      v.getUint16(i + 14, true) === width &&
      v.getUint16(i + 16, true) === height
    ) {
      return bytes.subarray(i + 8, i + 8 + len)
    }
    i += 8 + len + (len % 2)
  }
  throw new Error('Missing VP8 key frame')
}

export const checkRecording = async (blob: Blob, signal: AbortSignal) => {
  signal.throwIfAborted()
  const video = document.createElement('video')
  const url = URL.createObjectURL(blob)
  try {
    await new Promise<void>((resolve, reject) => {
      const abort = () => end(false)
      const end = (success: boolean) => {
        clearTimeout(timer)
        signal.removeEventListener('abort', abort)
        video.onloadeddata = video.onerror = null
        if (success) {
          resolve()
        } else {
          reject(new Error('Cannot decode video'))
        }
      }
      const timer = setTimeout(abort, 5000)
      signal.addEventListener('abort', abort, { once: true })
      video.muted = true
      video.playsInline = true
      video.preload = 'auto'
      video.onloadeddata = () => end(video.videoWidth > 0 && video.videoHeight > 0)
      video.onerror = abort
      video.src = url
    })
  } finally {
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }
}

export const encodeAnimation = (fileName: string, frames: string[], landscape: boolean) => {
  if (
    frames.length < 15 ||
    frames.length > 120 ||
    frames.length % 15 ||
    frames.reduce((n, frame) => n + frame.length, 0) > 11_000_000 ||
    new Set(frames).size < 2
  ) {
    throw new Error('No complete moving scene was recorded')
  }
  const [width, height] = landscape ? [640, 360] : [360, 640]
  const duration = new Uint8Array(8)
  new DataView(duration.buffer).setFloat64(0, (frames.length * 1000) / 15)
  const header = element(
    0x1a45dfa3,
    element(0x4286, number(1)),
    element(0x42f7, number(1)),
    element(0x42f2, number(4)),
    element(0x42f3, number(8)),
    element(0x4282, text('webm')),
    element(0x4287, number(2)),
    element(0x4285, number(2))
  )
  const info = element(
    0x1549a966,
    element(0x2ad7b1, number(1_000_000)),
    element(0x4489, duration),
    element(0x4d80, text('FreeSeek')),
    element(0x5741, text('FreeSeek'))
  )
  const tracks = element(
    0x1654ae6b,
    element(
      0xae,
      element(0xd7, number(1)),
      element(0x73c5, number(1)),
      element(0x83, number(1)),
      element(0x86, text('V_VP8')),
      element(0x23e383, number(66_666_667)),
      element(0xe0, element(0xb0, number(width)), element(0xba, number(height)))
    )
  )
  const cluster = element(
    0x1f43b675,
    element(0xe7, number(0)),
    ...frames.map((frame, i) => {
      const ms = Math.round((i * 1000) / 15)
      return element(0xa3, Uint8Array.of(0x81, ms >> 8, ms & 255, 0x80), vp8(frame, width, height))
    })
  )
  return {
    name: taskFileName(fileName, 'webm'),
    blob: new Blob([header, element(0x18538067, info, tracks, cluster)], {
      type: taskFileMime.webm,
    }),
  }
}
