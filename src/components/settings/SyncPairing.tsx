import { useEffect, useRef, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { isAndroidCamera, takeAndroidPhoto } from '../../services/photoCapture.js'
import { copyText } from '../../utils/clipboard.js'
import { Button } from '../base/Button.js'
import { IconCameraOutline16, IconCopyOutline16, IconImageOutline16 } from '../base/icons.js'
import { WebcamDialog } from '../chatInput/WebcamDialog.js'
import styles from './SyncSettings.module.css'

export const PairingInvite = ({ code }: { code: string }) => {
  const t = useTranslate()
  const [image, setImage] = useState<string>()
  const [copied, setCopied] = useState<boolean>()
  useEffect(() => {
    let current = true
    void import('qr')
      .then(({ encodeQR }) => encodeQR(code, 'data-url', { scale: 5, border: 4, ecc: 'medium' }))
      .then((url) => {
        if (current) {
          setImage(url)
        }
      })
      .catch(() => {
        if (current) {
          setImage('')
        }
      })
    return () => {
      current = false
    }
  }, [code])
  return (
    <div className={styles.invite}>
      <p className={styles.help}>{t('syncInvite')}</p>
      {image ? (
        <img className={styles.qr} src={image} alt={t('syncQr')} />
      ) : (
        image === '' && (
          <p role="alert" className={styles.error}>
            {t('syncQrFailed')}
          </p>
        )
      )}
      <code dir="ltr" className={styles.code}>
        {code}
      </code>
      <Button variant="outlined" size="m" onClick={async () => setCopied(await copyText(code))}>
        <IconCopyOutline16 />
        {t(copied ? 'copied' : 'syncCopy')}
      </Button>
      {copied === false && (
        <p role="alert" className={styles.error}>
          {t('syncCopyFailed')}
        </p>
      )}
    </div>
  )
}

const pairingCode = /^FreeSeek1:(?:\d{1,3}\.){3}\d{1,3}:\d{1,5}:[a-f0-9]{32}$/

// Decode only a local raster image. A QR result is never opened as an external URL.
const readQr = async (file: File) => {
  if (file.size > 24 * 1024 * 1024 || !/^image\/(?:png|jpeg|webp)$/i.test(file.type)) {
    throw new Error('Invalid QR image')
  }
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () => reject(new Error('Unreadable image'))
      image.src = url
    })
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight))
    canvas.width = Math.round(image.naturalWidth * scale)
    canvas.height = Math.round(image.naturalHeight * scale)
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      throw new Error('Image unavailable')
    }
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    const { decodeQR } = await import('qr/decode.js')
    const code = decodeQR(ctx.getImageData(0, 0, canvas.width, canvas.height), { timeLimit: 200 })
    if (!pairingCode.test(code)) {
      throw new Error('Unknown pairing code')
    }
    return code
  } finally {
    URL.revokeObjectURL(url)
  }
}

export const PairingInput = ({
  join,
  onEdit,
}: {
  join: (code: string) => void
  onEdit: () => void
}) => {
  const t = useTranslate()
  const [code, setCode] = useState('')
  const [error, setError] = useState<TranslationKey>()
  const [scanning, setScanning] = useState(false)
  const [camera, setCamera] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const gallery = useRef<HTMLInputElement>(null)
  const change = (value: string) => {
    onEdit()
    setError(undefined)
    setCode(value.trim())
  }
  const paste = async () => {
    try {
      change((await navigator.clipboard.readText()).slice(0, 128))
    } catch {
      setError('syncPasteFailed')
      input.current?.focus()
    }
  }
  const scan = async (file?: File) => {
    setScanning(true)
    change('')
    try {
      const image = file ?? (await takeAndroidPhoto())
      if (image) {
        change(await readQr(image))
      }
    } catch {
      setError('syncInvalidQr')
    } finally {
      setScanning(false)
    }
  }
  const choose = () => gallery.current?.click()
  return (
    <div className={styles.join}>
      <p className={styles.help}>{t('syncJoinHelp')}</p>
      <div className={styles.actions}>
        <Button
          variant="outlined"
          size="m"
          disabled={scanning}
          onClick={() => (isAndroidCamera() ? void scan() : setCamera(true))}
        >
          <IconCameraOutline16 />
          {t('syncScan')}
        </Button>
        <Button variant="outlined" size="m" disabled={scanning} onClick={choose}>
          <IconImageOutline16 />
          {t('syncPhoto')}
        </Button>
      </div>
      <input
        hidden
        ref={gallery}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) {
            void scan(file)
          }
        }}
      />
      <div className={styles.codeInput}>
        <textarea
          ref={input}
          value={code}
          onChange={(event) => change(event.target.value)}
          disabled={scanning}
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
          rows={2}
          maxLength={128}
          aria-label={t('syncCode')}
          placeholder={t('syncCode')}
        />
        <Button size="m" variant="outlined" disabled={scanning} onClick={() => void paste()}>
          {t('syncPaste')}
        </Button>
      </div>
      {scanning && (
        <p role="status" className={styles.help}>
          {t('syncScanning')}
        </p>
      )}
      {error && (
        <p role="alert" className={styles.error}>
          {t(error)}
        </p>
      )}
      <Button
        block
        disabled={scanning || !code}
        onClick={() => (pairingCode.test(code) ? join(code) : setError('syncInvalid'))}
      >
        {t('syncJoin')}
      </Button>
      {camera && (
        <WebcamDialog
          onClose={() => setCamera(false)}
          onGallery={choose}
          onPhoto={(file) => void scan(file)}
        />
      )}
    </div>
  )
}
