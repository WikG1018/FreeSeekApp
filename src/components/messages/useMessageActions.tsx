import { createPortal } from 'react-dom'
import { useCallback, useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { shareReplyText } from '../../services/chat/conversationShare.js'
import type { Message } from '../../services/chat/types.js'
import { IconShareOutline16, IconTextSizeOutline16 } from '../base/icons.js'
import { useOptionPanel } from '../base/OptionPanel.js'
import panelStyles from '../base/OptionPanel.module.css'
import { showToast } from '../base/toastState.js'
import { useTransientPanel } from '../base/transientPanel.js'
import {
  firstMessageWord,
  messageInteractive,
  messageWordAtPoint,
  refineAndroidWord,
} from './messageTextSelection.js'
import { MessageSelectionHandles } from './MessageSelectionHandles.js'

type Target = {
  sessionId: string
  id: string
  x: number
  y: number
  body: HTMLElement
  word?: Range
  source?: HTMLElement
}
type Hold = { pointerId: number; x: number; y: number; timer: number }

const bodyOf = (target: EventTarget | null, x: number, y: number) => {
  if (!(target instanceof Element)) {
    return null
  }
  const body =
    target.closest<HTMLElement>('[data-message-share-body]') ??
    target
      .closest('[data-message-select-surface]')
      ?.querySelector<HTMLElement>('[data-message-share-body]')
  if (body || !target.closest('[data-message-id]')) {
    return body
  }
  // The blank gutter on a message row can still be next to its text. Never search a different row.
  let closest: HTMLElement | null = null
  let best = Infinity
  for (const candidate of target.querySelectorAll<HTMLElement>('[data-message-share-body]')) {
    const rect = candidate.getBoundingClientRect()
    const dy = Math.max(0, rect.top - y, y - rect.bottom)
    const distance = dy + Math.max(0, rect.left - x, x - rect.right)
    if (rect.height && dy <= 20 && distance < best) {
      closest = candidate
      best = distance
    }
  }
  return closest
}

const selectedText = () => Boolean(window.getSelection()?.toString())

export const useMessageActions = (
  sessionId: string,
  messages: readonly Message[],
  share: (id: string, messages: readonly Message[]) => void
) => {
  const t = useTranslate()
  const [target, setTarget] = useState<Target>()
  const hold = useRef<Hold>()
  const menuGesture = useRef(0)
  const selectable = useRef<HTMLElement | null>(null)
  const touchSelecting = useRef(false)
  const [picking, setPicking] = useState<HTMLElement | null>(null)
  const [touchBody, setTouchBody] = useState<HTMLElement | null>(null)
  const clearSelectionMode = () => {
    selectable.current?.removeAttribute('data-message-native-selection')
    selectable.current = null
    touchSelecting.current = false
  }
  const finishTouchSelection = useCallback(() => {
    const selection = window.getSelection()
    if (selectable.current?.contains(selection?.anchorNode ?? null)) {
      selection?.removeAllRanges()
    }
    clearSelectionMode()
    setTouchBody(null)
  }, [])

  const panel = useOptionPanel(t('messageActions'), {
    kind: 'message-actions',
    align: 'center',
    measureKey: target,
    onClose: () => {
      if (document.activeElement === panel.anchorRef.current) {
        target?.source?.focus({ preventScroll: true })
      }
      setTarget(undefined)
    },
  })
  const cancelHold = useCallback(() => {
    window.clearTimeout(hold.current?.timer)
    hold.current = undefined
  }, [])
  useTransientPanel(Boolean(picking), () => setPicking(null))
  useEffect(() => {
    if (!picking) {
      return
    }
    const outside = (event: globalThis.PointerEvent) => {
      if (
        !(event.target instanceof Element) ||
        !picking.contains(event.target) ||
        event.target.closest(messageInteractive)
      ) {
        setPicking(null)
      }
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setPicking(null)
      }
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape, true)
    }
  }, [picking])
  useEffect(() => {
    setPicking(null)
    setTouchBody(null)
    const onSelection = () => {
      // Touch selection owns its saved range, including while the browser is scrolling.
      if (touchSelecting.current) {
        return
      }
      const selection = window.getSelection()
      if (
        !selection ||
        selection.isCollapsed ||
        !selectable.current?.contains(selection.anchorNode)
      ) {
        clearSelectionMode()
        setTouchBody(null)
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
    setPicking(null)
    setTarget({
      sessionId,
      id,
      x,
      y,
      body,
      source,
      word: source ? undefined : messageWordAtPoint(body, x, y),
    })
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
      event.target.closest(messageInteractive)
    ) {
      return
    }
    const body = bodyOf(event.target, event.clientX, event.clientY)
    if (
      !body ||
      touchSelecting.current ||
      body === picking ||
      body.hasAttribute('data-message-native-selection')
    ) {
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
    const body = bodyOf(event.target, event.clientX, event.clientY)
    if (
      !body ||
      body.hasAttribute('data-message-native-selection') ||
      selectedText() ||
      (event.target instanceof Element && event.target.closest(messageInteractive))
    ) {
      return
    }
    event.preventDefault()
    cancelHold()
    if (Date.now() - menuGesture.current > 650) {
      open(body, event.clientX, event.clientY)
    }
  }
  const selectWord = (body: HTMLElement, word?: Range) => {
    const selection = window.getSelection()
    if (!selection || !word || word.collapsed || !body.contains(word.commonAncestorContainer)) {
      return false
    }
    selectable.current = body
    body.setAttribute('data-message-native-selection', '')
    selection.removeAllRanges()
    selection.addRange(word)
    if (matchMedia('(pointer: coarse)').matches) {
      touchSelecting.current = true
      setTouchBody(body)
      const original = word.cloneRange()
      void refineAndroidWord(word.cloneRange()).then((refined) => {
        if (
          selectable.current === body &&
          selection.rangeCount &&
          !selection.isCollapsed &&
          selection.anchorNode === original.startContainer &&
          selection.anchorOffset === original.startOffset &&
          selection.focusNode === original.endContainer &&
          selection.focusOffset === original.endOffset &&
          (refined.startOffset !== original.startOffset || refined.endOffset !== original.endOffset)
        ) {
          selection.setBaseAndExtent(
            refined.startContainer,
            refined.startOffset,
            refined.endContainer,
            refined.endOffset
          )
        }
      })
    }
    setPicking(null)
    return true
  }
  const onPick = (event: MouseEvent<HTMLElement>) => {
    if (
      !picking ||
      picking !== bodyOf(event.target, event.clientX, event.clientY) ||
      !(event.target instanceof Element) ||
      event.target.closest(messageInteractive) ||
      selectedText()
    ) {
      return
    }
    selectWord(picking, messageWordAtPoint(picking, event.clientX, event.clientY))
  }
  const message =
    panel.open && target && !stale ? messages.find(({ id }) => id === target.id) : undefined
  const shareable = Boolean(message && shareReplyText(message).trim())
  return {
    selectedBody: selectable,
    openFromButton,
    selectionControls: touchBody && (
      <MessageSelectionHandles body={touchBody} onClose={finishTouchSelection} />
    ),
    triggers: {
      onClick: onPick,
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
              onClick={(event) => {
                panel.close(true)
                if (!target.body.isConnected) {
                  return
                }
                const word =
                  target.word ?? (event.detail === 0 ? firstMessageWord(target.body) : undefined)
                if (!selectWord(target.body, word)) {
                  setPicking(target.body)
                  showToast(t('messagePickWord'))
                }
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
          </>
        )}
      </>
    ),
  }
}
