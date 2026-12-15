import { useEffect, useState } from 'react'
import { useTranslate, type TranslationKey, type TranslationMessage } from '../../i18n/index.js'
import {
  refreshHistoryVault,
  restoreHistoryVault,
  saveHistoryVaultCopy,
  useHistoryVault,
} from '../../services/chat/historyVault.js'
import { BackupError } from '../../services/chat/history/errors.js'
import { useHistoryMigration } from '../../services/chat/historyMigration.js'
import { useAppMark } from '../../services/appIcon.js'
import { diagnosticError, logEvent } from '../../services/diagnostics/log.js'
import { Button } from '../base/Button.js'
import { IconChevronDownOutline14, IconDataOutline16 } from '../base/icons.js'
import { Modal } from '../base/Modal.js'
import styles from './HistoryVault.module.css'

export type HistoryVaultResult = NonNullable<Awaited<ReturnType<typeof restoreHistoryVault>>>

const DatabaseProgress = ({ title, description, label, percent, count }: {
  title: string
  description: string
  label: string
  percent?: number
  count?: string
}) => {
  const t = useTranslate()
  const logo = useAppMark()
  return (
    <section className={styles.upgrade} aria-labelledby="database-title">
      <div className={styles.meter} role="progressbar" aria-label={label} aria-valuenow={percent}
        aria-valuetext={count && percent !== undefined ? `${percent}% · ${count}` : undefined}>
        <svg viewBox="0 0 160 160" aria-hidden="true" className={percent === undefined ? styles.checking : undefined}>
          <circle cx="80" cy="80" r="76" className={styles.track} />
          <circle cx="80" cy="80" r="76" pathLength="100" strokeDasharray="100 100"
            strokeDashoffset={100 - (percent ?? 23)} strokeLinecap="round" transform="rotate(-90 80 80)" />
        </svg>
        <div className={styles.dial} aria-hidden="true">
          <img data-startup-target="" className="fs-whale-image" src={logo} alt="" width={52} height={52} />
          {percent !== undefined && <span>{percent}<small>%</small></span>}
        </div>
      </div>
      <div data-startup-greeting="">
        <h2 id="database-title">{title}</h2>
        <p className={styles.explanation}>{description}</p>
        <div className={styles.stage}>
          <span role="status">{label}</span>
          {count && <span className={styles.count}>{count}</span>}
        </div>
        <p className={styles.deviceHint}>{t('historyMigrationLocal')}</p>
      </div>
    </section>
  )
}

// The final transaction and readback must finish before the data is ready.
const progressPercent = (processed: number, total: number) =>
  total > 0 ? Math.min(99, Math.floor(100 * processed / total)) : undefined

export const HistoryMigrationProgress = () => {
  const t = useTranslate()
  const { total, processed, resumed, rechecking, verified } = useHistoryMigration()
  const label = verified ? 'historyMigrationDone'
    : rechecking ? 'historyMigrationRechecking'
    : total && processed === total ? 'historyMigrationChecking'
    : resumed ? 'historyMigrationResuming' : 'historyMigrationCopying'
  return <DatabaseProgress title={t('historyMigrating')} description={t('historyMigrationHint')}
    label={t(label)} percent={verified ? 100 : progressPercent(processed, total)} />
}

const issueMessages = {
  space: 'historyVaultSpace',
  unreadable: 'historyVaultUnreadable',
  write: 'historyVaultWrite',
  changed: 'historyVaultChanged',
  busy: 'historyVaultBusy',
  unconfirmed: 'historyVaultUnconfirmed',
} as const

export const historyVaultIssueMessage = (issue?: keyof typeof issueMessages) =>
  issue ? issueMessages[issue] : 'historyVaultUnavailable'

export const hasHistoryVaultCopy = ({
  generation,
  protectedSessions,
}: Pick<ReturnType<typeof useHistoryVault.getState>, 'generation' | 'protectedSessions'>) =>
  generation !== null && generation > 0 && protectedSessions !== null && protectedSessions > 0

