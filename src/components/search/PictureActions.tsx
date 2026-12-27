import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { addDraftFiles } from '../../services/chat/drafts.js'
import { renderSelection } from '../../services/api/pictureMedia.js'
import { useChatStore, loadBackupFile } from '../../services/chat/store.js'
import { useProviders } from '../../services/providers.js'
import { getSiteName } from '../../services/chat/view.js'
import { openExternal } from '../../utils/openExternal.js'
import { copyText } from '../../utils/clipboard.js'
import {
  canShareConversationImages,
  deliverConversationImages,
  canSaveConversationImagesToGallery,
  saveConversationImages,
} from '../../services/chat/conversationShare.js'
import { showToast } from '../base/toastState.js'
import { closeImageViewer, type PreviewImage } from '../messages/imageViewerState.js'
import type { EditedImage, GalleryPage } from '../messages/useGalleryMedia.js'
import { useTransientPanel } from '../base/transientPanel.js'
import {
  IconShareOutline16,
  IconDownloadOutline16,
  IconLinkOutline16,
  IconRightUpOutline14,
  IconChevronLeftOutline16,
  IconCopyOutline16,
  IconNewChatOutline20,
} from '../base/icons.js'
import './pictureActions.css'

const fileFor = (blob: Blob) => {
  const ext = blob.type.split('/')[1]?.replace('jpeg', 'jpg') || 'png'
  return new File([blob], 'FreeSeek-' + Date.now() + '.' + ext, { type: blob.type })
}

const shareMethod = (file?: File) => {
  if (!file) {
    return 'share'
  }
  try {
    if (canShareConversationImages([file])) {
      return 'share'
    }
  } catch {
    /* Some browsers reject unsupported MIME types before the chooser. */
  }
  return typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard?.write === 'function'
    ? 'copy'
    : 'link'
}

const CropIcon = () => (
  <svg
    aria-hidden="true"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M6 2v14a2 2 0 0 0 2 2h14M2 6h2m5 0h7a2 2 0 0 1 2 2v7m0 5v2" />
  </svg>
)

type Action = 'save' | 'share' | 'copy' | 'link' | 'ask'

