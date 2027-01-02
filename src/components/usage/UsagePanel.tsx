import { displayLocale, decimalText } from '../../i18n/numbers.js'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { getUsageDataVersion, watchUsageData } from '../../services/chat/db.js'
import { useTranslate } from '../../i18n/index.js'
import { beginDiagnosticOperation, diagnosticError } from '../../services/diagnostics/log.js'
import {
  collectUsage,
  formatCacheHitRate,
  hasUsageEstimate,
  peekUsageStats,
  totalCacheCounts,
  recentDays,
  todayKey,
  usePricing,
  type DayUsage,
  type UsageStats,
  type UsageTotals,
} from '../../services/usage.js'
import { IconChevronRightOutline14 } from '../base/icons.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { useSettings } from '../../services/settings.js'
import styles from './UsagePanel.module.css'

const formatTokens = (value: number) => value.toLocaleString(displayLocale())

const formatCost = (value: number) =>
  value >= 1 || value === 0 ? `¥${decimalText(value, 2)}` : `¥${decimalText(value, 4)}`
const displayCost = (usage?: UsageTotals) =>
  usage?.requests && !hasUsageEstimate(usage) ? '—' : formatCost(usage?.costCny ?? 0)

/** 千分位紧凑：42,319 → 42.3k */
const compactTokens = (value: number) =>
  value >= 1_000_000
    ? `${decimalText(value / 1_000_000, 1)}M`
    : value >= 1000
      ? `${decimalText(value / 1000, 1)}k`
      : String(value)

type Stats = UsageStats

const UsageTrend = ({ days }: { days: DayUsage[] }) => {
  const t = useTranslate()
  const [index, setIndex] = useState(days.length - 1)
  // A touch on a native range can fire input before the browser knows if
  // the user is scrolling. Commit a tap on release, or a horizontal drag.
  const touch = useRef<{ x: number; y: number; vertical?: boolean; pending?: number }>()
  const selected = days[index]
  const cost = displayCost(selected)
  const count = t('usageModelRequestCount', { count: formatTokens(selected.requests) })
  const maxCost = Math.max(0.000001, ...days.map((day) => day.costCny))
  return (
    <div className={styles.section}>
      <div className={styles.sectionHeader}>
        <span className={styles.sectionTitle}>{t('usageLast14Days')}</span>
      </div>
      <div className={styles.chart}>
        <div className={styles.chartReadout} aria-hidden>
          <time dateTime={selected.date}>
            {index === days.length - 1 ? t('usageToday') : selected.date.slice(5).replace('-', '/')}
          </time>
          <span>{count}</span>
          <strong>{cost}</strong>
        </div>
        <div className={styles.chartPlot}>
          {days.map((day, i) => (
            <div className={styles.chartBarWrap} key={day.date} data-current={i === index || undefined} aria-hidden>
              <div className={styles.chartColumn}>
                {day.costCny > 0 && (
                  <div className={styles.chartBar} style={{ height: `${day.costCny / maxCost * 100}%` }} />
                )}
              </div>
              <span className={styles.chartLabel}>{day.date.slice(8)}</span>
            </div>
          ))}
          <input
            type="range"
            data-edge-pan-y=""
            aria-label={t('usageLast14Days')}
            aria-valuetext={`${selected.date} · ${count} · ${cost}`}
            min={0}
            max={days.length - 1}
            value={index}
            onPointerDown={(event) => {
              touch.current = event.pointerType === 'touch' && event.isPrimary
                ? { x: event.clientX, y: event.clientY } : undefined
            }}
            onPointerMove={(event) => {
              const start = touch.current
              if (!start || start.vertical !== undefined) {
                return
              }
              const dx = Math.abs(event.clientX - start.x)
              const dy = Math.abs(event.clientY - start.y)
              if (Math.max(dx, dy) >= 5) {
                start.vertical = dy >= dx
              }
            }}
            onPointerUp={() => {
              const start = touch.current
              if (start?.vertical === undefined && start?.pending !== undefined) {
                setIndex(start.pending)
              }
              touch.current = undefined
            }}
            onPointerCancel={() => { touch.current = undefined }}
            onChange={(event) => {
              const next = event.currentTarget.valueAsNumber
              if (touch.current && touch.current.vertical !== false) {
                touch.current.pending = next
              } else {
                setIndex(next)
              }
            }}
          />
        </div>
      </div>
    </div>
  )
}

