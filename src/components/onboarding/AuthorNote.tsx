import { Capacitor } from '@capacitor/core'
import clsx from 'clsx'
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { shareInstalledApk } from '../../services/androidShare.js'
import { copyText } from '../../utils/clipboard.js'
import { diagnosticError, logEvent } from '../../services/diagnostics/log.js'
import { REPO } from '../../services/update.js'
import { openExternal } from '../../utils/openExternal.js'
import { IconDownloadOutline16, IconHeartOutline16, IconImageOutline16, IconLinkOutline16, IconShareOutline16, IconStarOutline16 } from '../base/icons.js'
import { Menu } from '../base/Menu.js'
import { closeTopModal, Modal } from '../base/Modal.js'
import { SupportMark, useDocumentVisible } from '../donate/SupportMark.js'
import donationStyles from '../donate/DonateDialog.module.css'
import styles from './AuthorNote.module.css'

const github = 'https://github.com/' + REPO

const ShareFreeSeek = () => {
  const t = useTranslate()
  const android = Capacitor.getPlatform() === 'android'
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<TranslationKey>()
  const operation = useRef<AbortController>()
  useEffect(() => () => operation.current?.abort(), [])
  const share = async (poster: boolean) => {
    if (operation.current) { return }
    const task = operation.current = new AbortController()
    setFeedback(undefined)
    setBusy(true)
    try {
      if (poster) {
        const [art, delivery] = await Promise.all([
          import('../../services/appPoster.js'), import('../../services/chat/conversationShare.js'),
        ])
        const files = [await art.makeAppPoster()]
        if (task.signal.aborted) { return }
        if (delivery.canShareConversationImages(files)) {
          await delivery.deliverConversationImages(files)
        } else if (await delivery.saveConversationImages(files, false)) {
          setFeedback('authorPosterSaved')
        }
      } else if (android) {
        await shareInstalledApk()
      } else {
        setFeedback(await copyText(github + '/releases/latest') ? 'authorCopied' : 'authorShareFailed')
      }
    } catch (error) {
      const split = error instanceof Error && 'code' in error && error.code === 'SPLIT_INSTALL'
      setFeedback(split ? 'authorSplit' : 'authorShareFailed')
    } finally {
      operation.current = undefined
      setBusy(false)
    }
  }
  return (
    <div className={styles.share}>
      <Menu aboveCenter panelClassName={clsx(donationStyles.palette, styles.shareMenu)} options={[
        { key: 'poster', label: t('authorPoster'), icon: <IconImageOutline16 />, onSelect: () => void share(true) },
        { key: 'app', label: t(android ? 'shareInstaller' : 'authorDownload'),
          icon: android ? <IconDownloadOutline16 /> : <IconLinkOutline16 />, onSelect: () => void share(false) },
      ]}>
        {({ open, toggle }) => (
          <button className={styles.action} type="button" disabled={busy} aria-expanded={open}
            aria-haspopup="menu" onClick={toggle}>
            <IconShareOutline16 />
            <span>{t(busy ? 'authorSharing' : 'authorShare')}</span>
          </button>
        )}
      </Menu>
      {feedback && <p className={styles.linkFailure} role="status">{t(feedback)}</p>}
    </div>
  )
}

export const AuthorNote = ({
  covered = false,
  onClose,
  onDonate,
}: {
  covered?: boolean
  onClose: () => void
  onDonate?: () => void
}) => {
  const t = useTranslate()
  const billingId = useId()
  const visible = useDocumentVisible()
  const [linkFailed, setLinkFailed] = useState(false)
  return (
    <Modal
      title={null}
      ariaLabel={t('authorNoteTitle')}
      className={clsx(donationStyles.palette, styles.surface)}
      mainClassName={styles.reading}
      motion="fade"
      onClose={onClose}
      footer={(close) => (
        <div className={styles.footer}>
          <button className={styles.continue} type="button" onClick={close}>
            {t('authorNoteContinue')}
          </button>
        </div>
      )}
    >
      <article className={styles.letter}>
        <div className={styles.mark} aria-hidden="true">
          <SupportMark animated={visible && !covered} />
        </div>
        <h1 tabIndex={-1} data-modal-initial-focus>
          {t('authorNoteTitle')}
        </h1>
        <section className={styles.billing} aria-labelledby={billingId}>
          <h2 id={billingId}>
            <svg
              width={18}
              height={18}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.7}
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect x={3} y={5} width={18} height={14} rx={3} />
              <path d="M3 9h18m-6 6h3" />
            </svg>
            {t('authorNoteBillingTitle')}
          </h2>
          <p>
            <strong>{t('authorNoteFeeOwner')}</strong>
            {t('authorNoteProviderAccount')}
          </p>
          <p>{t('authorNoteEstimate')}</p>
        </section>
        <div className={styles.closing}>
          <p>
            {t('authorNoteDeveloper')}
            <strong>{t('authorNoteSupportIncome')}</strong>
          </p>
          <p>{t('authorNoteThanks')}</p>
          <p className={styles.signature}>{t('authorNoteSignature')}</p>
        </div>
        <div className={styles.support}>
          <p>{t('authorNoteStarInvitation')}</p>
          <div className={styles.supportActions}>
            <a
              className={styles.action}
              href={github}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(event) => {
                setLinkFailed(false)
                if (Capacitor.isNativePlatform()) {
                  event.preventDefault()
                  void openExternal(github).catch((error) => {
                    logEvent(
                      'app',
                      'onboarding.author-note.github-link-failed',
                      diagnosticError(error),
                      'warn'
                    )
                    setLinkFailed(true)
                  })
                }
              }}
            >
              <IconStarOutline16 />
              <span>{t('authorNoteStar')}</span>
            </a>
            <button
              className={clsx(styles.action, styles.coffee)}
              type="button"
              aria-haspopup={onDonate ? 'dialog' : undefined}
              onClick={onDonate ?? closeTopModal}
            >
              <span aria-hidden="true">
                <IconHeartOutline16 />
              </span>
              <span>{t('authorNoteCoffee')}</span>
            </button>
          </div>
          {linkFailed && (
            <p className={styles.linkFailure} role="alert">
              {t('authorNoteStarOpenFailed')}
            </p>
          )}
          <ShareFreeSeek />
        </div>
      </article>
    </Modal>
  )
}
