import { setMemorySync, useAssistantLibrary } from '../../services/assistants/library.js'
import { useEffect, useId, useLayoutEffect, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import {
  perform,
  forgetCloudConfig,
  hasCloudConfig,
  hostLan,
  joinLan,
  readCloudConfig,
  saveCloudConfig,
  supportsNativeSync,
  syncCloud,
  type CloudConfig,
} from '../../services/sync/index.js'
import { logEvent } from '../../services/diagnostics/log.js'
import { Button } from '../base/Button.js'
import { openExternal } from '../../utils/openExternal.js'
import { IconEyeOffOutline16, IconEyeOutline16, IconRightUpOutline14 } from '../base/icons.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import { Row, Section, SwitchRow } from './SettingsRows.js'
import { PairingInput, PairingInvite } from './SyncPairing.js'
import { useSettingsLeave } from './useSettingsLeave.js'
import { LastSync, revealSyncFeedback, useSyncTransfer } from './SyncTransfer.js'
import { forgetDevice, trustedDevices, type TrustedDevice } from '../../services/sync/devices.js'
import { useSettings } from '../../services/settings.js'
import {
  runManually,
  clearStatus,
  configureSync,
  flagKey,
  isEnabled,
  optedIn,
  pauseCloudEdits,
  setAutomatic,
  type Method,
} from '../../services/sync/signals.js'
import styles from './SyncSettings.module.css'

const useMethod = (method: Method) => {
  const t = useTranslate()
  const [enabled, setEnabled] = useState(() => isEnabled(method))
  const [failed, setFailed] = useState(false)
  const change = (next: boolean) => {
    try {
      localStorage.setItem(flagKey(method), next ? '1' : '0')
      configureSync()
      setEnabled(next)
      setFailed(false)
      return true
    } catch {
      setFailed(true)
      return false
    }
  }
  return {
    enabled,
    change,
    warning: failed && (
      <p className={styles.error} role="alert">
        {t('syncFlagFailed')}
      </p>
    ),
  }
}

export const SyncPage = ({ open }: { open: (page: Method) => void }) => {
  const t = useTranslate()
  const native = supportsNativeSync()
  const library = useAssistantLibrary((s) => s.data)
  const [error, setError] = useState(false)
  return (
    <>
      <Section title={t('syncMethods')}>
        <Row
          label={t('syncCloudTitle')}
          description={t('syncCloudDescription')}
          value={t(isEnabled('syncCloud') ? 'syncEnabled' : 'syncDisabled')}
          target="syncCloud"
          onClick={() => open('syncCloud')}
        />
        {native && (
          <Row
            label={t('syncLanTitle')}
            description={t('syncLanDescription')}
            value={t(isEnabled('syncLan') ? 'syncEnabled' : 'syncDisabled')}
            target="syncLan"
            onClick={() => open('syncLan')}
          />
        )}
      </Section>
      {library.enabled && (
        <Section>
          <SwitchRow
            label={t('memorySync')}
            description={t('memorySyncHelp')}
            checked={Boolean(library.syncMemory)}
            change={(value) => {
              setError(false)
              void setMemorySync(value).catch(() => setError(true))
            }}
          />
          {error && (
            <p role="alert" className={styles.error}>
              {t('syncFlagFailed')}
            </p>
          )}
        </Section>
      )}
      <div className={styles.notes}>
        {native && <p>{t('syncManual')}</p>}
        <p>{t('syncScope')}</p>
        <p>{t('syncCopies')}</p>
        {!native && <p>{t('syncWeb')}</p>}
      </div>
    </>
  )
}

const nutstore = 'https://dav.jianguoyun.com/dav/'
const blank: CloudConfig = { baseUrl: nutstore, username: '', password: '', passphrase: '' }
const validationError = (config: CloudConfig): TranslationKey | undefined => {
  try {
    const url = new URL(config.baseUrl)
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      /[?#\\]/.test(config.baseUrl)
    ) {
      return 'syncValidateUrl'
    }
  } catch {
    return 'syncValidateUrl'
  }
  if (!config.username || /[:\r\n]/.test(config.username) || !config.password.trim()) {
    return 'syncValidateAccount'
  }
  if (Array.from(config.passphrase.trim()).length < 10 || config.passphrase === config.password) {
    return 'syncValidatePassword'
  }
  return undefined
}

const PasswordField = ({
  label,
  hint,
  tutorial,
  value,
  maxLength,
  disabled,
  change,
}: {
  label: string
  hint: string
  tutorial?: boolean
  value: string
  maxLength: number
  disabled: boolean
  change: (value: string) => void
}) => {
  const t = useTranslate()
  const id = useId()
  const [visible, setVisible] = useState(false)
  const [guideFailed, setGuideFailed] = useState(false)
  const openGuide = async () => {
    setGuideFailed(false)
    try {
      await openExternal('https://help.jianguoyun.com/?p=2064')
    } catch {
      setGuideFailed(true)
    }
  }
  useEffect(() => {
    if (disabled) {
      setVisible(false)
    }
  }, [disabled])
  const revealed = visible && !disabled
  return (
    <div className={styles.field}>
      <div className={styles.heading}>
        <label htmlFor={id}>{label}</label>
        {tutorial && (
          <button className={styles.guide} type="button" onClick={() => void openGuide()}>
            {t('syncDriveTutorial')}
            <IconRightUpOutline14 />
          </button>
        )}
      </div>
      <div className={styles.password}>
        <input
          id={id}
          type={revealed ? 'text' : 'password'}
          disabled={disabled}
          value={value}
          maxLength={maxLength}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-describedby={id + '-hint'}
          onChange={(event) => change(event.target.value)}
        />
        <button
          type="button"
          aria-label={t(revealed ? 'syncHide' : 'syncShow', { field: label })}
          aria-pressed={revealed}
          disabled={disabled}
          onClick={() => setVisible(!visible)}
        >
          {revealed ? <IconEyeOffOutline16 /> : <IconEyeOutline16 />}
        </button>
      </div>
      <small id={id + '-hint'}>{hint}</small>
      {tutorial && guideFailed && (
        <p className={styles.error} role="alert">
          {t('syncDriveTutorialFailed')}
        </p>
      )}
    </div>
  )
}

export const SyncCloudPage = () => {
  const t = useTranslate()
  const native = supportsNativeSync()
  const method = useMethod('syncCloud')
  const transfer = useSyncTransfer()
  const [config, setConfig] = useState(blank)
  const [custom, setCustom] = useState(false)
  const [remember, setRemember] = useState(false)
  const [auto, setAuto] = useState(() => optedIn('syncCloud'))
  const [pendingAuto, setPendingAuto] = useState(false)
  const [baseline, setBaseline] = useState(blank)
  // Keep an edit for the original credentials in this mounted form only.
  // A different address or account must never receive it.
  const [originalPasswordEdit, setOriginalPasswordEdit] = useState<string>()
  const [retrySave, setRetrySave] = useState(false)
  const [saving, setSaving] = useState(false)
  const identityChanged = config.baseUrl !== baseline.baseUrl || config.username !== baseline.username
  const dirty = pendingAuto || identityChanged || config.password !== baseline.password || config.passphrase !== baseline.passphrase
  const [saved, setSaved] = useState(false)
  const [loading, setLoading] = useState(native && method.enabled)
  const [erase, setErase] = useState(false)
  const canErase = useAssistantLibrary(({ data }) => !!data.cloudMemoryWritten && !data.syncMemory)
  const [forget, setForget] = useState(false)
  const [message, setMessage] = useState<TranslationKey>()
  const disabled = transfer.busy || loading || saving
  const suspend = native && (dirty || saving || retrySave)
  const paused = native && auto && saved && (dirty || retrySave)
  useLayoutEffect(() => {
    if (!suspend) { return undefined }
    logEvent('ui', 'cloud.auto.pause', { editing: true })
    const resume = pauseCloudEdits()
    return () => {
      resume()
      logEvent('ui', 'cloud.auto.resume', { enabled: optedIn('syncCloud') })
    }
  }, [suspend])
  // A running transfer owns the single leave guard until it settles.
  const leave = useSettingsLeave(!transfer.busy && (dirty || retrySave), {
    saving,
    detail: paused && !retrySave && optedIn('syncCloud') ? t('syncDiscardHint') : undefined,
  })

  useEffect(() => {
    // Turning sync off must not decrypt a stored password, even to check whether it exists.
    if (!native) {
      return
    }
    let current = true
    if (!method.enabled) {
      void hasCloudConfig()
        .then((present) => {
          if (current) {
            setSaved(present)
          }
        })
        .catch(() => {
          if (current) {
            setMessage('syncLoadFailed')
          }
        })
      return () => {
        current = false
      }
    }
    setLoading(true)
    void readCloudConfig()
      .then((stored) => {
        if (!current) {
          return
        }
        setSaved(!!stored)
        if (stored) {
          setConfig(stored)
          setBaseline(stored)
          setCustom(stored.baseUrl !== nutstore)
          setRemember(true)
        }
      })
      .catch(() => {
        if (current) {
          setMessage('syncLoadFailed')
        }
      })
      .finally(() => {
        if (current) {
          setLoading(false)
        }
      })
    return () => {
      current = false
    }
  }, [native, method.enabled])

  const clearForm = () => {
    setConfig(blank)
    setBaseline(blank)
    setOriginalPasswordEdit(undefined)
    setPendingAuto(false)
    setAuto(optedIn('syncCloud'))
    setRetrySave(false)
    setCustom(false)
    setRemember(false)
    transfer.reset()
    setMessage(undefined)
  }
  const remove = async () => {
    setLoading(true)
    try {
      await forgetCloudConfig()
      setAutomatic('syncCloud', false)
      setAuto(false)
      clearStatus('syncCloud')
      clearForm()
      setSaved(false)
      setMessage('syncForgot')
    } catch {
      setMessage('syncForgetFailed')
    } finally {
      setForget(false)
      setLoading(false)
    }
  }
  const edit = (field: keyof CloudConfig, value: string) => {
    setMessage(undefined)
    setRetrySave(false)
    transfer.reset()
    if (field === 'password' && saved && !identityChanged) {
      setOriginalPasswordEdit(value === baseline.password ? undefined : value)
    }
    setConfig((previous) => {
      const next = { ...previous, [field]: value }
      // A password can only be restored to the exact account we read it from.
      if (field === 'baseUrl' || (saved && field === 'username')) {
        next.password = saved && next.baseUrl === baseline.baseUrl && next.username === baseline.username
          ? originalPasswordEdit ?? baseline.password : ''
      }
      return next
    })
  }
  const saveTarget = async (target: CloudConfig) => {
    setSaving(true)
    setMessage(undefined)
    try {
      await saveCloudConfig(target)
      setSaved(true)
      setRemember(true)
      setAutomatic('syncCloud', auto)
      setPendingAuto(false)
      setOriginalPasswordEdit(undefined)
      setConfig(target)
      setBaseline(target)
      logEvent('ui', 'cloud.settings.saved', { retried: retrySave })
      setRetrySave(false)
    } catch {
      logEvent('ui', 'cloud.settings.failed', { retried: retrySave }, 'warn')
      // After a completed transfer to a new destination, do not schedule a
      // background upload to the old one if the secret store failed.
      if (optedIn('syncCloud')) {
        try { setAutomatic('syncCloud', false) } catch {
          setMessage('syncFlagFailed')
          setRetrySave(true)
          return
        }
      }
      setRetrySave(true)
      setPendingAuto(auto)
      setMessage('syncRememberFailed')
    } finally {
      setSaving(false)
    }
  }
  const sync = async () => {
    const target = { ...config, username: config.username.trim(), baseUrl: config.baseUrl.trim() }
    const invalid = validationError(target)
    setMessage(invalid)
    if (invalid) {
      return
    }
    if (retrySave) {
      await saveTarget(target)
      return
    }
    const completed = await transfer.start(
      (options) => syncCloud(target, options),
      target.passphrase
    )
    if (completed) {
      if (native && (remember || auto)) {
        await saveTarget(target)
      } else {
        setBaseline(target)
        setConfig(target)
      }
    }
  }
  return (
    <>
      {leave.dialog}
      <Section>
        <SwitchRow
          checked={method.enabled}
          label={t('syncCloudEnable')}
          description={t('syncCloudHelp')}
          disabled={disabled}
          change={(value) => {
            if (method.change(value)) {
              clearForm()
              setLoading(native && value)
            }
          }}
        />
      </Section>
      {method.warning}
      {!native && <p className={styles.notice}>{t('syncWeb')}</p>}
      {method.enabled && (
        <>
          <Section>
            <Select
              settingRow="value"
              ariaLabel={t('syncCloudProvider')}
              value={custom ? 'custom' : 'nutstore'}
              options={[
                { value: 'nutstore', label: t('syncNutstore') },
                { value: 'custom', label: t('syncCustom') },
              ]}
              disabled={disabled}
              onChange={(value) => {
                const next = value === 'custom'
                if (custom !== next) {
                  setCustom(next)
                  edit('baseUrl', next ? '' : nutstore)
                }
              }}
            />
            <div className={styles.fields}>
              {custom && (
                <label className={styles.field}>
                  {t('syncUrl')}
                  <input
                    type="url"
                    placeholder="https://"
                    maxLength={2048}
                    disabled={disabled}
                    value={config.baseUrl}
                    spellCheck={false}
                    autoCapitalize="none"
                    autoComplete="off"
                    onChange={(event) => edit('baseUrl', event.target.value)}
                  />
                </label>
              )}
              <label className={styles.field}>
                {t('syncUser')}
                <input
                  value={config.username}
                  maxLength={512}
                  disabled={disabled}
                  spellCheck={false}
                  autoCapitalize="none"
                  autoComplete="off"
                  onChange={(event) => edit('username', event.target.value)}
                />
              </label>
              <PasswordField
                label={t('syncAppPassword')}
                hint={t(custom ? 'syncCustomPasswordHelp' : 'syncAppPasswordHelp')}
                tutorial={!custom}
                disabled={disabled}
                value={config.password}
                maxLength={8192}
                change={(value) => edit('password', value)}
              />
              <PasswordField
                label={t('syncPassphrase')}
                hint={t('syncPasswordHelp')}
                disabled={disabled}
                value={config.passphrase}
                maxLength={1024}
                change={(value) => edit('passphrase', value)}
              />
            </div>
            {native && (
              <div>
                <SwitchRow
                  checked={auto}
                  label={t('syncAuto')}
                  badge={paused ? <span className={styles.paused}>{t('syncPaused')}</span> : undefined}
                  description={t(paused ? 'syncEditHint' : 'syncAutoHelp')}
                  disabled={disabled}
                  change={(checked) => {
                    try {
                      if (!checked || (saved && !dirty && !retrySave)) {
                        setAutomatic('syncCloud', checked)
                        setPendingAuto(false)
                      } else {
                        // A request made while editing must not activate the
                        // stored account until "Sync and save" succeeds.
                        setPendingAuto(saved)
                      }
                      setAuto(checked)
                    } catch {
                      setMessage('syncFlagFailed')
                    }
                  }}
                />
                {!auto && (
                  <SwitchRow
                    checked={remember}
                    change={(checked) => {
                      if (!checked && saved) {
                        setForget(true)
                      } else {
                        setRemember(checked)
                      }
                    }}
                    disabled={disabled}
                    label={t('syncSecureSave')}
                    description={t('syncSaveHint')}
                  />
                )}
              </div>
            )}
          </Section>
          {auto && !saved && !retrySave && <p className={styles.notice}>{t('syncFirst')}</p>}
          <div className={styles.start}>
            {!transfer.busy && (
              <Button block disabled={disabled} onClick={sync}>
                {t(saving ? 'syncSavingSettings' : retrySave ? 'syncRetrySave' :
                  native && saved && dirty && (remember || auto) ? 'syncAndSave' : 'syncNow')}
              </Button>
            )}
            {transfer.feedback}
          </div>
          {!transfer.busy && !retrySave && <LastSync method="syncCloud" previous={saved && identityChanged} />}
        </>
      )}
      {message &&
        (message === 'syncForgot' || message === 'memoryEraseDone' ? (
          <p className={styles.help} role="status" ref={revealSyncFeedback}>
            {t(message)}
          </p>
        ) : (
          <p className={styles.error} role="alert" key={message} ref={revealSyncFeedback}>
            {t(message)}
          </p>
        ))}
      {native &&
        message !== 'syncForgot' &&
        (saved || message === 'syncLoadFailed' || message === 'syncForgetFailed') && (
          <Section>
            <Row
              label={t('syncForget')}
              danger
              disabled={disabled}
              onClick={() => setForget(true)}
            />
          </Section>
        )}
      {canErase && method.enabled && (
        <Section>
          <Row
            label={t('memoryEraseCloud')}
            danger
            disabled={disabled}
            onClick={() => setErase(true)}
          />
        </Section>
      )}
      {erase && (
        <Modal
          centered
          title={t('memoryEraseCloud')}
          dismissible={!loading}
          onClose={() => setErase(false)}
          footer={
            <>
              <Button variant="outlined" disabled={loading} onClick={() => setErase(false)}>
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                disabled={loading}
                onClick={async () => {
                  const error = validationError(config)
                  if (error) {
                    setMessage(error)
                    setErase(false)
                    return
                  }
                  setLoading(true)
                  try {
                    const signal = new AbortController().signal
                    await runManually(() =>
                      perform({ signal, onProgress: () => {} }, async (id) => {
                        await (
                          await import('../../services/sync/cloud.js')
                        ).clearCloudMemory(id, config, signal)
                      })
                    )
                    setMessage('memoryEraseDone')
                  } catch {
                    setMessage('memoryEraseError')
                  } finally {
                    setLoading(false)
                    setErase(false)
                  }
                }}
              >
                {t('memoryEraseCloud')}
              </Button>
            </>
          }
        >
          <p className={styles.notice}>{t('memoryEraseExplain')}</p>
        </Modal>
      )}
      {forget && (
        <Modal
          centered
          title={t('syncForgetQuestion')}
          dismissible={!loading}
          onClose={() => setForget(false)}
          footer={
            <>
              <Button disabled={loading} variant="outlined" onClick={() => setForget(false)}>
                {t('cancel')}
              </Button>
              <Button disabled={loading} variant="danger" onClick={() => void remove()}>
                {t('syncForget')}
              </Button>
            </>
          }
        >
          {t('syncForgetHint')}
        </Modal>
      )}
    </>
  )
}

const PairedDevices = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const [devices, setDevices] = useState<Pick<TrustedDevice, 'id' | 'platform' | 'added'>[]>([])
  const [auto, setAuto] = useState(() => optedIn('syncLan'))
  const [failure, setFailure] = useState(false)
  const [removing, setRemoving] = useState<string>()
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let current = true
    void trustedDevices()
      .then((peers) => {
        if (current) {
          setDevices(peers.map(({ id, platform, added }) => ({ id, platform, added })))
        }
      })
      .catch(() => {
        if (current) {
          setFailure(true)
        }
      })
    return () => {
      current = false
    }
  }, [])
  const remove = async () => {
    setBusy(true)
    try {
      await forgetDevice(removing || undefined)
      setDevices(devices.filter((device) => removing && device.id !== removing))
      setAuto(optedIn('syncLan'))
      setFailure(false)
    } catch {
      setFailure(true)
    } finally {
      setBusy(false)
      setRemoving(undefined)
    }
  }
  if (!devices.length && !failure) {
    return null
  }
  return (
    <>
      <Section title={t('syncPeers')}>
        {!!devices.length && (
          <SwitchRow
            label={t('syncAuto')}
            description={t('syncLanAutoHelp')}
            checked={auto}
            disabled={busy}
            change={(value) => {
              try {
                setAutomatic('syncLan', value)
                setAuto(value)
              } catch {
                setFailure(true)
              }
            }}
          />
        )}
        {devices.map((device) => (
          <Row
            key={device.id}
            label={device.platform + ' · ' + device.id.slice(0, 6).toUpperCase()}
            description={new Date(device.added).toLocaleString(locale)}
            value={t('syncRemove')}
            onClick={() => setRemoving(device.id)}
            disabled={busy}
          />
        ))}
        {failure && !devices.length && (
          <Row label={t('syncRemoveAll')} danger onClick={() => setRemoving('')} />
        )}
      </Section>
      {failure && (
        <p className={styles.error} role="alert">
          {t('syncSecret')}
        </p>
      )}
      {removing !== undefined && (
        <Modal
          centered
          title={t('syncRemoveQuestion')}
          onClose={() => setRemoving(undefined)}
          dismissible={!busy}
          footer={
            <>
              <Button variant="outlined" disabled={busy} onClick={() => setRemoving(undefined)}>
                {t('cancel')}
              </Button>
              <Button variant="danger" disabled={busy} onClick={() => void remove()}>
                {t('syncRemove')}
              </Button>
            </>
          }
        >
          {t('syncRemoveHelp')}
        </Modal>
      )}
    </>
  )
}

