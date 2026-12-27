import { useEffect, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import styles from './ReplyArea.module.css'

// Only mount the timer while the reply is actually waiting. No ticking counter
// and no change to the transport timeout or automatic recovery policy.
const WaitingLabel = () => {
  const t = useTranslate()
  const [label, setLabel] = useState<TranslationKey>(
    navigator.onLine === false ? 'replyWaitOffline' : 'replyActivityWaiting'
  )
  useEffect(() => {
    let timer: number | undefined
    const offline = () => {
      clearTimeout(timer)
      setLabel('replyWaitOffline')
    }
    const online = () => {
      clearTimeout(timer)
      setLabel('replyActivityWaiting')
      timer = window.setTimeout(() => setLabel('replyWaitLong'), 20_000)
    }
    window.addEventListener('offline', offline)
    window.addEventListener('online', online)
    if (navigator.onLine === false) {
      offline()
    } else {
      online()
    }
    return () => {
      clearTimeout(timer)
      window.removeEventListener('offline', offline)
      window.removeEventListener('online', online)
    }
  }, [])
  return (
    <span key={label} className={styles.phaseText}>
      {t(label)}
    </span>
  )
}

export const ReplyActivity = ({
  phase,
  indicator = true,
}: {
  phase: TranslationKey
  indicator?: boolean
}) => {
  const t = useTranslate()
  return (
    <span className={styles.activity} data-testid="reply-activity" data-phase={phase} role="status">
      {indicator && (
        <span className={styles.activityDots} aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      )}
      {phase === 'replyActivityWaiting' ? (
        <WaitingLabel />
      ) : (
        <span key={phase} className={styles.phaseText}>
          {t(phase)}
        </span>
      )}
    </span>
  )
}
