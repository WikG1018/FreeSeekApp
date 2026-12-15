import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from 'react'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import { IconChevronDownOutline14 } from '../base/icons.js'
import { showToast } from '../base/toastState.js'
import {
  buildMessageVersions,
  getVisibleMessages,
  selectVersion as selectBranch,
  type MessageVersions,
} from '../../services/chat/branches.js'
import {
  clearMessageTarget,
  selectMessageVersion,
  useChatStore,
} from '../../services/chat/store.js'
import { buildReplyView } from '../../services/chat/view.js'
import type { Session } from '../../services/chat/types.js'
import { stopReadAloud } from '../../services/speech/readAloud.js'
import { closeSearchPanel } from '../search/searchPanelState.js'
import { AssistantMessage } from './AssistantMessage.js'
import { REPLY_REVEAL_ANIMATION } from '../markdown/renderRevealedText.js'
import { ReplyBranchDialog } from './ReplyBranchDialog.js'
import { UserMessage } from './UserMessage.js'
import { useMessageActions } from './useMessageActions.js'
import type { Message } from '../../services/chat/types.js'

/**
 * 会话共用可重试的附件上传失败入口，覆盖当前提问与历史消息中的附件。
 * 点击后按失败的回答重新补传附件并请求。
 */
const getUploadRetryId = (messages: Message[], streaming: boolean) => {
  const last = messages.at(-1)
  return !streaming &&
    last?.role === 'assistant' &&
    last.status === 'error' &&
    last.error?.kind === 'upload' &&
    last.error.retryable
    ? last.id
    : null
}
import styles from './MessageList.module.css'
import { logEvent } from '../../services/diagnostics/log.js'

/** 距底部小于该值时视为在底部，流式内容增长时跟随 */
const STICKY_THRESHOLD = 40
const READING_SCROLL_PX_PER_MS = 0.72
const RECENT_MESSAGES = 12
const HISTORY_PAGE_SIZE = 40
const HISTORY_WINDOW_LIMIT = HISTORY_PAGE_SIZE * 3
const HISTORY_PAGE_DISTANCE = 180
const HISTORY_SCROLL_IDLE_MS = 120
const EMPTY_VERSIONS: MessageVersions = { ids: [], index: -1 }

// DOMRect includes the app transform. scrollTop and scroll padding use layout pixels.
const readingScale = () =>
  Number.parseFloat(document.documentElement.style.getPropertyValue('--fs-ui-scale')) || 1

// Dense lists and headings cost much more to parse and lay out than a plain transcript.
// Bound the first paint and upward paging, keeping whole turns and the full branch in the store.
const historyStart = (messages: readonly Message[], end: number, opening: boolean) => {
  const limit = opening && end > HISTORY_PAGE_SIZE ? RECENT_MESSAGES : HISTORY_PAGE_SIZE
  const first = Math.max(0, end - limit)
  let remaining = opening ? 6_000 : 20_000
  for (let index = end - 1; index > first; index--) {
    const message = messages[index]
    if (message.role === 'assistant') {
      for (const block of message.blocks) {
        if (block.type !== 'text') {
          continue
        }
        const text = block.text
        remaining -= text.length
        for (let line = text.indexOf('\n'); line !== -1 && remaining > 0; line = text.indexOf('\n', line + 1)) {
          remaining -= 32
        }
      }
    } else if (remaining <= 0 && end - index >= 4) {
      return index
    }
  }
  return first
}

const openingCount = (messages: readonly Message[]) => {
  const start = historyStart(messages, messages.length, true)
  return start === 0 ? HISTORY_PAGE_SIZE : messages.length - start
}

type HistoryWindow = {
  sessionId: string
  count: number
  through?: { end: number; latest?: string }
}

