import { openDB, type DBSchema } from 'idb'
import type { WebSearchResult, WebSearchToolResultBlock } from './types.js'
import { createId } from '../../utils/id.js'
import { httpLink } from '../../utils/webUrl.js'
import { sniffImageMime, normalizeImageFile } from '../image.js'
import { logEvent, warnRecoveryFailure } from '../diagnostics/log.js'

type LocalLink = {
  owners?: string[]
  source: string
  originOnly?: boolean
  project?: {
    file: File
    source: string
    caption: string
    createdAt: number
    width: number
    height: number
    license: 'unverified'
  }
  expires: number
  full?: string
  small?: string
  preview?: Blob
  size: number
  time: number
}
interface Pictures extends DBSchema {
  items: { key: string; value: LocalLink }
}
let db: ReturnType<typeof openDB<Pictures>> | undefined
const connect = () => {
  if (db) {
    return db
  }
  const opening = openDB<Pictures>('freeseek-picture-cache', 1, {
    upgrade: (d) => d.createObjectStore('items'),
    terminated: () => {
      if (db === opening) {
        db = undefined
      }
    },
  })
  db = opening
  // A transient open failure must not poison every subsequent preview and retry.
  void opening.catch(() => {
    if (db === opening) {
      db = undefined
    }
  })
  return opening
}
const pending = new Map<string, LocalLink>()
const trustedUrl = (raw: unknown) => {
  if (
    typeof raw !== 'string' ||
    raw.length > 16384 ||
    !httpLink(raw) ||
    !raw.startsWith('https://')
  ) {
    return
  }
  const u = new URL(raw)
  if (
    u.port ||
    !u.hostname.includes('.') ||
    !/[a-z]$/i.test(u.hostname) ||
    /\.(?:local|localhost|internal|lan|home|arpa|test|onion)$/i.test(u.hostname)
  ) {
    return
  }
  return raw
}
// Only URLs received in a live API response can enter this device-local table.
// Backups contain opaque identifiers, never temporary download capabilities.
export function registerPicture(
  item: WebSearchResult,
  full: unknown,
  small?: unknown,
  seen?: Map<string, string>,
  owner?: string,
  originOnly = false
) {
  const url = trustedUrl(full),
    thumb = trustedUrl(small)
  if (!url && !thumb) {
    return item
  }
  const identity = url ?? thumb ?? ''
  const earlier = seen?.get(identity)
  if (earlier) {
    return { ...item, picture_id: earlier }
  }
  const id = createId()
  seen?.set(identity, id)
  const link = {
    owners: owner ? [owner] : undefined,
    source: item.url,
    originOnly,
    expires: Date.now() + 7 * 86400000,
    full: url,
    small: thumb,
    size: 0,
    time: Date.now(),
  }
  pending.set(id, link)
  void connect()
    .then((d) => d.put('items', link, id))
    .then(() => pending.delete(id))
    .catch(() => {
      if (pending.size > 100) {
        pending.delete(pending.keys().next().value ?? '')
      }
    })
  return { ...item, picture_id: id }
}
export function registerServerPictures(block: WebSearchToolResultBlock, owner?: string) {
  if (!block.kind.includes('image_search')) {
    return
  }
  const seen = new Map<string, string>()
  block.content = block.content.map((item) => {
    if (item.type !== 'web_search_result' || !item.image_url) {
      return item
    }
    const { image_url, ...source } = item
    return registerPicture(source, image_url, undefined, seen, owner, true)
  })
}
// Keep branch references independent. A cache write finishing after deletion
// must never recreate the removed item or restore a removed owner.
export async function changePictureOwners(
  owner: string,
  copy?: { id: string; items: Set<string> }
) {
  const d = await connect()
  const tx = d.transaction('items', 'readwrite')
  let cursor = await tx.store.openCursor()
  while (cursor) {
    const link = cursor.value
    if (link.owners?.includes(owner) && (!copy || copy.items.has(cursor.key))) {
      const owners = copy
        ? [...new Set([...link.owners, copy.id])]
        : link.owners.filter((id) => id !== owner)
      if (owners.length) {
        await cursor.update({ ...link, owners })
      } else {
        await cursor.delete()
      }
    }
    cursor = await cursor.continue()
  }
  await tx.done
}
// Save the verified, metadata-free binary only after the Agent has chosen
// this photo for a deliverable. The selection survives retries and restarts.
export async function retainProjectPicture(id: string, photo: NonNullable<LocalLink['project']>) {
  const d = await connect()
  const tx = d.transaction('items', 'readwrite')
  const link = await tx.store.get(id)
  if (link?.source === photo.source && !link.project) {
    await tx.store.put({ ...link, project: photo }, id)
  }
  await tx.done
}
let cacheEpoch = 0
const storePreview = async (id: string, preview: File, epoch: number) => {
  const d = await connect()
  const tx = d.transaction('items', 'readwrite')
  const link = await tx.store.get(id)
  if (link && cacheEpoch === epoch) {
    await tx.store.put({ ...link, preview, size: preview.size, time: Date.now() }, id)
  }
  await tx.done
}
let trimTimer: number | undefined
export async function pictureCacheBytes(clear = false, forget = false) {
  if (clear || forget) {
    cacheEpoch++
  }
  const d = await connect()
  const tx = d.transaction('items', 'readwrite')
  let size = 0
  try {
    let cursor = await tx.store.openCursor()
    const list: { id: string; time: number; size: number }[] = []
    while (cursor) {
      const link = cursor.value
      if (forget || (link.expires < Date.now() && !link.preview && !link.project)) {
        await cursor.delete()
      } else if (clear) {
        await cursor.update({ ...link, size: 0, preview: undefined })
      } else {
        size += link.size
        if (!link.project) {
          list.push({ id: cursor.key, time: link.time, size: link.size })
        }
      }
      cursor = await cursor.continue()
    }
    list.sort((a, b) => a.time - b.time)
    for (let k = 0; k < list.length && (size > 48 * 1024 * 1024 || list.length - k > 3000); k++) {
      await tx.store.delete(list[k].id)
      size -= list[k].size
    }
    await tx.done
  } catch (error) {
    // Cursor requests and transaction completion can both reject.
    try { tx.abort() } catch { /* already closed */ }
    await tx.done.catch(() => {})
    throw error
  }
  if (forget) {
    pending.clear()
  }
  return size
}
export async function pictureLink(id: string, source: string) {
  const link =
    pending.get(id) ??
    (await connect()
      .then((d) => d.get('items', id))
      .catch(() => undefined))
  return link?.source === source ? link : undefined
}
export class PictureUnavailable extends Error {}
// Keep image decoding bounded even when the user flings through a large gallery.
const waiters = new Set<() => void>()
let active = 0
async function acquire(signal: AbortSignal) {
  signal.throwIfAborted()
  if (active < 3) {
    active++
    return
  }
  return new Promise<void>((resolve, reject) => {
    const ready = () => {
      signal.removeEventListener('abort', abort)
      waiters.delete(ready)
      resolve()
    }
    const abort = () => {
      waiters.delete(ready)
      reject(signal.reason)
    }
    waiters.add(ready)
    signal.addEventListener('abort', abort, { once: true })
  })
}
const release = () => {
  const next = waiters.values().next().value
  if (next) {
    next()
  } else {
    active--
  }
}
export async function readPicture(
  id: string,
  source: string,
  thumbnail: boolean,
  signal: AbortSignal
) {
  const epoch = cacheEpoch
  const link = await pictureLink(id, source)
  signal.throwIfAborted()
  if (thumbnail && link?.preview) {
    logEvent('search', 'image.cache-hit', { bytes: link.preview.size })
    return link.preview
  }
  if (link?.project && !link.originOnly && link.expires <= Date.now()) {
    return thumbnail
      ? renderSelection(link.project.file, undefined, 560, signal)
      : link.project.file
  }
  if (!link || (!link.originOnly && link.expires <= Date.now())) {
    throw new PictureUnavailable()
  }
  const url = thumbnail ? (link.small ?? link.full) : (link.full ?? link.small)
  if (!url) {
    throw new PictureUnavailable()
  }
  await acquire(signal)
  if (signal.aborted) {
    release()
    signal.throwIfAborted()
  }
  let phase = 'request'
  const started = performance.now()
  const ctrl = new AbortController()
  const abort = () => ctrl.abort()
  const timer = setTimeout(abort, 20000)
  signal.addEventListener('abort', abort, { once: true })
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
    }).catch(async (error) => {
      ctrl.signal.throwIfAborted()
      if (error instanceof TypeError) {
        const { readPublicPicture } = await import('../tasks/publicWeb.js')
        const native = await readPublicPicture(url, ctrl.signal)
        if (native) {
          return native
        }
      }
      throw error
    })
    if (res.status === 410 || res.status === 404) {
      throw new PictureUnavailable()
    }
    if (!res.ok || !res.body) {
      throw Error('image unavailable')
    }
    const reader = res.body.getReader()
    const parts: BlobPart[] = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      size += value.byteLength
      if (size > 32 * 1024 * 1024) {
        throw Error('image too large')
      }
      parts.push(value as Uint8Array<ArrayBuffer>)
    }
    phase = 'decode'
    const raw = new Blob(parts)
    const type = sniffImageMime(new Uint8Array(await raw.slice(0, 128).arrayBuffer()))
    if (!type || !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(type)) {
      throw Error('unrecognized image')
    }
    const file = new File([raw], 'picture.' + type.slice(6), { type })
    const valid = await normalizeImageFile(file, signal)
    if (!thumbnail) {
      logEvent('search', 'image.loaded', {
        bytes: size,
        elapsedMs: Math.round(performance.now() - started),
      })
      return valid
    }
    const preview = await renderSelection(valid, undefined, 560, signal)
    if (preview.size < 700 * 1024) {
      if (!signal.aborted) {
        void storePreview(id, preview, epoch).catch((error) => warnRecoveryFailure('storage', 'pictures.cache-write-failed', error))
      }
      if (!trimTimer) {
        trimTimer = window.setTimeout(() => {
          trimTimer = undefined
          void pictureCacheBytes().catch(() => {})
        }, 3000)
      }
    }
    return preview
  } catch (error) {
    if (!signal.aborted) {
      logEvent(
        'search',
        'image.failed',
        {
          phase,
          thumbnail,
          elapsedMs: Math.round(performance.now() - started),
          reason: ctrl.signal.aborted
            ? 'timeout'
            : error instanceof PictureUnavailable
              ? 'expired'
              : 'unavailable',
        },
        'warn'
      )
    }
    throw error
  } finally {
    release()
    clearTimeout(timer)
    abort()
    signal.removeEventListener('abort', abort)
  }
}
export type CropBox = {
  x: number
  y: number
  w: number
  h: number
  ratio?: readonly [number, number]
}

