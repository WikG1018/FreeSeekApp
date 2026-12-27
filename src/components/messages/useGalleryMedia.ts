import { useEffect, useRef, useState } from 'react'
import type { TranslationKey } from '../../i18n/index.js'
import {
  pictureLink,
  PictureUnavailable,
  readPicture,
  type CropBox,
} from '../../services/api/pictureMedia.js'
import type { PreviewImage } from './imageViewerState.js'

export type GalleryFrame = { url: string; width: number; height: number; file?: Blob }
export type EditedImage = GalleryFrame & { file: File; rect: CropBox }
export type GalleryPage = {
  preview?: GalleryFrame
  original?: GalleryFrame & { file: Blob }
  error?: TranslationKey
}

// The grid owns the entry thumbnail. Other URLs belong only to this viewer,
// including previews read from local storage after the grid has unmounted.
async function decoded(blob: Blob, signal: AbortSignal): Promise<GalleryFrame> {
  signal.throwIfAborted()
  const url = URL.createObjectURL(blob)
  const img = new Image()
  try {
    await new Promise<void>((resolve, reject) => {
      const abort = () => {
        img.removeAttribute('src')
        reject(signal.reason)
      }
      const done = () => {
        signal.removeEventListener('abort', abort)
        resolve()
      }
      const fail = () => {
        signal.removeEventListener('abort', abort)
        reject(new Error('Cannot decode image'))
      }
      signal.addEventListener('abort', abort, { once: true })
      img.onerror = fail
      img.onload = () => {
        if (typeof img.decode === 'function') {
          void img.decode().then(done, fail)
        } else {
          done()
        }
      }
      img.src = url
    })
    signal.throwIfAborted()
    if (!img.naturalWidth || !img.naturalHeight) {
      throw new Error('Empty image')
    }
    return { url, width: img.naturalWidth, height: img.naturalHeight, file: blob }
  } catch (error) {
    URL.revokeObjectURL(url)
    throw error
  }
}

async function loadPreview(hit: { id: string; source: string }, signal: AbortSignal) {
  const link = await pictureLink(hit.id, hit.source)
  // Never fetch an adjacent original or visit an external site in advance.
  if (
    signal.aborted ||
    !link ||
    (!link.preview && (!link.small || link.originOnly || link.small === link.full || !link.full))
  ) {
    return
  }
  const blob = link.preview ?? (await readPicture(hit.id, hit.source, true, signal))
  return decoded(blob, signal)
}