/** 统计内容：设置页与抽屉弹窗共用；价格编辑统一收进「价格设置」二级页 */
export const UsageContent = ({
  onOpenPricing,
  onOpenModels,
}: {
  onOpenPricing?: () => void
  onOpenModels?: () => void
}) => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const pricing = usePricing()
  const version = useSyncExternalStore(watchUsageData, getUsageDataVersion)
  const initial = peekUsageStats()
  const [stats, setStats] = useState<Stats | null>(() => initial?.stats ?? null)
  const [loading, setLoading] = useState(() => !initial)
  const [failed, setFailed] = useState(false),
    [retry, setRetry] = useState(0)

  useEffect(() => {
    const cached = peekUsageStats()
    if (cached?.fresh) {
      setStats(cached.stats)
      setLoading(false)
      setFailed(false)
      return
    }
    const controller = new AbortController()
    const finish = beginDiagnosticOperation('usage', 'totals.read')
    if (!cached) {
      setStats(null)
      setLoading(true)
    }
    setFailed(false)
    void collectUsage(controller.signal)
      .then((result) => {
        finish(controller.signal.aborted ? 'cancelled' : 'completed', {
          dayCount: result.days.length,
          requestCount: result.total.requests,
        })
        if (!controller.signal.aborted) {
          setStats(result)
          setLoading(false)
        }
      })
      .catch((error) => {
        finish(controller.signal.aborted ? 'cancelled' : 'failed', diagnosticError(error))
        if (!controller.signal.aborted) {
          setFailed(true)
          setLoading(false)
        }
      })
    return () => controller.abort()
  }, [pricing, retry, version])

  const days = useMemo(() => (stats ? recentDays(stats, 14) : []), [stats])
  const today = useMemo(() => {
    const key = todayKey()
    return stats?.days.find((day) => day.date === key)
  }, [stats])
  const modelLink = onOpenModels ? (
    <button
      type="button"
      className={styles.ledgerAction}
      data-settings-target="usageModels"
      onClick={onOpenModels}
    >
      <span className={styles.pricingRowLabel}>{t('usageModelsTitle')}</span>
      <IconChevronRightOutline14 />
    </button>
  ) : null

  const pricingLink = onOpenPricing ? (
    <button
      type="button"
      className={styles.ledgerAction}
      data-settings-target="usagePricing"
      onClick={onOpenPricing}
    >
      <span className={styles.pricingRowLabel}>{t('usagePricingEntry')}</span>
      <IconChevronRightOutline14 />
    </button>
  ) : null
  if (failed) {
    return (
      <div className={styles.content}>
        <div role="alert" className={styles.empty}>
          {t('usageLoadError')}{' '}
          <Button variant="outlined" onClick={() => setRetry((v) => v + 1)}>
            {t('retry')}
          </Button>
        </div>
        <div className={styles.emptyActions}>
          {modelLink}
          {pricingLink}
        </div>
      </div>
    )
  }
  if (loading) {
    return (
      <div className={styles.content} aria-busy="true">
        <div className={styles.hero}>
          <div className={styles.heroTop}>
            <span className={styles.heroLabel}>{t('usageTotalCost')}</span>
            {pricingLink}
          </div>
          <div className={styles.loading} role="status">{t('usageCalculating')}</div>
        </div>
      </div>
    )
  }
  if (!stats || stats.total.requests === 0) {
    return (
      <div className={styles.content}>
        <p className={styles.empty}>{t('usageEmpty')}</p>
        <div className={styles.emptyActions}>
          {modelLink}
          {pricingLink}
        </div>
      </div>
    )
  }

  const inputTokens = stats.total.cacheReadTokens + stats.total.cacheMissTokens
  const cache = totalCacheCounts(stats.total)
  const hitRate = formatCacheHitRate(cache, locale)

  return (
    <div className={styles.content}>
      <div className={styles.hero}>
        <div className={styles.heroTop}>
          <span className={styles.heroLabel}>{t('usageTotalCost')}</span>
          {pricingLink}
        </div>
        <div className={styles.ledgerTotals}>
          <div className={styles.heroValue}>{displayCost(stats.total)}</div>
          <div className={styles.heroToday}>
            <span>{t('usageToday')}</span>
            <strong>{displayCost(today)}</strong>
          </div>
        </div>
        {stats.total.unpricedRequests > 0 ? (
          <p className={styles.sectionHint}>
            {t('usagePartialCost', { count: stats.total.unpricedRequests })}
          </p>
        ) : null}
        <div className={styles.heroMeta}>
          <span>
            {t('usageRequests')} {formatTokens(stats.total.requests)}
          </span>

          <span className={styles.heroDot} />
          <span>
            {stats.total.imageSearches ? (
              <>
                {t('photoPages', {
                  count: Math.max(0, stats.total.webSearches - stats.total.imageSearches),
                })}{' '}
                · {t('photoUsage', { count: stats.total.imageSearches })}
              </>
            ) : (
              <>
                {t('usageWebSearches')} {formatTokens(stats.total.webSearches)}
              </>
            )}
          </span>
        </div>
        {stats.total.memoryRequests > 0 && (
          <p className={styles.sectionHint}>
            {t('usageIncludesMemory', { count: stats.total.memoryRequests })}
          </p>
        )}
      </div>

      <div className={styles.tiles}>
        <div className={styles.tile}>
          <div className={styles.tileLabel}>{t('usageInputTokens')}</div>
          <div className={styles.tileValue}>{compactTokens(inputTokens)}</div>
        </div>
        <div className={styles.tile}>
          <div className={styles.tileLabel}>{t('usageOutputTokens')}</div>
          <div className={styles.tileValue}>{compactTokens(stats.total.outputTokens)}</div>
        </div>
        <div className={styles.tileRate} title={t('usageCacheRateHelp')}>
          <span>{t('usageCacheHitRate')}</span>
          <strong>{hitRate}</strong>
        </div>
        {cache.input > 0 && (
          <div className={styles.cacheTrack} aria-hidden>
            <span style={{ width: Math.min(100, 100 * cache.hit / cache.input) + '%' }} />
          </div>
        )}
        {/* Use the same reported input as the rate. A provider may omit cache metrics. */}
        <div className={styles.tileSub}>
          {t('usageCacheHit')} <b>{cache.input > 0 ? compactTokens(cache.hit) : '—'}</b>
        </div>
        <div className={styles.tileSub}>
          {t('usageCacheMiss')} <b>{cache.input > 0 ? compactTokens(Math.max(0, cache.input - cache.hit)) : '—'}</b>
        </div>
      </div>

      <UsageTrend days={days} />

      {/* 会话排行 */}
      <div className={styles.section}>
        <div className={styles.sectionHeader}>
          <span className={styles.sectionTitle}>{t('usageBySession')}</span>
          {modelLink}
        </div>
        <div className={styles.sessionList}>
          {stats.sessions.slice(0, 5).map((item, index) => (
            <div key={item.id} className={styles.sessionRow}>
              <span className={styles.rank}>{index + 1}</span>
              <span className={styles.sessionTitle}>{item.title || t('untitledChat')}</span>
              <span className={styles.sessionMeta}>
                {compactTokens(item.cacheReadTokens + item.cacheMissTokens + item.outputTokens)} tok
                <span className={styles.sessionCost}>{displayCost(item)}</span>
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

/** 抽屉里的用量弹窗：价格设置跳到设置页的二级页面，不在弹窗里堆表单 */
export const UsagePanel = ({ onClose }: { onClose: () => void }) => {
  const t = useTranslate()
  return (
    <Modal title={t('usageTitle')} onClose={onClose} className={styles.dialog}>
      <UsageContent
        onOpenModels={() => {
          onClose()
          openSettings('usageModels')
        }}
        onOpenPricing={() => {
          onClose()
          openSettings('usagePricing')
        }}
      />
    </Modal>
  )
}