export const MessageList = ({
  session,
  rounds,
  streaming,
  footer,
  onScrolledChange,
  scrollToTopRef,
  onShareMessages,
}: {
  session: Session
  rounds?: ReadonlyMap<string, number>
  streaming: boolean
  footer?: React.ReactNode
  scrollToTopRef?: Ref<() => void>
  onShareMessages: (id: string, messages: readonly Message[]) => void
  /** 滚动超过阈值时上报，供悬浮顶栏决定是否浮现渐隐 */
  onScrolledChange?: (scrolled: boolean) => void
}) => {
  const isMobile = useIsMobile()
  const t = useTranslate()
  const manualCompression = useChatStore((state) => Object.hasOwn(state.manualCompression, session.id))
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const readingSpaceRef = useRef<HTMLDivElement>(null)
  const stickyRef = useRef(true)
  const readingTurn = useRef<{
    replyId: string; questionId: string; follow: boolean; continuing: boolean; space: number
    top?: number; lastLineBottom?: number; atReply?: boolean
  } | null>(null)
  const previousPosition = useRef<{ sessionId: string; end?: string; activeReply?: string }>()
  const scrollTopRef = useRef(0)
  const scrollMotion = useRef<{ element: HTMLDivElement; top: number; frame: number; reading: boolean }>()
  const [atBottom, setAtBottom] = useState(true)
  const [branchTarget, setBranchTarget] = useState<{ sessionId: string; messageId: string } | null>(null)
  const requestBranch = useCallback((messageId: string) => {
    setBranchTarget({ sessionId: session.id, messageId })
  }, [session.id])
  const closeBranch = useCallback(() => setBranchTarget(null), [])
  const scrolledRef = useRef(false)
  const restoreScrollRef = useRef<{ messageId: string; top: number } | null>(null)
  const allMessages = useMemo(() => getVisibleMessages(session), [session])
  // Reading fresh text for paging must not reattach scroll listeners on every stream frame.
  const pagingMessages = useRef(allMessages)
  useLayoutEffect(() => { pagingMessages.current = allMessages }, [allMessages])
  const messageActions = useMessageActions(session.id, allMessages, onShareMessages)
  const selectedBody = messageActions.selectedBody
  const [historyWindow, setHistoryWindow] = useState<HistoryWindow>(() => ({
    sessionId: session.id,
    count: openingCount(allMessages),
  }))
  const target = useChatStore((state) =>
    state.activeId === session.id ? state.targetMessageId : null
  )
  const targetIndex = target ? allMessages.findIndex((message) => message.id === target) : -1
  const latest = allMessages.at(-1)?.id
  const windowForSession = historyWindow.sessionId === session.id ? historyWindow : null
  const through =
    windowForSession?.through?.latest === latest ? windowForSession?.through : undefined
  const visibleEnd =
    targetIndex >= 0
      ? Math.min(allMessages.length, Math.max(HISTORY_PAGE_SIZE, targetIndex + 21))
      : (through?.end ?? allMessages.length)
  const visibleCount = targetIndex >= 0 ? HISTORY_PAGE_SIZE
    : !windowForSession || (windowForSession.through && !through)
      ? openingCount(allMessages) : windowForSession.count
  const visibleStart = Math.max(0, visibleEnd - visibleCount)
  const showingEarlier = visibleEnd < allMessages.length
  const messages = allMessages.slice(visibleStart, visibleEnd)
  const pagingScroll = useRef<{
    sessionId: string
    messageId?: string
    offset: number
    scrollTop: number
  } | null>(null)
  const jumpAfterPaging = useRef(false)
  useLayoutEffect(() => {
    if (!windowForSession || (windowForSession.through && !through)) {
      setHistoryWindow({ sessionId: session.id, count: visibleCount })
    }
  }, [session.id, visibleCount, windowForSession, through])
  useLayoutEffect(() => {
    const anchor = pagingScroll.current,
      scroll = scrollRef.current
    if (jumpAfterPaging.current && scroll) {
      jumpAfterPaging.current = false
      scroll.scrollTop = 0
      scrollTopRef.current = 0
    } else if (anchor && scroll && anchor.sessionId === session.id) {
      const message = anchor.messageId && scroll.querySelector<HTMLElement>(
        `[data-message-id="${CSS.escape(anchor.messageId)}"]`
      )
      scroll.scrollTop = message ? message.offsetTop - anchor.offset : anchor.scrollTop
      scrollTopRef.current = scroll.scrollTop
    }
    pagingScroll.current = null
  }, [session.id, visibleStart, visibleEnd])
  const [previousVersions, setPreviousVersions] = useState(() =>
    buildMessageVersions(session, new Map())
  )
  const versions = useMemo(
    () => buildMessageVersions(session, previousVersions),
    [session, previousVersions]
  )
  if (versions !== previousVersions) {
    setPreviousVersions(versions)
  }
  const lastMessageId = messages.at(-1)?.id
  const lastReply = allMessages.at(-1)
  const activeReply =
    streaming && lastReply?.role === 'assistant' &&
    (lastReply.status === 'pending' || lastReply.status === 'streaming')
      ? lastReply.id
      : undefined
  const observedReply = useRef<{ sessionId: string; messageId: string }>()
  const [replyAnnouncement, setReplyAnnouncement] = useState<{ sessionId: string; text: string }>()
  useEffect(() => {
    setReplyAnnouncement(undefined)
  }, [session.id])
  useEffect(() => {
    if (activeReply && !manualCompression) {
      if (observedReply.current?.sessionId !== session.id ||
          observedReply.current?.messageId !== activeReply) {
        observedReply.current = { sessionId: session.id, messageId: activeReply }
        setReplyAnnouncement(undefined)
      }
      return
    }
    const observed = observedReply.current
    observedReply.current = undefined
    if (
      observed?.sessionId === session.id && lastReply?.id === observed.messageId &&
      lastReply.role === 'assistant' && lastReply.status === 'done' && lastReply.stopReason !== 'refusal'
    ) {
      const text = buildReplyView(lastReply, false, Boolean(lastReply.task)).answer?.text?.trim()
      if (text) {
        setReplyAnnouncement({ sessionId: session.id, text })
      }
    }
  }, [activeReply, lastReply, manualCompression, session.id])

  const turnQuestionId = activeReply
    ? allMessages.findLast((message) => message.role === 'user')?.id
    : undefined

  const cancelScrollMotion = useCallback(() => {
    if (scrollMotion.current) {
      cancelAnimationFrame(scrollMotion.current.frame)
      scrollMotion.current = undefined
    }
  }, [])
  useLayoutEffect(() => cancelScrollMotion, [cancelScrollMotion, isMobile, session.id])

  const moveScroll = useCallback((scroll: HTMLDivElement, top: number, animate: boolean, reading = false) => {
    if (!animate || document.hidden || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      cancelScrollMotion()
      scroll.scrollTop = top
      scrollTopRef.current = scroll.scrollTop
      return
    }
    const running = scrollMotion.current
    if (running?.element === scroll) {
      running.top = top
      running.reading = reading
      return
    }
    if (Math.abs(scroll.scrollTop - top) < 1) {
      return
    }
    cancelScrollMotion()
    let lastFrame = performance.now()
    const move = (time: number) => {
      if (selectedBody.current?.isConnected) {
        cancelScrollMotion()
        return
      }
      const end = Math.min(motion.top, scroll.scrollHeight - scroll.clientHeight)
      const distance = end - scroll.scrollTop
      if (Math.abs(distance) <= 1) {
        scroll.scrollTop = end
        scrollTopRef.current = scroll.scrollTop
        scrollMotion.current = undefined
        return
      }
      const elapsed = Math.max(0, time - lastFrame)
      const progress = 1 - Math.exp(-elapsed / 56)
      // Coalesced packets can add several lines at once. Keep them from pulling the reading position abruptly.
      const limit = motion.reading ? Math.min(32, elapsed) * READING_SCROLL_PX_PER_MS : Infinity
      scroll.scrollTop += Math.sign(distance) * Math.max(1, Math.min(limit, Math.abs(distance) * progress))
      scrollTopRef.current = scroll.scrollTop
      lastFrame = time
      motion.frame = requestAnimationFrame(move)
    }
    const motion = { element: scroll, top, frame: requestAnimationFrame(move), reading }
    scrollMotion.current = motion
  }, [cancelScrollMotion, selectedBody])

  const releaseTurn = useCallback(() => {
    cancelScrollMotion()
    readingTurn.current = null
    scrollRef.current?.removeAttribute('data-reading-turn')
    readingSpaceRef.current?.style.removeProperty('height')
  }, [cancelScrollMotion])
  const syncScroll = useCallback(() => {
    const scroll = scrollRef.current
    if (!scroll || selectedBody.current?.isConnected) {
      return
    }
    const content = contentRef.current
    const readingSpace = readingSpaceRef.current
    const turn = readingTurn.current
    const question = turn && scroll.querySelector<HTMLElement>(
      `[data-message-id="${CSS.escape(turn.questionId)}"]`
    )
    const reply = turn && scroll.querySelector<HTMLElement>(
      `[data-message-id="${CSS.escape(turn.replyId)}"]`
    )
    if (turn && content && readingSpace && question && reply) {
      const padding = getComputedStyle(scroll)
      const inset = Number.parseFloat(padding.scrollPaddingTop) || 0
      // 短回复先把本轮提问放在顶栏下方。offsetTop 使用布局坐标，不受字体缩放和入场动画影响。
      const questionStart = Math.max(0, question.offsetTop - inset)
      const naturalHeight = content.offsetHeight - turn.space
      const viewportHeight = scroll.clientHeight
      const space = Math.max(0, questionStart + viewportHeight - naturalHeight)
      const replyStart = turn.follow ? Math.max(0, reply.offsetTop - inset) : 0
      if (!scroll.hasAttribute('data-reading-turn')) {
        scroll.setAttribute('data-reading-turn', '')
      }
      if (space !== turn.space) {
        // Resize the end of the list without invalidating inherited styles on every message.
        readingSpace.style.height = `${space}px`
        turn.space = space
      }
      if (turn.follow) {
        const latest = Math.max(0, scroll.scrollHeight - viewportHeight)
        const answer = reply.querySelector('.ds-assistant-message-main-content')
        const revealing = answer?.querySelector('[data-reply-reveal]') && !document.hidden &&
          !window.matchMedia('(prefers-reduced-motion: reduce)').matches
        if (!streaming && !revealing) {
          turn.follow = false
          setAtBottom(latest - scroll.scrollTop < STICKY_THRESHOLD)
          return
        }
        const bottomInset = Number.parseFloat(padding.scrollPaddingBottom) || 0
        // The next lines have already been laid out. Follow only as their first glyphs appear.
        let visibleTop = questionStart
        if (revealing) {
          visibleTop = Math.max(questionStart, turn.top ?? 0, (turn.lastLineBottom ?? 0) + bottomInset + 12 - viewportHeight)
        } else if (answer) {
          visibleTop = latest
        }
        const top = Math.min(latest, replyStart, visibleTop)
        // Restore a clamped anchor before paint when the layout changes around the same row.
        const changedAnchor = turn.top !== undefined && Math.abs(turn.top - top) > 1
        moveScroll(scroll, top, changedAnchor || !!scrollMotion.current, true)
        turn.top = top
        turn.atReply = top >= replyStart - 1
        setAtBottom(latest - scroll.scrollTop < STICKY_THRESHOLD)
        return
      }
    }
    if (stickyRef.current) {
      const latest = Math.max(0, scroll.scrollHeight - scroll.clientHeight)
      // A resumed preview can expand by dozens of screens in one worker update.
      const restoreTail = turn?.continuing && latest - scroll.scrollTop > 2 * scroll.clientHeight
      moveScroll(scroll, latest, !restoreTail && (streaming || !!scrollMotion.current))
      setAtBottom(true)
    } else {
      // A disclosure may grow without a scroll event. Keep the jump button in sync.
      setAtBottom(!showingEarlier && scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < STICKY_THRESHOLD)
    }
  }, [moveScroll, selectedBody, showingEarlier, streaming])
  const goToTop = useCallback(() => {
    const scroll = scrollRef.current
    if (!scroll || allMessages.length === 0) {
      return
    }
    releaseTurn()
    stickyRef.current = false
    if (visibleStart > 0) {
      setAtBottom(false)
      // 跳到第一批消息，长历史可以向后分批加载。
      jumpAfterPaging.current = true
      pagingScroll.current = null
      setHistoryWindow({
        sessionId: session.id,
        count: HISTORY_PAGE_SIZE,
        through: allMessages.length > HISTORY_PAGE_SIZE ? { end: HISTORY_PAGE_SIZE, latest } : undefined,
      })
      return
    }
    setAtBottom(
      !showingEarlier && scroll.scrollHeight - scroll.clientHeight < STICKY_THRESHOLD
    )
    const smooth =
      scroll.scrollTop < scroll.clientHeight * 2 &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    scroll.scrollTo({ top: 0, behavior: smooth ? 'smooth' : 'auto' })
  }, [allMessages.length, latest, releaseTurn, session.id, showingEarlier, visibleStart])
  useImperativeHandle(scrollToTopRef, () => goToTop, [goToTop])

  /** 点击「回到底部」：平滑滚动并恢复跟随 */
  const goToBottom = useCallback(() => {
    const el = scrollRef.current
    if (!el) {
      return
    }
    releaseTurn()
    stickyRef.current = true
    if (showingEarlier) {
      setHistoryWindow({ sessionId: session.id, count: openingCount(allMessages) })
      return
    }
    moveScroll(el, Math.max(0, el.scrollHeight - el.clientHeight), true)
    setAtBottom(true)
  }, [moveScroll, releaseTurn, session.id, showingEarlier, allMessages])

  const pageHistory = useCallback((direction: 'earlier' | 'later') => {
    const scroll = scrollRef.current
    if (!scroll || pagingScroll.current) {
      return
    }
    let start = visibleStart
    let end = visibleEnd
    // Drop the far end of the loaded range only after three full pages are visible.
    if (direction === 'earlier') {
      start = historyStart(pagingMessages.current, start, false)
      end = Math.min(end, start + HISTORY_WINDOW_LIMIT)
    } else {
      end = Math.min(allMessages.length, end + HISTORY_PAGE_SIZE)
      start = Math.max(start, end - HISTORY_WINDOW_LIMIT)
    }
    if (start === visibleStart && end === visibleEnd) {
      return
    }
    const inset = Number.parseFloat(getComputedStyle(scroll).scrollPaddingTop) || 0
    const viewportTop = scroll.getBoundingClientRect().top + inset * readingScale()
    const anchor = Array.from(scroll.querySelectorAll<HTMLElement>('[data-message-id]'))
      .find((message) => message.getBoundingClientRect().bottom > viewportTop)
    pagingScroll.current = {
      sessionId: session.id,
      messageId: anchor?.dataset.messageId,
      offset: (anchor?.offsetTop ?? 0) - scroll.scrollTop,
      scrollTop: scroll.scrollTop,
    }
    releaseTurn()
    stickyRef.current = false
    logEvent('ui', direction === 'earlier' ? 'history.load-earlier' : 'history.load-later', {
      totalMessages: allMessages.length,
      shownMessages: end - start,
    })
    setHistoryWindow({
      sessionId: session.id,
      count: end - start,
      through: through || end < allMessages.length ? { end, latest } : undefined,
    })
  }, [allMessages.length, latest, releaseTurn, session.id, through, visibleStart, visibleEnd])

  // 内容、键盘和输入框高度变化时，继续遵循当前跟随状态。
  useLayoutEffect(() => {
    const content = contentRef.current
    const scroll = scrollRef.current
    if (!content || !scroll) {
      return
    }
    const observer = new ResizeObserver(syncScroll)
    observer.observe(content)
    observer.observe(scroll)
    return () => observer.disconnect()
  }, [isMobile, syncScroll])

  // 切换版本后将选择器留在原位置，避免回答长短变化导致操作区跳出视口。
  useLayoutEffect(() => {
    const previous = previousPosition.current
    previousPosition.current = { sessionId: session.id, end: lastMessageId, activeReply }
    const anchor = restoreScrollRef.current
    const scroll = scrollRef.current
    if (anchor && scroll) {
      const switcher = scroll.querySelector<HTMLElement>(
        `[data-message-version="${CSS.escape(anchor.messageId)}"]`
      )
      if (switcher) {
        scroll.scrollTop += (switcher.getBoundingClientRect().top - anchor.top) / readingScale()
        scrollTopRef.current = scroll.scrollTop
      }
      restoreScrollRef.current = null
      return
    }
    if (targetIndex >= 0) {
      return
    }
    const changedSession = previous?.sessionId !== session.id
    if (activeReply && turnQuestionId && !showingEarlier &&
      (changedSession || previous.activeReply !== activeReply)) {
      // Continuing a visible answer appends to the same body. Retain its reading
      // position before a collapsed preview expands and the footer disappears.
      const continuing = !changedSession && previous.end === activeReply && !!scroll?.querySelector(
        `[data-message-id="${CSS.escape(activeReply)}"] [data-message-share-body]`
      )
      releaseTurn()
      readingTurn.current = { replyId: activeReply, questionId: turnQuestionId, follow: !continuing, continuing, space: 0 }
      stickyRef.current = continuing && atBottom
      syncScroll()
    } else if (scroll && !activeReply && previous?.activeReply &&
      previous.sessionId === session.id && readingTurn.current?.replyId === lastMessageId &&
      readingTurn.current?.follow) {
      // Keep the position while the last visible line finishes; controls below it do not move the view.
      syncScroll()
      setAtBottom(scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < STICKY_THRESHOLD)
    } else if (!through && (changedSession || previous.end !== lastMessageId)) {
      releaseTurn()
      stickyRef.current = true
      syncScroll()
    }
  }, [session.id, lastMessageId, activeReply, turnQuestionId, showingEarlier, through,
    targetIndex, atBottom, releaseTurn, syncScroll])

  useLayoutEffect(() => {
    if (!target) {
      return
    }
    const scroll = scrollRef.current
    const found =
      targetIndex >= 0 &&
      scroll?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(target)}"]`)
    if (found && scroll) {
      releaseTurn()
      stickyRef.current = false
      setHistoryWindow({
        sessionId: session.id,
        count: HISTORY_PAGE_SIZE,
        through: showingEarlier ? { end: visibleEnd, latest } : undefined,
      })
      const inset = Number.parseFloat(getComputedStyle(scroll).scrollPaddingTop) || 0
      scroll.scrollTop = found.offsetTop - inset
      scrollTopRef.current = scroll.scrollTop
      setAtBottom(
        !showingEarlier && scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < STICKY_THRESHOLD
      )
    } else {
      logEvent('ui', 'history.target-unavailable', { sessionId: session.id })
      showToast({ key: 'messageTargetUnavailable', type: 'error' })
    }
    clearMessageTarget(session.id, target)
  }, [session.id, target, targetIndex, latest, showingEarlier, visibleEnd, releaseTurn])

  useEffect(closeSearchPanel, [session.id, lastMessageId])

  const selectVersion = useCallback(
    (messageId: string, anchorTop: number) => {
      if (streaming) {
        return
      }
      restoreScrollRef.current = { messageId, top: anchorTop }
      releaseTurn()
      stickyRef.current = false
      closeSearchPanel()
      stopReadAloud()
      const current = useChatStore.getState().sessionCache[session.id]
      if (current) {
        const path = getVisibleMessages(selectBranch(current, messageId))
        const selectedIndex = path.findIndex((message) => message.id === messageId)
        if (selectedIndex >= 0) {
          // A dense conversation may mount only four messages. Keep the selected version
          // inside that window even if the alternate branch has many later replies.
          const after = Math.min(20, Math.floor(visibleCount / 2))
          const end = Math.min(path.length, Math.max(visibleCount, selectedIndex + 1 + after))
          setHistoryWindow({
            sessionId: session.id,
            count: visibleCount,
            through: end < path.length ? { end, latest: path.at(-1)?.id } : undefined,
          })
        }
      }
      selectMessageVersion(session.id, messageId)
    },
    [session.id, streaming, visibleCount, releaseTurn]
  )

  // 跨移动端断点时切换滚动层，并保持输入框及当前阅读位置。
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) {
      return
    }
    if (stickyRef.current || readingTurn.current?.follow) {
      syncScroll()
    } else {
      el.scrollTop = scrollTopRef.current
    }
    let touching = false
    let nextPage: 'earlier' | 'later' | null = null
    let pageTimer: number | undefined
    let revealFrame: number | undefined
    let newestGlyph: HTMLElement | undefined
    const onGlyphReveal = (event: AnimationEvent) => {
      const turn = readingTurn.current
      const glyph = event.target
      if (!turn?.follow || turn.atReply || event.animationName !== REPLY_REVEAL_ANIMATION ||
        !(glyph instanceof HTMLElement) || !glyph.closest('.ds-assistant-message-main-content') ||
        glyph.closest('[data-message-id]')?.getAttribute('data-message-id') !== turn.replyId) {
        return
      }
      if (!newestGlyph?.isConnected || newestGlyph.compareDocumentPosition(glyph) & Node.DOCUMENT_POSITION_FOLLOWING) {
        newestGlyph = glyph
      }
      if (revealFrame === undefined) {
        revealFrame = requestAnimationFrame(() => {
          revealFrame = undefined
          const last = newestGlyph
          newestGlyph = undefined
          if (readingTurn.current !== turn || !turn.follow || !last?.isConnected) {
            return
          }
          const bottom = (last.getBoundingClientRect().bottom - el.getBoundingClientRect().top) / readingScale() + el.scrollTop
          if (bottom > (turn.lastLineBottom ?? 0) + 1) {
            turn.lastLineBottom = bottom
            syncScroll()
          }
        })
      }
    }
    const schedulePage = () => {
      clearTimeout(pageTimer)
      if (touching || !nextPage) {
        return
      }
      // Legacy WebView can apply an old scroll offset while a fling is still moving.
      // Shift the loaded range only once that motion has settled.
      pageTimer = window.setTimeout(() => {
        const direction = nextPage
        nextPage = null
        if (direction === 'later' && showingEarlier &&
          el.scrollHeight - el.clientHeight - el.scrollTop <= HISTORY_PAGE_DISTANCE) {
          pageHistory(direction)
        } else if (direction === 'earlier' && visibleStart > 0 && el.scrollTop <= HISTORY_PAGE_DISTANCE) {
          pageHistory(direction)
        }
      }, HISTORY_SCROLL_IDLE_MS)
    }
    const onTouchStart = () => {
      touching = true
      clearTimeout(pageTimer)
    }
    const onTouchEnd = () => {
      touching = false
      schedulePage()
    }
    const takeOverScroll = () => {
      cancelScrollMotion()
      if (readingTurn.current) {
        readingTurn.current.follow = false
      }
      stickyRef.current = false
    }
    const onReadingToggle = (event: MouseEvent) => {
      const toggle = event.target instanceof Element &&
        event.target.closest('[data-reading-toggle][aria-expanded="false"]')
      if (!toggle) {
        return
      }
      // Opening the live preview still lets the first answer lines follow the question.
      const turn = readingTurn.current
      if (turn?.follow && toggle.matches('[data-thought-state="active"]') &&
        toggle.closest('[data-message-id]')?.getAttribute('data-message-id') === turn.replyId) {
        return
      }
      takeOverScroll()
    }
    const onScroll = () => {
      const latest = Math.max(0, el.scrollHeight - el.clientHeight)
      // 折叠思考或键盘改变高度时，浏览器可能自动限制 scrollTop。
      const previousTop = Math.min(scrollTopRef.current, latest)
      const moved = Math.abs(el.scrollTop - previousTop) > 1
      if (moved) {
        takeOverScroll()
      }
      const nearBottom = !showingEarlier && latest - el.scrollTop < STICKY_THRESHOLD
      // 仅在用户向上滚动时停止跟随底部，布局或内容增高时保持跟随状态。
      if (nearBottom && !readingTurn.current?.follow && (moved || stickyRef.current)) {
        stickyRef.current = true
      } else if (el.scrollTop < scrollTopRef.current) {
        stickyRef.current = false
      }
      scrollTopRef.current = el.scrollTop
      setAtBottom(nearBottom || (stickyRef.current && !!scrollMotion.current))
      if (moved) {
        if (showingEarlier && el.scrollTop > previousTop &&
          latest - el.scrollTop <= HISTORY_PAGE_DISTANCE) {
          nextPage = 'later'
        } else if (visibleStart > 0 && el.scrollTop < previousTop &&
          el.scrollTop <= HISTORY_PAGE_DISTANCE) {
          nextPage = 'earlier'
        } else {
          nextPage = null
        }
        schedulePage()
      }
      // 顶栏渐隐：滚动离开顶部后浮现
      const scrolled = el.scrollTop > 4
      if (scrolled !== scrolledRef.current) {
        scrolledRef.current = scrolled
        onScrolledChange?.(scrolled)
      }
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    el.addEventListener('click', onReadingToggle, true)
    el.addEventListener('animationstart', onGlyphReveal)
    el.addEventListener('wheel', takeOverScroll, { passive: true })
    el.addEventListener('touchstart', onTouchStart, { passive: true })
    el.addEventListener('touchmove', takeOverScroll, { passive: true })
    el.addEventListener('touchend', onTouchEnd, { passive: true })
    el.addEventListener('touchcancel', onTouchEnd, { passive: true })
    // 初始即在顶部（无滚动）时确保顶栏无渐隐
    onScrolledChange?.(el.scrollTop > 4)
    return () => {
      clearTimeout(pageTimer)
      if (revealFrame !== undefined) {
        cancelAnimationFrame(revealFrame)
      }
      el.removeEventListener('scroll', onScroll)
      el.removeEventListener('click', onReadingToggle, true)
      el.removeEventListener('animationstart', onGlyphReveal)
      el.removeEventListener('wheel', takeOverScroll)
      el.removeEventListener('touchstart', onTouchStart)
      el.removeEventListener('touchmove', takeOverScroll)
      el.removeEventListener('touchend', onTouchEnd)
      el.removeEventListener('touchcancel', onTouchEnd)
    }
  }, [cancelScrollMotion, isMobile, syncScroll, onScrolledChange, showingEarlier, pageHistory, visibleStart])

  const latestIndex = allMessages.length - 1
  const uploadRetryId = getUploadRetryId(allMessages, streaming)
  const showJump = messages.length > 0 && (showingEarlier || !atBottom)
  return (
    <div className={styles.container}>
      <div
        ref={scrollRef}
        className={styles.scroll}
        data-testid="message-scroll"
        data-scroll-edge=""
        data-edge-skip={
          visibleStart > 0 ? (showingEarlier ? 'both' : 'top') : showingEarlier ? 'bottom' : undefined
        }
        {...messageActions.triggers}
      >
        <div ref={contentRef} className={styles.column}>
          {visibleStart > 0 ? (
            <button
              type="button"
              className={styles.loadEarlier}
              onClick={() => pageHistory('earlier')}
            >
              {t('loadEarlierMessages', { count: visibleStart })}
            </button>
          ) : null}
          {messages.map((message, index) =>
            message.role === 'user' ? (
              <UserMessage
                key={message.id}
                sessionId={session.id}
                message={message}
                retryUploadId={uploadRetryId}
                onMessageActions={messageActions.openFromButton}
                isFirst={visibleStart + index === 0}
                isLast={visibleStart + index >= latestIndex - 1}
                busy={streaming}
                versions={versions.get(message.id) ?? EMPTY_VERSIONS}
                onSelectVersion={selectVersion}
              />
            ) : (
              <AssistantMessage
                key={message.id}
                sessionId={session.id}
                message={message}
                revealTrace={target === message.id}
                round={rounds?.get(message.id)}
                isLast={visibleStart + index === latestIndex}
                streaming={streaming && !manualCompression && visibleStart + index === latestIndex}
                busy={streaming}
                versions={versions.get(message.id) ?? EMPTY_VERSIONS}
                onSelectVersion={selectVersion}
                onBranchReply={requestBranch}
                onMessageActions={messageActions.openFromButton}
              />
            )
          )}
          {showingEarlier && (
            <button
              type="button"
              className={styles.loadLater}
              onClick={() => pageHistory('later')}
            >
              {t('loadLaterMessages', { count: allMessages.length - visibleEnd })}
            </button>
          )}
          <div ref={readingSpaceRef} aria-hidden="true" />
        </div>
      </div>
      <div className={styles.announcement} data-testid="reply-announcement" role="status" aria-atomic="true">
        {replyAnnouncement?.sessionId === session.id
          ? t('replyAnnouncement', { text: replyAnnouncement.text })
          : ''}
      </div>
      {footer}
      {messageActions.menu}
      {messageActions.selectionControls}
      {branchTarget && <ReplyBranchDialog {...branchTarget} onClose={closeBranch} />}
      {messages.length > 0 && (
        <button
          type="button"
          className={styles.toBottom}
          disabled={!showJump}
          aria-hidden={!showJump}
          data-history-latest={showingEarlier || undefined}
          aria-label={t(showingEarlier ? 'backToLatestMessage' : 'backToBottom')}
          title={t(showingEarlier ? 'backToLatestMessage' : 'backToBottom')}
          onClick={goToBottom}
        >
          <IconChevronDownOutline14 />
          {showingEarlier && <span aria-hidden="true">{t('backToLatestShort')}</span>}
        </button>
      )}
    </div>
  )
}