// Round inward so no pixel outside the selection is sent. The tolerance
// corrects floating point drift at exact pixel boundaries (e.g. 12.99999999).
export function selectionPixels(r: CropBox, width: number, height: number, edge = 4096) {
  let x = Math.ceil(r.x * width - 1e-7)
  let y = Math.ceil(r.y * height - 1e-7)
  let w = Math.floor((r.x + r.w) * width + 1e-7) - x
  let h = Math.floor((r.y + r.h) * height + 1e-7) - y
  if (w < 1 || h < 1 || x < 0 || y < 0 || x + w > width || y + h > height) {
    return
  }
  const scale = Math.min(1, edge / Math.max(w, h), Math.sqrt(12500000 / (w * h)))
  if (r.ratio) {
    const [a, b] = r.ratio
    const units = Math.min(w / a, h / b)
    const count = Math.floor(units * scale)
    if (!Number.isFinite(count) || count < 1) {
      return
    }
    // A fractional source rectangle preserves detail even for a small 16:9
    // selection. The exported dimensions are exact multiples of the preset.
    x += (w - units * a) / 2
    y += (h - units * b) / 2
    w = units * a
    h = units * b
    return { x, y, w, h, width: count * a, height: count * b }
  }
  return {
    x,
    y,
    w,
    h,
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
  }
}
export async function renderSelection(
  file: Blob,
  rect?: CropBox,
  edge = 4096,
  signal?: AbortSignal,
  png = false
) {
  signal?.throwIfAborted()
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  const canvas = document.createElement('canvas')
  try {
    signal?.throwIfAborted()
    const r = rect ?? { x: 0, y: 0, w: 1, h: 1 }
    const pixels = selectionPixels(r, bitmap.width, bitmap.height, edge)
    if (!pixels) {
      throw Error('empty selection')
    }
    const { x, y, w, h } = pixels
    canvas.width = pixels.width
    canvas.height = pixels.height
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      throw Error('canvas unavailable')
    }
    if (!png) {
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
    }
    ctx.drawImage(bitmap, x, y, w, h, 0, 0, canvas.width, canvas.height)
    const b = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (v) => (v ? resolve(v) : reject(Error('image encode failed'))),
        png ? 'image/png' : 'image/jpeg',
        edge < 800 ? 0.84 : 0.95
      )
    )
    signal?.throwIfAborted()
    return new File([b], png ? 'picture.png' : 'picture.jpg', { type: b.type })
  } finally {
    bitmap.close()
    canvas.width = canvas.height = 0
  }
}
export async function searchImageBytes(blob: Blob, signal: AbortSignal) {
  const input = await normalizeImageFile(new File([blob], 'picture', { type: blob.type }), signal)
  const jpg = await renderSelection(input, undefined, 4096, signal)
  const bitmap = await createImageBitmap(jpg)
  const min = Math.min(bitmap.width, bitmap.height)
  bitmap.close()
  if (min < 10 || jpg.size > 32 * 1024 * 1024) {
    throw Error('invalid image size')
  }
  logEvent('search', 'image.prepared', { bytes: jpg.size, minEdge: min })
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    const abort = () => reader.abort()
    reader.onloadend = () => {
      signal.removeEventListener('abort', abort)
      if (typeof reader.result === 'string') {
        resolve(reader.result.split(',')[1])
      } else {
        reject(Error('image read failed'))
      }
    }
    signal.throwIfAborted()
    signal.addEventListener('abort', abort, { once: true })
    reader.readAsDataURL(jpg)
  })
}
