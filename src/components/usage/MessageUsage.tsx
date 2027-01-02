import { decimalText } from '../../i18n/numbers.js'
import { containsCredential, useAssistantLibrary } from '../../services/assistants/library.js'
import { selectSession } from '../../services/chat/store.js'
import { openMemoryEditor } from '../settings/memoryEditorState.js'
import clsx from 'clsx'
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  computeReplyUsage,
  formatCacheHitRate,
  hasUsageEstimate,
  replyCacheCounts,
  usePricing,
} from '../../services/usage.js'
import type { AssistantMessage } from '../../services/chat/types.js'
import { readReplyTiming } from '../../services/chat/replyTiming.js'
import { modelLabel } from '../../services/providers.js'
import { useSettings } from '../../services/settings.js'
import { IconChevronDownOutline14 } from '../base/icons.js'
import styles from './MessageUsage.module.css'

const unavailable = '—'

/** Older replies have no automatic bottom following. Reveal only the part hidden by the dock. */
const useRevealUsage = (expanded: boolean) => {
  const panel = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = panel.current
    const scroll = node?.closest<HTMLElement>('[data-testid="message-scroll"]')
    if (!expanded || !node || !scroll || !scroll.offsetHeight || !scroll.isConnected) {
      return
    }
    const viewport = scroll.getBoundingClientRect()
    if (!viewport.height) {
      return
    }
    const scale = viewport.height / scroll.offsetHeight
    const style = getComputedStyle(scroll)
    const top = parseFloat(style.scrollPaddingTop) || 0
    // Allow room for the floating jump button above the composer.
    const bottom = (parseFloat(style.scrollPaddingBottom) || 0) + 26
    const adjust = () => {
      const rect = node.getBoundingClientRect()
      const covered = (rect.bottom - viewport.bottom) / scale + bottom
      const available = (rect.top - viewport.top) / scale - top
      const shift = Math.min(covered, available)
      if (rect.height > 0 && shift > 0.5) {
        scroll.scrollTop += shift
      }
    }
    const observer = new ResizeObserver(adjust)
    const stop = () => {
      observer.disconnect()
      clearTimeout(timer)
      document.removeEventListener('pointerdown', stop, true)
      document.removeEventListener('touchstart', stop, true)
      document.removeEventListener('wheel', stop, true)
      document.removeEventListener('keydown', stop, true)
    }
    const timer = window.setTimeout(stop, 350)
    observer.observe(node)
    document.addEventListener('pointerdown', stop, true)
    document.addEventListener('touchstart', stop, { capture: true, passive: true })
    document.addEventListener('wheel', stop, { capture: true, passive: true })
    document.addEventListener('keydown', stop, true)
    return stop
  }, [expanded])
  return panel
}
const compactNumber = (value: number, locale: string) =>
  value >= 10000 ? decimalText(value / 1000, 1) + 'k' : value.toLocaleString(locale)

const formatDuration = (elapsedMs: number, t: ReturnType<typeof useTranslate>) => {
  const seconds = Math.floor(elapsedMs / 1000)
  if (seconds < 60) {
    return t('usageReplySeconds', { seconds: seconds || decimalText(elapsedMs / 1000, 1) })
  }
  const minutes = Math.floor(seconds / 60)
  return minutes >= 60
    ? t('usageReplyHours', { hours: Math.floor(minutes / 60), minutes: minutes % 60 })
    : t('usageReplyMinutes', { minutes, seconds: seconds % 60 })
}

