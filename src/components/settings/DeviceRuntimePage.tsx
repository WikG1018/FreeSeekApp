import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import {
  checkRuntimeConnection,
  downloadRuntime,
  installRuntime,
  openRuntimeSettings,
  runtimeInfo,
  runtimeInstallError,
  type RuntimeInfo,
} from '../../services/tasks/deviceRuntime.js'
import { Button } from '../base/Button.js'
import { Row, Section } from './SettingsRows.js'
import { useSettingsDialog } from './settingsDialogState.js'
import styles from './AssistantSettings.module.css'

export function useDeviceRuntimeInfo() {
  const [info, setInfo] = useState<RuntimeInfo>()
  const [statusFailed, setStatusFailed] = useState(false)
  useEffect(() => {
    let alive = true
    let reading = false
    const read = () => {
      if (reading || document.hidden) {
        return
      }
      reading = true
      void runtimeInfo()
        .then((value) => {
          if (alive) {
            setInfo(value)
            setStatusFailed(false)
          }
        })
        .catch(() => {
          if (alive) {
            setStatusFailed(true)
          }
        })
        .finally(() => {
          reading = false
        })
    }
    read()
    const interval = window.setInterval(read, 1800)
    document.addEventListener('visibilitychange', read)
    return () => {
      alive = false
      clearInterval(interval)
      document.removeEventListener('visibilitychange', read)
    }
  }, [])
  return [info, setInfo, statusFailed] as const
}
export function runtimeStateLabel(info?: RuntimeInfo, statusFailed = false): TranslationKey {
  if (!info) {
    return statusFailed ? 'agentRuntimeStatusFailed' : 'agentRuntimeChecking'
  }
  if (info.installed) {
    return 'agentRuntimeInstalled'
  }
  switch (info.downloadState) {
    case 'queued':
      return 'agentRuntimeDownloadQueued'
    case 'downloading':
      return 'agentRuntimeDownloading'
    case 'paused': {
      switch (info.downloadWait) {
        case 'network':
          return 'agentRuntimeWaitNetwork'
        case 'wifi':
          return 'agentRuntimeWaitWifi'
        case 'retry':
          return 'agentRuntimeWaitRetry'
        default:
          return 'agentRuntimeDownloadPaused'
      }
    }
    case 'ready':
      return 'agentRuntimeReady'
    case 'failed':
      return 'agentRuntimeDownloadFailedStatus'
    default:
      return 'agentRuntimeAbsent'
  }
}
const bytes = (n?: number) =>
  n === undefined
    ? '—'
    : n >= 1024 ** 3
      ? (n / 1024 ** 3).toFixed(1) + ' GiB'
      : (n / 1024 ** 2).toFixed(1) + ' MiB'

function canPromptForInstallation() {
  const settings = useSettingsDialog.getState()
  return settings.open && !settings.closing && settings.page === 'agentRuntime' && !document.hidden
}

