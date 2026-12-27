import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { renderSelection, selectionPixels, type CropBox } from '../../services/api/pictureMedia.js'
import { replaceDraftImage, type DraftAttachment } from '../../services/chat/drafts.js'
import { useModalStack } from '../base/Modal.js'
import { useDialogFocus } from '../base/useDialogFocus.js'
import { IconRefreshOutline16 } from '../base/icons.js'
import { closeImageViewer } from '../messages/imageViewerState.js'
import './photoCrop.css'

const whole: CropBox = { x: 0, y: 0, w: 1, h: 1 }
const initial: CropBox = { x: 0.1, y: 0.1, w: 0.8, h: 0.8 }
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))
const ratios = [
  [0, 0],
  [1, 1],
  [3, 4],
  [4, 3],
  [16, 9],
] as const
type Size = { width: number; height: number }

// The selection is normalized. Lock proportions in source pixels, not in
// fractions of the display box, so they survive rotation and split screen.
function adjust(b: CropBox, key: string, dx: number, dy: number, aspect: number): CropBox {
  if (key === 'move') {
    return { ...b, x: clamp(b.x + dx, 0, 1 - b.w), y: clamp(b.y + dy, 0, 1 - b.h) }
  }
  const left = key.includes('l')
  const top = key.includes('t')
  const anchorX = left ? b.x + b.w : b.x
  const anchorY = top ? b.y + b.h : b.y
  const maxW = left ? anchorX : 1 - anchorX
  const maxH = top ? anchorY : 1 - anchorY
  let w = clamp(b.w + (left ? -dx : dx), 0.045, maxW)
  let h = clamp(b.h + (top ? -dy : dy), 0.045, maxH)
  if (aspect) {
    w = clamp(
      Math.abs(dx) >= Math.abs(dy * aspect) ? w : h * aspect,
      0.045 * Math.max(1, aspect),
      Math.min(maxW, maxH * aspect)
    )
    h = w / aspect
  }
  return { x: left ? anchorX - w : anchorX, y: top ? anchorY - h : anchorY, w, h }
}

