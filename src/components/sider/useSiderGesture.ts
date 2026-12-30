import { useEffect, type RefObject } from 'react'
import { hasTransientPanel } from '../base/transientPanel.js'
import { hasOpenModal } from '../base/Modal.js'
import { hasSettingsOpen } from '../settings/settingsDialogState.js'
import { useMobileSider } from './mobileSiderState.js'

/** 中部单指横滑；方向锁定前不拦截滚动、长按选择、输入或横向代码/表格操作。 */
export const useSiderGesture = (frameRef: RefObject<HTMLDivElement>, enabled: boolean) => {
  useEffect(() => {
    const frame = frameRef.current
    const main = frame?.querySelector<HTMLElement>('main')
    const drawer = frame?.querySelector<HTMLElement>('#mobile-sider')
    const mask = frame?.querySelector<HTMLElement>('[data-testid="sider-mask"]')
    if (!enabled || !frame || !main || !drawer || !mask) {
      return
    }
    let gesture:
      | {
          id: number
          x: number
          y: number
          lastX: number
          time: number
          lastTime: number
          sign: 1 | -1
          velocity: number
          width: number
          origin: number
          open: boolean
          dragging: boolean
          progress: number
        }
      | undefined
    let suppressClickUntil = 0
    const recordPosition = (x: number, now: number) => {
      if (!gesture) {
        return
      }
      if (x !== gesture.lastX) {
        gesture.velocity = gesture.sign * (x - gesture.lastX) / Math.max(1, now - gesture.lastTime)
        gesture.lastX = x
        gesture.lastTime = now
      }
      const distance = gesture.sign * (x - gesture.x)
      gesture.progress = Math.max(0, Math.min(1, gesture.origin + distance / gesture.width))
    }
    const finish = (cancelled: boolean) => {
      const current = gesture
      gesture = undefined
      if (!current?.dragging) {
        return
      }
      const distance = current.lastX - current.x
      const flick =
        performance.now() - current.lastTime < 100 &&
        Math.abs(current.velocity) > 0.5 &&
        Math.abs(distance) > 24
      const open = cancelled
        ? current.open
        : flick
          ? current.velocity > 0
          : current.open
            ? current.progress > 0.7
            : current.progress > 0.3
      frame.toggleAttribute('data-sider-open', open)
      frame.removeAttribute('data-sider-dragging')
      main.style.removeProperty('transform')
      drawer.style.removeProperty('transform')
      mask.style.removeProperty('opacity')
      useMobileSider.setState({ open, dragging: false })
      suppressClickUntil = performance.now() + 350
    }
    const start = (event: TouchEvent) => {
      if (event.touches.length !== 1) {
        finish(true)
        return
      }
      suppressClickUntil = 0
      if (
        hasSettingsOpen() ||
        hasOpenModal() ||
        hasTransientPanel()
      ) {
        return
      }
      if (
        document.activeElement?.matches('input,textarea,[contenteditable="true"]') ||
        !window.getSelection()?.isCollapsed
      ) {
        return
      }
      const target = event.target instanceof Element ? event.target : null
      if (
        !target ||
        (!target.closest('[data-sider-swipe-row]') &&
          target.closest(
            'button,a,input,textarea,select,video,audio,[contenteditable="true"],[role="slider"],[role="menu"]'
          ))
      ) {
        return
      }
      for (
        let element: Element | null = target;
        element && element !== frame;
        element = element.parentElement
      ) {
        if (
          element.scrollWidth > element.clientWidth + 2 &&
          /auto|scroll/.test(getComputedStyle(element).overflowX)
        ) {
          return
        }
      }
      const touch = event.touches[0],
        open = useMobileSider.getState().open
      gesture = {
        id: touch.identifier,
        x: touch.clientX,
        y: touch.clientY,
        lastX: touch.clientX,
        time: performance.now(),
        lastTime: performance.now(),
        sign: document.documentElement.dir === 'rtl' ? -1 : 1,
        velocity: 0,
        width: 0,
        origin: 0,
        open,
        dragging: false,
        progress: open ? 1 : 0,
      }
    }
    const move = (event: TouchEvent) => {
      if (!gesture) {
        return
      }
      if (event.touches.length !== 1) {
        finish(true)
        return
      }
      const touch = event.touches[0]
      if (touch.identifier !== gesture.id) {
        finish(true)
        return
      }
      const dx = gesture.sign * (touch.clientX - gesture.x),
        dy = touch.clientY - gesture.y,
        now = performance.now()
      if (!gesture.dragging) {
        if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
          gesture = undefined
          return
        }
        if (Math.abs(dx) < 12) {
          return
        }
        if (
          Math.abs(dx) < Math.abs(dy) * 1.4 ||
          now - gesture.time > 450 ||
          !event.cancelable
        ) {
          gesture = undefined
          return
        }
        // A hidden drawer can still be moving between edges after an RTL switch.
        // Only a visible transition can be caught partway through by the finger.
        const { left, right, width } = drawer.getBoundingClientRect()
        let shown = 0
        if (getComputedStyle(drawer).visibility === 'visible') {
          const bounds = frame.getBoundingClientRect()
          shown = gesture.sign === 1 ? right - bounds.left : bounds.right - left
        }
        if (!width || (dx > 0 ? shown >= width - 0.5 : shown <= 0.5)) {
          gesture = undefined
          return
        }
        gesture.width = width
        gesture.origin = Math.max(0, Math.min(1, shown / width))
        gesture.dragging = true
        frame.setAttribute('data-sider-dragging', '')
        useMobileSider.setState({ dragging: true })
      }
      event.preventDefault()
      recordPosition(touch.clientX, now)
      const progress = gesture.progress
      main.style.transform = `translateX(${40 * gesture.sign * progress}px)`
      drawer.style.transform = `translateX(${100 * gesture.sign * (progress - 1)}%)`
      mask.style.opacity = String(progress)
    }
    const end = (event: TouchEvent) => {
      if (gesture?.dragging) {
        // 渲染繁忙时最后一次 move 可能被合并，松手位置仍在 changedTouches 中。
        const finalTouch = Array.from(event.changedTouches).find(
          (touch) => touch.identifier === gesture?.id
        )
        if (finalTouch) {
          recordPosition(finalTouch.clientX, performance.now())
        }
      }
      finish(false)
    }
    const cancel = () => finish(true)
    const click = (event: MouseEvent) => {
      if (performance.now() < suppressClickUntil) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    frame.addEventListener('touchstart', start, { passive: true })
    frame.addEventListener('touchmove', move, { passive: false })
    frame.addEventListener('touchend', end)
    frame.addEventListener('touchcancel', cancel)
    frame.addEventListener('click', click, true)
    window.addEventListener('resize', cancel)
    window.addEventListener('blur', cancel)
    document.addEventListener('visibilitychange', cancel)
    return () => {
      cancel()
      frame.removeEventListener('touchstart', start)
      frame.removeEventListener('touchmove', move)
      frame.removeEventListener('touchend', end)
      frame.removeEventListener('touchcancel', cancel)
      frame.removeEventListener('click', click, true)
      window.removeEventListener('resize', cancel)
      window.removeEventListener('blur', cancel)
      document.removeEventListener('visibilitychange', cancel)
    }
  }, [frameRef, enabled])
}