export const DeviceRuntimePage = () => {
  const t = useTranslate()
  const [info, setInfo, statusFailed] = useDeviceRuntimeInfo()
  const installOnOpen = useSettingsDialog((state) => state.installRuntimeOnOpen)
  const installing = useRef(false)
  const [busy, setBusy] = useState(false)
  const [pendingDownload, setPendingDownload] = useState<number>()
  const [error, setError] = useState<TranslationKey>()
  const [probe, setProbe] = useState<'connecting' | 'ready' | 'failed' | 'settings-error'>()
  useEffect(() => {
    if (!info?.installed) {
      setProbe(undefined)
    }
  }, [info?.installed])
  const testConnection = async () => {
    if (!info?.installed || probe === 'connecting') {
      return
    }
    setProbe('connecting')
    try {
      setProbe((await checkRuntimeConnection()) ? 'ready' : 'failed')
    } catch {
      setProbe('failed')
    }
  }
  const install = useCallback(async () => {
    if (
      !info?.downloadAvailable ||
      installing.current ||
      info.installed ||
      !canPromptForInstallation()
    ) {
      return
    }
    installing.current = true
    setBusy(true)
    setError(undefined)
    try {
      if (info.downloadState === 'ready') {
        await installRuntime()
      } else {
        const state = await downloadRuntime()
        setInfo(state)
        if (state.installed) {
          return
        }
        if (state.downloadState === 'ready' && canPromptForInstallation()) {
          await installRuntime()
        } else if (state.downloadState === 'failed') {
          setError(runtimeInstallError({ code: state.downloadFailure }))
        } else if (state.downloadId !== undefined) {
          setPendingDownload(state.downloadId)
        } else {
          setError('agentRuntimeDownloadFailed')
        }
      }
    } catch (error) {
      setError(runtimeInstallError(error))
    } finally {
      installing.current = false
      setBusy(false)
    }
  }, [info, setInfo])
  useEffect(() => {
    if (installOnOpen && info && canPromptForInstallation()) {
      useSettingsDialog.setState({ installRuntimeOnOpen: false })
      void install()
    }
  }, [installOnOpen, info, install])
  useEffect(() => {
    if (pendingDownload === undefined || !info || !canPromptForInstallation()) {
      return
    }
    if (info.installed) {
      setPendingDownload(undefined)
    } else if (info.downloadId === pendingDownload) {
      if (info.downloadState === 'ready') {
        setPendingDownload(undefined)
        void install()
      } else if (info.downloadState === 'failed') {
        setPendingDownload(undefined)
        setError(runtimeInstallError({ code: info.downloadFailure }))
      }
    } else {
      setPendingDownload(undefined)
      if (!info.downloadState) {
        setError('agentRuntimeDownloadMissing')
      }
    }
  }, [info, install, pendingDownload])
  const downloading =
    info?.downloadState === 'queued' ||
    info?.downloadState === 'downloading' ||
    info?.downloadState === 'paused'
  const pending = pendingDownload !== undefined
  const downloadComplete = info?.downloadState === 'ready'
  const downloadTotal = info?.downloadBytes ?? 0
  const transferred =
    downloadComplete && downloadTotal > 0 ? downloadTotal : (info?.downloaded ?? 0)
  const downloaded = Math.max(
    0,
    downloadTotal > 0 ? Math.min(transferred, downloadTotal) : transferred
  )
  const percent =
    downloadTotal > 0
      ? Math.min(downloadComplete ? 100 : 99, Math.floor((100 * downloaded) / downloadTotal))
      : undefined
  const downloadAmount = bytes(downloaded) + (downloadTotal > 0 ? ' / ' + bytes(downloadTotal) : '')
  const status =
    busy && downloadComplete
      ? 'agentRuntimeVerifyingInstaller'
      : runtimeStateLabel(info, statusFailed)
  let action: TranslationKey = 'agentRuntimeInstall'
  if (busy) {
    action = 'agentRuntimeInstallPreparing'
  } else if (downloading) {
    action = 'agentRuntimeInstallWhenReady'
  } else if (downloadComplete) {
    action = 'agentRuntimeInstallContinue'
  } else if (info?.downloadState === 'failed') {
    action = 'agentRuntimeDownloadRetry'
  }
  const issue = info?.installed
    ? probe === 'failed'
      ? 'agentRuntimeTestFailed'
      : probe === 'settings-error'
        ? 'agentRuntimeSettingsError'
        : undefined
    : (error ??
      (info?.downloadState === 'failed'
        ? runtimeInstallError({ code: info.downloadFailure })
        : statusFailed
          ? 'agentRuntimeStatusRetrying'
          : undefined))
  let hint
  if (issue) {
    hint = t(issue)
  } else if (info?.installed) {
    hint = t(
      probe === 'ready'
        ? 'agentRuntimeTestOk'
        : probe === 'connecting'
          ? 'agentRuntimeConnecting'
          : 'agentRuntimeTip'
    )
  } else if (downloadComplete && !busy) {
    hint = t('agentRuntimeContinueTip')
  } else if (downloading && pending) {
    hint = t('agentRuntimeDownloadTip')
  } else if (info?.downloadAvailable && !downloading && !busy) {
    hint = t('agentRuntimeDownloadTip')
  } else if (info?.compatible && !info.downloadAvailable) {
    hint = t('agentRuntimeUnavailable')
  }
  return (
    <>
      <Section>
        <div aria-live="polite">
          <Row label={t('agentRuntimeStatus')} value={t(status)} />
        </div>
        {!info?.installed && (downloading || downloadComplete) && (
          <div className={styles.runtimeDownload}>
            <div className={styles.runtimeDownloadHeading}>
              <span>{t('agentRuntimeDownloadProgress')}</span>
              {percent !== undefined && <strong>{percent}%</strong>}
            </div>
            <div
              className={styles.runtimeDownloadTrack}
              role="progressbar"
              aria-label={t('agentRuntimeDownloadProgress')}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              aria-valuetext={t('agentRuntimeDownloadedAmount', { amount: downloadAmount })}
            >
              <span
                className={styles.runtimeDownloadFill}
                data-indeterminate={percent === undefined || undefined}
                style={percent === undefined ? undefined : { width: percent + '%' }}
              />
            </div>
            <small className={styles.runtimeDownloadAmount}>
              {t('agentRuntimeDownloadedAmount', { amount: downloadAmount })}
            </small>
          </div>
        )}
        {info?.installed ? (
          <div className={styles.assistDisclosure}>
            <strong className={issue ? styles.error : undefined}>
              {t(
                issue
                  ? 'agentRuntimeNoResponse'
                  : probe === 'ready'
                    ? 'agentRuntimeConnected'
                    : 'agentRuntimeInvestigate'
              )}
            </strong>
            <p className={styles.hint} role={issue ? 'alert' : 'status'}>
              {hint}
            </p>
            <div className={styles.actions}>
              {probe === 'failed' && (
                <Button
                  size="s"
                  variant="outlined"
                  onClick={() => void openRuntimeSettings().catch(() => setProbe('settings-error'))}
                >
                  {t('agentRuntimeAppInfo')}
                </Button>
              )}
              <Button
                size="s"
                disabled={probe === 'connecting'}
                onClick={() => void testConnection()}
              >
                {t('agentRuntimeTest')}
              </Button>
            </div>
          </div>
        ) : (
          <div className={styles.runtimeInstall}>
            <div>
              {t('agentRuntimeFree')}
              <small>{bytes(info?.availableBytes)}</small>
            </div>
            {info?.downloadAvailable && !info.installed && (
              <Button size="s" disabled={busy || pending} onClick={() => void install()}>
                {t(action)}
              </Button>
            )}
          </div>
        )}
      </Section>
      {!info?.installed && hint && (
        <p className={styles.hint} role={issue ? 'alert' : 'status'}>
          {hint}
        </p>
      )}
      <Section title={t('agentRuntimeInfo')}>
        {info?.installed && (
          <Row label={t('agentRuntimeFree')} value={bytes(info.availableBytes)} />
        )}
        <Row
          label={t('agentRuntimeCompatibility')}
          value={
            info ? t(info.compatible ? 'agentRuntimeSupported' : 'agentRuntimeUnsupported') : '—'
          }
        />
        <Row label={t('agentRuntimeTools')} value="Python · Node.js" />
        <Row label={t('agentRuntimePackages')} value="pip · npm" />
        <Row label={t('agentRuntimeDownloadSize')} value={bytes(info?.downloadBytes)} />
        <Row label={t('agentRuntimeInstalledSize')} value={bytes(info?.installedBytes)} />
      </Section>
    </>
  )
}
