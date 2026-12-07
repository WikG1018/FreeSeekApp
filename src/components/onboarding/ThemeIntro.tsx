import { useRef } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { themeStyleLabels } from '../settings/appearanceOptions.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { ThemeSwatch } from '../settings/ThemeSwatch.js'
import styles from './ThemeIntro.module.css'

export const ThemeIntro = ({ onDone }: { onDone: () => void }) => {
  const t = useTranslate()
  const openAppearance = useRef(false)
  return (
    <Modal
      centered
      className={styles.dialog}
      title={
        <h2 tabIndex={-1} data-modal-initial-focus>
          {t('themeIntroTitle')}
        </h2>
      }
      onClose={() => {
        onDone()
        if (openAppearance.current) {
          openSettings('appearance')
        }
      }}
      footer={(close) => (
        <div className={styles.actions}>
          <Button variant="outlined" onClick={close}>
            {t('roleVoiceIntroDone')}
          </Button>
          <Button
            onClick={() => {
              openAppearance.current = true
              close()
            }}
          >
            {t('themeIntroChoose')}
          </Button>
        </div>
      )}
    >
      <p>{t('themeIntroBody')}</p>
      <ul className={styles.previews}>
        {(['dawn', 'dusk', 'firefly'] as const).map((theme) => (
          <li key={theme}>
            <ThemeSwatch theme={theme} preview />
            <span>{t(themeStyleLabels[theme])}</span>
          </li>
        ))}
      </ul>
    </Modal>
  )
}
