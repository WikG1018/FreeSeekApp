import {
  memo,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react'
import { PictureActions } from '../search/PictureActions.js'
import { PhotoCrop } from '../search/PhotoCrop.js'
import { useGalleryMedia } from './useGalleryMedia.js'
import {
  useGalleryTrack,
  reducedImageMotion as reduceMotion,
  slideOffset,
} from './useGalleryTrack.js'
import { createPortal } from 'react-dom'
import { useTranslate } from '../../i18n/index.js'
import { IconCloseOutline16 } from '../base/icons.js'
import { useModalStack } from '../base/Modal.js'
import { useDialogFocus } from '../base/useDialogFocus.js'
import {
  boundedView,
  fitImage,
  FITTED_VIEW,
  IMAGE_UNCROPPED,
  thumbnailFrame,
  viewTransform,
  zoomAround,
  type ImageFit,
  type ImageView,
  type Point,
} from './imageViewerGeometry.js'
import { closeImageViewer, type PreviewImage } from './imageViewerState.js'
import styles from './ImageViewer.module.css'

const ENTER = { duration: 265, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }
const EXIT = { duration: 215, easing: 'cubic-bezier(0.3, 0, 0.2, 1)', fill: 'forwards' } as const
const REST_FRAME = { opacity: 1, clipPath: IMAGE_UNCROPPED, transform: viewTransform(FITTED_VIEW) }
const movedBy = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
const point = (event: { clientX: number; clientY: number }): Point => ({
  x: event.clientX,
  y: event.clientY,
})

// One contact pans. A second contact rebases the same gesture on their midpoint and span.
const contactFrame = (points: Map<number, Point>) => {
  const [a, b] = points.values()
  return b
    ? { center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, span: Math.max(1, movedBy(a, b)) }
    : { center: a, span: 0 }
}

function visibleThumbnail(image: PreviewImage, index: number) {
  if (!image.pictures || index === image.index) {
    return image.thumbnail
  }
  const target = image.thumbnail.closest('.fs-pictures')?.children[index]?.querySelector('button')
  return target instanceof HTMLButtonElement && target.querySelector('img')?.naturalWidth
    ? target
    : null
}

export const ImageViewer = memo(function ImageViewer({ image }: { image: PreviewImage }) {
  const t = useTranslate()
  const dialog = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLButtonElement>(null)
  const picture = useRef<HTMLElement | null>(null)
  const shade = useRef<HTMLDivElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const [cropping, setCropping] = useState(false)
  const gallery = useGalleryTrack(image)
  const { index, reset } = gallery
  const { pages, edits, applyEdit, retry } = useGalleryMedia(image, index)
  const page = pages.get(index)
  const edit = edits.get(index)
  const frame = edit ?? page?.original ?? page?.preview
  const source = image.draft?.originalImage ?? image.draft?.file ?? page?.original?.file
  const ratio = (frame?.width ?? image.width) / (frame?.height ?? image.height)
  const thumbnail = visibleThumbnail(image, index)
  const tapTimer = useRef<number>()
  const cancelTap = useCallback(() => {
    clearTimeout(tapTimer.current)
    tapTimer.current = undefined
  }, [])
  const navigate = (delta: number) => {
    if (state.closing) {
      return
    }
    cancelTap()
    gallery.navigate(delta)
  }
  const bindPicture = useCallback((el: HTMLElement | null) => {
    picture.current = el
  }, [])
  const [failed, setFailed] = useState(false)
  const interaction = useRef({
    index,
    view: FITTED_VIEW,
    fit: null as ImageFit | null,
    frame: 0,
    motion: [] as Animation[],
    closing: false,
    points: new Map<number, Point>(),
    baseline: null as (ReturnType<typeof contactFrame> & { view: ImageView }) | null,
    moved: false,
  })
  const state = interaction.current

  const cancelMotion = useCallback(() => {
    const motion = interaction.current.motion
    for (const animation of motion) {
      animation.cancel()
    }
    motion.length = 0
  }, [])

  const paint = useCallback(() => {
    const state = interaction.current
    state.frame = 0
    if (picture.current && stage.current) {
      picture.current.style.transform = viewTransform(state.view)
      stage.current.toggleAttribute('data-zoomed', state.view.scale > 1)
    }
  }, [])

  const moveTo = useCallback(
    (view: ImageView) => {
      const state = interaction.current
      if (state.fit && !state.closing) {
        state.view = boundedView(view, state.fit)
        if (!state.frame) {
          state.frame = requestAnimationFrame(paint)
        }
      }
    },
    [paint]
  )

  const close = () => {
    if (state.closing) {
      return
    }
    state.closing = true
    cancelTap()
    gallery.finish()
    const img = picture.current
    if (!state.fit || !img?.animate || !shade.current || !closeButton.current || reduceMotion()) {
      closeImageViewer()
      return
    }

    // Use the current pixels when closing during entry or just after a zoom gesture.
    const current = getComputedStyle(img)
    const from = {
      transform: current.transform,
      clipPath: current.clipPath,
      opacity: current.opacity,
    }
    const shadeOpacity = getComputedStyle(shade.current).opacity
    const buttonOpacity = getComputedStyle(closeButton.current).opacity
    cancelMotion()
    cancelAnimationFrame(state.frame)
    const target =
      !failed && thumbnail && (!image.pictures || frame) && thumbnailFrame(thumbnail, state.fit)
    const animation = img.animate(
      [from, target || { ...from, transform: `${from.transform} scale(0.97)`, opacity: 0 }],
      EXIT
    )
    animation.onfinish = closeImageViewer
    dialog.current?.setAttribute('data-exiting', '')
    state.motion = [
      animation,
      shade.current.animate([{ opacity: shadeOpacity }, { opacity: 0 }], EXIT),
      closeButton.current.animate([{ opacity: buttonOpacity }, { opacity: 0 }], {
        ...EXIT,
        duration: 125,
      }),
    ]
  }

  useLayoutEffect(
    () => () => {
      cancelTap()
      cancelMotion()
    },
    [cancelTap, cancelMotion]
  )
  const isTop = useModalStack(close)
  useDialogFocus(dialog, isTop)

  useLayoutEffect(() => {
    const state = interaction.current
    const touchArea = stage.current
    const img = picture.current
    const backdrop = shade.current
    const control = closeButton.current
    if (!touchArea || !img || !backdrop || !control) {
      return
    }

    const switched = state.index !== index
    state.index = index
    const measure = (force = false) => {
      const area = touchArea.getBoundingClientRect()
      const previous = state.fit
      if (
        state.closing ||
        !area.width ||
        !area.height ||
        (!force &&
          previous &&
          previous.area.width === area.width &&
          previous.area.height === area.height &&
          previous.area.left === area.left &&
          previous.area.top === area.top)
      ) {
        return
      }

      const fit = fitImage(area, { width: ratio, height: 1 })
      state.fit = fit
      const { width, height } = fit
      img.style.width = `${width}px`
      img.style.height = `${height}px`
      img.style.left = `${(area.width - width) / 2}px`
      img.style.top = `${(area.height - height) / 2}px`
      if (previous) {
        const resized = previous.area.width !== area.width || previous.area.height !== area.height
        if (resized) {
          reset()
        }
        if ((switched && force) || resized) {
          cancelMotion()
          cancelTap()
          state.points.clear()
          state.baseline = null
          state.moved = true
          touchArea.removeAttribute('data-dragging')
        }
        state.view =
          switched && force
            ? FITTED_VIEW
            : boundedView(
                {
                  scale: state.view.scale,
                  x: (state.view.x * width) / previous.width,
                  y: (state.view.y * height) / previous.height,
                },
                fit
              )
      }
      cancelAnimationFrame(state.frame)
      paint()
      if (!previous && img.animate && !reduceMotion()) {
        const from = thumbnailFrame(image.thumbnail, fit) ?? {
          ...REST_FRAME,
          opacity: 0,
          transform: viewTransform({ ...FITTED_VIEW, scale: 0.98 }),
        }
        state.motion = [
          img.animate([from, REST_FRAME], ENTER),
          backdrop.animate([{ opacity: 0 }, { opacity: 1 }], ENTER),
          control.animate([{ opacity: 0 }, { opacity: 1 }], {
            ...ENTER,
            delay: 45,
            duration: 180,
            fill: 'backwards',
          }),
        ]
      }
    }

    thumbnail?.setAttribute('data-image-viewer-source', '')
    measure(true)
    const observer = new ResizeObserver(() => measure())
    observer.observe(touchArea)
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      if (
        state.fit &&
        !state.closing &&
        (img instanceof HTMLImageElement ? img : img.querySelector('img'))?.naturalWidth
      ) {
        cancelMotion()
        const at = point(event)
        const delta = Math.min(120, Math.max(-120, event.deltaY * (event.deltaMode ? 16 : 1)))
        moveTo(
          zoomAround(state.view, state.fit, at, at, state.view.scale * Math.exp(-delta * 0.005))
        )
      }
    }
    touchArea.addEventListener('wheel', wheel, { passive: false })
    return () => {
      observer.disconnect()
      cancelAnimationFrame(state.frame)
      touchArea.removeEventListener('wheel', wheel)
      thumbnail?.removeAttribute('data-image-viewer-source')
      if (image.pictures && !state.closing) {
        img.removeAttribute('style')
      }
    }
  }, [cancelMotion, cancelTap, image, index, ratio, thumbnail, moveTo, paint, reset])

  const start = (event: PointerEvent<HTMLButtonElement>) => {
    if (state.closing || event.button !== 0 || state.points.size >= 2) {
      return
    }
    if (!state.points.size) {
      state.moved = false
      if (state.view.scale === 1 && image.pictures) {
        gallery.start(point(event), event.timeStamp)
      }
      if (tapTimer.current) {
        clearTimeout(tapTimer.current)
      }
    } else {
      cancelTap()
      gallery.finish()
    }
    state.points.set(event.pointerId, point(event))
    state.baseline = { ...contactFrame(state.points), view: state.view }
    state.moved ||= state.points.size === 2
    event.currentTarget.setPointerCapture?.(event.pointerId)
    event.currentTarget.setAttribute('data-dragging', '')
  }

  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const { fit, baseline, points } = state
    if (state.closing || failed || !fit || !baseline || !points.has(event.pointerId)) {
      return
    }
    points.set(event.pointerId, point(event))
    const next = contactFrame(points)
    state.moved ||= movedBy(baseline.center, next.center) > 6
    if (state.moved) {
      cancelTap()
      cancelMotion()
      if (points.size === 1 && gallery.move(next.center)) {
        return
      }
      const scale = baseline.span
        ? (baseline.view.scale * next.span) / baseline.span
        : baseline.view.scale
      moveTo(zoomAround(baseline.view, fit, baseline.center, next.center, scale))
    }
  }

  const end = (event: PointerEvent<HTMLButtonElement>) => {
    if (!state.points.delete(event.pointerId)) {
      return
    }
    const swiped = gallery.finish(
      event.type === 'pointerup' ? point(event) : undefined,
      event.timeStamp
    )
    if (swiped || event.type !== 'pointerup') {
      cancelTap()
    }
    state.moved ||= swiped
    state.moved ||= event.type !== 'pointerup'
    state.baseline = state.points.size ? { ...contactFrame(state.points), view: state.view } : null
    if (!state.points.size) {
      event.currentTarget.removeAttribute('data-dragging')
      // Some WebViews suppress the synthetic click after a multi-touch gesture.
      // Complete later taps directly from their pointer event.
      if (
        event.type === 'pointerup' &&
        !image.pictures &&
        event.pointerType === 'touch' &&
        !state.moved
      ) {
        close()
      }
    }
  }

  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    const { view, fit } = state
    if (!fit || state.closing || failed) {
      return
    }
    if (cropping) {
      return
    }
    if (image.pictures && view.scale === 1 && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
      event.preventDefault()
      navigate(event.key === 'ArrowRight' ? 1 : -1)
      return
    }
    let next: ImageView
    switch (event.key) {
      case '+':
      case '=':
      case '-':
        next = zoomAround(
          view,
          fit,
          fit.center,
          fit.center,
          view.scale * (event.key === '-' ? 0.8 : 1.25)
        )
        break
      case '0':
        next = FITTED_VIEW
        break
      case 'ArrowLeft':
        next = { ...view, x: view.x + 56 }
        break
      case 'ArrowRight':
        next = { ...view, x: view.x - 56 }
        break
      case 'ArrowUp':
        next = { ...view, y: view.y + 56 }
        break
      case 'ArrowDown':
        next = { ...view, y: view.y - 56 }
        break
      default:
        return
    }
    event.preventDefault()
    cancelMotion()
    moveTo(next)
  }

  return createPortal(
    <div
      className={styles.viewer}
      data-gallery={image.pictures ? '' : undefined}
      data-draft={image.draft ? '' : undefined}
      data-cropping={cropping ? '' : undefined}
      role="dialog"
      aria-modal="true"
      aria-label={image.pictures?.[index].alt ?? image.name}
      ref={dialog}
      onKeyDown={key}
      onPointerDownCapture={(e) => {
        if (e.target !== stage.current) {
          cancelTap()
        }
      }}
    >
      <div ref={shade} className={styles.shade} />
      <button
        type="button"
        className={styles.stage}
        ref={stage}
        aria-label={t('messageImageClose')}
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        onLostPointerCapture={end}
        onClick={(event) => {
          if (image.pictures && event.detail !== 0 && !state.moved && state.fit) {
            if (tapTimer.current) {
              clearTimeout(tapTimer.current)
              tapTimer.current = undefined
              cancelMotion()
              const at = point(event)
              moveTo(
                state.view.scale > 1 ? FITTED_VIEW : zoomAround(state.view, state.fit, at, at, 2.4)
              )
            } else {
              tapTimer.current = window.setTimeout(close, 260)
            }
          } else if (event.detail === 0 || !state.moved) {
            close()
          }
        }}
      >
        {image.pictures ? (
          <span ref={gallery.track} className={styles.track} data-gallery-track="">
            {image.pictures.slice(Math.max(0, index - 1), index + 2).map((hit, j) => {
              const i = Math.max(0, index - 1) + j
              const item = pages.get(i)
              const displayed = edits.get(i) ?? item?.original
              const active = i === index
              return (
                <span
                  key={i}
                  className={styles.slide}
                  data-gallery-index={i}
                  aria-hidden={!active}
                  style={{ transform: slideOffset(i - index) }}
                >
                  <span ref={active ? bindPicture : undefined} className={styles.frame}>
                    {item?.preview && !edits.has(i) && (
                      <img
                        src={item.preview.url}
                        draggable={false}
                        alt={item.original ? '' : hit.alt}
                        className={styles.preview}
                      />
                    )}
                    {displayed && (
                      <img
                        key={displayed.url}
                        src={displayed.url}
                        alt={hit.alt}
                        draggable={false}
                        className={styles.original}
                      />
                    )}
                  </span>
                </span>
              )
            })}
          </span>
        ) : (
          <img
            ref={bindPicture}
            className={styles.picture}
            src={image.src}
            alt={image.name}
            draggable={false}
            onError={() => setFailed(true)}
          />
        )}
      </button>
      {image.draft && <span className={styles.heading}>{image.name}</span>}
      {image.pictures && !edit && !page?.original && !page?.error && (
        <span key={index} className={styles.loading} role="status">
          {t(page?.preview ? 'photoLoadingFull' : 'photoLoading')}
        </span>
      )}
      {cropping && source && (
        <PhotoCrop
          draft={image.draft}
          source={source}
          src={page?.original?.url ?? image.src}
          previous={image.draft?.cropBox ?? edit?.rect}
          close={() => setCropping(false)}
          apply={async (file, rect, signal) => {
            await applyEdit(file, rect, signal)
            if (!signal.aborted) {
              moveTo(FITTED_VIEW)
            }
          }}
        />
      )}
      {(!failed || image.pictures) && (
        <PictureActions
          image={image}
          index={index}
          page={page}
          edit={edit}
          retry={retry}
          crop={() => setCropping(true)}
          navigate={navigate}
        />
      )}
      {failed && (
        <p className={styles.error} role="status">
          {t('messageImageUnavailable')}
        </p>
      )}
      <button
        type="button"
        className={styles.close}
        ref={closeButton}
        aria-label={t('close')}
        data-dialog-initial
        onClick={close}
      >
        <IconCloseOutline16 />
      </button>
    </div>,
    document.body
  )
})
