import { useEffect, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { formatSize } from '../../services/attachments.js'
import {
  canDiscardDamagedHistoryVaultCopies,
  discardDamagedHistoryVaultCopies,
  protectAllHistory,
  rebuildHistoryVault,
  refreshHistoryVault,
  useHistoryVault,
} from '../../services/chat/historyVault.js'
import { IconFileOutline16, IconRefreshOutline16 } from '../base/icons.js'
import {
  hasHistoryVaultCopy,
  historyVaultIssueMessage,
  useHistoryVaultRestore,
  type HistoryVaultResult,
} from '../session/HistoryVaultRecovery.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { Row, Section } from './SettingsRows.js'
import styles from './HistoryVaultSettings.module.css'

export const HistoryVaultSettings = ({
  disabled,
  ready,
  onResult,
}: {
  disabled: boolean
  ready: boolean
  onResult: (result: HistoryVaultResult) => void
}) => {
  const t = useTranslate()
  const vault = useHistoryVault()
  const { working, failed: restoreFailed, restore, clearFailure } = useHistoryVaultRestore(onResult)
  const [check, setCheck] = useState<'protect' | 'status' | null>(null)
  const [checked, setChecked] = useState(false)
  const [confirmRepair, setConfirmRepair] = useState<'rebuild' | 'discard'>()
  const [repairing, setRepairing] = useState<typeof confirmRepair>()
  const [repairResult, setRepairResult] = useState<{ key: 'historyVaultRebuilt' | 'historyVaultRebuildFailed' | 'historyVaultDamagedCleared' | 'historyVaultDamagedClearFailed'; error?: boolean }>()
  useEffect(() => {
    void refreshHistoryVault()
  }, [])

  const { totalSessions, protectedSessions, protectedOriginals, missingOriginals, protectedBytes } =
    vault
  const hasCopy = hasHistoryVaultCopy(vault)
  const isChecking = vault.phase === 'checking' || check === 'status'
  const isProtecting = vault.phase === 'protecting' || check === 'protect'
  const isRestoring = vault.phase === 'restoring' || working
  const busy = isChecking || isProtecting || isRestoring || !!repairing
  const canCompare =
    totalSessions !== null &&
    totalSessions > 0 &&
    protectedSessions !== null &&
    protectedSessions <= totalSessions
  const canProtect = ready && totalSessions !== null && totalSessions > 0
  const canRestore = hasCopy
  const checkFailed = vault.phase === 'error' && !restoreFailed
  const canRebuild = ready && vault.issue === 'unreadable' && vault.phase === 'error'
  const retainedCopies = vault.retainedCopies ?? 0
  const canDiscard = canDiscardDamagedHistoryVaultCopies(vault)
  const showCheck = canProtect || checkFailed || check !== null
  const checkBusy = isChecking || isProtecting
  const status = canCompare
    ? t('historyVaultProtectedSessions', { count: protectedSessions, total: totalSessions })
    : protectedSessions !== null && protectedSessions > 0
      ? t(protectedSessions === 1 ? 'historyVaultOneStoredSession' : 'historyVaultStoredSessions', { count: protectedSessions })
      : protectedSessions === 0 && !isChecking && !checkFailed
        ? t('historyVaultEmpty')
        : undefined

  const metrics = [
    !canCompare && totalSessions !== null && (hasCopy || totalSessions > 0)
      ? [t('historyVaultCurrentSessions'), String(totalSessions)]
      : null,
    hasCopy && protectedOriginals !== null
      ? [t('historyVaultOriginalCount'), String(protectedOriginals)]
      : null,
    hasCopy && protectedBytes !== null ? [t('historyVaultSize'), formatSize(protectedBytes)] : null,
  ].filter((item) => item !== null)

  const protectProgress =
    vault.phase === 'protecting' && vault.total > 0
      ? t('historyVaultProtectProgress', { processed: vault.processed, total: vault.total })
      : t('historyVaultProtecting')
  const restoreProgress =
    vault.phase === 'restoring' && vault.total > 0
      ? t('historyVaultRestoreProgress', { processed: vault.processed, total: vault.total })
      : t('historyVaultRestoring')
  const checkLabel = canProtect
    ? t(checkFailed ? 'historyVaultRetryProtection' : 'historyVaultProtect')
    : t('historyVaultRetryCheck')
  const checkHint = isProtecting
    ? protectProgress
    : isChecking
      ? t('historyVaultChecking')
      : checked && !checkFailed
        ? t('historyVaultUpdated')
        : canProtect
          ? t('historyVaultProtectHelp')
          : undefined
  const runCheck = async () => {
    setCheck(canProtect ? 'protect' : 'status')
    setChecked(false)
    clearFailure()
    try {
      if (canProtect) {
        setChecked(await protectAllHistory())
      } else {
        await refreshHistoryVault()
      }
    } finally {
      setCheck(null)
    }
  }

  return (
    <>
      <Section title={t('historyVaultOverview')}>
        <div className={styles.summary}>
          <div className={styles.intro}>
            {status && (
              <p className={styles.status} role="status">
                {status}
              </p>
            )}
            <p className={styles.note}>{t('historyVaultLocal')}</p>
          </div>
          {metrics.length > 0 && (
            <dl className={styles.metrics}>
              {metrics.map(([label, value]) => (
                <div className={styles.metric} key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          )}
          {missingOriginals !== null && missingOriginals > 0 && (
            <p className={styles.note}>
              {t('historyVaultMissingOriginals', { count: missingOriginals })}
            </p>
          )}
          {isChecking && !showCheck && (
            <p className={styles.note} role="status">
              {t('historyVaultChecking')}
            </p>
          )}
          {isProtecting && !showCheck && (
            <p className={styles.note} role="status">
              {protectProgress}
            </p>
          )}
          {isRestoring && !canRestore && (
            <p className={styles.note} role="status">
              {restoreProgress}
            </p>
          )}
          {checkFailed && !busy && (
            <p className={styles.error} role="alert">
              {t(historyVaultIssueMessage(vault.issue))}
            </p>
          )}
        </div>
      </Section>
      {(showCheck || canRestore || restoreFailed || repairing || repairResult || retainedCopies > 0) && (
        <Section title={t('historyVaultActions')}>
          {showCheck && (
            <Row
              icon={<IconRefreshOutline16 />}
              label={checkLabel}
              description={checkHint}
              busy={checkBusy}
              disabled={disabled || busy}
              onClick={() => void runCheck()}
            />
          )}
          {canRestore && (
            <Row
              icon={<IconFileOutline16 />}
              label={t('historyVaultRestore')}
              description={isRestoring ? restoreProgress : t('historyVaultMerge')}
              busy={isRestoring}
              disabled={disabled || busy}
              onClick={() => {
                setChecked(false)
                void restore()
              }}
            />
          )}
          {(canRebuild || repairing === 'rebuild') && (
            <Row
              icon={<IconRefreshOutline16 />}
              label={t('historyVaultRebuild')}
              description={t(repairing === 'rebuild' ? 'historyVaultProtecting' : 'historyVaultRebuildHelp')}
              busy={repairing === 'rebuild'}
              disabled={disabled || busy}
              onClick={() => setConfirmRepair('rebuild')}
            />
          )}
          {(retainedCopies > 0 || repairing === 'discard') && (
            <Row
              icon={<IconFileOutline16 />}
              label={t('historyVaultClearDamaged')}
              description={t(canDiscard ? 'historyVaultRetainedCount' : 'historyVaultRetainedWait', { count: retainedCopies })}
              busy={repairing === 'discard'}
              disabled={disabled || busy || !canDiscard}
              onClick={() => setConfirmRepair('discard')}
            />
          )}
          {repairResult && !repairing && (
            <p className={repairResult.error ? styles.restoreError : styles.note} role={repairResult.error ? 'alert' : 'status'}>
              {t(repairResult.key)}
            </p>
          )}
          {restoreFailed && !isRestoring && (
            <p className={styles.restoreError} role="alert">
              {t('historyVaultRestoreFailed')} {t(historyVaultIssueMessage(vault.issue))}
            </p>
          )}
        </Section>
      )}
      <Section title={t('historyVaultHow')}>
        <div className={styles.summary}>
          <p className={styles.note}>{t('historyVaultAutomaticHelp')}</p>
          {canRestore && <p className={styles.note}>{t('historyVaultManualHelp')}</p>}
          <p className={styles.note}>{t('historyVaultDeletionHelp')}</p>
        </div>
      </Section>
      {confirmRepair && (
        <Modal
          centered
          title={t(confirmRepair === 'rebuild' ? 'historyVaultRebuild' : 'historyVaultClearDamaged')}
          onClose={() => setConfirmRepair(undefined)}
          footer={<>
            <Button variant="outlined" onClick={() => setConfirmRepair(undefined)}>{t('cancel')}</Button>
            <Button onClick={async () => {
              const action = confirmRepair
              setConfirmRepair(undefined)
              setRepairing(action)
              setRepairResult(undefined)
              try {
                if (action === 'rebuild') {
                  const ok = await rebuildHistoryVault()
                  setRepairResult({ key: ok ? 'historyVaultRebuilt' : 'historyVaultRebuildFailed', error: !ok })
                } else {
                  const ok = await discardDamagedHistoryVaultCopies()
                  setRepairResult({ key: ok ? 'historyVaultDamagedCleared' : 'historyVaultDamagedClearFailed', error: !ok })
                }
              } finally {
                setRepairing(undefined)
              }
            }}>{t(confirmRepair === 'rebuild' ? 'historyVaultRebuild' : 'delete')}</Button>
          </>}
        >
          <p>{t(confirmRepair === 'rebuild' ? 'historyVaultRebuildConfirm' : 'historyVaultClearDamagedConfirm')}</p>
        </Modal>
      )}
    </>
  )
}
