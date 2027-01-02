import { pictureCacheBytes } from '../../services/api/pictureMedia.js'
import { Capacitor } from '@capacitor/core'
import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { formatSize } from '../../services/attachments.js'
import { NativeDiagnostics } from '../../services/diagnostics/native.js'
import { refreshStorageHeadroom, useStorageHeadroom } from '../../services/storageHeadroom.js'
import { Button } from '../base/Button.js'
import { IconDataOutline16, IconRefreshOutline16 } from '../base/icons.js'
import { SettingsDisclosure } from './SettingsDisclosure.js'
import { Section } from './SettingsRows.js'
import styles from './Settings.module.css'

type Usage = { total: number; app: number; data: number; cache: number } | { total: number }

const validBytes = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

const readUsage = async (): Promise<Usage | null> => {
  if (Capacitor.getPlatform() === 'android') {
    const stats = await NativeDiagnostics.storageUsage().catch(() => undefined)
    if (stats && [stats.appBytes, stats.dataBytes, stats.cacheBytes].every(validBytes)) {
      const cache = Math.min(stats.cacheBytes, stats.dataBytes)
      return {
        total: stats.appBytes + stats.dataBytes,
        app: stats.appBytes,
        data: stats.dataBytes - cache,
        cache,
      }
    }
  }
  const estimate = await navigator.storage?.estimate?.()
  return validBytes(estimate?.usage) ? { total: estimate.usage } : null
}

let cachedStorageUsage: Usage | null | undefined
let cachedPhotoSize: number | undefined

export const prewarmStorageUsage = () => {
  void refreshStorageHeadroom()
  void readUsage()
    .catch(() => null)
    .then((result) => {
      cachedStorageUsage = result
    })
  void pictureCacheBytes()
    .then((bytes) => {
      cachedPhotoSize = bytes
    })
    .catch(() => {})
}

export const StorageUsage = () => {
  const t = useTranslate()
  const [usage, setUsage] = useState<Usage | null | undefined>(() => cachedStorageUsage)
  const [photoSize, setPhotoSize] = useState(() => cachedPhotoSize ?? 0)
  const [cacheStatus, setCacheStatus] = useState<'idle' | 'clearing' | 'readFailed' | 'clearFailed'>('idle')
  const cacheRequest = useRef(0)
  const [revision, setRevision] = useState(0)
  const space = useStorageHeadroom(state => state.sample)
  const clearPreviews = async () => {
    const request = ++cacheRequest.current
    setCacheStatus('clearing')
    try {
      await pictureCacheBytes(true)
      if (request !== cacheRequest.current) {
        return
      }
      setPhotoSize(0)
      cachedPhotoSize = 0
      setCacheStatus('idle')
      setRevision((value) => value + 1)
    } catch {
      if (request === cacheRequest.current) {
        setCacheStatus('clearFailed')
      }
    }
  }
  useEffect(() => {
    let active = true
    const request = ++cacheRequest.current
    void pictureCacheBytes()
      .then((bytes) => {
        cachedPhotoSize = bytes
        if (active && request === cacheRequest.current) {
          setPhotoSize(bytes)
          setCacheStatus('idle')
        }
      })
      .catch(() => {
        if (active && request === cacheRequest.current) {
          setCacheStatus('readFailed')
        }
      })
    void refreshStorageHeadroom()
    void readUsage()
      .catch(() => null)
      .then((result) => {
        cachedStorageUsage = result
        if (active) {
          setUsage(result)
        }
      })
    return () => {
      active = false
    }
  }, [revision])

  const details =
    usage && 'app' in usage
      ? [
          [t('settingsStorageApp'), formatSize(usage.app)],
          [t('settingsStorageData'), formatSize(usage.data)],
          [t('settingsStorageCache'), formatSize(usage.cache)],
        ]
      : []
  const description =
    usage === undefined
      ? t('settingsStorageMeasuring')
      : usage === null
        ? t('settingsStorageUnavailable')
        : 'app' in usage
          ? formatSize(usage.total)
          : t('settingsStorageEstimate', { size: formatSize(usage.total) })

  return (
    <Section title={t('settingsStorageGroup')}>
      <SettingsDisclosure
        title={t('settingsStorageUsed')}
        icon={<IconDataOutline16 />}
        description={description}
        settingRow
      >
        <div className={styles.storageDetails}>
          {details.length > 0 ? (
            <dl>
              {details.map(([label, size]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{size}</dd>
                </div>
              ))}
            </dl>
          ) : (
            usage && <p>{t('settingsStorageEstimateScope')}</p>
          )}
          {photoSize > 0 && (
            <p>
              {t('photoCache')} · {formatSize(photoSize)}{' '}
              <Button
                size="s"
                variant="outlined"
                disabled={cacheStatus === 'clearing'}
                onClick={() => void clearPreviews()}
              >
                {t(cacheStatus === 'clearing' ? 'photoClearing' : 'photoClear')}
              </Button>
            </p>
          )}
          {(cacheStatus === 'clearFailed' || cacheStatus === 'readFailed') && (
            <p role="alert" className={styles.error}>
              {t(cacheStatus === 'clearFailed' ? 'photoClearFailed' : 'photoCacheReadFailed')}
            </p>
          )}
          {space && <p>{t('settingsStorageAvailable', { size: formatSize(space.storageFreeBytes) })}</p>}
          {space && space.storageFreeBytes < space.reserveBytes && <p>{t('historyLowStorage')}</p>}
          <Button
            size="s"
            variant="outlined"
            disabled={usage === undefined || cacheStatus === 'clearing'}
            onClick={() => {
              setUsage(undefined)
              setRevision((previous) => previous + 1)
            }}
          >
            <IconRefreshOutline16 />
            {t('settingsStorageRefresh')}
          </Button>
        </div>
      </SettingsDisclosure>
    </Section>
  )
}
