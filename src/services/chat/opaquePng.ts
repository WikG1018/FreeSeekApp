const SIGNATURE_SIZE = 8
const HEADER = 0x4948_4452 // IHDR
const IMAGE_DATA = 0x4944_4154 // IDAT

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index
  for (let bit = 0; bit < 8; bit++) {
    value = (value >>> 1) ^ (value & 1 ? 0xedb8_8320 : 0)
  }
  return value
})

const chunk = (type: number, data: Uint8Array) => {
  const bytes = new Uint8Array(data.length + 12)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, data.length)
  view.setUint32(4, type)
  bytes.set(data, 8)
  let crc = 0xffff_ffff
  for (let index = 4; index < data.length + 8; index++) {
    crc = crcTable[(crc ^ bytes[index]) & 255] ^ (crc >>> 8)
  }
  view.setUint32(data.length + 8, crc ^ 0xffff_ffff)
  return bytes
}

/** Repack an opaque canvas PNG as RGB while keeping its color values and PNG row filters. */
export const compactOpaquePng = async (png: Blob, signal: AbortSignal): Promise<Blob> => {
  if (typeof CompressionStream !== 'function' || typeof DecompressionStream !== 'function') {
    return png
  }
  const bytes = new Uint8Array(await png.arrayBuffer())
  const view = new DataView(bytes.buffer)
  if (
    bytes.length < 33 ||
    view.getUint32(8) !== 13 ||
    view.getUint32(12) !== HEADER ||
    bytes[24] !== 8 ||
    bytes[25] !== 6 ||
    bytes[28] !== 0
  ) {
    return png
  }
  const header = bytes.slice(16, 29)
  header[9] = 2
  const parts = [bytes.subarray(0, SIGNATURE_SIZE), chunk(HEADER, header)]
  const compressed: Uint8Array<ArrayBuffer>[] = []
  let imageDataIndex = -1
  for (let offset = 33; offset + 12 <= bytes.length; ) {
    const length = view.getUint32(offset)
    const type = view.getUint32(offset + 4)
    const end = offset + 12 + length
    if (end > bytes.length) {
      return png
    }
    if (type === IMAGE_DATA) {
      if (imageDataIndex < 0) {
        imageDataIndex = parts.length
      }
      compressed.push(bytes.subarray(offset + 8, end - 4))
    } else {
      parts.push(bytes.subarray(offset, end))
    }
    offset = end
  }
  if (imageDataIndex < 0) {
    return png
  }
  const stride = view.getUint32(16) * 4 + 1
  const expected = stride * view.getUint32(20)
  let column = 0
  let consumed = 0
  const stripAlpha = new TransformStream<Uint8Array, Uint8Array<ArrayBuffer>>({
    transform(input, controller) {
      const output = new Uint8Array(input.length)
      let used = 0
      consumed += input.length
      if (consumed > expected) {
        throw new Error('Unexpected PNG scanline size')
      }
      for (const byte of input) {
        // Each filter depends on the same color in the preceding pixel or row.
        if (column === 0 || (column & 3) !== 0) {
          output[used++] = byte
        }
        if (++column === stride) {
          column = 0
        }
      }
      controller.enqueue(output.subarray(0, used))
    },
    flush() {
      if (consumed !== expected) {
        throw new Error('Incomplete PNG scanlines')
      }
    },
  })
  const stream = new Blob(compressed)
    .stream()
    .pipeThrough(new DecompressionStream('deflate'), { signal })
    .pipeThrough(stripAlpha, { signal })
    .pipeThrough(new CompressionStream('deflate'), { signal })
  const image = new Uint8Array(await new Response(stream).arrayBuffer())
  parts.splice(imageDataIndex, 0, chunk(IMAGE_DATA, image))
  const rgb = new Blob(parts, { type: 'image/png' })
  return rgb.size < png.size ? rgb : png
}
