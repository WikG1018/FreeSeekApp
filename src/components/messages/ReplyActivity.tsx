import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import styles from './ReplyArea.module.css'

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
      <span key={phase} className={styles.phaseText}>{t(phase)}</span>
    </span>
  )
}