export const useHistoryVaultRestore = (onResult: (result: HistoryVaultResult) => void) => {
  const [working, setWorking] = useState(false)
  const [failed, setFailed] = useState(false)

  const restore = async () => {
    setWorking(true)
    setFailed(false)
    try {
      const result = await restoreHistoryVault()
      if (result && (result.sessions > 0 || result.originals > 0 || result.kept > 0 || result.skipped)) {
        onResult(result)
      } else {
        setFailed(true)
      }
    } catch {
      setFailed(true)
    } finally {
      setWorking(false)
    }
  }
  return { working, failed, restore, clearFailure: () => setFailed(false) }
}

export const HistoryRestoreProgress = ({ compact = false, startup = false }: { compact?: boolean; startup?: boolean }) => {
  const t = useTranslate()
  const vault = useHistoryVault()
  const stage = vault.phase === 'restoring' ? vault.restoreStage : undefined
  const isFile = stage === 'originals'
  const stageTotal = isFile ? vault.protectedOriginals : vault.protectedSessions
  const stageCount = Math.max(0, vault.processed - (isFile ? (vault.protectedSessions ?? 0) : 0))
  const countKnown = (stage === 'sessions' || isFile) && stageTotal !== null && stageTotal > 0
  const stageLabel = t(stage === 'commit' ? 'historyRestoreCommit' : isFile ? 'historyRestoreFiles' :
    stage === 'sessions' ? 'historyRestoreChats' : 'historyVaultChecking')
  if (startup) {
    // Re-verify saved data on resume, but don't wind the overall dial back to zero.
    const saved = vault.resumeAt
    const previous = (isFile ? saved?.originals : saved?.sessions) ?? 0
    const rechecking = countKnown && previous > stageCount
    const processed = Math.max(vault.processed, saved ? saved.sessions + saved.originals : 0)
    return <DatabaseProgress title={t('historyRestoreTitle')}
      description={t(stage ? 'historyRestoreIntro' : 'historyRestoreChecking')}
      label={rechecking ? t(isFile ? 'historyRestoreCheckFiles' : 'historyRestoreCheckChats') : stageLabel}
      percent={stage ? progressPercent(processed, vault.total) : undefined}
      count={countKnown ? `${Math.min(stageCount, stageTotal)} / ${rechecking ? previous : stageTotal}` : undefined} />
  }
  return (
    <div className={styles.progress}>
      <div className={styles.progressLabel}>
        <span>
          {compact && (
            <><strong>{t('historyRestoreTitle')}</strong><span aria-hidden="true"> · </span></>
          )}
          <span role="status">{stageLabel}</span>
        </span>
        {countKnown && <span className={styles.count} aria-hidden="true">{Math.min(stageCount, stageTotal)} / {stageTotal}</span>}
      </div>
      <progress aria-label={stageLabel} max={countKnown ? stageTotal : 1}
        value={countKnown ? Math.min(stageCount, stageTotal) : undefined} />
    </div>
  )
}

