import { memo, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { closeTransientPanel, hasTransientPanel } from '../base/transientPanel.js'
import { hasOpenModal } from '../base/Modal.js'
import { hasSettingsOpen } from '../settings/settingsDialogState.js'
import { closeMobileSider, useMobileSider } from './mobileSiderState.js'
import { Sider, type SiderListPosition } from './Sider.js'
import styles from './Sider.module.css'

const DrawerContents = memo(Sider)

/** 关闭后保留正在查看的搜索结果，返回侧边栏时可以继续浏览。 */
export const MobileSider = ({
  listPosition,
  donationOpen,
  onDonate,
}: {
  listPosition: MutableRefObject<SiderListPosition | null>
  donationOpen: boolean
  onDonate: () => void
}) => {
  const t = useTranslate()
  const open = useMobileSider((state) => state.open)
  const dragging = useMobileSider((state) => state.dragging)
  const [keepContents, setKeepContents] = useState(false)
  const [retainSearch, setRetainSearch] = useState(false)
  const drawer = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (open || dragging) {
      setKeepContents(true)
      return
    }
    if (!keepContents) {
      return
    }
    const timer = setTimeout(() => setKeepContents(false), 300)
    return () => clearTimeout(timer)
  }, [open, dragging, keepContents])
  useLayoutEffect(() => {
    const element = drawer.current
    const trigger = () => document.querySelector<HTMLElement>('[aria-controls="mobile-sider"]')
    if (!open) {
      const containFocus = (event: FocusEvent) => {
        if (event.target instanceof Node && element?.contains(event.target)) {
          trigger()?.focus({ preventScroll: true })
        }
      }
      document.addEventListener('focusin', containFocus)
      return () => document.removeEventListener('focusin', containFocus)
    }
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    element?.focus({ preventScroll: true })
    const keydown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        hasSettingsOpen() ||
        hasOpenModal() ||
        hasTransientPanel()
      ) {
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        closeMobileSider()
      }
      if (event.key === 'Tab') {
        const items = [
          ...(drawer.current?.querySelectorAll<HTMLElement>(
            'button:not(:disabled),input,[tabindex="0"]'
          ) ?? []),
        ].filter((node) => node.offsetParent !== null)
        const first = items[0],
          last = items.at(-1)
        if (
          event.shiftKey &&
          (document.activeElement === first || !drawer.current?.contains(document.activeElement))
        ) {
          event.preventDefault()
          last?.focus()
        } else if (
          !event.shiftKey &&
          (document.activeElement === last || !drawer.current?.contains(document.activeElement))
        ) {
          event.preventDefault()
          first?.focus()
        }
      }
    }
    document.addEventListener('keydown', keydown)
    return () => {
      document.removeEventListener('keydown', keydown)
      if (!useMobileSider.getState().open && !hasSettingsOpen() && !hasOpenModal()) {
        closeTransientPanel()
      }
      const focused = document.activeElement
      if (focused instanceof HTMLElement && element?.contains(focused)) {
        focused.blur()
      }
      if (!hasSettingsOpen() && !hasOpenModal()) {
        // 触摸打开抽屉时，原焦点可能仍在聊天输入框。回到抽屉按钮，避免键盘重新弹出。
        const destination =
          previous?.isConnected &&
          previous.matches('button, a[href]') &&
          !element?.contains(previous)
            ? previous
            : trigger()
        destination?.focus({ preventScroll: true })
      }
    }
  }, [open])
  return (
    <>
      <div
        className={styles.drawerMask}
        onClick={closeMobileSider}
        aria-hidden="true"
        data-testid="sider-mask"
      />
      <div
        ref={drawer}
        id="mobile-sider"
        data-sider-viewport=""
        className={styles.drawer}
        data-testid="mobile-sider"
        role="dialog"
        tabIndex={-1}
        aria-modal={open || undefined}
        aria-label={t('sidebarTitle')}
        aria-hidden={!open}
      >
        {(open || dragging || keepContents || retainSearch) && (
          <DrawerContents
            mobile
            visible={open}
            listPosition={listPosition}
            donationOpen={donationOpen}
            onDonate={onDonate}
            onSearchActive={setRetainSearch}
          />
        )}
      </div>
    </>
  )
}
