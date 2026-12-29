import { createContext, useContext, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { logEvent } from '../../services/diagnostics/log.js'
import { Button } from '../base/Button.js'
import styles from './Settings.module.css'
import { Modal } from '../base/Modal.js'

type Action = () => void
type Leave = (action: Action) => void
export const SettingsLeaveContext = createContext<MutableRefObject<Leave | null> | null>(null)

/** 使用同一个确认处理返回、目录切换和编辑器内切换配置。 */
export const useSettingsLeave = (dirty: boolean, options: {
  detail?: string
  local?: boolean
  saving?: boolean
} = {}) => {
  const t = useTranslate()
  const owner = useContext(SettingsLeaveContext)
  const guard = options.local ? null : owner
  const lastField = useRef<HTMLElement>()
  useLayoutEffect(() => {
    if (!dirty) { lastField.current = undefined; return }
    const track = (event: FocusEvent) => {
      const field = event.target
      if (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) {
        lastField.current = field
      }
    }
    document.addEventListener('focusout', track, true)
    return () => document.removeEventListener('focusout', track, true)
  }, [dirty])
  const [pending, setPending] = useState<Action | null>(null)
  // Restore during dismissal. A deferred focus can steal the first keystroke
  // from a different field selected immediately after "Keep editing".
  const restoreField = useRef<HTMLElement>()
  useLayoutEffect(() => {
    const field = restoreField.current
    restoreField.current = undefined
    if (pending || !field?.isConnected || field.closest('[inert]')) {
      return
    }
    const active = document.activeElement
    if (!active || active === document.body || active === document.documentElement) {
      field.focus({ preventScroll: true })
    }
  }, [pending])
  const keep = () => {
    logEvent('ui', 'settings.keep-editing')
    restoreField.current = lastField.current
    setPending(null)
  }
  const request = (action: Action) => {
    if (dirty) {
      setPending(() => action)
    } else {
      action()
    }
  }
  useLayoutEffect(() => {
    if (!guard || (!dirty && !options.saving)) {
      return
    }
    const confirm: Leave = (action) => { if (!options.saving) { setPending(() => action) } }
    guard.current = confirm
    return () => {
      if (guard.current === confirm) {
        guard.current = null
      }
    }
  }, [guard, dirty, options.saving])
  const dialog = pending && (
    <Modal
      centered
      title={t('settingsDiscardTitle')}
      className={styles.discardDialog}
      titleClassName={styles.discardTitle}
      onClose={keep}
      footer={
        <div className={styles.discardActions}>
          <Button variant="outlined" onClick={keep}>
            {t('settingsKeepEditing')}
          </Button>
          <Button
            variant="danger"
            onClick={() => {
              logEvent('ui', 'settings.discard-edits')
              setPending(null)
              pending()
            }}
          >
            {t('settingsDiscard')}
          </Button>
        </div>
      }
    >
      {options.detail && <p className={styles.discardDetail}>{options.detail}</p>}
    </Modal>
  )
  return { request, dialog }
}