export function useGalleryMedia(image: PreviewImage, index: number) {
  const [attempt, setAttempt] = useState(0)
  const [pages, setPages] = useState(() => {
    const initial = new Map<number, GalleryPage>()
    if (image.pictures) {
      initial.set(image.index ?? 0, {
        preview: {
          url: image.src,
          width: image.width,
          height: image.height,
          file: image.previewFile,
        },
      })
    }
    return initial
  })
  const [entries] = useState(() => new Map(pages))
  // An edit belongs to this open viewer only. Keep it separate from downloaded
  // originals, which may be evicted and decoded again as the user swipes.
  const [edits, setEdits] = useState<Map<number, EditedImage>>(() => new Map())
  const urls = useRef(new Map<number, string>())
  const applyEdit = async (file: File | undefined, rect: CropBox, signal: AbortSignal) => {
    const next = file && { ...(await decoded(file, signal)), file, rect }
    if (signal.aborted) {
      if (next) {
        URL.revokeObjectURL(next.url)
      }
      return
    }
    const old = urls.current.get(index)
    if (old) {
      URL.revokeObjectURL(old)
    }
    const updated = new Map(edits)
    if (next) {
      urls.current.set(index, next.url)
      updated.set(index, next)
    } else {
      urls.current.delete(index)
      updated.delete(index)
    }
    setEdits(updated)
  }
  // A neighbouring preview can still be loading when the user swipes to it.
  // Keep that request alive while the slide stays in the three-page window.
  const [previews] = useState(() => new Map<number, AbortController>())
  const requested = useRef<number>()
  const retry = () => {
    requested.current = index
    setAttempt((n) => n + 1)
  }

  useEffect(() => {
    const editUrls = urls.current
    return () => {
      for (const url of editUrls.values()) {
        URL.revokeObjectURL(url)
      }
      editUrls.clear()
      for (const request of previews.values()) {
        request.abort()
      }
      previews.clear()
      for (const page of entries.values()) {
        if (page.preview && page.preview.url !== image.src) {
          URL.revokeObjectURL(page.preview.url)
        }
        if (page.original) {
          URL.revokeObjectURL(page.original.url)
        }
      }
      entries.clear()
    }
  }, [entries, previews, image.src])

  useEffect(() => {
    const hits = image.pictures
    if (!hits) {
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    const explicitlyRequested = requested.current === index
    requested.current = undefined
    const update = (position: number, patch: GalleryPage) => {
      if (signal.aborted) {
        return
      }
      entries.set(position, { ...entries.get(position), ...patch })
      setPages(new Map(entries))
    }

    for (const [position, request] of previews) {
      if (Math.abs(index - position) > 1) {
        request.abort()
        previews.delete(position)
      }
    }
    for (const [position, entry] of entries) {
      if (Math.abs(index - position) > 1) {
        if (entry.preview && entry.preview.url !== image.src) {
          URL.revokeObjectURL(entry.preview.url)
        }
        if (entry.original) {
          URL.revokeObjectURL(entry.original.url)
        }
        entries.delete(position)
      }
    }
    // After the slide has landed, keep the neighbouring preview rather than
    // large decoded originals. Small originals can serve an immediate reversal.
    const trim = window.setTimeout(() => {
      for (const [position, page] of entries) {
        const original = page.original
        if (
          position !== index &&
          original &&
          page.preview &&
          (original.file.size > 3 * 1024 * 1024 || original.width * original.height > 3000000)
        ) {
          URL.revokeObjectURL(original.url)
          update(position, { original: undefined })
        }
      }
    }, 310)
    const current = entries.get(index)
    update(index, { error: undefined })
    const preview = (position: number) => {
      const hit = hits[position]
      const existing = entries.get(position)
      if (!hit || existing?.preview || existing?.original || previews.has(position)) {
        return
      }
      if (position === image.index) {
        update(position, {
          preview: {
            url: image.src,
            width: image.width,
            height: image.height,
            file: image.previewFile,
          },
        })
        return
      }
      const request = new AbortController()
      previews.set(position, request)
      void loadPreview(hit, request.signal)
        .then((frame) => {
          if (!frame) {
            return
          }
          const entry = entries.get(position)
          if (request.signal.aborted || entry?.original) {
            URL.revokeObjectURL(frame.url)
            return
          }
          entries.set(position, { ...entry, preview: frame })
          setPages(new Map(entries))
        })
        // A missing preview must not block a perfectly good original.
        .catch(() => {})
        .finally(() => {
          if (previews.get(position) === request) {
            previews.delete(position)
          }
        })
    }

    const load = async () => {
      if (current?.original) {
        return
      }
      const hit = hits[index]
      const link = await pictureLink(hit.id, hit.source)
      signal.throwIfAborted()
      if (link?.originOnly && !link.preview && !current?.preview && !explicitlyRequested) {
        update(index, { error: 'photoLoad' })
        return
      }
      const file = await readPicture(hit.id, hit.source, false, signal)
      const frame = await decoded(file, signal)
      if (signal.aborted) {
        URL.revokeObjectURL(frame.url)
        return
      }
      previews.get(index)?.abort()
      update(index, { original: { ...frame, file }, error: undefined })
    }
    preview(index)
    // Let rapid swipes settle before requesting large files.
    const timer = window.setTimeout(
      () => {
        void load().catch((error) => {
          if (!signal.aborted) {
            update(index, {
              error: error instanceof PictureUnavailable ? 'photoExpired' : 'photoBroken',
            })
          }
        })
      },
      explicitlyRequested || index === image.index ? 0 : 80
    )
    for (const position of [index - 1, index + 1]) {
      preview(position)
    }
    return () => {
      clearTimeout(timer)
      clearTimeout(trim)
      controller.abort()
    }
  }, [image, index, attempt, entries, previews])
  return { pages, retry, edits, applyEdit }
}