export function PhotoCrop({
  draft,
  source,
  src,
  previous,
  close,
  apply,
}: {
  draft?: DraftAttachment
  source: Blob
  src: string
  previous?: CropBox
  close: () => void
  apply: (file: File | undefined, rect: CropBox, signal: AbortSignal) => Promise<void>
}) {
  const t = useTranslate()
  const [rect, setRect] = useState(previous ?? initial)
  const [size, setSize] = useState<Size>()
  const [ratio, setRatio] = useState(() =>
    Math.max(
      0,
      ratios.findIndex(([w, h]) => previous?.ratio?.[0] === w && previous.ratio[1] === h)
    )
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<TranslationKey>()
  const root = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const current = useRef<{ rect: CropBox; x: number; y: number; key: string; id: number }>()
  const job = useRef<AbortController>()
  const top = useModalStack(close)
  useDialogFocus(root, top)
  useLayoutEffect(() => () => job.current?.abort(), [])
  const [original, setOriginal] = useState<string>()
  useEffect(() => {
    if (!draft?.originalImage) {
      return
    }
    const url = URL.createObjectURL(draft.originalImage)
    setOriginal(url)
    return () => URL.revokeObjectURL(url)
  }, [draft])
  useLayoutEffect(() => {
    const el = stage.current
    const frame = el?.parentElement
    if (!el || !frame || !size) {
      return
    }
    const fit = () => {
      const scale = Math.min(frame.clientWidth / size.width, frame.clientHeight / size.height)
      el.style.width = size.width * scale + 'px'
      el.style.height = size.height * scale + 'px'
      current.current = undefined
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(frame)
    return () => observer.disconnect()
  }, [size])

  const aspect = (i: number) =>
    size && i ? (ratios[i][0] * size.height) / (ratios[i][1] * size.width) : 0
  const select = (i: number) => {
    setRatio(i)
    setError(undefined)
    const a = aspect(i)
    if (!a) {
      return
    }
    const w = Math.min(1, a) * 0.9
    const h = w / a
    setRect({
      x: clamp(rect.x + (rect.w - w) / 2, 0, 1 - w),
      y: clamp(rect.y + (rect.h - h) / 2, 0, 1 - h),
      w,
      h,
    })
  }
  const start = (e: PointerEvent<HTMLDivElement>) => {
    if (current.current || busy || e.button !== 0) {
      return
    }
    e.currentTarget.setPointerCapture(e.pointerId)
    current.current = {
      rect,
      key: (e.target as HTMLElement).dataset.edge ?? 'move',
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
    }
    setError(undefined)
  }
  const selection: CropBox = { ...rect, ratio: ratio ? ratios[ratio] : undefined }
  const reset = rect.w === 1 && rect.h === 1
  const pixels = size && (reset ? size : selectionPixels(selection, size.width, size.height))
  const finish = async () => {
    if (!pixels || job.current) {
      return
    }
    const controller = new AbortController()
    job.current = controller
    const { signal } = controller
    setBusy(true)
    try {
      const file = reset
        ? undefined
        : await renderSelection(source, selection, 4096, signal, source.type === 'image/png')
      if (signal.aborted) {
        return
      }
      if (draft) {
        if (!replaceDraftImage(draft.id, file, selection)) {
          setError('photoCropChanged')
          return
        }
        closeImageViewer()
      } else {
        await apply(file, selection, signal)
        if (!signal.aborted) {
          close()
        }
      }
    } catch {
      if (!signal.aborted) {
        setError('photoInvalid')
      }
    } finally {
      job.current = undefined
      if (!signal.aborted) {
        setBusy(false)
      }
    }
  }

  return (
    <div
      className="fs-crop"
      role="dialog"
      aria-modal="true"
      aria-label={t('photoCropTitle')}
      ref={root}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          close()
          return
        }
        if (e.target !== stage.current || !size || busy) {
          return
        }
        if (e.key === 'Enter') {
          e.preventDefault()
          void finish()
          return
        }
        const n = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].indexOf(e.key)
        if (n < 0) {
          return
        }
        e.preventDefault()
        const step = n % 2 ? 0.01 : -0.01
        setRect(
          adjust(
            rect,
            e.shiftKey ? 'br' : 'move',
            n < 2 ? step : 0,
            n >= 2 ? step : 0,
            aspect(ratio)
          )
        )
      }}
    >
      <header>
        <button type="button" onClick={close}>
          {t('cancel')}
        </button>
        <strong>{t('photoCropTitle')}</strong>
        <button type="button" disabled={busy || !pixels} onClick={() => void finish()}>
          {t('photoDone')}
        </button>
      </header>
      <div className="fs-crop-well">
        <div className="fs-crop-frame">
          <div
            className="fs-crop-img"
            ref={stage}
            tabIndex={0}
            role="group"
            aria-label={t('photoEditHint')}
          >
            {(!draft?.originalImage || original) && (
              <img
                src={original ?? src}
                draggable={false}
                alt={draft?.file.name ?? ''}
                onError={() => setError('photoInvalid')}
                onLoad={({ currentTarget: el }) =>
                  setSize({ width: el.naturalWidth, height: el.naturalHeight })
                }
              />
            )}
            {size && (
              <div
                className="fs-crop-box"
                style={{
                  left: rect.x * 100 + '%',
                  top: rect.y * 100 + '%',
                  width: rect.w * 100 + '%',
                  height: rect.h * 100 + '%',
                }}
                onPointerDown={start}
                onPointerMove={(e) => {
                  const drag = current.current
                  const el = stage.current
                  if (!el || !drag || drag.id !== e.pointerId || busy) {
                    return
                  }
                  const bounds = el.getBoundingClientRect()
                  if (!bounds.width || !bounds.height) {
                    return
                  }
                  setRect(
                    adjust(
                      drag.rect,
                      drag.key,
                      (e.clientX - drag.x) / bounds.width,
                      (e.clientY - drag.y) / bounds.height,
                      aspect(ratio)
                    )
                  )
                }}
                onLostPointerCapture={() => {
                  current.current = undefined
                }}
              >
                {['tl', 'tr', 'br', 'bl'].map((k) => (
                  <i key={k} data-edge={k} />
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
      <footer>
        <div className="fs-crop-meta">
          <span>
            {pixels ? pixels.width + ' × ' + pixels.height : size ? t('photoTooSmall') : ''}
          </span>
          <button
            type="button"
            disabled={busy || !size}
            onClick={() => {
              select(0)
              setRect(whole)
            }}
          >
            <IconRefreshOutline16 />
            {t('photoReset')}
          </button>
        </div>
        <div className="fs-crop-ratios" role="group" aria-label={t('photoRatio')}>
          {ratios.map(([x, y], i) => (
            <button
              key={i}
              type="button"
              disabled={busy || !size}
              aria-pressed={i === ratio}
              onClick={() => select(i)}
            >
              <span aria-hidden="true">
                <i
                  style={
                    i ? { width: (22 * x) / Math.max(x, y), height: (22 * y) / Math.max(x, y) } : {}
                  }
                />
              </span>
              {i ? x + ':' + y : t('photoFree')}
            </button>
          ))}
        </div>
        <p role="status" data-error={!!error || undefined}>
          {t(error ?? (busy ? 'photoEditing' : draft ? 'photoCropHint' : 'photoEditHint'))}
        </p>
      </footer>
    </div>
  )
}
