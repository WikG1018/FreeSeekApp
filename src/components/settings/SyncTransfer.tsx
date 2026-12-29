import { useContext, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { getStatus, noteSync, runManually, watchSync, type Method } from '../../services/sync/signals.js'
import { useSettings } from '../../services/settings.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import {
  supportsNativeSync,
  syncErrorCode,
  type CloudOptions,
  type LanOptions,
  type SyncErrorCode,
  type SyncProgress,
  type SyncReport,
} from '../../services/sync/index.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { SettingsLeaveContext } from './useSettingsLeave.js'
import styles from './SyncSettings.module.css'

const phases: Record<SyncProgress['phase'], TranslationKey> = {
  connecting: 'syncConnecting',
  waiting: 'syncWaiting',
  comparing: 'syncComparing',
  sending: 'syncSending',
  receiving: 'syncReceiving',
  saving: 'syncSaving',
}

const errors: Record<SyncErrorCode, TranslationKey> = {
  SYNC_SETUP: 'syncSetup',
  SYNC_INVALID: 'syncInvalid',
  SYNC_BUSY: 'syncBusy',
  SYNC_PERMISSION: 'syncPermission',
  SYNC_NO_LAN: 'syncNoLan',
  SYNC_TIMEOUT: 'syncTimeout',
  SYNC_CLOSED: 'syncClosed',
  SYNC_NETWORK: 'syncNetwork',
  SYNC_DIRECT_PROXY: 'syncDirectProxy',
  SYNC_TOO_LARGE: 'syncTooLarge',
  SYNC_PROTOCOL: 'syncProtocol',
  SYNC_SECRET: 'syncSecret',
  SYNC_CHANGED: 'syncChanged',
  SYNC_INCOMPLETE: 'syncIncomplete',
  SYNC_STORAGE: 'syncStorage',
  SYNC_AUTH: 'syncAuth',
  SYNC_PASSWORD: 'syncPassword',
  SYNC_PAIRING: 'syncPairing',
  SYNC_UNSUPPORTED: 'syncUnsupported',
  SYNC_QUOTA: 'syncQuota',
  SYNC_RATE_LIMIT: 'syncRateLimit',
}

export const LastSync = ({ method, previous }: { method: Method; previous?: boolean }) => {
  const locale = useSettings(state => state.locale)
  const t = useTranslate()
  const status = useSyncExternalStore(watchSync, () => getStatus(method))
  return (
    <div className={styles.notes} role="status">
      <p>{status.last ? t(previous ? 'syncPrevious' : 'syncLast', { time: new Date(status.last).toLocaleString(locale) }) : t('syncNever')}</p>
      {status.phase && <p>{t(status.phase === 'running' ? 'syncAutoRunning' :
        status.phase === 'offline' ? 'syncOffline' : method === 'syncLan' ? 'syncNearbyWaiting' : 'syncAutoWaiting')}</p>}
      {status.error && <p className={styles.error}>{t(errors[status.error])}</p>}
      {status.memoryFailed && <p className={styles.error}>{t('memorySyncFailed')}</p>}
      {!!status.skipped && <p>{t('syncSkipped', { count: status.skipped })}</p>}
      {!!status.copies && <p>{t('syncConflicts', { count: status.copies })}</p>}
    </div>
  )
}

type Approval = { pin: string; canRemember?: boolean } | { passphrase: string }
type Operation = { controller: AbortController; answer?: (accepted: boolean) => void }
type Transfer = (options: CloudOptions & LanOptions) => Promise<SyncReport>