export const MessageUsage = ({
  message,
  leading,
  children,
}: {
  message: AssistantMessage
  leading?: ReactNode
  children: ReactNode
}) => {
  const t = useTranslate()
  const pricing = usePricing()
  const showUsage = useSettings((state) => state.showUsage)
  const locale = useSettings((state) => state.locale)
  const panel = useId()
  const [expanded, setExpanded] = useState(false)
  const [opened, setOpened] = useState(false)
  const reveal = useRevealUsage(expanded && showUsage)
  const timing = readReplyTiming(message.timing)
  const hasUsage = Boolean(message.usage || message.usageHistory?.length)
  if (!showUsage || (!hasUsage && !timing)) {
    return (
      <>
        {leading}
        {children}
      </>
    )
  }

  const detail = computeReplyUsage(message, pricing.pricing)
  const input = detail.input + detail.cacheRead + detail.cacheWrite
  const total = input + detail.output
  const priced = hasUsageEstimate(detail)
  const cost = priced
    ? '¥' + decimalText(detail.costCny, 5)
    : hasUsage
      ? t('usageUnpriced')
      : unavailable
  const imageCalls = detail.imageSearches
  const partial =
    priced && detail.unpricedRequests > 0
      ? t('usageMessagePartialCost', { count: detail.unpricedRequests })
      : null
  const cache = replyCacheCounts(message)
  const rate = formatCacheHitRate(cache, locale)
  const formatNumber = (value: number) => value.toLocaleString(locale)
  const duration = timing ? formatDuration(timing.elapsedMs, t) : null
  const speed = timing?.generation
    ? ((timing.generation.tokens * 1000) / timing.generation.elapsedMs).toLocaleString(locale, {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      })
    : null
  const tokens = hasUsage && (total || !imageCalls) ? compactNumber(total, locale) : null
  const model = message.responseModel ?? message.model
  const full = hasUsage
    ? t('usageMessageInline', {
        input: formatNumber(input),
        output: formatNumber(detail.output),
        cost,
      })
    : null
  const summaryLabel = [t('usageReplyDetails'), duration, tokens && tokens + ' tok', priced && cost]
    .filter(Boolean)
    .join(' · ')

  return (
    <div className={styles.container}>
      <div className={styles.toolbar}>
        {leading}
        <button
          type="button"
          className={styles.summary}
          aria-expanded={expanded}
          aria-controls={panel}
          aria-label={summaryLabel}
          title={[duration, full, t('usageCacheHitRate') + ' ' + rate, partial]
            .filter(Boolean)
            .join(' · ')}
          onClick={() => {
            setOpened(true)
            setExpanded((value) => !value)
          }}
        >
          {duration && <span className={styles.summaryValue}>{duration}</span>}
          {tokens && <span className={styles.summaryValue}>{tokens} tok</span>}
          {priced && <span className={styles.summaryValue}>{cost}</span>}
          <span className={styles.chevron} aria-hidden="true">
            <IconChevronDownOutline14 />
          </span>
        </button>
        {children}
      </div>
      <div
        id={panel}
        ref={reveal}
        className={styles.reveal}
        data-open={expanded}
        aria-hidden={!expanded}
      >
        <div className={styles.clip}>
          {opened && (
            <section className={styles.details} aria-label={t('usageReplyDetails')}>
              <dl className={styles.highlights}>
                <div>
                  <dt>{t('usageReplyElapsed')}</dt>
                  <dd>{duration ?? unavailable}</dd>
                </div>
                <div title={t('usageReplySpeedHelp')}>
                  <dt>{t('usageReplySpeed')}</dt>
                  <dd className={styles.speed}>
                    {speed ?? unavailable}
                    {speed && <small>token/s</small>}
                  </dd>
                </div>
                <div>
                  <dt>{t('usageReplyCost')}</dt>
                  <dd className={clsx(!priced && hasUsage && styles.unpriced)}>{cost}</dd>
                </div>
              </dl>
              <div className={styles.tokens}>
                <div className={styles.line}>
                  <strong>{t('usageReplyTokens')}</strong>
                  <strong>{hasUsage ? formatNumber(total) : unavailable}</strong>
                </div>
                <div className={styles.split}>
                  <span>
                    {t('usageReplyInput')} <b>{hasUsage ? formatNumber(input) : unavailable}</b>
                  </span>
                  <span>
                    {t('usageReplyOutput')}{' '}
                    <b>{hasUsage ? formatNumber(detail.output) : unavailable}</b>
                  </span>
                </div>
              </div>
              <div className={styles.cache} title={t('usageCacheRateHelp')}>
                <div className={styles.line}>
                  <span>{t('usageCacheHitRate')}</span>
                  <strong>{rate}</strong>
                </div>
                {cache && cache.input > 0 && (
                  <div className={styles.track} aria-hidden="true">
                    <span style={{ width: Math.min(100, (100 * cache.hit) / cache.input) + '%' }} />
                  </div>
                )}
                <div className={clsx(styles.split, styles.legend)}>
                  <span>
                    <i aria-hidden="true" />
                    {t('usageCacheHit')} <b>{cache ? formatNumber(cache.hit) : unavailable}</b>
                  </span>
                  <span>
                    <i aria-hidden="true" />
                    {t('usageCacheMiss')}{' '}
                    <b>
                      {cache ? formatNumber(Math.max(0, cache.input - cache.hit)) : unavailable}
                    </b>
                  </span>
                </div>
              </div>
              {expanded && message.memoryUse && <RecallDetails info={message.memoryUse} />}
              <div className={styles.meta}>
                <strong title={model ?? undefined}>
                  {model ? modelLabel(model) : t('usageModelUnknown')}
                </strong>
                {imageCalls > 0 && <span>· {t('photoUsage', { count: imageCalls })}</span>}
                {imageCalls > 0 && detail.searches > imageCalls && (
                  <span>· {t('photoPages', { count: detail.searches - imageCalls })}</span>
                )}
                {!imageCalls && detail.searches > 0 && (
                  <span>· {t('usageReplySearches', { count: detail.searches })}</span>
                )}
                <time>{new Date(message.createdAt).toLocaleString(locale)}</time>
                {partial && <span className={styles.partial}>{partial}</span>}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  )
}

function RecallDetails({ info }: { info: NonNullable<AssistantMessage['memoryUse']> }) {
  const t = useTranslate()
  const { data } = useAssistantLibrary()
  if (!data.enabled) {
    return null
  }
  return (
    <details className={styles.recall}>
      <summary>{t('assistantMemoryUsed', { count: info.references.length })}</summary>
      {info.references.map((ref) => {
        const n = data.memories.find((n) => n.id === ref.id && n.revision === ref.revision)
        if (n && !containsCredential(n.text)) {
          return (
            <button type="button" key={ref.id} onClick={() => openMemoryEditor(n, n)}>
              <small>
                {t(
                  n.pinned
                    ? 'assistantPinnedMemories'
                    : n.topic === 'name' || n.topic === 'reply-language'
                      ? 'memoryCommon'
                      : 'memoryMatched'
                )}
              </small>
              {n.text}
            </button>
          )
        }
        const job = data.jobs.find((j) => j.kind === 'decision' && j.id === ref.id)
        return job ? (
          <button
            type="button"
            key={ref.id}
            onClick={() => selectSession(job.sessionId, job.messageId)}
          >
            {t('memoryDecision')}
          </button>
        ) : (
          <p key={ref.id}>{t('assistantMemoryChanged')}</p>
        )
      })}
    </details>
  )
}
