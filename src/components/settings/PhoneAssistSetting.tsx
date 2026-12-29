import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { setAgentTool, useSettings } from '../../services/settings.js'
import {
  forgetPhoneAccess,
  phoneAssistStatus,
  setPhoneAssist,
  setPhoneAutomatic,
  type PhoneStatus,
} from '../../services/tasks/phone.js'
import { openTaskNotificationSettings } from '../../services/tasks/goalBridge.js'
import { Button } from '../base/Button.js'
import { SwitchRow } from './SettingsRows.js'
import styles from './AssistantSettings.module.css'

export const PhoneAssistSetting = () => {
  const t = useTranslate()
  const optedIn = useSettings((state) => state.agentTools.phoneAssist)
  const [permission, setPermission] = useState<PhoneStatus>()
  const [confirmAll, setConfirmAll] = useState(false)
  const [explain, setExplain] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const sequence = useRef(0)
  const panel = useRef<HTMLDivElement>(null)
  const on = optedIn && permission?.ready && permission.consent
  const pending = optedIn && permission && !on

  useEffect(() => {
    let disposed = false
    let timer = 0
    let attempts = 0
    const refresh = () => {
      window.clearTimeout(timer)
      if (document.hidden) {
        return
      }
      const id = ++sequence.current
      void phoneAssistStatus()
        .then((value) => {
          if (!disposed && id === sequence.current) {
            setPermission(value)
            setFailed(false)
            if (optedIn && value.consent && !value.ready && attempts++ < 5) {
              timer = window.setTimeout(refresh, 250 * attempts)
            }
          }
        })
        .catch(() => {
          if (!disposed && id === sequence.current) {
            setFailed(true)
          }
        })
    }
    const resume = () => {
      attempts = 0
      refresh()
    }
    resume()
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('focus', resume)
    window.addEventListener('freeseek:native-foreground', resume)
    return () => {
      disposed = true
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('focus', resume)
      window.removeEventListener('freeseek:native-foreground', resume)
    }
  }, [optedIn])
  useEffect(() => {
    if (explain || confirmAll) {
      panel.current?.scrollIntoView({
        block: 'nearest',
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
          ? 'instant'
          : 'smooth',
      })
    }
  }, [explain, confirmAll])

  const change = async (enabled: boolean) => {
    if (busy) {
      return
    }
    const id = ++sequence.current
    setBusy(true)
    setFailed(false)
    try {
      if (!setAgentTool('phoneAssist', enabled)) {
        setFailed(true)
        return
      }
      const status = await setPhoneAssist(enabled)
      if (id === sequence.current) {
        setPermission(status)
      } else {
        setPermission(await phoneAssistStatus())
      }
      setExplain(false)
      setConfirmAll(false)
    } catch {
      if (enabled) {
        setAgentTool('phoneAssist', false)
      }
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  const update = async (action: 'enable' | 'disable' | 'forget' | 'notices') => {
    if (busy) {
      return
    }
    setBusy(true)
    setFailed(false)
    try {
      if (action === 'notices') {
        await openTaskNotificationSettings()
      } else if (action === 'forget') {
        await forgetPhoneAccess()
      } else {
        await setPhoneAutomatic(action === 'enable')
      }
      setPermission(await phoneAssistStatus())
      setConfirmAll(false)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <SwitchRow
        label={t('agentPhoneAssist')}
        checked={Boolean(on)}
        description={t(
          on
            ? 'agentPhoneReady'
            : pending && permission.consent
              ? permission.systemEnabled
                ? 'agentPhoneConnecting'
                : 'agentPhoneGrant'
              : 'agentPhoneAssistHelp'
        )}
        disabled={busy}
        change={(enabled) => {
          if (enabled) {
            setExplain(!explain)
          } else {
            void change(false)
          }
        }}
      />
      {permission?.vision === false && (
        <p className={styles.hint}>{t('agentPhoneTextOnly')}</p>
      )}
      {on && (
        <SwitchRow
          label={t('agentPhoneAutomatic')}
          description={t(permission.automatic ? 'agentPhoneAutomaticOn' : 'agentPhoneAutomaticOff')}
          checked={!!permission.automatic}
          disabled={busy}
          change={(value) => (value ? setConfirmAll(!confirmAll) : void update('disable'))}
        />
      )}
      {on && confirmAll && (
        <div className={styles.assistDisclosure} ref={panel}>
          <strong>{t('agentPhoneAutoConfirm')}</strong>
          <p>{t('agentPhoneAutoScope')}</p>
          <div className={styles.actions}>
            <Button
              type="button"
              size="m"
              variant="outlined"
              disabled={busy}
              onClick={() => setConfirmAll(false)}
            >
              {t('cancel')}
            </Button>
            <Button type="button" size="m" disabled={busy} onClick={() => void update('enable')}>
              {t('agentPhoneAutoAccept')}
            </Button>
          </div>
        </div>
      )}
      {(permission?.hasChats ||
        (on && permission.notices === false)) && (
        <div className={styles.assistDisclosure}>
          {on && permission.notices === false && <p>{t('agentPhoneNoNotices')}</p>}
          <div className={styles.actions}>
            {permission.hasChats && (
              <Button
                type="button"
                size="m"
                variant="outlined"
                disabled={busy}
                onClick={() => void update('forget')}
              >
                {t('agentPhoneForget')}
              </Button>
            )}
            {on && permission.notices === false && (
              <Button type="button" size="m" disabled={busy} onClick={() => void update('notices')}>
                {t('agentPhoneNotices')}
              </Button>
            )}
          </div>
        </div>
      )}
      {(explain || pending || failed) && (
        <div className={styles.assistDisclosure} ref={panel}>
          {explain && (
            <>
              <strong>{t('agentPhoneDisclosure')}</strong>
              <p>{t('agentPhoneDisclosureBody')}</p>
              <p>{t('agentPhoneBoundary')}</p>
            </>
          )}
          {failed && (
            <p role="alert" className={styles.error}>
              {t('agentPhoneGrantFailed')}
            </p>
          )}
          {(explain || pending) && (
            <div className={styles.actions}>
              <Button
                type="button"
                size="m"
                variant="outlined"
                disabled={busy}
                onClick={() => {
                  if (optedIn) {
                    void change(false)
                  } else {
                    setExplain(false)
                  }
                }}
              >
                {t('cancel')}
              </Button>
              <Button
                type="button"
                size="m"
                disabled={busy}
                onClick={() => {
                  if (!explain && !permission?.consent) {
                    setExplain(true)
                  } else {
                    void change(true)
                  }
                }}
              >
                {t(
                  explain
                    ? permission?.ready
                      ? 'agentPhoneEnableHere'
                      : 'agentPhoneConfirm'
                    : permission?.consent
                      ? 'agentPhoneManage'
                      : 'agentPhoneReview'
                )}
              </Button>
            </div>
          )}
        </div>
      )}
    </>
  )
}
