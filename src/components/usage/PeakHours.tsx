import { useTranslate } from '../../i18n/index.js'
import { MAX_PEAK_PERIODS, scheduleError, type PeakSchedule } from '../../services/peakSchedule.js'
import { IconClockOutline16, IconTrashOutline16 } from '../base/icons.js'
import { Select } from '../base/Select.js'
import { SettingsDisclosure } from '../settings/SettingsDisclosure.js'
import styles from './PricingForm.module.css'

const days = {
  daily: 'usagePeakDaily',
  weekdays: 'usagePeakWeekdays',
  weekends: 'usagePeakWeekends',
  workdays: 'usagePeakWorkdays',
} as const

const clock = (minutes: number) =>
  Number.isFinite(minutes)
    ? String(Math.floor(minutes / 60)).padStart(2, '0') +
      ':' +
      String(minutes % 60).padStart(2, '0')
    : ''

export const peakSummary = (schedule: PeakSchedule, t: ReturnType<typeof useTranslate>) => {
  const periods = schedule.periods.map(
    ({ start, end }) =>
      clock(start) + '–' + (end < start ? t('usagePeakNext') + ' ' : '') + clock(end)
  )
  return t(days[schedule.days]) + '\n' + periods.join(' / ')
}

export const PeakHours = ({
  schedule,
  change,
}: {
  schedule: PeakSchedule
  change: (schedule: PeakSchedule) => void
}) => {
  const t = useTranslate()
  const error = scheduleError(schedule)
  const { periods } = schedule
  const setPeriods = (next: PeakSchedule['periods']) => change({ ...schedule, periods: next })
  const timeField = (index: number, key: 'start' | 'end') => (
    <label className={styles.timeBox}>
      <span aria-hidden="true">{clock(periods[index][key]) || '--:--'}</span>
      <input
        type="time"
        className={styles.timeField}
        aria-label={t(key === 'start' ? 'usagePeakStart' : 'usagePeakEnd', { index: index + 1 })}
        aria-invalid={!!error || undefined}
        onClick={(event) => {
          // The native picker still follows the device locale. Keep keyboard entry available.
          try {
            event.currentTarget.showPicker?.()
          } catch {
            event.currentTarget.focus()
          }
        }}
        value={clock(periods[index][key])}
        onChange={(event) => {
          const minute = event.target.valueAsNumber / 60000
          setPeriods(
            periods.map((period, i) => (i === index ? { ...period, [key]: minute } : period))
          )
        }}
      />
    </label>
  )
  return (
    <div className={styles.schedule} data-peak-editor="">
      <SettingsDisclosure
        settingRow
        title={t('usagePeakHours')}
        description={error ? t(error) : peakSummary(schedule, t)}
        icon={<IconClockOutline16 />}
      >
        <section className={styles.periods}>
          <Select
            ariaLabel={t('usagePeakDayRule')}
            value={schedule.days}
            options={(Object.keys(days) as PeakSchedule['days'][]).map((value) => ({
              value,
              label: t(days[value]),
            }))}
            onChange={(value) => change({ ...schedule, days: value })}
          />
          {periods.map((_, index) => (
            <div className={styles.period} key={index}>
              {periods[index].start > periods[index].end && (
                <small className={styles.overnight}>{t('usagePeakNext')}</small>
              )}
              {timeField(index, 'start')}
              <span aria-hidden="true">–</span>
              {timeField(index, 'end')}
              {periods.length > 1 && (
                <button
                  type="button"
                  className={styles.removePeriod}
                  aria-label={t('usagePeakRemove', { index: index + 1 })}
                  onClick={() => setPeriods(periods.filter((_, i) => i !== index))}
                >
                  <IconTrashOutline16 />
                </button>
              )}
            </div>
          ))}
          {error && (
            <p role="alert" className={styles.timeError}>
              {t(error)}
            </p>
          )}
          {periods.length < MAX_PEAK_PERIODS && (
            <button
              type="button"
              className={styles.addPeriod}
              disabled={!!error}
              onClick={() => setPeriods([...periods, { start: NaN, end: NaN }])}
            >
              {t('usagePeakAdd')}
            </button>
          )}
          <p className={styles.historyPolicy}>
            {t('usagePeakInfo')}
            {schedule.days === 'workdays' && ' ' + t('usagePeakHolidayInfo')}
          </p>
        </section>
      </SettingsDisclosure>
    </div>
  )
}
