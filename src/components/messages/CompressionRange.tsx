import { useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import type { ContextRound } from '../../services/chat/contextCompression.js'
import {
  chooseRanges,
  turnCount,
  type CompressionChoice,
} from '../../services/chat/targetedCompression.js'
import type { ContextRoundRange, ContextSummary } from '../../services/chat/types.js'
import { useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { IconChevronRightOutline14 } from '../base/icons.js'
import styles from './ContextSummary.module.css'

type RangeChoice = Exclude<CompressionChoice, { kind: 'repair' }>
type Props = {
  rounds: ContextRound[]
  prior?: ContextSummary
  declined: ContextRoundRange[]
  value?: RangeChoice
  onChange: (choice?: RangeChoice) => void
}

function Stepper({
  label,
  value,
  setValue,
  max,
  round,
}: {
  label: string
  value: string
  setValue: (n: string) => void
  max: number
  round?: ContextRound
}) {
  const t = useTranslate()
  const locale = useSettings((s) => s.locale)
  const adjust = (delta: number) =>
    setValue(String(Math.min(max, Math.max(1, Number(value) + delta))))
  return (
    <div className={styles.stepper}>
      <div>
        <span>{label}</span>
        <div className={styles.stepButtons}>
          <button
            type="button"
            aria-label={t('compressionRangeDecrease', { label })}
            disabled={Number(value) <= 1}
            onClick={() => adjust(-1)}
          >
            −
          </button>
          <input
            type="text"
            inputMode="numeric"
            aria-label={label}
            maxLength={9}
            value={value}
            onFocus={(e) => e.target.select()}
            onChange={(e) => setValue(e.target.value.replace(/[^0-9]/g, ''))}
          />
          <button
            type="button"
            aria-label={t('compressionRangeIncrease', { label })}
            disabled={Number(value) >= max}
            onClick={() => adjust(1)}
          >
            +
          </button>
        </div>
      </div>
      {round && (
        <small dir="auto">
          {new Date(round[0].createdAt).toLocaleDateString(locale)} ·{' '}
          {round[0].content.trim().slice(0, 80) || round[0].files[0]?.name}
        </small>
      )}
    </div>
  )
}

function RangeSheet({
  value,
  onChange,
  rounds,
  prior,
  declined,
  dismiss,
}: Props & { dismiss: () => void }) {
  const t = useTranslate()
  const total = rounds.length
  const [mode, setMode] = useState<RangeChoice['kind'] | 'auto'>(value?.kind ?? 'auto')
  const [keep, setKeep] = useState(
    String(value?.kind === 'keep' ? value.count : Math.min(4, total - 1))
  )
  const [first, setFirst] = useState(String(value?.kind === 'range' ? value.start + 1 : 1))
  const [last, setLast] = useState(
    String(value?.kind === 'range' ? value.end : Math.max(1, total - 4))
  )
  const choice: RangeChoice | undefined =
    mode === 'auto'
      ? undefined
      : mode === 'keep'
        ? { kind: mode, count: Number(keep) }
        : { kind: mode, start: Number(first) - 1, end: Number(last) }
  const selected = choice && chooseRanges(total, prior, declined, choice)
  const from = choice?.kind === 'range' ? choice.start : 0
  const to = choice?.kind === 'range' ? choice.end : total - Number(keep)
  const overlap = (r: ContextRoundRange) =>
    Math.max(0, Math.min(r.end, to) - Math.max(from, r.start))
  const unchanged = declined.reduce((n, r) => n + (r.end === r.start + 1 ? overlap(r) : 0), 0)
  const retrying = declined.reduce((n, r) => n + overlap(r), 0) - unchanged
  const summarized = selected ? to - from - turnCount(selected.ranges) - unchanged : 0
  const invalid =
    mode === 'keep'
      ? Number(keep) < 1 || Number(keep) >= total
      : mode === 'range' && [Number(first), Number(last)].some((n) => n < 1 || n > total)
  const error = invalid
    ? t('compressionRangeInvalid', { count: mode === 'keep' ? total - 1 : total })
    : mode === 'range' && Number(last) < Number(first)
      ? t('compressionRangeReverse')
      : choice && !selected
        ? t('compressionRangeEmpty')
        : undefined
  const options = [
    ['auto', 'compressionRangeAuto'],
    ['keep', 'compressionRangeKeep'],
    ['range', 'compressionRangeCustom'],
  ] as const
  return (
    <Modal
      title={t('compressionRangeTitle')}
      closable
      onClose={dismiss}
      scrollEdgeFeedback
      footer={(close) => (
        <Button
          block
          disabled={!!error}
          onClick={() => {
            onChange(choice)
            close()
          }}
        >
          {t('confirm')}
        </Button>
      )}
    >
      <div className={styles.rangeSheet}>
        {options.map(([key, label]) =>
          key === 'keep' && total < 2 ? null : (
            <div key={key} className={styles.rangeOption} data-active={mode === key}>
              <label>
                <input
                  type="radio"
                  name="context-range"
                  checked={mode === key}
                  onChange={() => setMode(key)}
                />
                <span>
                  {t(label)}
                  {key === 'auto' && <small>{t('compressionRangeAutoHint')}</small>}
                </span>
              </label>
              {mode === key && key === 'keep' && (
                <Stepper
                  label={t('compressionRangeKeepNumber')}
                  max={total - 1}
                  value={keep}
                  setValue={setKeep}
                />
              )}
              {mode === key && key === 'range' && (
                <>
                  <Stepper
                    label={t('compressionRangeFrom')}
                    max={total}
                    value={first}
                    setValue={setFirst}
                    round={rounds[Number(first) - 1]}
                  />
                  <Stepper
                    label={t('compressionRangeTo')}
                    max={total}
                    value={last}
                    setValue={setLast}
                    round={rounds[Number(last) - 1]}
                  />
                </>
              )}
            </div>
          )
        )}
        <div aria-live="polite">
          {error ? (
            <p role="alert" className={styles.issue}>
              {error}
            </p>
          ) : (
            selected && (
              <>
                <div>{t('compressionRangePreview', { count: turnCount(selected.ranges) })}</div>
                {summarized > 0 && (
                  <small>{t('compressionRangeAlready', { count: summarized })}</small>
                )}
                {unchanged > 0 && <small>{t('compressionKeptSingle', { count: unchanged })}</small>}
                {retrying > 0 && (
                  <small>{t('compressionRangeIncludes', { count: retrying })}</small>
                )}
              </>
            )
          )}
          <small>{t('compressionRangeOneTime')}</small>
        </div>
      </div>
    </Modal>
  )
}

export function CompressionRange(props: Props) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const { value } = props
  const label = !value
    ? t('compressionRangeAuto')
    : value.kind === 'keep'
      ? t('compressionRangeKeepLabel', { count: value.count })
      : t('compressionTurnsRange', { range: value.start + 1 + '–' + value.end })
  return (
    <>
      <button
        type="button"
        className={styles.rangeButton}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        {t('compressionRangeTitle')}
        <span>{label}</span>
        <IconChevronRightOutline14 />
      </button>
      {open && <RangeSheet {...props} dismiss={() => setOpen(false)} />}
    </>
  )
}
