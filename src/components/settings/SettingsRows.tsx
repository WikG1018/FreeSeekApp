import clsx from 'clsx'
import { useId, type ReactNode } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { IconChevronRightOutline14 } from '../base/icons.js'
import { useLongPress } from '../base/useLongPress.js'
import styles from './Settings.module.css'

export const Section = ({
  title,
  action,
  children,
}: {
  title?: string
  action?: ReactNode
  children: ReactNode
}) => (
  <section className={styles.section}>
    {title &&
      (action ? (
        <div className={styles.sectionHeading}>
          <h2 className={styles.sectionTitle}>{title}</h2>
          {action}
        </div>
      ) : (
        <h2 className={styles.sectionTitle}>{title}</h2>
      ))}
    <div className={styles.card}>{children}</div>
  </section>
)

export const TutorialSteps = ({ steps }: { steps: readonly TranslationKey[] }) => {
  const t = useTranslate()
  return (
    <ol className={styles.tutorialSteps}>
      {steps.map((step, index) => (
        <li className={styles.tutorialStep} key={step}>
          <span className={styles.tutorialBadge} aria-hidden>
            {index + 1}
          </span>
          <span>{t(step)}</span>
        </li>
      ))}
    </ol>
  )
}

type RowProps = {
  label: string
  icon?: ReactNode
  value?: string
  description?: string
  detail?: string
  badge?: string
  prominent?: boolean
  className?: string
  danger?: boolean
  disabled?: boolean
  busy?: boolean
  onClick?: () => void
  onLongPress?: () => void
  onPreload?: () => void
  target?: string
  current?: boolean
}

export const Row = ({
  label,
  icon,
  value,
  description,
  detail,
  badge,
  prominent,
  className,
  danger,
  disabled,
  busy,
  onClick,
  onLongPress,
  onPreload,
  target,
  current,
}: RowProps) => {
  const descriptionId = useId()
  const detailId = useId()
  const press = useLongPress(onLongPress)
  const body = (
    <>
      {icon && (
        <span className={styles.rowIcon} aria-hidden>
          {icon}
        </span>
      )}
      <span className={styles.rowCopy}>
        {badge ? (
          <span className={styles.rowHeadline}>
            <span className={clsx(styles.rowLabel, prominent && styles.rowStrong)}>{label}</span>
            <span className={styles.rowBadge}>{badge}</span>
          </span>
        ) : (
          <span
            className={clsx(
              styles.rowLabel,
              danger && styles.rowDanger,
              prominent && styles.rowStrong
            )}
          >
            {label}
          </span>
        )}
        {description && (
          <span className={styles.rowDescription} id={descriptionId}>
            {description}
          </span>
        )}
        {detail && (
          <span className={styles.rowDescription} id={detailId}>
            {detail}
          </span>
        )}
      </span>
      {value && <span className={styles.rowValue}>{value}</span>}
      {target && onClick && (
        <span className={styles.rowChevron} aria-hidden>
          <IconChevronRightOutline14 />
        </span>
      )}
    </>
  )
  return onClick ? (
    <button
      type="button"
      className={clsx(styles.row, styles.rowInteractive, className)}
      disabled={disabled}
      aria-busy={busy || undefined}
      aria-label={description || detail || badge ? label : undefined}
      aria-describedby={
        [description && descriptionId, detail && detailId].filter(Boolean).join(' ') || undefined
      }
      data-settings-target={target}
      aria-current={current ? 'page' : undefined}
      onPointerEnter={onPreload}
      onFocus={onPreload}
      onPointerDown={
        onLongPress || onPreload
          ? (event) => {
              onPreload?.()
              onLongPress && press.start(event)
            }
          : undefined
      }
      onPointerMove={onLongPress ? press.move : undefined}
      onPointerUp={onLongPress ? press.cancel : undefined}
      onPointerCancel={onLongPress ? press.cancel : undefined}
      onPointerLeave={onLongPress ? press.cancel : undefined}
      onContextMenu={
        onLongPress
          ? (event) => {
              event.preventDefault()
              press.open()
            }
          : undefined
      }
      onClick={
        onLongPress
          ? (event) => {
              if (!press.consume() || event.detail === 0) {
                onClick()
              }
            }
          : onClick
      }
    >
      {body}
    </button>
  ) : (
    <div className={clsx(styles.row, className)}>{body}</div>
  )
}

export const SwitchRow = ({
  label,
  badge,
  checked,
  change,
  description,
  prominent = Boolean(description),
  disabled = false,
  panelItem = false,
}: {
  label: string
  badge?: ReactNode
  checked: boolean
  change: (enabled: boolean) => void
  description?: string
  prominent?: boolean
  disabled?: boolean
  panelItem?: boolean
}) => {
  const descriptionId = useId()
  return (
    <button
      type="button"
      role="switch"
      data-panel-item={panelItem ? '' : undefined}
      disabled={disabled}
      aria-checked={checked}
      aria-label={description ? label : undefined}
      aria-describedby={description ? descriptionId : undefined}
      className={clsx(styles.row, styles.rowInteractive, styles.usageToggle)}
      onClick={() => change(!checked)}
    >
      {description ? (
        <span className={styles.rowCopy}>
          <span className={clsx(styles.rowLabel, prominent && styles.rowStrong)}>{label}{badge}</span>
          <span className={styles.rowDescription} id={descriptionId}>
            {description}
          </span>
        </span>
      ) : (
        <span className={styles.rowLabel}>{label}</span>
      )}
      <span className={styles.toggleTrack} aria-hidden>
        <span className={styles.toggleThumb} />
      </span>
    </button>
  )
}