export const HistoryStartupState = ({
  message, native, offerRestore, allowFresh, disabled, onRetry, onSettings, onFresh, onResult,
}: {
  message: TranslationKey
  native: boolean
  offerRestore: boolean
  allowFresh: boolean
  disabled: boolean
  onRetry: () => void
  onSettings: () => void
  onFresh: () => void
  onResult: (result: HistoryVaultResult) => void
}) => {
  const t = useTranslate()
  const vault = useHistoryVault()
  const { working, failed, restore } = useHistoryVaultRestore(onResult)
  useEffect(() => {
    if (native && offerRestore) {
      void refreshHistoryVault()
    }
  }, [native, offerRestore])

  const running = native && (working || vault.phase === 'restoring')
  const offer = native && offerRestore && hasHistoryVaultCopy(vault)
  const checking = native && offerRestore && vault.phase === 'checking'
  if (running) {
    return <HistoryRestoreProgress startup />
  }
  return (
    <section className={styles.startup} aria-labelledby="history-startup-title">
      <span className={styles.mark} aria-hidden="true"><IconDataOutline16 /></span>
      <h2 id="history-startup-title">{t('historyUnavailableTitle')}</h2>
      <p className={styles.description}>
        {offer && vault.protectedSessions !== null
          ? t(vault.protectedSessions === 1 ? 'historyVaultCanRestoreOne' : 'historyVaultCanRestore', { count: vault.protectedSessions })
          : t(message)}
      </p>
      {checking ? <p role="status">{t('historyVaultChecking')}</p> : (
        <>
          {(failed || (offer && vault.phase === 'error')) &&
            <p className={styles.error} role="alert">{t('historyVaultRestoreFailed')} {t(historyVaultIssueMessage(vault.issue))}</p>}
          <div className={styles.actions}>
            <Button size="m" disabled={disabled} onClick={offer ? () => void restore() : onRetry}>
              {t(offer ? 'historyVaultRestore' : 'retry')}
            </Button>
            <details className={styles.options}>
              <summary>{t('historyOtherOptions')} <IconChevronDownOutline14 /></summary>
              <div className={styles.optionList}>
                {offer && <button type="button" disabled={disabled} onClick={onRetry}>{t('retry')}</button>}
                <button type="button" disabled={disabled} onClick={onSettings}>{t('historyOpenBackup')}</button>
                {allowFresh && <button type="button" disabled={disabled} onClick={onFresh}>{t('historyStartWithoutRestore')}</button>}
                {native && <HistoryVaultExport disabled={disabled} />}
              </div>
            </details>
          </div>
        </>
      )}
    </section>
  )
}

const HistoryVaultExport = ({ disabled }: { disabled: boolean }) => {
  const t = useTranslate()
  const [working, setWorking] = useState(false)
  const [notice, setNotice] = useState<(TranslationMessage & { error?: boolean })>()
  const save = async () => {
    setWorking(true)
    setNotice(undefined)
    try {
      const saved = await saveHistoryVaultCopy()
      if (saved) {
        setNotice(saved.missing ? {
          key: 'historyVaultExportMissing', params: { count: saved.missing },
        } : { key: 'historyExportSaved' })
      }
    } catch (error) {
      logEvent('backup', 'export.vault-copy-failed', diagnosticError(error), 'warn')
      setNotice({
        key: error instanceof BackupError && error.key.startsWith('history')
          ? error.key : 'historyVaultExportFailed',
        error: true,
      })
    } finally {
      setWorking(false)
    }
  }

  return (
    <div className={styles.recovery}>
      <button type="button" disabled={disabled || working} onClick={() => void save()}>
        {t(working ? 'historyVaultExporting' : 'historyVaultExport')}
      </button>
      {notice && (
        <p className={notice.error ? styles.error : styles.note} role={notice.error ? 'alert' : 'status'}>
          {t(notice.key, notice.params)}
        </p>
      )}
    </div>
  )
}

export const HistoryVaultOutcome = ({
  result,
  close,
}: {
  result: HistoryVaultResult
  close: () => void
}) => {
  const t = useTranslate()
  const restored = result.sessions > 0 || result.originals > 0
  const title = result.skipped
    ? 'historyVaultRestoreNeedsAttention'
    : !restored
      ? 'historyVaultKept'
      : result.deferred ? 'historyVaultRestoredPartial' : 'historyVaultRestored'
  return (
    <Modal
      centered
      title={t(title)}
      onClose={close}
      footer={<Button onClick={close}>{t('close')}</Button>}
    >
      <div className={styles.outcome}>
        {result.sessions > 0 && <p>{t('historyVaultRestoredSessions', { count: result.sessions })}</p>}
        {result.originals > 0 && <p>{t('historyVaultRestoredOriginals', { count: result.originals })}</p>}
        {result.kept > 0 && <p>{t('historyVaultKeptSessions', { count: result.kept })}</p>}
        {result.deferred && <p>{t(result.lowSpace ? 'historyVaultLowSpaceFiles' : 'historyVaultUnreadableFiles',
          { count: result.deferred })}</p>}
        {result.skipped && <p>{t('historyVaultRestoreSkipped', { count: result.skipped })}</p>}
      </div>
    </Modal>
  )
}
