import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { setAgentTool, useSettings } from '../../services/settings.js'
import { phoneAssistStatus, setPhoneAssist } from '../../services/tasks/phone.js'
import { Button } from '../base/Button.js'
import { SwitchRow } from './SettingsRows.js'
import styles from './AssistantSettings.module.css'

export const PhoneAssistSetting = () => {
  const t = useTranslate()
  const optedIn = useSettings((state) => state.agentTools.phoneAssist)
  const [permission, setPermission] = useState<{ ready: boolean; consent: boolean }>()
  const [explain, setExplain] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const sequence = useRef(0)
  const panel = useRef<HTMLDivElement>(null)
  const on = optedIn && permission?.ready && permission.consent
  const pending = optedIn && permission && !on

  useEffect(() => {
    let disposed = false
    const refresh = () => {
      if (document.hidden) {
        return
      }
      const id = ++sequence.current
      void phoneAssistStatus()
        .then((value) => {
          if (!disposed && id === sequence.current) {
            setPermission(value)
            setFailed(false)
          }
        })
        .catch(() => {
          if (!disposed && id === sequence.current) {
            setFailed(true)
          }
        })
    }
    refresh()
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      disposed = true
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [])
  useEffect(() => {
    if (explain) {
      panel.current?.scrollIntoView({
        block: 'nearest',
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
          ? 'instant'
          : 'smooth',
      })
    }
  }, [explain])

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
      }
      setExplain(false)
    } catch {
      if (enabled) {
        setAgentTool('phoneAssist', false)
      }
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
          on ? 'agentPhoneReady' : pending ? 'agentPhoneGrant' : 'agentPhoneAssistHelp'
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
                    : 'agentPhoneManage'
                )}
              </Button>
            </div>
          )}
        </div>
      )}
    </>
  )
}
