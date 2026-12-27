import { memo, useEffect, useRef, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { getSiteName } from '../../services/chat/view.js'
import type { PictureHit } from '../../services/chat/pictures.js'
import { readPicture, PictureUnavailable, pictureLink } from '../../services/api/pictureMedia.js'
import { usePictureApproval } from '../../services/api/imageSearch.js'
import { releaseMessageFileUrl, showImageViewer } from '../messages/imageViewerState.js'
import { toggleSearchPanel } from './searchPanelState.js'
import { openWebsite } from '../base/openWebsite.js'
import { useDrafts } from '../../services/chat/drafts.js'
import { useAttachmentImage } from '../files/useAttachmentImage.js'
import './picture.css'

export type Pictures = { items: PictureHit[]; sessionId: string }
function Tile({ items, index, sessionId }: Pictures & { index: number }) {
  const hit = items[index]
  const t = useTranslate()
  const ref = useRef<HTMLButtonElement>(null)
  const preview = useRef<Blob>()
  const [local, setLocal] = useState(false)
  const [url, setUrl] = useState('')
  const [error, setError] = useState<TranslationKey>()
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    const node = ref.current
    if (!node) {
      return
    }
    let src = ''
    const controller = new AbortController()
    const load = () => {
      void pictureLink(hit.id, hit.source)
        .then((link) => {
          controller.signal.throwIfAborted()
          if (link?.originOnly && !link.preview && !retry) {
            setError('photoLoad')
            return
          }
          setLocal(!!link?.preview && !link.originOnly && link.expires < Date.now())
          return readPicture(hit.id, hit.source, true, controller.signal)
        })
        .then((blob) => {
          if (!blob || controller.signal.aborted) {
            return
          }
          src = URL.createObjectURL(blob)
          preview.current = blob
          setUrl(src)
        })
        .catch((e) => {
          if (!controller.signal.aborted) {
            setError(e instanceof PictureUnavailable ? 'photoExpired' : 'photoBroken')
          }
        })
    }
    if (typeof IntersectionObserver === 'undefined') {
      load()
      return () => {
        controller.abort()
        if (src) {
          releaseMessageFileUrl(src)
        }
      }
    }
    const observer = new IntersectionObserver(
      (events) => {
        if (events.some((e) => e.isIntersecting)) {
          observer.disconnect()
          load()
        }
      },
      { rootMargin: '100px' }
    )
    observer.observe(node)
    return () => {
      observer.disconnect()
      controller.abort()
      preview.current = undefined
      if (src) {
        releaseMessageFileUrl(src)
      }
    }
  }, [hit.id, hit.source, retry])
  return (
    <div className="fs-picture">
      <button
        type="button"
        ref={ref}
        aria-label={t('photoRef', { count: index + 1 }) + ' · ' + hit.alt}
        onClick={(e) => {
          if (error === 'photoLoad') {
            setError(undefined)
            setRetry((n) => n + 1)
            return
          }
          if (error) {
            void openWebsite(hit.source)
            return
          }
          if (url) {
            showImageViewer(url, hit.alt, e.currentTarget, {
              pictures: items, index, sessionId, previewFile: preview.current,
            })
          }
        }}
      >
        {error ? (
          <span className="fs-photo-error">
            {t(error)}
            <br />
            {error === 'photoLoad' ? getSiteName(hit.source) : t('photoSource')}
          </span>
        ) : url ? (
          <img loading="lazy" alt={hit.alt} src={url} onError={() => setError('photoBroken')} />
        ) : null}
        {!error && <small>{local ? t('photoLocal') : getSiteName(hit.source)}</small>}
      </button>
      {error === 'photoBroken' && (
        <button
          type="button"
          className="fs-photo-retry"
          onClick={() => {
            setError(undefined)
            setUrl('')
            setRetry((n) => n + 1)
          }}
        >
          {t('retry')}
        </button>
      )}
    </div>
  )
}
export function PictureGrid({
  items,
  sessionId,
  all = false,
  entry,
  heading,
  interrupted,
}: { all?: boolean; entry?: string; heading?: boolean; interrupted?: boolean } & Pictures) {
  const t = useTranslate()
  const visible = all ? items : items.slice(0, 4)
  if (!items.length) {
    return null
  }
  return (
    <div className="fs-picture-group" data-testid="search-pictures">
      {!all && (heading || items.length > 4) && (
        <div className="fs-pictures-top">
          {heading ? (
            <span>{t('photoCount', { count: items.length })}</span>
          ) : (
            <span>{t('photoResults')}</span>
          )}
          {items.length > 4 && entry && (
            <button
              type="button"
              className="fs-see-gallery"
              onClick={() => toggleSearchPanel(entry, [], { items, sessionId })}
            >
              {t('photoGallery')}
              {!heading ? ' (' + items.length + ')' : ''}
            </button>
          )}
        </div>
      )}
      <div className="fs-pictures" data-count={all ? 'all' : visible.length}>
        {visible.map((hit, index) => (
          <Tile
            key={hit.id || hit.source + index}
            items={items}
            index={index}
            sessionId={sessionId}
          />
        ))}
      </div>
      {all && <p>{t('photoMore')}</p>}
      {interrupted && <p role="status">{t('photoInterrupted')}</p>}
    </div>
  )
}
function Choice({
  id,
  name,
  index,
  choose,
}: {
  id: string
  name: string
  index: number
  choose: () => void
}) {
  const t = useTranslate()
  const draft = useDrafts((s) =>
    [...s.drafts.values()].flatMap((d) => d.attachments).find((a) => a.id === id)
  )
  const src = useAttachmentImage(id, name, true, false, draft?.file)
  return (
    <button type="button" onClick={choose}>
      {src && <img src={src} alt={name} />}
      {t('photoRef', { count: index + 1 })}
    </button>
  )
}
export const PictureApproval = memo(function PictureApproval({ sessionId }: { sessionId: string | null }) {
  const t = useTranslate()
  const approval = usePictureApproval((s) => s.items.find((a) => a.sessionId === sessionId))
  const [choice, setChoice] = useState<string>()
  useEffect(() => setChoice(undefined), [approval])
  if (!approval) {
    return null
  }
  const { choices, photo, respond, needsPermission, refresh } = approval
  const selected = choices.find((c) => c.id === choice)
  return (
    <section role="group" data-testid="photo-approval" className="fs-photo-approval">
      <strong>{t(refresh ? 'photoRefresh' : choices.length ? 'photoAskWhich' : 'photoPermission')}</strong>
      {choices.length > 0 && (
        <div className="fs-photo-choices">
          {choices.map((c, index) => (
            <span key={c.id} data-picked={selected === c}>
              <Choice {...c} index={index} choose={() => setChoice(c.id)} />
            </span>
          ))}
        </div>
      )}
      {(needsPermission || refresh) && (
        <p>
          {photo ? t('photoPrivacy') + ' ' : ''}
          {t(refresh ? 'photoRefreshBill' : 'photoBill')}
        </p>
      )}
      <div className="fs-photo-options">
        <button type="button" onClick={() => respond()}>
          {t('cancel')}
        </button>
        <button
          type="button"
          disabled={!!choices.length && !selected}
          onClick={() => respond(selected?.id ?? 'yes')}
        >
          {t(needsPermission || refresh ? 'photoAgree' : 'send')}
        </button>
      </div>
    </section>
  )
})
