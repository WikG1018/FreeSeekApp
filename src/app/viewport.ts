import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { logEvent } from '../services/diagnostics/log.js'
import { listenMediaQuery } from '../utils/mediaQuery.js'

/** 窄于 768px 按移动端布局 */
const query = window.matchMedia('not all and (min-width: 768px)')

const subscribe = (onChange: () => void) => {
  return listenMediaQuery(query, onChange)
}

export const useIsMobile = () => useSyncExternalStore(subscribe, () => query.matches)

const findScrollableAncestor = (target: EventTarget | null) => {
  for (
    let element = target instanceof Element ? target : null;
    element && element !== document.body;
    element = element.parentElement
  ) {
    const style = getComputedStyle(element)
    const scrollsY =
      /auto|scroll/.test(style.overflowY) && element.scrollHeight > element.clientHeight
    const scrollsX =
      /auto|scroll/.test(style.overflowX) && element.scrollWidth > element.clientWidth
    if (scrollsY || scrollsX) {
      return true
    }
  }
  return false
}

/** 阻止移动端整页滚动，保留内部可滚动区域的滚动和双指缩放。 */
export const usePreventPageScroll = (enabled: boolean) => {
  useEffect(() => {
    if (!enabled) {
      return
    }
    let touchScrolls: boolean | undefined
    const resetTouchScroll = () => {
      touchScrolls = undefined
    }
    const preventPageScroll = (event: TouchEvent) => {
      if (event.touches.length !== 1) {
        resetTouchScroll()
        return
      }
      // A tap needs no layout reads. A one-finger drag checks its scroll container once.
      touchScrolls ??= findScrollableAncestor(event.target)
      if (!touchScrolls) {
        event.preventDefault()
      }
    }
    document.addEventListener('touchstart', resetTouchScroll, { passive: true })
    document.addEventListener('touchmove', preventPageScroll, { passive: false })
    return () => {
      document.removeEventListener('touchstart', resetTouchScroll)
      document.removeEventListener('touchmove', preventPageScroll)
    }
  }, [enabled])
}

/** Android 原生键盘会直接缩短 WebView。保持被覆盖的内容原高，避免收键盘时再次跳动。 */
const preserveBackground = (frame: HTMLElement, layoutScale: number) => {
  const root = document.documentElement
  const background = frame.querySelector<HTMLElement>(':scope > main') ?? frame
  let original: { width: number; height: number } | undefined
  const release = () => {
    if (original) {
      background.style.removeProperty('height')
      background.style.removeProperty('--fs-safe-bottom')
      background.style.removeProperty('--fs-viewport-height')
      original = undefined
    }
  }
  const update = (covered: boolean, focused: boolean) => {
    const android = root.hasAttribute('data-android-window')
    if (original && original.width !== innerWidth) {
      release()
    }
    if (!covered) {
      // 点中结果、关闭抽屉时，焦点可能先于窗口恢复。聊天框接管键盘时立即解锁。
      if (!focused && original && android && innerHeight < original.height) {
        return
      }
      release()
      return
    }
    // Windows 的标题栏由外层单独预留，窄窗口也应保留这段空间。
    if (original || root.hasAttribute('data-fs-window') ||
      (!android && !(query.matches && navigator.maxTouchPoints))) {
      return
    }
    original = { width: innerWidth, height: innerHeight }
    // 老版原生壳和会随键盘改变布局高度的触屏浏览器，回退到本次聚焦前的尺寸。
    const height = `var(--fs-native-window-height, ${innerHeight / layoutScale}px)`
    background.style.height = height
    background.style.setProperty('--fs-viewport-height', height)
    if (android) {
      const bottom = root.style.getPropertyValue('--fs-native-bottom') || '24px'
      background.style.setProperty('--fs-safe-bottom', `var(--fs-native-system-bottom, ${bottom})`)
    }
  }
  return { update, release }
}

