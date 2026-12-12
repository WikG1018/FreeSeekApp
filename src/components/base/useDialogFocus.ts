import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'

const SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'

/** A software keyboard can reduce the visible area after focus has already settled. */
export const useRevealDialogInput = (ref: RefObject<HTMLElement>, surface?: RefObject<HTMLElement>) => {
  useLayoutEffect(() => {
    const root = ref.current
    if (!root) {
      return
    }
    const resize = new ResizeObserver(() => {
      const active = document.activeElement
      const editing = root.contains(active) && active?.matches('input, textarea')
      if (surface?.current) {
        // Header and wrapped actions can consume the entire sheet at large text sizes.
        const scale = Number.parseFloat(getComputedStyle(surface.current).getPropertyValue('zoom')) || 1
        root.toggleAttribute('data-form-compact', !!editing && root.clientHeight / scale < 320)
      }
      if (editing && active) {
        active.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      }
    })
    resize.observe(root)
    return () => resize.disconnect()
  }, [ref, surface])
}

/** Restore the previous control only if focus was lost while dismissing the dialog. */
export const restoreDialogFocus = (previous: HTMLElement | null) => {
  window.setTimeout(() => {
    const active = document.activeElement
    if (
      previous?.isConnected &&
      (!active || active === document.body || active === document.documentElement)
    ) {
      previous.focus({ preventScroll: true })
    }
  }, 0)
}

/** 全屏设置的焦点进入、Tab 循环和关闭后的焦点恢复。 */
export const useDialogFocus = (
  ref: RefObject<HTMLElement>,
  isTop: () => boolean = () => true,
  open = true,
) => {
  const isTopRef = useRef(isTop)
  isTopRef.current = isTop
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const root = ref.current
    if (!root || !open) {
      return
    }
    const focusables = () =>
      [...root.querySelectorAll<HTMLElement>(SELECTOR)].filter(
        (element) => element.getClientRects().length > 0
      )
    if (!root.contains(previous)) {
      const initial = root.querySelector<HTMLElement>('[data-dialog-initial]') ?? focusables()[0] ?? root
      initial.focus({ preventScroll: true })
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || !isTopRef.current()) {
        return
      }
      const items = focusables()
      const first = items[0],
        last = items.at(-1)
      const active = document.activeElement
      if (!first || !last) {
        event.preventDefault()
        root.focus()
        return
      }
      if (event.shiftKey && (active === first || !root.contains(active))) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (active === last || !root.contains(active))) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      restoreDialogFocus(previous)
    }
  }, [open, ref])
}
