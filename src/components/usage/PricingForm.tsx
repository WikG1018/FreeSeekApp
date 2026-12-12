import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { providerModelLabel, useProviders } from '../../services/providers.js'
import {
  DEFAULT_PRICING,
  PRO_PRICING,
  modelPriceKey,
  proPriceKey,
  savePrice,
  usePricing,
  type FlashPricing,
} from '../../services/usage.js'
import { Button } from '../base/Button.js'
import {
  IconChevronRightOutline14,
  IconClockOutline16,
  IconWarningOutline16,
} from '../base/icons.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import { SettingsDisclosure } from '../settings/SettingsDisclosure.js'
import styles from './PricingForm.module.css'

type PriceKey = keyof FlashPricing
type PricingModel = {
  value: string
  label: string
  connectionDetail?: string
  defaults?: FlashPricing
}
type Draft = { values: Partial<Record<PriceKey, string>>; restoreDefaults?: boolean }
type PriceField = { key: PriceKey; label: TranslationKey; period?: TranslationKey }
type PriceChange = { label: string; before: string; after: string; unit?: string }
type PendingPrice = {
  action: 'save' | 'restore' | 'clear'
  price?: FlashPricing
  changes: PriceChange[]
  showTokenUnit: boolean
}

const official: PricingModel[] = [
  { value: 'flash', label: 'DeepSeek Flash', defaults: DEFAULT_PRICING },
  { value: proPriceKey, label: 'DeepSeek V4 Pro', defaults: PRO_PRICING },
]
const tokenRows = [
  { label: 'usagePricingHit', offPeak: 'offPeakHit', peak: 'peakHit' },
  { label: 'usagePricingMiss', offPeak: 'offPeakMiss', peak: 'peakMiss' },
  { label: 'usagePricingOut', offPeak: 'offPeakOut', peak: 'peakOut' },
] as const
const confirmationDelay = 5000

const PriceNotice = ({ title, detail, id }: { title: string; detail: string; id?: string }) => (
  <aside className={styles.warning} id={id}>
    <span className={styles.warningIcon} aria-hidden="true">
      <IconWarningOutline16 />
    </span>
    <div>
      <strong>{title}</strong>
      <p>{detail}</p>
    </div>
  </aside>
)

