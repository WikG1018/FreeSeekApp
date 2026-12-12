import { useSyncExternalStore } from 'react'
import {
  useSettings,
  usesDarkPalette,
  type FsTheme,
  type ThemePreference,
} from '../services/settings.js'
import { listenMediaQuery } from '../utils/mediaQuery.js'
import { nativeColors } from './nativeAppearance.js'

export type Theme = 'light' | 'dark'

const query = window.matchMedia('(prefers-color-scheme: dark)')

const subscribeOsTheme = (listener: () => void) => {
  return listenMediaQuery(query, listener)
}

const getOsTheme = (): Theme => (query.matches ? 'dark' : 'light')

const resolveTheme = (style: FsTheme, preference: ThemePreference, osTheme: Theme): Theme => {
  if (usesDarkPalette(style)) {
    return 'dark'
  }
  return preference === 'system' ? osTheme : preference
}

/**
 * 当前实际生效的深浅色：手动选择优先，「跟随系统」时取系统设置。
 * 暮色暖陶 / 萤夜苔绿自带暗色配色，不参与深浅切换，固定按 dark 处理（供 colorScheme 使用）。
 */
export const useTheme = (): Theme => {
  const preference = useSettings((state) => state.themePreference)
  const fsTheme = useSettings((state) => state.fsTheme)
  const osTheme = useSyncExternalStore(subscribeOsTheme, getOsTheme)
  return resolveTheme(fsTheme, preference, osTheme)
}

const syncPageBackground = () => {
  // A transitioning backgroundColor can still describe the previous palette on this frame.
  const css = getComputedStyle(document.body)
  const backgroundColor = css.getPropertyValue('--dsw-alias-bg-base').trim()
  if (!backgroundColor) {
    return
  }
  document.documentElement.style.backgroundColor = backgroundColor
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', backgroundColor)
  if (window.freeseekCaption) {
    const { background, foreground } = nativeColors(css)
    if (background && foreground) {
      window.freeseekCaption.palette(background, foreground)
    }
  }
}

/** 同步页面主题、根画布背景和支持 theme-color 的浏览器栏。 */
const applyTheme = (theme: Theme, fsTheme: FsTheme) => {
  const body = document.body
  // 主题切换帧禁用过渡，使页面颜色同步更新
  body.classList.add('change-theme')
  const root = document.documentElement
  root.setAttribute('data-fs-theme', fsTheme)
  root.setAttribute('data-fs-startup-theme', theme)
  root.style.colorScheme = theme
  body.setAttribute('data-fs-theme', fsTheme)
  body.classList.toggle('dark', theme === 'dark')
  body.classList.toggle('light', theme === 'light')
  if (theme === 'dark') {
    body.setAttribute('data-ds-dark-theme', 'dark')
  } else {
    body.removeAttribute('data-ds-dark-theme')
  }
  syncPageBackground()
  setTimeout(() => {
    body.classList.remove('change-theme')
  }, 0)
}

let appliedKey: string | null = null

const syncTheme = () => {
  const { themePreference, fsTheme } = useSettings.getState()
  const theme = resolveTheme(fsTheme, themePreference, getOsTheme())
  const key = fsTheme + ':' + theme
  if (key !== appliedKey) {
    appliedKey = key
    applyTheme(theme, fsTheme)
  }
}

/** 首屏渲染前同步应用一次，之后随主题设置与系统深浅色变化更新 */
export const setupTheme = () => {
  syncTheme()
  if (document.readyState !== 'complete') {
    window.addEventListener('load', syncPageBackground, { once: true })
  }
  listenMediaQuery(query, syncTheme)
  useSettings.subscribe(syncTheme)
}