export const SyncLanPage = () => {
  const t = useTranslate()
  const method = useMethod('syncLan')
  const transfer = useSyncTransfer()
  const [joining, setJoining] = useState(false)
  if (!supportsNativeSync()) {
    return <p className={styles.help}>{t('syncUnsupported')}</p>
  }
  if (transfer.busy) {
    return (
      <>
        {transfer.feedback}
        {transfer.invite && (
          <Section>
            <PairingInvite code={transfer.invite} />
          </Section>
        )}
      </>
    )
  }
  return (
    <>
      <Section>
        <SwitchRow
          label={t('syncLanEnable')}
          description={t('syncLanHelp')}
          checked={method.enabled}
          change={(value) => {
            method.change(value)
            transfer.reset()
          }}
        />
      </Section>
      {method.warning}
      {method.enabled && (
        <>
          <PairedDevices />
          <LastSync method="syncLan" />
          <div className={styles.start}>
            <Button
              block
              onClick={() => {
                setJoining(false)
                void transfer.start(hostLan)
              }}
            >
              {t('syncHost')}
            </Button>
            {!joining && transfer.feedback}
          </div>
          <Section title={t('syncJoin')}>
            <PairingInput
              onEdit={transfer.reset}
              join={(code) => {
                setJoining(true)
                void transfer.start((options) => joinLan(code, options))
              }}
            />
          </Section>
          {joining && transfer.feedback}
        </>
      )}
    </>
  )
}
