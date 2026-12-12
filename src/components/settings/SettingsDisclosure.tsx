import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { IconChevronDownOutline14 } from '../base/icons.js'
import { watchUiMotion } from '../../utils/uiMotion.js'
import styles from './SettingsDisclosure.module.css'

/** A compact in-page disclosure; its controls retain drafts and are disabled while collapsed. */
export const SettingsDisclosure = ({
  title,
  icon,
  description,
  open,
  defaultOpen = false,
  onToggle,
  guide = false,
  settingRow = false,
  testId,
  children,
}: {
  title: string
  icon?: ReactNode
  description?: string
  open?: boolean
  defaultOpen?: boolean
  onToggle?: () => void
  guide?: boolean
  settingRow?: boolean
  testId?: string
  children: ReactNode
}) => {
  const [local, setLocal] = useState(defaultOpen)
  const expanded = open ?? local
  const id = useId()
  const shelf = useRef<HTMLDivElement>(null)
  const stopMotion = useRef<() => void>()
  const previous = useRef(expanded)
  const Heading = settingRow ? 'h3' : 'h2'
  useLayoutEffect(() => {
    const element = shelf.current
    if (!element) {
      return
    }
    const changed = previous.current !== expanded
    previous.current = expanded
    // Read local layout pixels while any previous transition is still painted.
    const start = changed ? element.offsetHeight : 0
    stopMotion.current?.()
    stopMotion.current = undefined
    element.hidden = !expanded
    if (!changed || document.hidden || !element.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return
    }
    element.hidden = false
    const end = expanded ? element.scrollHeight : 0
    const effect = element.animate([{ height: start + 'px' }, { height: end + 'px' }], {
      duration: expanded ? 180 : 145,
      easing: 'cubic-bezier(.2,.72,.25,1)',
      fill: 'both',
    })
    stopMotion.current = watchUiMotion(effect, () => {
      element.hidden = !expanded
      effect.cancel()
      stopMotion.current = undefined
    })
  }, [expanded])
  useEffect(() => () => stopMotion.current?.(), [])
  return (
    <section
      data-testid={testId}
      className={styles.disclosure}
      data-guide={guide}
      data-setting-row={settingRow ? '' : undefined}
      data-open={expanded}
    >
      <Heading>
        <button
          type="button"
          className={styles.trigger}
          aria-expanded={expanded}
          aria-controls={id}
          aria-label={description ? title : undefined}
          aria-describedby={description ? id + '-description' : undefined}
          onClick={() => (onToggle ? onToggle() : setLocal((v) => !v))}
        >
          {icon && (
            <span aria-hidden="true" className={styles.symbol}>
              {icon}
            </span>
          )}
          {description ? (
            <span className={styles.triggerCopy}>
              {title}
              <small id={id + '-description'}>{description}</small>
            </span>
          ) : (
            <span>{title}</span>
          )}
          <span className={styles.arrow} aria-hidden="true">
            <IconChevronDownOutline14 />
          </span>
        </button>
      </Heading>
      <div id={id} ref={shelf} className={styles.shelf} aria-hidden={!expanded}>
        <fieldset className={styles.body} disabled={!expanded}>
          {children}
        </fieldset>
      </div>
    </section>
  )
}
