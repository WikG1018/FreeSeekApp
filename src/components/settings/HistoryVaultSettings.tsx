import { displayLocale } from '../../i18n/numbers.js'
import { useEffect, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { formatSize } from '../../services/attachments.js'
import {
  canDiscardDamagedHistoryVaultCopies,
  discardDamagedHistoryVaultCopies,
  checkHistoryBackup,
  type MissingAttachment,
  rebuildHistoryVault,
  refreshHistoryVault,
  useHistoryVault,
} from '../../services/chat/historyVault.js'
import {
  IconBookOutline16,
  IconDataOutline16,
  IconDownloadOutline16,
  IconFileOutline16,
  IconInfoOutline16,
  IconRefreshOutline16,
} from '../base/icons.js'
import {
  hasHistoryVaultCopy,
  historyVaultIssueMessage,
  useHistoryVaultRestore,
  type HistoryVaultResult,
} from '../session/HistoryVaultRecovery.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { SettingsDisclosure } from './SettingsDisclosure.js'
import { Row, Section } from './SettingsRows.js'
import styles from './HistoryVaultSettings.module.css'

const pageSize = 10

const AttachmentList = ({ items, partial }: { items: MissingAttachment[]; partial: boolean }) => {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(pageSize)
  const name = (item: MissingAttachment) =>
    item.voiceSample ? t('historyVaultMissingSample') : item.name || t('historyVaultMissingUnnamed')
  const search = query.trim().toLowerCase()
  const title = (chat: string) => chat || t('untitledChat')
  const matchesChat = (chat: string) => title(chat).toLowerCase().includes(search)
  const matches = search
    ? items.filter(item => name(item).toLowerCase().includes(search) || item.chats.some(matchesChat))
    : items
  return (
    <SettingsDisclosure title={t('historyVaultMissingList')} settingRow>
      <div className={styles.files}>
        <p className={styles.note}>
          {t(partial ? 'historyVaultMissingListPartial' : 'historyVaultMissingListHelp')}
        </p>
        {items.length > pageSize && (
          <input
            type="search"
            aria-label={t('historyVaultMissingSearch')}
            placeholder={t('historyVaultMissingSearch')}
            autoComplete="off"
            value={query}
            onChange={event => {
              setQuery(event.currentTarget.value)
              setLimit(pageSize)
            }}
          />
        )}
        <ul>
          {matches.slice(0, limit).map((item, index) => (
            <li key={index}>
              <span dir="auto">{name(item)}</span>
              <small dir="auto">{title(item.chats.find(matchesChat) ?? item.chats[0])}</small>
            </li>
          ))}
        </ul>
        {!matches.length && <p role="status" className={styles.note}>{t('historyVaultMissingNone')}</p>}
        {matches.length > limit && (
          <button type="button" onClick={() => setLimit(limit + pageSize)}>
            {t('historyVaultMissingMore')}
          </button>
        )}
      </div>
    </SettingsDisclosure>
  )
}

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
  const [report, setReport] = useState<Awaited<ReturnType<typeof checkHistoryBackup>> | null>()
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
  const missing = missingOriginals !== null && missingOriginals > 0
  const checked =
    !busy &&
    !checkFailed &&
    report &&
    report.generation === vault.generation &&
    report.missingOriginals === missingOriginals
      ? report
      : undefined
  const status = canCompare
    ? protectedSessions === totalSessions
      ? t(protectedSessions === 1 ? 'historyVaultOneSession' : 'historyVaultAllSessions', { count: protectedSessions })
      : t('historyVaultProtectedSessions', { count: protectedSessions, total: totalSessions })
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
      ? [t('historyVaultOriginalCount'), protectedOriginals.toLocaleString(displayLocale())]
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
  const checkDescription = () => {
    if (isProtecting) {
      return protectProgress
    }
    if (isChecking) {
      return t('historyVaultChecking')
    }
    if (checked) {
      return t(missing ? 'historyVaultCheckedMissing' : 'historyVaultUpdated')
    }
    if (report === null && !checkFailed) {
      return t('historyVaultCheckInterrupted')
    }
    return canProtect ? t(missing ? 'historyVaultProtectMissing' : 'historyVaultProtectHelp') : undefined
  }
  const runCheck = async () => {
    setCheck(canProtect ? 'protect' : 'status')
    setReport(undefined)
    clearFailure()
    try {
      if (canProtect) {
        setReport((await checkHistoryBackup()) ?? null)
      } else {
        await refreshHistoryVault()
      }
    } finally {
      setCheck(null)
    }
  }

  return (
    <>
      <Section>
        <div className={styles.summary} role="group" aria-label={t('historyVaultOverview')}>
          <div className={styles.intro}>
            <span className={styles.symbol} aria-hidden><IconDataOutline16 /></span>
            <div>
              <p className={styles.status} role="status">{status ?? t('historyVaultOverview')}</p>
              <p className={styles.note}>{t('historyVaultLocal')}</p>
            </div>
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
          {missing && (
            <div className={styles.missing}>
              <span aria-hidden><IconInfoOutline16 /></span>
              <div>
                <strong>
                  {t(missingOriginals === 1 ? 'historyVaultMissingOne' : 'historyVaultMissingOriginals', { count: missingOriginals })}
                </strong>
                <p className={styles.note}>
                  {t(checked ? 'historyVaultMissingChecked' : 'historyVaultMissingHelp')}
                </p>
              </div>
            </div>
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
        {missing && checked && checked.attachments.length > 0 && (
          <AttachmentList items={checked.attachments} partial={checked.attachments.length !== missingOriginals} />
        )}
      </Section>
      {(showCheck || canRestore || restoreFailed || repairing || repairResult || retainedCopies > 0) && (
        <Section>
          {showCheck && (
            <Row
              icon={<IconRefreshOutline16 />}
              label={checkLabel}
              description={checkDescription()}
              busy={checkBusy}
              disabled={disabled || busy}
              onClick={() => void runCheck()}
            />
          )}
          {canRestore && (
            <Row
              icon={<IconDownloadOutline16 />}
              label={t('historyVaultRestore')}
              description={isRestoring ? restoreProgress : t('historyVaultMerge')}
              busy={isRestoring}
              disabled={disabled || busy}
              onClick={() => {
                setReport(undefined)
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
      <div className={styles.help}>
        <SettingsDisclosure icon={<IconBookOutline16 />} title={t('historyVaultHow')}>
          <div className={styles.answers}>
            <p className={styles.note}>{t('historyVaultAutomaticHelp')}</p>
            <p className={styles.note}>{t('historyVaultManualHelp')}</p>
            <p className={styles.note}>{t('historyVaultDeletionHelp')}</p>
          </div>
        </SettingsDisclosure>
        <p className={styles.device}>{t('historyVaultDeviceHelp')}</p>
      </div>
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
