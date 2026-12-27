import clsx from 'clsx'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type SyntheticEvent } from 'react'
import { createPortal } from 'react-dom'
import { useMobileViewport } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import { IconCloseOutline16 } from './icons.js'
import { closeTransientPanel, hasTransientPanel } from './transientPanel.js'
import { IconButton } from './IconButton.js'
import { restoreDialogFocus, useRevealDialogInput } from './useDialogFocus.js'
import styles from './Modal.module.css'

/** 当前打开的弹窗，后打开的在末尾；叠放时 Esc 只关闭最上层，原生返回键同理 */
const openModals: (() => void)[] = []
export const modalClosedEvent = 'freeseek:modal-closed'

/** 是否有弹窗打开（Android 返回键优先关闭弹窗） */
export const hasOpenModal = (): boolean => openModals.length > 0

/** 关闭最上层弹窗，返回是否有关闭操作 */
export const closeTopModal = (): boolean => {
  const top = openModals.at(-1)
  if (!top) {
    return false
  }
  top()
  return true
}

export const useModalStack = (close: () => void, open = true) => {
  const closeRef = useRef(close)
  closeRef.current = close
  const entry = useRef(() => closeRef.current())
  const isTop = useCallback(() => openModals.at(-1) === entry.current && !hasTransientPanel(), [])
  useEffect(() => {
    if (!open) {
      return
    }
    const dismiss = entry.current
    openModals.push(dismiss)
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing && event.keyCode !== 229 && !event.defaultPrevented && isTop()) {
        event.preventDefault()
        dismiss()
      }
    }
    document.addEventListener('keydown', onEscape)
    return () => {
      openModals.splice(openModals.indexOf(dismiss), 1)
      document.removeEventListener('keydown', onEscape)
      window.dispatchEvent(new Event(modalClosedEvent))
    }
  }, [isTop, open])
  return isTop
}

/** Allow the 140ms surface and scrim transitions to finish before unmount. */
const EXIT_MS = 145

/**
 * 遮罩 + 居中卡片（移动端为底部 Sheet），Esc / 点遮罩关闭。
 * 关闭先播放退出动画再卸载：内部 closing 状态接管 Esc、遮罩、关闭按钮与返回键路径；
 * 父组件按条件直接卸载（如确认按钮）则瞬时消失，不影响功能。
 */
