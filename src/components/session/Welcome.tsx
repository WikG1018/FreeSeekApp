import { useLayoutEffect, useRef } from 'react'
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
export const Welcome = ({ motionActive }: { motionActive: boolean }) => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const inherit = useChatStore((state) => state.inheritFrom)
  const inheritRounds = inherit ? getContextRounds(inherit.messages).length : 0
  const apiKey = useSettings((state) => state.apiKey)
  const showIsle = useSettings((state) => state.fsTheme !== 'classic' && state.showWelcomeIsle)
  const custom = useProviders((state) => state.selection.providerId !== 'deepseek')
  const inputArea = useRef<HTMLDivElement>(null)
  const boundary = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const room = boundary.current
    const input = inputArea.current
    if (!room || !input) { return }
    // The app scaler and Windows caption already consume part of the viewport.
    // Measure the remaining space without the brand so it cannot oscillate.
    const fit = () => {
      const space = room.clientHeight - input.offsetHeight
      const brand = !apiKey && !custom ? 64 : 0
      const inherited = inherit ? 62 : 0
      const compact = space < 267 + brand + inherited
      const minimal = compact && (isMobile || space < 101 + brand + inherited || room.clientWidth < 335)
      room.toggleAttribute('data-short', compact)
      room.toggleAttribute('data-minimal', minimal)
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(room)
    observer.observe(input)
    return () => observer.disconnect()
  }, [isMobile, apiKey, custom, inherit])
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
        <div className={styles.intro}>
          <div className={styles.brand}>
            <WelcomeWhales active={motionActive} />
            {apiKey || custom ? null : (
              <button
                type="button"
                className={styles.apiKeyCta}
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
}