// Added messages can fall just below the last visible button on a small screen.
export const revealSyncFeedback = (node: HTMLElement | null) => {
  node?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

const ApprovalDialog = ({
  request,
  answer,
}: {
  request: Approval
  answer: (accepted: boolean, trust?: boolean) => void
}) => {
  const t = useTranslate()
  const [repeat, setRepeat] = useState('')
  const [mismatch, setMismatch] = useState(false)
  const [trust, setTrust] = useState(false)
  const pairing = 'pin' in request
  const cancel = () => answer(false)
  const confirm = () => {
    if (!pairing && repeat !== request.passphrase) {
      setMismatch(true)
      return
    }
    answer(true, trust)
  }
  return (
    <Modal
      centered
      title={t(pairing ? 'syncVerify' : 'syncCreate')}
      onClose={cancel}
      footer={
        <>
          <Button variant="outlined" onClick={cancel}>
            {t(pairing ? 'syncDecline' : 'cancel')}
          </Button>
          <Button onClick={confirm} disabled={!pairing && !repeat}>
            {t(pairing ? 'syncAccept' : 'syncCreate')}
          </Button>
        </>
      }
    >
      {pairing ? (
        <>
          <strong className={styles.pin} dir="ltr">
            {request.pin}
          </strong>
          {t('syncCheck')}
          {request.canRemember && (
            <label className={styles.trust}>
              <input type="checkbox" checked={trust} onChange={event => setTrust(event.target.checked)} />
              <span>{t('syncTrust')}<small>{t('syncTrustHelp')}</small></span>
            </label>
          )}
        </>
      ) : (
        <>
          <p className={styles.help}>{t('syncCreateHint')}</p>
          <label className={styles.field}>
            {t('syncRepeat')}
            <input
              data-modal-initial-focus=""
              type="password"
              autoComplete="off"
              maxLength={1024}
              value={repeat}
              aria-invalid={mismatch}
              onChange={(event) => {
                setRepeat(event.target.value)
                setMismatch(false)
              }}
            />
          </label>
          {mismatch && (
            <p role="alert" className={styles.error} ref={revealSyncFeedback}>
              {t('syncMismatch')}
            </p>
          )}
        </>
      )}
    </Modal>
  )
}

const cancelOperation = (task?: Operation) => {
  task?.controller.abort()
  task?.answer?.(false)
}

/** Only the active settings page owns a transfer. No code or password survives navigation. */
export const useSyncTransfer = () => {
  const t = useTranslate()
  const active = useRef<Operation>()
  const remember = useRef(false)
  const [progress, setProgress] = useState<SyncProgress>()
  const [invite, setInvite] = useState<string>()
  const [approval, setApproval] = useState<Approval>()
  const [report, setReport] = useState<SyncReport>()
  const [error, setError] = useState<TranslationKey>()
  const [stopping, setStopping] = useState(false)
  const [leave, setLeave] = useState<() => void>()
  const guard = useContext(SettingsLeaveContext)
  const busy = !!progress

  useLayoutEffect(
    () => () => {
      const task = active.current
      active.current = undefined
      cancelOperation(task)
    },
    []
  )

  useLayoutEffect(() => {
    if (!guard || !busy) {
      return
    }
    const confirm = (action: () => void) => setLeave(() => action)
    guard.current = confirm
    return () => {
      if (guard.current === confirm) {
        guard.current = null
      }
    }
  }, [busy, guard])

  const stop = () => {
    setStopping(true)
    setInvite(undefined)
    setApproval(undefined)
    cancelOperation(active.current)
  }
  const answer = (accepted: boolean, trust = false) => {
    remember.current = trust
    if (!accepted) {
      stop()
      return
    }
    if (approval && 'pin' in approval) {
      setProgress({ phase: 'waiting' })
    }
    setApproval(undefined)
    active.current?.answer?.(true)
  }
  const reset = () => {
    setError(undefined)
    setReport(undefined)
  }

  const start = async (run: Transfer, passphrase?: string) => {
    if (active.current) {
      return false
    }
    let completed = false
    const task: Operation = { controller: new AbortController() }
    const { signal } = task.controller
    active.current = task
    reset()
    setStopping(false)
    setProgress({ phase: 'connecting' })
    const current = () => active.current === task && !signal.aborted
    const ask = (request: Approval) =>
      new Promise<boolean>((resolve) => {
        if (!current() || task.answer) {
          resolve(false)
          return
        }
        setInvite(undefined)
        setApproval(request)
        task.answer = (accepted) => {
          task.answer = undefined
          resolve(accepted)
        }
      })
    try {
      remember.current = false
      const result = await runManually(() => run({
        signal,
        onProgress: (value) => {
          if (current()) {
            setProgress(value)
          }
        },
        onInvite: (code) => {
          if (current()) {
            setInvite(code)
          }
        },
        onConfirm: (pin, canRemember) => ask({ pin, canRemember }),
        trustRequested: () => remember.current,
        onCreate: () => (passphrase ? ask({ passphrase }) : Promise.resolve(false)),
      }))
      if (current()) {
        noteSync(passphrase ? 'syncCloud' : 'syncLan', result)
        setReport(result)
        completed = true
      }
    } catch (reason) {
      if (current()) {
        const code = syncErrorCode(reason)
        setError(code === 'SYNC_NETWORK' && !supportsNativeSync() ? 'syncWebNetwork' : errors[code])
      }
    } finally {
      task.answer?.(false)
      if (active.current === task) {
        active.current = undefined
        if (signal.aborted) {
          setError('syncStopped')
        }
        setProgress(undefined)
        setApproval(undefined)
        setInvite(undefined)
        setLeave(undefined)
      }
    }
    return completed
  }

  const dismissLeave = () => setLeave(undefined)
  const feedback = (
    <>
      {progress && (
        <div className={styles.transfer} ref={revealSyncFeedback}>
          <span role="status">{t(stopping ? 'syncStopping' : phases[progress.phase])}</span>
          {!!progress.total && progress.completed !== undefined && (
            <progress
              aria-label={t(phases[progress.phase])}
              value={progress.completed}
              max={progress.total}
            />
          )}
          <Button block variant="outlined" disabled={stopping} onClick={stop}>
            {t('syncStop')}
          </Button>
        </div>
      )}
      {error && (
        <p
          ref={revealSyncFeedback}
          role={error === 'syncStopped' ? 'status' : 'alert'}
          className={error === 'syncStopped' ? styles.help : styles.error}
        >
          {t(error)}
        </p>
      )}
      {report && (
        <div role="status" className={styles.result} ref={revealSyncFeedback}>
          {report.sent || report.received || report.skipped
            ? t('syncReport', report)
            : t('syncSame')}
          {report.copies > 0 && <p>{t('syncConflicts', { count: report.copies })}</p>}
          {report.skipped > 0 && <p>{t('syncSkipped', { count: report.skipped })}</p>}
          {report.pairing && <p>{t(report.pairing === 'saved' ? 'syncTrusted' :
            report.pairing === 'declined' ? 'syncOneTime' : 'syncTrustFailed')}</p>}
        </div>
      )}
      {approval && !leave && <ApprovalDialog request={approval} answer={answer} />}
      {leave && (
        <Modal
          centered
          title={t('syncLeave')}
          onClose={dismissLeave}
          footer={
            <>
              <Button variant="outlined" onClick={dismissLeave}>
                {t('syncStay')}
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  stop()
                  leave()
                }}
              >
                {t('syncStopAndLeave')}
              </Button>
            </>
          }
        >
          {t('syncLeaveHint')}
        </Modal>
      )}
    </>
  )
  return { start, busy, feedback, invite, reset }
}
