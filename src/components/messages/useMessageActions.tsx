import { createPortal } from 'react-dom'
import { useCallback, useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { shareReplyText } from '../../services/chat/conversationShare.js'
import { regenerateReply } from '../../services/chat/store.js'
import type { Message } from '../../services/chat/types.js'
import { copyText } from '../../utils/clipboard.js'
import {
  IconCopyOutline16,
  IconRefreshOutline16,
  IconShareOutline16,
  IconTextSizeOutline16,
} from '../base/icons.js'
import { useOptionPanel } from '../base/OptionPanel.js'
import panelStyles from '../base/OptionPanel.module.css'
import { showToast } from '../base/toastState.js'

type Target = {
  sessionId: string
  id: string
  x: number
  y: number
  body: HTMLElement
  source?: HTMLElement
}
type Hold = { pointerId: number; x: number; y: number; timer: number }

const bodyOf = (target: EventTarget | null) =>
  target instanceof Element ? target.closest<HTMLElement>('[data-message-share-body]') : null

const selectedText = () => Boolean(window.getSelection()?.toString())

export const useMessageActions = (
  sessionId: string,
  messages: readonly Message[],
  busy: boolean,
  share: (id: string, messages: readonly Message[]) => void
) => {
  const t = useTranslate()
  const [target, setTarget] = useState<Target>()
  const hold = useRef<Hold>()
  const menuGesture = useRef(0)
  const selectable = useRef<HTMLElement | null>(null)
  const clearSelectionMode = () => {
    selectable.current?.removeAttribute('data-message-native-selection')
    selectable.current = null
  }

  const panel = useOptionPanel(t('messageActions'), {
    kind: 'actions',
    align: 'center',
    measureKey: target,
    onClose: () => {
      if (document.activeElement === panel.anchorRef.current) {
        target?.source?.focus({ preventScroll: true })
      }
    },
  })
  const cancelHold = useCallback(() => {
    window.clearTimeout(hold.current?.timer)
    hold.current = undefined
  }, [])
  useEffect(() => {
    const onSelection = () => {
      if (!selectedText()) {
        clearSelectionMode()
      }
    }
    document.addEventListener('selectionchange', onSelection)
    return () => {
      document.removeEventListener('selectionchange', onSelection)
      cancelHold()
      clearSelectionMode()
    }
  }, [cancelHold, sessionId])
  const { close } = panel
  const stale = target !== undefined && target.sessionId !== sessionId
  useEffect(() => {
    if (stale) {
      close()
      setTarget(undefined)
    }
  }, [stale, close])

  const open = (body: HTMLElement, x: number, y: number, source?: HTMLElement) => {
    const id = body.closest<HTMLElement>('[data-message-id]')?.dataset.messageId
    if (!id || !body.isConnected) {
      return
    }
    clearSelectionMode()
    setTarget({ sessionId, id, x, y, body, source })
    panel.show()
  }
  const openRef = useRef(open)
  openRef.current = open
  const openFromButton = useCallback((event: MouseEvent<HTMLElement>) => {
    const root = event.currentTarget.closest<HTMLElement>('[data-message-id]')
    const body = root?.querySelector<HTMLElement>('[data-message-share-body]')
    if (body) {
      const rect = event.currentTarget.getBoundingClientRect()
      openRef.current(
        body,
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
        event.currentTarget
      )
    }
  }, [])
  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    cancelHold()
    if (
      !event.isPrimary ||
      event.button !== 0 ||
      event.pointerType === 'mouse' ||
      !(event.target instanceof Element) ||
      event.target.closest('button,a,input,textarea,select')
    ) {
      return
    }
    const body = bodyOf(event.target)
    if (!body || body.hasAttribute('data-message-native-selection')) {
      return
    }
    const { clientX, clientY, pointerId } = event
    hold.current = {
      pointerId,
      x: clientX,
      y: clientY,
      timer: window.setTimeout(() => {
        cancelHold()
        menuGesture.current = Date.now()
        open(body, clientX, clientY)
      }, 475),
    }
  }
  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    const press = hold.current
    if (
      press?.pointerId === event.pointerId &&
      Math.hypot(event.clientX - press.x, event.clientY - press.y) > 8
    ) {
      cancelHold()
    }
  }
  const onContextMenu = (event: MouseEvent<HTMLElement>) => {
    const body = bodyOf(event.target)
    if (
      !body ||
      body.hasAttribute('data-message-native-selection') ||
      selectedText() ||
      (event.target instanceof Element && event.target.closest('a,button'))
    ) {
      return
    }
    event.preventDefault()
    cancelHold()
    if (Date.now() - menuGesture.current > 650) {
      open(body, event.clientX, event.clientY)
    }
  }
  const message =
    panel.open && target && !stale ? messages.find(({ id }) => id === target.id) : undefined
  const shareable = Boolean(message && shareReplyText(message).trim())
  return {
    openFromButton,
    triggers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: cancelHold,
      onPointerCancel: cancelHold,
      onPointerLeave: cancelHold,
      onContextMenu,
    },
    menu: target && message && panel.open && (
      <>
        {createPortal(
          <button
            ref={panel.anchorRef}
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            style={{
              position: 'fixed',
              left: target.x,
              top: target.y,
              width: 1,
              height: 1,
              opacity: 0,
              padding: 0,
              border: 0,
              pointerEvents: 'none',
            }}
          />,
          document.body
        )}
        {panel.render(
          <>
            <button
              className={panelStyles.option}
              type="button"
              data-panel-item=""
              onClick={() => {
                panel.close(true)
                void copyText(shareReplyText(message)).then((ok) =>
                  showToast(t(ok ? 'copied' : 'copyFailed'))
                )
              }}
            >
              <IconCopyOutline16 />
              {t('copy')}
            </button>
            <button
              className={panelStyles.option}
              type="button"
              data-panel-item=""
              onClick={() => {
                panel.close(true)
                if (!target.body.isConnected) {
                  return
                }
                selectable.current = target.body
                target.body.setAttribute('data-message-native-selection', '')
                const range = document.createRange()
                range.selectNodeContents(target.body)
                const selection = window.getSelection()
                selection?.removeAllRanges()
                selection?.addRange(range)
              }}
            >
              <IconTextSizeOutline16 />
              {t('messageSelectText')}
            </button>
            <button
              className={panelStyles.option}
              type="button"
              data-panel-item=""
              disabled={!shareable}
              onClick={() => {
                // Keep the system keyboard from taking space from the selection screen.
                const focused = document.activeElement
                if (focused instanceof HTMLTextAreaElement) {
                  focused.blur()
                }
                panel.close(true)
                share(message.id, messages)
              }}
            >
              <IconShareOutline16 />
              {t('shareConversation')}
            </button>
            {message.role === 'assistant' && (
              <button
                className={panelStyles.option}
                type="button"
                data-panel-item=""
                disabled={busy || message.stopReason === 'refusal'}
                onClick={() => {
                  panel.close(true)
                  void regenerateReply(sessionId, message.id)
                }}
              >
                <IconRefreshOutline16 />
                {t('regenerate')}
              </button>
            )}
          </>
        )}
      </>
    ),
  }
}
