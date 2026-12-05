import clsx from 'clsx'
import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react'
import { Tooltip, type TooltipPlacement } from './Tooltip.js'
import styles from './IconButton.module.css'

/**
 * xs 为 28px（图标 16px）、s 为 30px（手机输入栏）、m 为 34px、xl 为 44px（图标 20px）。
 * tooltip 同时作为无障碍名称；没有 tooltip 的按钮通过 aria-label 提供名称
 */
export const IconButton = ({
  icon,
  size = 'xs',
  tone = 'tertiary',
  tooltip,
  tooltipPlacement,
  className,
  hitArea,
  buttonRef,
  ...props
}: {
  icon: ReactNode
  size?: 'xs' | 's' | 'm' | 'xl'
  tone?: 'tertiary' | 'primary'
  tooltip?: string
  tooltipPlacement?: TooltipPlacement
  buttonRef?: Ref<HTMLButtonElement>
  /** layout 为触屏上的相邻按钮分配独立热区。true 用于有留白的单个按钮。 */
  hitArea?: boolean | 'layout'
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'title'>) => {
  const button = (
    <button
      ref={buttonRef}
      type="button"
      className={clsx(
        styles.button,
        styles[size],
        styles[tone],
        hitArea === 'layout' ? styles.layoutHitArea : hitArea && styles.hitArea,
        className
      )}
      aria-label={tooltip}
      {...props}
    >
      {icon}
    </button>
  )
  return tooltip ? (
    <Tooltip content={tooltip} placement={tooltipPlacement}>
      {button}
    </Tooltip>
  ) : (
    button
  )
}