export function PictureActions({
  image,
  index,
  page,
  edit,
  retry,
  crop,
  navigate,
}: {
  image: PreviewImage
  index: number
  page?: GalleryPage
  edit?: EditedImage
  retry: () => void
  crop: () => void
  navigate: (delta: number) => void
}) {
  const t = useTranslate()
  const tools = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState<Action>()
  const [status, setStatus] = useState<TranslationKey>()
  const [source, setSource] = useState(false)
  const slide = useRef<{ active: boolean; pending: boolean }>()
  const previous = useRef({ index, edit })
  useEffect(() => {
    if (edit && previous.current.index === index && previous.current.edit !== edit) {
      setStatus('photoEditDone')
    }
    previous.current = { index, edit }
  }, [index, edit])
  const hit = image.pictures?.[index]
  const full = edit?.file ?? page?.original?.file
  const blob = full ?? page?.preview?.file
  const file = useMemo(() => blob && fileFor(blob), [blob])
  const method = shareMethod(file)
  useTransientPanel(source, () => setSource(false))
  useLayoutEffect(() => {
    // A stale operation must not disable the next slide or announce a result there.
    const current = { active: true, pending: false }
    slide.current = current
    setBusy(undefined)
    setSource(false)
    setStatus(undefined)
    return () => {
      current.active = false
    }
  }, [index])
  useEffect(() => {
    if (!status) {
      return
    }
    const timer = window.setTimeout(() => setStatus(undefined), 3600)
    return () => clearTimeout(timer)
  }, [status])

  const apply = async (action: Action) => {
    const current = slide.current
    if (!current?.active || current.pending) {
      return
    }
    current.pending = true
    // Disabling the focused button moves focus to the page in Chromium.
    // Keep keyboard navigation inside the viewer while the chooser is open.
    if (tools.current?.contains(document.activeElement)) {
      tools.current.focus({ preventScroll: true })
    }
    setSource(false)
    setBusy(action)
    setStatus(undefined)
    const notify = (key: TranslationKey) => {
      if (current.active) {
        setStatus(key)
      }
    }
    try {
      if (action === 'link' && hit) {
        if (!(await copyText(hit.source))) {
          throw Error()
        }
        notify('photoLinkCopied')
        return
      }
      const chosen =
        file ?? (image.fileId && (await loadBackupFile(image.fileId).then((b) => b && fileFor(b))))
      if (!chosen || !current.active) {
        throw Error()
      }
      if (action === 'ask') {
        const id = image.sessionId
        if (!id || useChatStore.getState().activeId !== id) {
          notify('photoAskFailed')
          return
        }
        const err = addDraftFiles(id, [chosen], '', {
          selection: useProviders.getState().selection,
          deferUpload: true,
        })
        if (err) {
          notify(err.key)
          return
        }
        closeImageViewer()
        const { closeSearchPanel } = await import('./searchPanelState.js')
        closeSearchPanel()
        showToast({ key: 'photoAdded' })
        return
      }
      // Share needs the actual click in browsers. Avoid any lazy import or
      // network request between the tap and opening the platform sheet.
      if (action === 'share') {
        await deliverConversationImages([chosen])
      } else if (action === 'copy') {
        const png =
          chosen.type === 'image/png'
            ? chosen
            : renderSelection(chosen, undefined, 4096, undefined, true)
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
        notify('photoCopied')
      } else if (action === 'save') {
        const gallery = await canSaveConversationImagesToGallery()
        if (current.active && (await saveConversationImages([chosen], gallery))) {
          notify('photoSaved')
        }
      }
    } catch (error) {
      if ((error as Error)?.name !== 'AbortError') {
        notify(
          action === 'save'
            ? 'photoFailure'
            : action === 'ask'
              ? 'photoAskFailed'
              : action === 'share'
                ? 'photoShareFailed'
                : 'photoCopyFailed'
        )
      }
    } finally {
      current.pending = false
      if (current.active) {
        setBusy(undefined)
      }
    }
  }
  if (image.draft) {
    return (
      <div className="fs-photo-actions" data-draft="">
        <button type="button" onClick={crop}>
          <CropIcon />
          {t('photoCrop')}
        </button>
      </div>
    )
  }
  if (!hit && !image.fileId) {
    return null
  }
  const link = (url: string) => {
    setSource(false)
    const current = slide.current
    void openExternal(url).catch(() => {
      if (current?.active) { setStatus('photoSourceFailed') }
    })
  }
  const shareLabel =
    method === 'share'
      ? full || !file
        ? 'photoShare'
        : 'photoSharePreview'
      : method === 'copy'
        ? full
          ? 'photoCopy'
          : 'photoCopyPreview'
        : 'photoCopyLink'
  const feedback = busy ? 'photoPreparing' : status
  return (
    <>
      {hit && (
        <div className="fs-photo-index">
          <button
            type="button"
            disabled={!index}
            aria-label={t('photoPrev')}
            onClick={() => navigate(-1)}
          >
            <IconChevronLeftOutline16 />
          </button>
          <span aria-live="polite" aria-atomic="true">
            {index + 1} / {image.pictures?.length}
          </span>
          <button
            type="button"
            disabled={index + 1 === image.pictures?.length}
            aria-label={t('photoNext')}
            onClick={() => navigate(1)}
          >
            <IconChevronLeftOutline16 />
          </button>
        </div>
      )}
      {hit && !edit && page?.error && !feedback && (
        <div className="fs-photo-load-error" data-preview={!!page.preview} role="status">
          {page.error !== 'photoLoad' && (
            <span>
              {t(page.error === 'photoBroken' && page.preview ? 'photoOriginalFailed' : page.error)}
            </span>
          )}
          {page.error !== 'photoExpired' && (
            <button type="button" onClick={retry}>
              {t(page.error === 'photoLoad' ? 'photoLoad' : 'retry')}
            </button>
          )}
        </div>
      )}
      <div
        className="fs-photo-actions"
        data-gallery={!!hit || undefined}
        data-edited={!!edit || undefined}
      >
        {feedback && <small role="status">{t(feedback)}</small>}
        {hit && (
          <div className="fs-photo-origin">
            <button
              type="button"
              aria-expanded={hit.origins.length > 1 ? source : undefined}
              onClick={() => (hit.origins.length > 1 ? setSource(!source) : link(hit.source))}
            >
              <IconLinkOutline16 />
              <span>
                {t('photoSource')} · {hit.title || getSiteName(hit.source)}
              </span>
              <IconRightUpOutline14 />
            </button>
            {source && (
              <div className="fs-photo-links">
                {hit.origins.map((url) => (
                  <button key={url} type="button" onClick={() => link(url)}>
                    <span>{getSiteName(url)}</span>
                    <IconRightUpOutline14 />
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        <div className="fs-photo-tools" ref={tools} tabIndex={-1}>
          {hit && (
            <>
              <button type="button" disabled={!!busy || !full} onClick={() => void apply('save')}>
                <IconDownloadOutline16 />
                <span>{t('photoSave')}</span>
              </button>
              <button type="button" disabled={!!busy || !file} onClick={() => void apply(method)}>
                {method === 'share' ? <IconShareOutline16 /> : <IconCopyOutline16 />}
                <span>{t(shareLabel)}</span>
              </button>
              <button
                type="button"
                disabled={!!busy || !page?.original}
                onClick={() => {
                  setSource(false)
                  setStatus(undefined)
                  crop()
                }}
                aria-label={t('photoCrop')}
              >
                <CropIcon />
                <span>{t('photoCrop')}</span>
              </button>
            </>
          )}
          <button
            type="button"
            disabled={!!busy || (!!hit && !full)}
            onClick={() => void apply('ask')}
          >
            <IconNewChatOutline20 />
            <span>{t('photoAsk')}</span>
          </button>
        </div>
      </div>
    </>
  )
}
