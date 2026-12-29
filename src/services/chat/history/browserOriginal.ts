import { Capacitor } from '@capacitor/core'
import { readLocalBytes } from '../../../utils/readLocalBytes.js'
import { logEvent } from '../../diagnostics/log.js'

/** Some ephemeral WebKit stores can clone bytes but reject every Blob/File during commit. */
type ByteOriginal = { bytes: ArrayBuffer; type: string; size: number }
export type BrowserOriginal = Blob | ByteOriginal

export const readableOriginal = (value: BrowserOriginal): Blob => {
  if (value instanceof Blob) {
    return value
  }
  if (!(value.bytes instanceof ArrayBuffer) || value.bytes.byteLength !== value.size) {
    throw new DOMException('Invalid original length', 'NotReadableError')
  }
  return new Blob([value.bytes], { type: value.type })
}

let storeAsBytes = false

/** Retry only a rejected local Blob write, after its transaction aborts. Quota, concurrency and
 * unrelated database errors are never swallowed. No network operation is repeated here. */
export const writeWithOriginals = async <F extends { id: string }, T>(
  files: F[],
  write: (originals: F[], bytes?: ReadonlyMap<string, ByteOriginal>) => Promise<T>
): Promise<T> => {
  if (!files.length || Capacitor.getPlatform() !== 'web') {
    return write(files)
  }
  if (!storeAsBytes) {
    try {
      return await write(files)
    } catch (error) {
      if (
        !(error instanceof DOMException) ||
        error.name !== 'UnknownError' ||
        !/preparing Blob\/File data to be stored/i.test(error.message)
      ) {
        throw error
      }
    }
  }
  // File reads must finish before opening the replacement transaction.
  const bytes = new Map<string, ByteOriginal>()
  for (const file of files) {
    if ('blob' in file && file.blob instanceof Blob) {
      const { size, type } = file.blob
      const buffer = await readLocalBytes(file.blob)
      bytes.set(file.id, { bytes: buffer, type, size })
    }
  }
  const result = await write(files, bytes)
  if (!storeAsBytes && bytes.size) {
    storeAsBytes = true
    logEvent('storage', 'history.original-byte-fallback', { fileCount: bytes.size })
  }
  return result
}
