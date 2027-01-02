import clsx from 'clsx'
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from 'react'
import { isAgentDesktop } from '../../services/tasks/agentPlatform.js'
import { useTranslate } from '../../i18n/index.js'
import { useAssistantLibrary } from '../../services/assistants/library.js'
import {
  IconChevronRightOutline14,
  IconCloseOutline16,
  IconPanelLeftOutline16,
  IconSearchOutline16,
  IconSettingsOutline16,
  NewChatIcon,
} from '../base/icons.js'
import {
  setSiderCollapsed,
  setSiderOrder,
  useSettings,
  type SiderOrder,
} from '../../services/settings.js'
import { groupSessions, orderSessions } from '../../services/chat/sessionGroups.js'
import {
  historyMissingMessage,
  newChat,
  removeSession,
  retryInitChat,
  useChatStore,
} from '../../services/chat/store.js'
import type { SessionSummary } from '../../services/chat/types.js'
import { historyVaultAvailable, useHistoryVault } from '../../services/chat/historyVault.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { preloadDonateDialog, preloadSettingsDialog } from '../../app/dialogs.js'
import { openSettings, useSettingsDialog } from '../settings/settingsDialogState.js'
import { SupportMark, useDocumentVisible } from '../donate/SupportMark.js'
import { SidebarUpdate } from '../update/Update.js'
import { closeMobileSider } from './mobileSiderState.js'
import { SessionItem } from './SessionItem.js'
import { SessionSearchResults } from './SessionSearchResults.js'
import { SiderOrderPicker } from './SiderOrderPicker.js'
import { useSessionSearch } from './useSessionSearch.js'
import styles from './Sider.module.css'

const historyBatchSize = 80
const mobileHistoryBatchSize = 24

export type SiderListPosition = {
  order: SiderOrder
  scrollTop: number
  visibleCount: number
}

