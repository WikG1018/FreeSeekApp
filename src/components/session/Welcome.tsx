import { memo, useLayoutEffect, useRef } from 'react'
import { preloadSettingsDialog } from '../../app/dialogs.js'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import { getContextRounds } from '../../services/chat/reply.js'
import { cancelInherit, useChatStore } from '../../services/chat/store.js'
import { useSettings } from '../../services/settings.js'
import { ChatInput } from '../chatInput/ChatInput.js'
import { rememberComposerHandoff } from '../chatInput/composerHandoff.js'
import { IconCloseFill14 } from '../base/icons.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { FloatingIsle } from './FloatingIsle.js'
import { MobileHeader } from './MobileHeader.js'
import { PersonaPicker } from './PersonaPicker.js'
import { WelcomeWhales } from './WelcomeWhales.js'
import styles from './Welcome.module.css'
import { useProviders } from '../../services/providers.js'

/** 新对话：品牌标识 + 问候语 + 人设选择（收起为一行，点开选项栏）+ 输入框 */
export const Welcome = memo(function Welcome({ motionActive }: { motionActive: boolean }) {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const inherit = useChatStore((state) => state.inheritFrom)
  const inheritRounds = inherit ? getContextRounds(inherit.messages).length : 0
  const apiKey = useSettings((state) => state.apiKey)
  const showIsle = useSettings((state) => state.fsTheme !== 'classic' && state.showWelcomeIsle)
  const custom = useProviders((state) => state.selection.providerId !== 'deepseek')
  const inputArea = useRef<HTMLDivElement>(null)
  const introArea = useRef<HTMLDivElement>(null)
  const boundary = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const room = boundary.current
    const input = inputArea.current
    if (!room || !input) { return }
    let prevCompact = room.hasAttribute('data-short')
    let prevMinimal = room.hasAttribute('data-minimal')
    let lastRoomHeight = room.clientHeight
    let lastIntroTop = introArea.current?.firstElementChild?.getBoundingClientRect().top ?? null
    let activeGlide: Animation | null = null
    // The app scaler and Windows caption already consume part of the viewport.
    // Measure the remaining space without the brand so it cannot oscillate.
    const fit = () => {
      const nextHeight = room.clientHeight
      const space = nextHeight - input.offsetHeight
      const brand = !apiKey && !custom ? 64 : 0
      const inherited = inherit ? 62 : 0
      // 保留迟滞缓冲，避免键盘边缘抖动引发临界态来回切换；
      // 移动端优先保留问候语与人设入口，只在空间真正局促时才逐层收起。
      const compactEdge = (isMobile ? 268 : 267) + brand + inherited
      const minimalEdge = (isMobile ? 148 : 101) + brand + inherited
      const compact = prevCompact ? space < compactEdge + 12 : space < compactEdge
      const narrow = room.clientWidth < 335
      const minimal =
        compact &&
        (narrow || (prevMinimal ? space < minimalEdge + 12 : space < minimalEdge))
      prevCompact = compact
      prevMinimal = minimal
      room.toggleAttribute('data-short', compact)
      room.toggleAttribute('data-minimal', minimal)

      const intro = introArea.current
      const anchor = intro?.firstElementChild
      if (intro && anchor) {
        const heightDelta = Math.abs(nextHeight - lastRoomHeight)
        const nativeAnimating = document.documentElement.hasAttribute('data-ime-animating')
        const imeCompact = Boolean(room.closest('[data-ime-compact]'))
        const fromTop = activeGlide ? anchor.getBoundingClientRect().top : lastIntroTop
        if (activeGlide) {
          activeGlide.cancel()
          activeGlide = null
        }
        const restTop = anchor.getBoundingClientRect().top
        if (
          fromTop !== null &&
          heightDelta >= 48 &&
          !nativeAnimating &&
          !imeCompact &&
          room.hasAttribute('data-welcome-motion') &&
          typeof anchor.animate === 'function' &&
          !matchMedia('(prefers-reduced-motion: reduce)').matches
        ) {
          const dy = fromTop - restTop
          if (Math.abs(dy) >= 16) {
            activeGlide = anchor.animate(
              [
                { transform: `translate3d(0, ${dy}px, 0)` },
                { transform: 'translate3d(0, 0, 0)' },
              ],
              {
                duration: 280,
                easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
              }
            )
            activeGlide.onfinish = () => { activeGlide = null }
            activeGlide.oncancel = () => { activeGlide = null }
          }
        }
        lastIntroTop = restTop
      }
      lastRoomHeight = nextHeight
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(room)
    observer.observe(input)
    return () => {
      activeGlide?.cancel()
      observer.disconnect()
    }
  }, [isMobile, apiKey, custom, inherit])
  useLayoutEffect(() => {
    const room = boundary.current
    if (!room) { return }
    const root = document.documentElement
    const splash = document.getElementById('fs-startup')
    const startupDone = () =>
      !root.hasAttribute('data-fs-startup-home') &&
      (!splash || splash.style.display === 'none')
    let frame = 0
    let observer: MutationObserver | undefined
    const arm = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (room.isConnected && startupDone()) {
          room.setAttribute('data-welcome-motion', '')
        }
      })
    }
    if (startupDone()) {
      arm()
    } else {
      observer = new MutationObserver(() => {
        if (startupDone()) {
          observer?.disconnect()
          arm()
        }
      })
      observer.observe(root, { attributes: true, attributeFilter: ['data-fs-startup-home'] })
      if (splash) {
        observer.observe(splash, { attributes: true, attributeFilter: ['style'] })
      }
    }
    return () => {
      cancelAnimationFrame(frame)
      observer?.disconnect()
    }
  }, [])
  useLayoutEffect(() => {
    const composer = inputArea.current
    return () => {
      const { activeId, sessionCache, streaming } = useChatStore.getState()
      const session = activeId && sessionCache[activeId]
      if (composer && composer.isConnected && activeId && session && streaming[activeId] &&
        session.messages.length === 2 && Date.now() - session.createdAt < 1_000) {
        rememberComposerHandoff(activeId, composer, isMobile)
      }
    }
  }, [isMobile])
  return (
    <div ref={boundary} className={styles.container} data-composer-boundary="">
      {/* 浮岛只做欢迎页背景：对话页正文密度高，插画会干扰阅读 */}
      {showIsle ? <FloatingIsle active={motionActive} /> : null}
      {isMobile ? <MobileHeader /> : null}
      <div className={styles.welcome}>
        <div className={styles.intro} ref={introArea}>
          <div className={styles.brand}>
            <WelcomeWhales active={motionActive} />
            {apiKey || custom ? null : (
              <button
                type="button"
                className={styles.apiKeyCta}
                onPointerEnter={preloadSettingsDialog}
                onPointerDown={preloadSettingsDialog}
                onFocus={preloadSettingsDialog}
                onClick={() => openSettings('account')}
              >
                {t('welcomeSetApiKey')}
              </button>
            )}
          </div>
          <PersonaPicker />
          {inherit ? (
            <div className={styles.inheritCard}>
              <span className={styles.inheritText}>
                {t('inheritContextChip', {
                  title: inherit.fromTitle || t('untitledChat'),
                  rounds: inheritRounds,
                })}
              </span>
              <button
                type="button"
                className={styles.inheritRemove}
                aria-label={t('inheritContextRemove')}
                onClick={cancelInherit}
              >
                <IconCloseFill14 />
              </button>
            </div>
          ) : null}
        </div>
        <div className={styles.inputArea} ref={inputArea}>
          <ChatInput sessionId={null} />
        </div>
      </div>
    </div>
  )
})