const PriceConfirmation = ({
  model,
  pending,
  onApply,
  onClose,
}: {
  model: PricingModel
  pending: PendingPrice
  onApply: () => boolean
  onClose: () => void
}) => {
  const t = useTranslate()
  const noticeId = useId()
  const [seconds, setSeconds] = useState(confirmationDelay / 1000)
  const [failed, setFailed] = useState(false)
  const progress = useRef<HTMLSpanElement>(null)
  const closing = useRef(false)
  const clearing = pending.action === 'clear'

  useEffect(() => {
    let spent = 0
    let visibleSince = document.hidden ? undefined : performance.now()
    const refresh = () => {
      const elapsed = Math.min(
        confirmationDelay,
        spent + (visibleSince === undefined ? 0 : performance.now() - visibleSince)
      )
      const remaining = confirmationDelay - elapsed
      setSeconds(Math.ceil(remaining / 1000))
      if (progress.current) {
        progress.current.style.transform = 'scaleX(' + elapsed / confirmationDelay + ')'
      }
      if (remaining === 0) {
        window.clearInterval(timer)
      }
    }
    const trackVisibility = () => {
      if (document.hidden) {
        if (visibleSince !== undefined) {
          spent += performance.now() - visibleSince
          visibleSince = undefined
        }
      } else {
        visibleSince ??= performance.now()
      }
      refresh()
    }
    const timer = window.setInterval(refresh, 100)
    document.addEventListener('visibilitychange', trackVisibility)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', trackVisibility)
    }
  }, [])

  return (
    <Modal
      title={t(clearing ? 'usagePricingClearTitle' : 'usagePricingSaveTitle')}
      ariaDescribedBy={noticeId}
      className={styles.confirmation}
      overlayClassName={styles.confirmationOverlay}
      titleClassName={styles.confirmationTitle}
      onDismissStart={() => {
        closing.current = true
      }}
      onClose={onClose}
      footer={(close) => (
        <div className={styles.confirmationFooter}>
          <div className={styles.countdownTrack} aria-hidden="true">
            <span ref={progress} />
          </div>
          <div className={styles.actions}>
            <Button variant="outlined" onClick={close} data-modal-initial-focus="">
              {t('usagePricingEditAgain')}
            </Button>
            <Button
              className={styles.confirmButton}
              disabled={seconds > 0}
              onClick={() => {
                if (seconds > 0 || closing.current) {
                  return
                }
                if (onApply()) {
                  close()
                } else {
                  setFailed(true)
                }
              }}
            >
              <span>{t(clearing ? 'usagePricingConfirmClear' : 'usagePricingConfirmSave')}</span>
              {seconds > 0 && (
                <span className={styles.sec}>{t('usagePricingCountdown', { seconds })}</span>
              )}
            </Button>
          </div>
          <span role="status" className={styles.screenReader}>
            {seconds === 0 ? t('usagePricingReady') : ''}
          </span>
        </div>
      )}
    >
      <PriceNotice
        id={noticeId}
        title={t('usagePricingFeeRecipient')}
        detail={t(clearing ? 'usagePricingClearScope' : 'usagePricingSaveScope')}
      />
      <div className={styles.review} data-testid="pricing-changes">
        <header className={styles.reviewHeader}>
          <div>
            <strong>{model.label}</strong>
            <small>{model.connectionDetail ?? t('providerOfficial')}</small>
          </div>
          {pending.showTokenUnit && <span>{t('usagePricingUnit')}</span>}
        </header>
        <dl className={styles.changes}>
          {pending.changes.map(({ label, before, after, unit }) => (
            <div className={styles.change} key={label}>
              <dt>
                {label}
                {unit && <small>{unit}</small>}
              </dt>
              <dd>
                {before}
                <span aria-hidden="true">
                  <IconChevronRightOutline14 />
                </span>
                <strong>{after}</strong>
              </dd>
            </div>
          ))}
        </dl>
      </div>
      {failed && (
        <p className={styles.error} role="alert">
          {t('usagePriceSaveFailed')}
        </p>
      )}
    </Modal>
  )
}