/** 展开的会话侧边栏，移动端放在由手势和系统返回控制的抽屉里。 */
export const Sider = ({
  mobile = false,
  visible = true,
  listPosition,
  donationOpen,
  onDonate,
  onSearchActive,
}: {
  mobile?: boolean
  visible?: boolean
  listPosition: MutableRefObject<SiderListPosition | null>
  donationOpen: boolean
  onDonate: () => void
  onSearchActive?: (active: boolean) => void
}) => {
  const t = useTranslate()
  const sessions = useChatStore((state) => state.sessions)
  const ready = useChatStore((state) => state.ready)
  const initError = useChatStore((state) => state.initError)
  const historyUpgradeBlocked = useChatStore((state) => state.historyUpgradeBlocked)
  const historyMissing = useChatStore((state) => state.historyMissing)
  const historyRecoveryReason = useChatStore((state) => state.historyRecoveryReason)
  const restoringVault = useHistoryVault((state) => state.phase === 'restoring')
  const showRecoveryInMain =
    !mobile && !ready && initError && historyVaultAvailable() &&
    historyRecoveryReason === 'empty-after-known-history'
  const activeId = useChatStore((state) => state.activeId)
  const order = useSettings((state) => state.siderOrder)
  // 排序里的「按类型」依赖 Agent 会话：只有开关开启、或历史里已存在 Agent 会话时才有意义
  const askChatMode = useSettings((state) => state.askChatMode && !isAgentDesktop())
  const hasAgentSessions = useMemo(() => sessions.some((session) => session.mode === 'agent'), [sessions])
  const [now, setNow] = useState(Date.now)
  const [query, setQuery] = useState('')
  const keyword = query.trim()
  const searchingHistory = Boolean(keyword)
  useLayoutEffect(() => {
    onSearchActive?.(searchingHistory)
  }, [onSearchActive, searchingHistory])
  const composing = useRef(false)
  const searchBox = useRef<HTMLDivElement>(null)
  const cancelSearch = () => {
    composing.current = false
    setQuery('')
    searchBox.current?.focus({ preventScroll: true })
  }
  const search = useSessionSearch(sessions, keyword, visible)
  const listRef = useRef<HTMLDivElement>(null)
  const orderChanging = useRef(false)
  const batchSize = mobile ? mobileHistoryBatchSize : historyBatchSize
  const [historyCount, setHistoryCount] = useState(() =>
    listPosition.current?.order === order ? listPosition.current.visibleCount : batchSize
  )
  const [searchCount, setSearchCount] = useState(batchSize)
  const visibleCount = keyword ? searchCount : historyCount
  useLayoutEffect(() => {
    // Search has its own window. Restore the full list before applying its old offset.
    if (listPosition.current?.order !== order) {
      listPosition.current = null
      setHistoryCount(batchSize)
    }
    setSearchCount(batchSize)
    if (listRef.current) {
      listRef.current.scrollTop = keyword ? 0 : listPosition.current?.scrollTop ?? 0
    }
  }, [batchSize, keyword, listPosition, order])
  const ordered = useMemo(() => orderSessions(search.sessions, order), [search.sessions, order])
  const groups = useMemo(
    () => groupSessions(ordered.slice(0, visibleCount), now, t, order),
    [ordered, visibleCount, now, t, order]
  )
  const scrollMeta = useRef({ keyword, order, visibleCount })
  scrollMeta.current = { keyword, order, visibleCount }
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) {
      return
    }
    const update = () => {
      const { scrollTop } = list
      const meta = scrollMeta.current
      if (!meta.keyword) {
        listPosition.current = {
          order: meta.order,
          scrollTop,
          visibleCount: meta.visibleCount,
        }
      }
      const fade = String(list.scrollHeight - scrollTop - list.clientHeight > 3)
      if (list.dataset.fadeMore !== fade) {
        list.dataset.fadeMore = fade
      }
    }
    update()
    const observer = new ResizeObserver(() => {
      // 键盘弹出时，正在改名的行可能落在缩短后的列表下方。
      const active = document.activeElement
      if (active instanceof HTMLInputElement && list.contains(active)) {
        active.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      }
      update()
    })
    observer.observe(list)
    if (list.firstElementChild) {
      observer.observe(list.firstElementChild)
    }
    list.addEventListener('scroll', update, { passive: true })
    return () => {
      observer.disconnect()
      list.removeEventListener('scroll', update)
    }
  }, [listPosition])
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) {
      return
    }
    if (!keyword) {
      listPosition.current = { order, scrollTop: list.scrollTop, visibleCount }
    }
    const fade = String(list.scrollHeight - list.scrollTop - list.clientHeight > 3)
    if (list.dataset.fadeMore !== fade) {
      list.dataset.fadeMore = fade
    }
  }, [groups, keyword, listPosition, order, visibleCount])
  const changeOrder = (next: SiderOrder) => {
    if (next === order) {
      return
    }
    orderChanging.current = true
    setSiderOrder(next)
  }
  useLayoutEffect(() => {
    const list = listRef.current
    const changed = orderChanging.current
    orderChanging.current = false
    if (!changed || !list?.animate || document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return undefined
    }
    // Rows can cross entire groups. Keep the hit targets at their final positions.
    const animation = list.animate([{ opacity: 0.68 }, { opacity: 1 }], {
      duration: 155,
      easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
    })
    return () => animation.cancel()
  }, [order])
  const showMore = () => {
    const update = keyword ? setSearchCount : setHistoryCount
    update((count) => Math.min(count + batchSize, ordered.length))
  }
  const [deleting, setDeleting] = useState<SessionSummary | null>(null)
  const [deletePending, setDeletePending] = useState(false)
  const [deleteLinkedMemory, setDeleteLinkedMemory] = useState(false)
  const requestDelete = useCallback((session: SessionSummary) => {
    setDeleteLinkedMemory(false)
    setDeleting(session)
  }, [])
  const hasLinkedMemory = useAssistantLibrary(({ data }) =>
    Boolean(deleting && data.memories.some((note) => note.source?.sessionId === deleting.id))
  )
  const settingsOpen = useSettingsDialog((state) => state.open)
  const documentVisible = useDocumentVisible()

  useEffect(() => {
    if (!visible) {
      return
    }
    let timer: ReturnType<typeof setTimeout>
    const refresh = () => {
      clearTimeout(timer)
      const time = Date.now()
      setNow(time)
      const midnight = new Date(time).setHours(24, 0, 0, 0)
      timer = setTimeout(refresh, midnight - time)
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refresh()
      }
    }
    refresh()
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('focus', refresh)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('focus', refresh)
    }
  }, [visible])

  return (
    <div
      className={clsx(styles.sider, mobile && styles.mobile)}
      data-sider-viewport={mobile ? undefined : ''}
    >
      <header className={styles.top} data-testid="sider-header">
        {!mobile && (
          <IconButton
            size="m"
            hitArea
            icon={<IconPanelLeftOutline16 />}
            tooltip={t('collapseSiderbarButton')}
            tooltipPlacement="bottom"
            onClick={() => setSiderCollapsed(true)}
          />
        )}
        <div className={styles.appName}>{t('appName')}</div>
        <SidebarUpdate />
      </header>
      <div className={styles.quickActions} data-testid="sider-quick-actions">
        <div className={styles.searchBox} ref={searchBox} tabIndex={-1}>
          <label className={styles.searchField}>
            <span className={styles.searchIcon} aria-hidden="true">
              <IconSearchOutline16 />
            </span>
            <input
              className={styles.searchInput}
              type="search"
              data-sider-search=""
              aria-label={t('siderSearchPlaceholder')}
              placeholder={t('siderSearchShort')}
              enterKeyHint="search"
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
              onCompositionStart={() => (composing.current = true)}
              onCompositionEnd={(event) => {
                if (composing.current) {
                  composing.current = false
                  setQuery(event.currentTarget.value)
                }
              }}
              onKeyDown={(event) => {
                if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) {
                  return
                }
                if (event.key === 'Enter') {
                  event.currentTarget.blur()
                } else if (event.key === 'Escape' && query) {
                  event.preventDefault()
                  cancelSearch()
                }
              }}
            />
          </label>
          {query && (
            <button
              type="button"
              className={styles.searchCancel}
              aria-label={t('siderSearchCancel')}
              title={t('siderSearchCancel')}
              onMouseDown={(event) => event.preventDefault()}
              onClick={cancelSearch}
            >
              <span aria-hidden="true">
                <IconCloseOutline16 />
              </span>
            </button>
          )}
        </div>
        <button
          type="button"
          className={styles.newChat}
          aria-label={t('newChat')}
          title={t('newChat')}
          data-chat-mode-anchor
          onClick={(event) => {
            newChat(event.currentTarget)
            if (!useChatStore.getState().chatModePrompt) {
              closeMobileSider()
            }
          }}
        >
          <span className={styles.newChatIcon} aria-hidden="true">
            <NewChatIcon />
          </span>
          <span>{t('siderNewChat')}</span>
        </button>
      </div>
      {ready && sessions.length > 0 && (askChatMode || hasAgentSessions) && (
        <div className={styles.historyToolbar}>
          <SiderOrderPicker order={order} onChange={changeOrder} />
        </div>
      )}
      <div className={styles.listWrap}>
        <div
          ref={listRef}
          className={styles.list}
          data-testid="sider-list"
          data-scroll-edge=""
          data-edge-skip={visibleCount < ordered.length ? 'bottom' : undefined}
          onScroll={(event) => {
            const node = event.currentTarget
            if (
              node.scrollHeight - node.scrollTop - node.clientHeight < 200 &&
              visibleCount < ordered.length
            ) {
              showMore()
            }
          }}
        >
          <div data-scroll-edge-content="">
            {(!ready || historyMissing) && !showRecoveryInMain && (
              <div className={styles.historyStatus} role="status">
                <p>
                  {t(
                    restoringVault
                      ? 'historyRestoreTitle'
                      : historyMissing
                      ? historyMissingMessage(historyRecoveryReason)
                      : initError
                        ? historyUpgradeBlocked
                          ? 'historyUpgradeBlocked'
                          : 'historyStartupReadUnavailable'
                        : 'sessionLoading'
                  )}
                </p>
                {(initError || historyMissing) && !restoringVault && (
                  <Button
                    variant="outlined"
                    size="m"
                    onClick={() => void retryInitChat()}
                  >
                    {t('retry')}
                  </Button>
                )}
              </div>
            )}
            {ready && !historyMissing && groups.length === 0 && !search.searching && !search.failed && (
              <p className={styles.emptyList} role="status">
                {t(keyword ? 'siderEmptySearch' : 'siderEmptyHistory')}
              </p>
            )}
            {groups.map((group) => (
              <section key={group.key} className={styles.section} data-session-group={group.key}>
                <h2 className={styles.sectionHeader}>{group.label}</h2>
                {group.sessions.map((session) => {
                  const matches = search.matches?.get(session.id)
                  return (
                    <Fragment key={session.id}>
                      <SessionItem
                        session={session}
                        active={session.id === activeId}
                        onDelete={requestDelete}
                      />
                      {matches && (
                        <SessionSearchResults
                          key={[keyword, session.updatedAt].join(':')}
                          sessionId={session.id}
                          matches={matches}
                          readPage={search.readPage}
                        />
                      )}
                    </Fragment>
                  )
                })}
              </section>
            ))}
            {visibleCount < ordered.length && (
              <button type="button" className={styles.showMore} onClick={showMore}>
                {t('sessionShowMore')}
              </button>
            )}
            {search.searching && (
              <p className={styles.emptyList} role="status">{t('siderSearching')}</p>
            )}
            {search.failed && !search.searching && (
              <>
                <p className={styles.emptyList} role="status">{t('siderSearchFailed')}</p>
                <button type="button" className={styles.showMore} onClick={search.retry}>
                  {t('siderSearchRetry')}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
      <div className={styles.bottom} data-testid="sider-footer">
        <button
          type="button"
          className={clsx(styles.settings, styles.support)}
          data-support-motion={
            visible && documentVisible && !donationOpen && !settingsOpen && !deleting ? '' : undefined
          }
          onPointerEnter={preloadDonateDialog}
          onPointerDown={preloadDonateDialog}
          onFocus={preloadDonateDialog}
          onClick={onDonate}
          aria-label={t('donateTitle')}
        >
          <span className={clsx(styles.settingsIcon, styles.donateHeart)}>
            <SupportMark />
          </span>
          <span className={styles.settingsLabel} aria-hidden="true">
            <span>{t('siderSupportTitle')}</span>
            <span>{t('donateSmallTip')}</span>
            <span>{t('donateSupport')}</span>
          </span>
          <span aria-hidden className={styles.supportArrow}>
            <IconChevronRightOutline14 />
          </span>
        </button>
        <button
          type="button"
          className={clsx(styles.settings, styles.settingsOnly)}
          aria-label={t('settings')}
          title={t('settings')}
          onPointerEnter={preloadSettingsDialog}
          onPointerDown={preloadSettingsDialog}
          onFocus={preloadSettingsDialog}
          onClick={() => openSettings()}
        >
          <span className={styles.settingsIcon} aria-hidden="true">
            <IconSettingsOutline16 />
          </span>
        </button>
      </div>
      {deleting ? (
        <Modal
          title={t('deleteSessionModalContentTitle')}
          onClose={() => {
            if (!deletePending) {
              setDeleting(null)
            }
          }}
          footer={
            <>
              <Button variant="outlined" disabled={deletePending} onClick={() => setDeleting(null)}>
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                disabled={deletePending}
                onClick={async () => {
                  setDeletePending(true)
                  try {
                    if (
                      await removeSession(deleting.id, {
                        deleteLinkedMemory: hasLinkedMemory && deleteLinkedMemory,
                      })
                    ) {
                      setDeleting(null)
                    } else {
                      showToast({ key: 'sessionDeleteFailed', type: 'error' })
                    }
                  } finally {
                    setDeletePending(false)
                  }
                }}
              >
                {t('delete')}
              </Button>
            </>
          }
        >
          {t(historyVaultAvailable() ? 'historyVaultDeleteSession' : 'deleteSessionWithFilesDescription')}
          {hasLinkedMemory && (
            <label className={styles.deleteMemory}>
              <input
                type="checkbox"
                checked={deleteLinkedMemory}
                disabled={deletePending}
                onChange={(event) => setDeleteLinkedMemory(event.currentTarget.checked)}
              />
              <span>{t('assistantDeleteLinkedMemory')}</span>
            </label>
          )}
        </Modal>
      ) : null}
    </div>
  )
}
