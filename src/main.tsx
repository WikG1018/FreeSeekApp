import { createRoot } from 'react-dom/client'
import { Capacitor } from '@capacitor/core'
import { Component, useLayoutEffect, type ReactNode } from 'react'
import { App } from './app/App.js'
import { setupTheme } from './app/theme.js'
import { detectFlexSpacing } from './app/layoutSupport.js'
import { ensureKatex } from './services/markdown/katex.js'
import { initUpdateChecker } from './services/update.js'
import { initDiagnostics } from './services/diagnostics/log.js'
import { diagnosticError, logEvent } from './services/diagnostics/log.js'
import { markStartupMounted, markStartupReady, reportRenderFailure } from './services/startup.js'
import { useHistoryMigration } from './services/chat/historyMigration.js'
import { initAppIcon, useAppMark } from './services/appIcon.js'
import { useChatStore } from './services/chat/store.js'
import { initLanguage } from './services/settings.js'
import { useTranslate } from './i18n/index.js'
import { IconChevronDownOutline14 } from './components/base/icons.js'
import './app/theme.css'
import './app/global.css'
// 主题风格必须在 theme.css / global.css 之后：选择器优先级与
// body[data-ds-dark-theme] 相同，靠声明顺序取胜。
import './app/theme-fs.css'

document.documentElement.toggleAttribute(
  'data-android-window',
  Capacitor.getPlatform() === 'android'
)
initDiagnostics()
detectFlexSpacing()
ensureKatex()
setupTheme()
initAppIcon()
initUpdateChecker()

class RenderBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  override componentDidCatch(error: Error) {
    logEvent('ui', 'render.failed', diagnosticError(error), 'error')
    reportRenderFailure(error)
  }
  override render() {
    return this.state.failed ? null : this.props.children
  }
}
const Ready = () => {
  const migrating = useHistoryMigration(state => state.phase === 'copying')
  const settled = useChatStore(
    ({ ready, initError, activeId, sessionCache, sessionLoadErrors }) =>
      initError ||
      (ready &&
        (activeId === null ||
          Object.hasOwn(sessionCache, activeId) ||
          sessionLoadErrors[activeId] === true))
  )
  useLayoutEffect(markStartupMounted, [])
  useLayoutEffect(() => {
    if (settled || migrating) {
      markStartupReady()
    }
  }, [settled, migrating])
  return null
}
const WindowCaption = () => {
  const mark = useAppMark()
  const label = useTranslate()('desktopMenu')
  return (
    <header className="fs-window-caption">
      <button type="button" aria-label={label} title={label + ' (F10)'} aria-haspopup="menu"
        onClick={() => window.freeseekCaption?.menu()}>
        <img className="fs-whale-image" src={mark} alt="" />
        <span>FreeSeek</span>
        <IconChevronDownOutline14 />
      </button>
    </header>
  )
}

const mount = () =>
  createRoot(document.getElementById('root') as HTMLElement).render(
    <RenderBoundary>
      {window.freeseekCaption && <WindowCaption />}
      <div className="app-scaler">
        <App />
        <Ready />
      </div>
    </RenderBoundary>
  )
const languageReady = initLanguage()
if (languageReady) {
  void languageReady
    .then(mount)
    .catch((error) => window.__FreeSeekStartup?.fail('bootstrap', error))
} else {
  mount()
}