const ModelPrices = ({
  model,
  current,
  customized,
  draft,
  setDraft,
}: {
  model: PricingModel
  current?: FlashPricing
  customized: boolean
  draft?: Draft
  setDraft: (draft?: Draft) => void
}) => {
  const t = useTranslate()
  const id = useId()
  const [notice, setNotice] = useState<TranslationKey>()
  const [pending, setPending] = useState<PendingPrice>()
  const timed = model.defaults !== undefined
  const columns = timed
    ? (['usagePricingOffPeak', 'usagePricingPeak'] as const)
    : (['usagePricingRate'] as const)
  const fields = tokenRows.flatMap<PriceField>(({ offPeak, peak, label }) =>
    timed
      ? [
          { key: offPeak, label, period: 'usagePricingOffPeak' },
          { key: peak, label, period: 'usagePricingPeak' },
        ]
      : [{ key: offPeak, label }]
  )
  if (model.value === 'flash') {
    fields.push({ key: 'searchPer1k', label: 'usagePricingSearch' })
  }
  const baseline = draft?.restoreDefaults ? model.defaults : current
  const values = Object.fromEntries(
    fields.map(({ key }) => [key, draft?.values[key] ?? String(baseline?.[key] ?? '')])
  )
  const parsed = Object.fromEntries(
    fields.map(({ key }) => [key, values[key].trim() ? Number(values[key]) : NaN])
  ) as FlashPricing
  const rateChanged = (key: PriceKey) =>
    current?.[key] === undefined ? values[key].trim() !== '' : parsed[key] !== current[key]
  const changed = fields.some(({ key }) => rateChanged(key))
  const valid = fields.every(({ key }) => Number.isFinite(parsed[key]) && parsed[key] >= 0)
  const restoring = Boolean(draft?.restoreDefaults && customized)
  const ready = valid && (changed || restoring)

  const input = (key: PriceKey, label: string, unitId: string) => (
    <input
      className={styles.input}
      type="number"
      inputMode="decimal"
      min="0"
      step="any"
      placeholder={t('usagePricingUnset')}
      aria-label={label}
      aria-describedby={unitId}
      aria-invalid={
        (values[key] !== '' && (!Number.isFinite(parsed[key]) || parsed[key] < 0)) || undefined
      }
      data-changed={rateChanged(key) || undefined}
      value={values[key]}
      onChange={(event) => {
        setDraft({ values: { ...values, [key]: event.target.value } })
        setNotice(undefined)
      }}
    />
  )

  const showConfirmation = (action: PendingPrice['action'], next?: FlashPricing) => {
    const changes: PriceChange[] = []
    let showTokenUnit = false
    for (const { key, label, period } of fields) {
      const before = current?.[key]
      const after = next?.[key]
      if (before === after) {
        continue
      }
      const search = key === 'searchPer1k'
      showTokenUnit ||= !search
      changes.push({
        label: period ? t(period) + ' · ' + t(label) : t(label),
        before: before === undefined ? t('usagePricingUnset') : String(before),
        after: after === undefined ? t('usagePricingUnset') : String(after),
        unit: search ? t('usagePricingSearchUnit') : undefined,
      })
    }
    if (!changes.length && action === 'restore') {
      changes.push({
        label: t('usagePricingRateSource'),
        before: t('usagePricingCustom'),
        after: t('usagePricingDefault'),
      })
    }
    if (changes.length) {
      setPending({ action, changes, price: next, showTokenUnit })
    }
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!ready || pending) {
      return
    }
    if (restoring) {
      showConfirmation('restore', model.defaults)
      return
    }
    const next: FlashPricing = model.defaults
      ? { ...model.defaults, ...parsed }
      : {
          ...parsed,
          peakHit: parsed.offPeakHit,
          peakMiss: parsed.offPeakMiss,
          peakOut: parsed.offPeakOut,
          searchPer1k: 0,
        }
    showConfirmation('save', next)
  }

  const restore = () => {
    if (!model.defaults) {
      showConfirmation('clear')
      return
    }
    setDraft(customized ? { values: {}, restoreDefaults: true } : undefined)
    setNotice(customized ? 'usagePricingDefaultsStaged' : undefined)
  }

  return (
    <>
      <form className={styles.form} onSubmit={submit} noValidate>
        <section aria-labelledby={id + '-rates'}>
          <div className={styles.sectionHeading}>
            <h3 id={id + '-rates'}>{t('usageModelTokenPricing')}</h3>
            <span id={id + '-unit'}>{t('usagePricingUnit')}</span>
          </div>
          <div className={styles.card}>
            <table className={styles.rates} data-timed={timed}>
              <thead>
                <tr>
                  <th scope="col">{t('usagePricingItem')}</th>
                  {columns.map((column) => (
                    <th scope="col" key={column}>
                      {t(column)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {tokenRows.map(({ label, offPeak, peak }) => (
                  <tr key={label}>
                    <th scope="row">{t(label)}</th>
                    {columns.map((column) => (
                      <td key={column}>
                        {input(
                          column === 'usagePricingPeak' ? peak : offPeak,
                          t(label) + ' ' + t(column),
                          id + '-unit'
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            {timed && (
              <div className={styles.schedule}>
                <SettingsDisclosure
                  settingRow
                  title={t('usagePricingSchedule')}
                  icon={<IconClockOutline16 />}
                >
                  <p className={styles.policy}>{t('usagePricingScheduleHint')}</p>
                </SettingsDisclosure>
              </div>
            )}
          </div>
        </section>
        {model.value === 'flash' && (
          <div className={styles.historyTool}>
            <SettingsDisclosure title={t('usagePricingSearchSection')}>
              <label className={styles.historyRate}>
                <span id={id + '-search-unit'}>{t('usagePricingSearchUnit')}</span>
                {input('searchPer1k', t('usagePricingSearchSection'), id + '-search-unit')}
              </label>
              <p className={styles.historyPolicy}>{t('usagePricingSearchPolicy')}</p>
            </SettingsDisclosure>
          </div>
        )}
        <div className={styles.formFooter}>
          {notice && (
            <p className={styles.notice} role="status">
              {t(notice)}
            </p>
          )}
          <div className={styles.actions}>
            {(timed || current) && (
              <Button
                variant="outlined"
                type="button"
                disabled={timed && (draft?.restoreDefaults || (!changed && !customized))}
                onClick={restore}
              >
                {t(timed ? 'usagePricingReset' : 'usageClearPrice')}
              </Button>
            )}
            <Button type="submit" disabled={!ready}>
              {t('usageSavePrice')}
            </Button>
          </div>
        </div>
      </form>
      {pending && (
        <PriceConfirmation
          model={model}
          pending={pending}
          onClose={() => setPending(undefined)}
          onApply={() => {
            const price =
              pending.action === 'restore' && model.value !== 'flash' ? undefined : pending.price
            if (!savePrice(model.value, price)) {
              return false
            }
            setDraft()
            setNotice(
              pending.action === 'clear'
                ? 'usagePriceCleared'
                : pending.action === 'restore'
                  ? 'usagePricingResetDone'
                  : 'usageSaved'
            )
            return true
          }}
        />
      )}
    </>
  )
}

export const PricingForm = () => {
  const t = useTranslate()
  const pricing = usePricing()
  const profiles = useProviders((state) => state.profiles)
  const [selection, setSelection] = useState('flash')
  const [drafts, setDrafts] = useState<Partial<Record<string, Draft>>>({})
  const options = [
    ...official,
    ...profiles.flatMap((profile) =>
      [...new Set([profile.model, ...profile.models])].filter(Boolean).map((model) => {
        const label = providerModelLabel(model, profile)
        return {
          value: modelPriceKey(profile.id, model),
          label,
          connectionDetail: label === model ? profile.name : profile.name + ' · ' + model,
        }
      })
    ),
  ] satisfies PricingModel[]
  const model: PricingModel = options.find(({ value }) => value === selection) ?? official[0]
  const current =
    model.value === 'flash' ? pricing.pricing : (pricing.modelPrices[model.value] ?? model.defaults)
  const customized =
    model.value === 'flash'
      ? (Object.keys(DEFAULT_PRICING) as PriceKey[]).some(
          (key) => pricing.pricing[key] !== DEFAULT_PRICING[key]
        )
      : !!pricing.modelPrices[model.value]
  const source = t(
    customized ? 'usagePricingCustom' : current ? 'usagePricingDefault' : 'usagePricingMissing'
  )
  return (
    <>
      <PriceNotice title={t('usagePricingEstimateOnly')} detail={t('usagePricingBillSource')} />
      <section className={styles.model}>
        <h3>{t('usagePricingModel')}</h3>
        <Select
          ariaLabel={t('usagePricingModel')}
          value={model.value}
          summaryDetail={(model.connectionDetail ?? t('providerOfficial')) + ' · ' + source}
          options={options.map(({ value, label, connectionDetail }) => ({
            value,
            label,
            detail: connectionDetail,
            group: t(connectionDetail ? 'providerAdvanced' : 'providerOfficial'),
          }))}
          onChange={setSelection}
        />
      </section>
      <ModelPrices
        key={model.value}
        model={model}
        current={current}
        customized={customized}
        draft={drafts[model.value]}
        setDraft={(draft) => setDrafts((older) => ({ ...older, [model.value]: draft }))}
      />
    </>
  )
}