export const Modal = ({
  title,
  ariaLabel,
  ariaDescribedBy,
  children,
  footer,
  closable = false,
  dismissible = true,
  centered = false,
  motion = 'standard',
  className,
  overlayClassName,
  titleClassName,
  mainClassName,
  scrollEdgeFeedback = false,
  onDismissStart,
  onRequestDismiss,
  onClose,
}: {
  title: ReactNode
  ariaLabel?: string
  ariaDescribedBy?: string
  children?: ReactNode
  /** 底部按钮可在操作结束后调用 close，沿用弹窗的退出动画。 */
  footer?: ReactNode | ((close: () => void) => ReactNode)
  /** 标题栏右侧显示关闭按钮 */
  closable?: boolean
  /** 阻止处理中的弹窗被遮罩、Esc 或系统返回键提前收起。 */
  dismissible?: boolean
  /** 居中弹窗：危险确认等场景在移动端也保持居中对话框，而不是底部 Sheet */
  centered?: boolean
  motion?: 'standard' | 'fade'
  className?: string
  overlayClassName?: string
  titleClassName?: string
  /** 内容区的 class */
  mainClassName?: string
  scrollEdgeFeedback?: boolean
  /** Called once when dismissal begins, before the visual exit finishes. */
  onDismissStart?: () => void
  /** Intercept a user-initiated dismissal before starting the exit animation. */
  onRequestDismiss?: () => void
  onClose: () => void
}) => {
  const t = useTranslate()
  const titleId = useId()
  const [closing, setClosing] = useState(false)
  // The portal is not zoomed. Its content applies the font scale separately.
  const overlayRef = useMobileViewport(true)
  const contentRef = useRef<HTMLDivElement | null>(null)
  useRevealDialogInput(overlayRef, contentRef)
  const fading = motion === 'fade'
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const closingRef = useRef(false)
  const closeTimer = useRef<number>()
  useEffect(() => () => clearTimeout(closeTimer.current), [])
  useLayoutEffect(() => {
    const surface = contentRef.current
    if (surface?.parentElement) {
      // Establish a single starting style even in WebViews without @starting-style.
      // A dismissal can then reverse both transitions at their current position.
      void getComputedStyle(surface).opacity
      surface.parentElement.dataset.entered = ''
    }
  }, [])

  /** 播放退出动画后真正卸载；重复调用只生效一次 */
  const requestCloseRef = useRef<(fromFooter?: boolean) => void>(() => {})
  requestCloseRef.current = (fromFooter = false) => {
    if ((!dismissible && !fromFooter) || closingRef.current) {
      return
    }
    if (!fromFooter && onRequestDismiss) {
      onRequestDismiss()
      return
    }
    closingRef.current = true
    // pointer-events alone leaves the focused action reachable with Enter.
    contentRef.current?.setAttribute('inert', '')
    onDismissStart?.()
    setClosing(true)
    if (document.hidden || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      onCloseRef.current()
    } else {
      closeTimer.current = window.setTimeout(() => onCloseRef.current(), EXIT_MS)
    }
  }

  /** 打开前的焦点，关闭后还回去；键盘与读屏用户不会丢掉位置 */
  const previousFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    // 焦点移进弹窗：优先第一个可交互元素，否则弹窗本身
    const focusFirst = () => {
      const root = contentRef.current
      if (!root) {
        return
      }
      const target =
        root.querySelector<HTMLElement>('[data-modal-initial-focus]') ??
        root.querySelector<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      ;(target ?? root).focus({ preventScroll: true })
    }
    focusFirst()
    return () => {
      const previous = previousFocusRef.current
      previousFocusRef.current = null
      restoreDialogFocus(previous)
    }
  }, [])

  const isTop = useModalStack(() => requestCloseRef.current())
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isTop() || closingRef.current || event.isComposing || event.keyCode === 229) {
        return
      }
      // Tab 焦点陷阱：只在最上层弹窗内循环
      if (event.key === 'Tab') {
        const root = contentRef.current
        if (!root) {
          return
        }
        const focusables = [
          ...root.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
          ),
        ].filter((el) => el.offsetParent !== null || el === document.activeElement)
        if (focusables.length === 0) {
          event.preventDefault()
          root.focus({ preventScroll: true })
          return
        }
        const first = focusables[0]
        const last = focusables[focusables.length - 1]
        const active = document.activeElement as HTMLElement | null
        if (event.shiftKey && (active === first || !active || !focusables.includes(active))) {
          event.preventDefault()
          last.focus()
        } else if (!event.shiftKey && (active === last || !root.contains(active))) {
          event.preventDefault()
          first.focus()
        }
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [isTop])

  const requestClose = () => requestCloseRef.current()
  const blockDuringExit = (event: SyntheticEvent) => {
    if (closingRef.current) {
      event.preventDefault()
      event.stopPropagation()
    }
  }
  const footerContent =
    typeof footer === 'function' ? footer(() => requestCloseRef.current(true)) : footer

  return createPortal(
    <div
      ref={overlayRef}
      className={clsx(
        styles.overlay,
        overlayClassName,
        centered && styles.overlayCentered,
        fading && styles.overlayFade,
        closing && styles.overlayClosing
      )}
      onPointerDown={(event) => {
        // Dismiss only the upper panel, keeping its trigger focused in the dialog.
        if (event.target === event.currentTarget && closeTransientPanel()) {
          event.preventDefault()
          event.stopPropagation()
        }
      }}
      onMouseDown={(event) => event.target === event.currentTarget && isTop() && requestClose()}
    >
      <div
        className={clsx(
          styles.content,
          !mainClassName && styles.standard,
          centered && styles.centered,
          closing && styles.contentClosing,
          className
        )}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabel ? undefined : titleId}
        aria-describedby={ariaDescribedBy}
        ref={contentRef}
        onClickCapture={blockDuringExit}
        onSubmitCapture={blockDuringExit}
        onKeyDownCapture={blockDuringExit}
        tabIndex={-1}
      >
        <div className={styles.header}>
          <div id={titleId} className={clsx(styles.title, titleClassName)}>
            {title}
          </div>
          {closable ? (
            <IconButton
              className={styles.close}
              hitArea
              disabled={!dismissible}
              tone="primary"
              icon={<IconCloseOutline16 />}
              aria-label={t('close')}
              onClick={requestClose}
            />
          ) : null}
        </div>
        {children ? (
          <div
            className={clsx(styles.main, mainClassName)}
            data-scroll-edge=""
          >
            {scrollEdgeFeedback ? <div data-scroll-edge-content="">{children}</div> : children}
          </div>
        ) : null}
        {footerContent ? <div className={styles.footer}>{footerContent}</div> : null}
      </div>
    </div>,
    document.body
  )
}