/** 仅由当前输入框所在的页面、抽屉或浮层跟随视觉视口。 */
export const useMobileViewport = (enabled: boolean, layoutScale = 1) => {
  const frameRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const frame = frameRef.current
    if (!enabled || !frame) {
      return
    }
    const viewport = window.visualViewport
    const inputSelector = 'textarea, input:not([type="file"])'
    const background = preserveBackground(frame, layoutScale)
    let target: HTMLElement = frame
    let animationFrame = 0
    let invalidViewport = false
    const clearInsets = () => {
      target.style.removeProperty('--app-viewport-height')
      target.style.removeProperty('--app-viewport-top')
    }
    const reset = () => {
      clearInsets()
      target.removeAttribute('data-ime-compact')
      frame.removeAttribute('data-ime-open')
      target = frame
    }
    const update = () => {
      const active = document.activeElement
      const input = active?.matches(inputSelector) ? active : null
      const owner = input && frame.contains(input)
        ? input.closest<HTMLElement>('[data-sider-viewport]') ?? frame
        : null
      background.update(!!input && owner !== frame, owner === frame)
      // 失焦后直接恢复 CSS 的全高布局，不等 Safari 收键盘后的 resize。
      if (!owner) {
        reset()
        return
      }
      if (owner !== target) {
        reset()
        target = owner
      }
      // 双指缩放时不改当前输入层的尺寸，仍需释放已失焦或关闭的抽屉。
      if (viewport && viewport.scale !== 1) {
        return
      }
      const height = viewport?.height ?? innerHeight
      const top = viewport?.offsetTop ?? 0
      if (
        !Number.isFinite(height) ||
        height < 64 ||
        !Number.isFinite(top) ||
        top < 0 ||
        top >= innerHeight
      ) {
        if (!invalidViewport) {
          logEvent(
            'ui',
            'viewport.invalid-measurement',
            { height, viewportHeight: innerHeight, offsetTop: top },
            'warn'
          )
        }
        invalidViewport = true
        reset()
        return
      }
      if (invalidViewport) {
        invalidViewport = false
        logEvent('ui', 'viewport.measurement-recovered', { height, viewportHeight: innerHeight })
      }
      // Keep the CSS defaults when the viewport has not moved. Applying equivalent custom
      // properties would still restyle the whole chat on focus and again when sending blurs it.
      const keyboard = innerHeight - height >= 80
      const windows = document.documentElement.hasAttribute('data-fs-window')
      let usable = height
      if (top === 0 && Math.abs(height - innerHeight) <= 1) {
        clearInsets()
      } else {
        const root = document.documentElement
        const caption = windows && frame.closest('.app-scaler')
          ? parseFloat(getComputedStyle(root).getPropertyValue('--fs-safe-top')) || 0
          : 0
        usable = Math.max(0, height - Math.max(0, caption - top))
        target.style.setProperty('--app-viewport-height', `${usable / layoutScale}px`)
        target.style.setProperty('--app-viewport-top', `${Math.max(0, top - caption) / layoutScale}px`)
      }
      // Windows 宽屏欢迎页有额外的品牌与设置入口；软键盘打开时优先保证输入与发送可见。
      const desktopChat = windows && keyboard && !query.matches &&
        target === frame && frame.hasAttribute('data-fs-app-frame')
      target.toggleAttribute('data-ime-compact', usable / layoutScale < (desktopChat ? 380 : 260))
      frame.toggleAttribute('data-ime-open', keyboard)
    }
    const scheduleFrame = () => {
      cancelAnimationFrame(animationFrame)
      animationFrame = requestAnimationFrame(update)
    }
    const schedule = () => {
      // 先同步跟上键盘动画，下一帧再校准 Safari 延迟更新的视口读数。
      update()
      scheduleFrame()
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        schedule()
      }
    }
    const onFocusIn = () => {
      if (document.activeElement?.matches(inputSelector)) {
        schedule()
      }
    }

    update()
    viewport?.addEventListener('resize', schedule)
    viewport?.addEventListener('scroll', schedule)
    window.addEventListener('resize', schedule)
    window.addEventListener('pageshow', onVisible)
    window.addEventListener('freeseek:native-foreground', onVisible)
    document.addEventListener('visibilitychange', onVisible)
    document.addEventListener('focusin', onFocusIn)
    // 等点击和焦点切换完成，避免按钮移动、或切换输入框时短暂恢复全高。
    document.addEventListener('focusout', scheduleFrame)
    return () => {
      cancelAnimationFrame(animationFrame)
      viewport?.removeEventListener('resize', schedule)
      viewport?.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      window.removeEventListener('pageshow', onVisible)
      window.removeEventListener('freeseek:native-foreground', onVisible)
      document.removeEventListener('visibilitychange', onVisible)
      document.removeEventListener('focusin', onFocusIn)
      document.removeEventListener('focusout', scheduleFrame)
      reset()
      background.release()
    }
  }, [enabled, layoutScale])

  return frameRef
}
