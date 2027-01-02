import { bindAutomaticSync } from '../services/sync/automatic.js'
import { useStorageHeadroom, watchStorageHeadroom } from '../services/storageHeadroom.js'
import { useHistoryMigration } from '../services/chat/historyMigration.js'
import { closeImageViewer, useImageViewer } from '../components/messages/imageViewerState.js'
import { MemoryDialogs } from '../components/settings/MemoryDialogs.js'
import { CustomCompressionHost } from '../components/messages/CustomCompressionModal.js'
import { LazyBoundary } from '../components/base/LazyBoundary.js'
import {
  AgentGoalDialog,
  AuthorNote,
  DonateDialog,
  ImageViewer,
  Onboarding,
  RoleVoiceIntro,
  SearchPanel,
  SettingsDialog,
  ThemeIntro,
  UsageMilestoneDialog,
  preloadSearchPanel,
  preloadSettingsDialog,
} from './dialogs.js'
import { onInterruptedImport, releaseBackupImportSource, type InterruptedImport } from '../services/saveBackup.js'
import { refreshAssistantLibrary } from '../services/assistants/library.js'
import {
  handleSettingsBack,
  hasSettingsOpen,
  openSettings,
  useSettingsDialog,
} from '../components/settings/settingsDialogState.js'
import { Toast } from '../components/base/Toast.js'
import { showToast } from '../components/base/toastState.js'
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Capacitor,
  registerPlugin,
  SystemBars,
  SystemBarsStyle,
  SystemBarType,
} from '@capacitor/core'
import { App as CapacitorApp } from '@capacitor/app'
import { useTranslate } from '../i18n/index.js'
import { useSettings, usesDarkPalette } from '../services/settings.js'
import { Appearance } from '../services/appIcon.js'
import {
  onReminderTarget,
  reminderTarget,
  workspaceDeviceFiles,
} from '../services/tasks/workspacePlatform.js'
import { setScreenTimeChat } from '../services/screenTime.js'
import { bindNativeGoalActivity, reportViewedConversation } from '../services/tasks/goalBridge.js'
import { useScreenTimeMilestones } from '../services/screenTimeMilestones.js'
import { useAutomaticScreenTimeMilestones } from './useScreenTimeMilestones.js'
import { useTheme } from './theme.js'
import { prepareNativeAppearance, type NativeAppearance } from './nativeAppearance.js'
import { useAppShortcuts } from './useAppShortcuts.js'
import { useStartupGuidance, useStartupPermissions } from './useStartupGuidance.js'
import { installWebBack, registerWebBack } from './webBack.js'
import { logEvent } from '../services/diagnostics/log.js'
import { useIsMobile, useMobileViewport, usePreventPageScroll } from './viewport.js'
import {
  bindChatPersistence,
  dismissAgentGoal,
  historyMissingMessage,
  initChat,
  removeSession,
  retryInitChat,
  returnToWelcome,
  selectSession,
  useChatStore,
} from '../services/chat/store.js'
import { closeSearchPanel, useSearchPanel } from '../components/search/searchPanelState.js'
import { closeTopModal, Modal } from '../components/base/Modal.js'
import { closeTransientPanel } from '../components/base/transientPanel.js'
import { SessionView } from '../components/session/SessionView.js'
import { ChatModeDialog } from '../components/session/ChatModeDialog.js'
import { MobileHeader } from '../components/session/MobileHeader.js'
import { Welcome } from '../components/session/Welcome.js'
import { onUploadNotice } from '../services/attachments.js'
import { Button } from '../components/base/Button.js'
import { stopReadAloud } from '../services/speech/readAloud.js'
import { CollapsedSider } from '../components/sider/CollapsedSider.js'
import { closeMobileSider, useMobileSider } from '../components/sider/mobileSiderState.js'
import { Sider, type SiderListPosition } from '../components/sider/Sider.js'
import { MobileSider } from '../components/sider/MobileSider.js'
import { useSiderGesture } from '../components/sider/useSiderGesture.js'
import styles from './App.module.css'
import { bindEdgeFeedback } from './edgeFeedback.js'
import { ChatSaveNotice } from './ChatSaveNotice.js'
import {
  HistoryRestoreProgress,
  HistoryMigrationProgress,
  HistoryStartupState,
  HistoryVaultOutcome,
  type HistoryVaultResult,
} from '../components/session/HistoryVaultRecovery.js'
import { historyVaultAvailable, useHistoryVault } from '../services/chat/historyVault.js'

/** 字体大小原生插件（Android WebView textZoom） */
const FontScale = registerPlugin<{ setFontScale(options: { scale: number }): Promise<void> }>(
  'FontScale'
)

const StableSider = memo(Sider)
const ActiveConversation = memo(function ActiveConversation({ id, streaming, siderCollapsed }: {
  id: string; streaming: boolean; siderCollapsed: boolean
}) {
  const session = useChatStore((state) => state.sessionCache[id])
  return session ? <SessionView session={session} streaming={streaming} siderCollapsed={siderCollapsed} /> : null
})

export const App = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const locale = useSettings((state) => state.locale)
  // 移动端侧边栏以独立抽屉管理开合状态
  const siderCollapsed = useSettings((state) => state.siderCollapsed) && !isMobile
  const siderListPosition = useRef<SiderListPosition | null>(null)
  const ready = useChatStore((state) => state.ready)
  const startupHistoryCheck = useChatStore((state) => state.startupHistoryCheck)
  useEffect(() => {
    if (!ready || !workspaceDeviceFiles()) {
      return
    }
    let live = true
    const visit = ({ sessionId }: { sessionId?: string }) => {
      if (live && sessionId) {
        selectSession(sessionId)
      }
    }
    void reminderTarget()
      .then(visit)
      .catch(() => {})
    const listener = onReminderTarget(visit)
    return () => {
      live = false
      void listener.then((current) => current.remove()).catch(() => {})
    }
  }, [ready])
  const [donationOpen, setDonationOpen] = useState(false)
  const [donationFullscreen, setDonationFullscreen] = useState(false)
  const [authorNoteFromDonation, setAuthorNoteFromDonation] = useState(false)
  const openDonation = useCallback(() => setDonationOpen(true), [])
  const milestone = useScreenTimeMilestones((state) => state.playing)
  const initError = useChatStore((state) => state.initError)
  const historyUpgradeBlocked = useChatStore((state) => state.historyUpgradeBlocked)
  const historyMissing = useChatStore((state) => state.historyMissing)
  const historyRecoveryReason = useChatStore((state) => state.historyRecoveryReason)
  const historyMayStartFresh = useChatStore((state) => state.historyMayStartFresh)
  const [vaultResult, setVaultResult] = useState<HistoryVaultResult>()
  const [unreadableDelete, setUnreadableDelete] = useState<string | null>(null)
  const restoringVault = useHistoryVault((state) => state.phase === 'restoring')
  const canUseVault = historyVaultAvailable()
  const saveError = useChatStore((state) => Object.keys(state.sessionSaveErrors).length > 0)
  const lowStorage = useStorageHeadroom(({ sample }) => !!sample && sample.storageFreeBytes < sample.reserveBytes)
  const migration = useHistoryMigration()
  const storageBusy = !ready && (migration.phase === 'copying' || migration.awaitingRestore || restoringVault)
  const importingHistory = useChatStore((state) => state.importingHistory)
  const loadedChatId = useChatStore((state) =>
    state.activeId !== null && Object.hasOwn(state.sessionCache, state.activeId)
      ? state.activeId
      : null
  )
  const sessionLoadError = useChatStore((state) =>
    state.activeId === null ? false : state.sessionLoadErrors[state.activeId] === true
  )
  const fontScale = useSettings((state) => state.fontScale)
  const frameRef = useMobileViewport(true, Capacitor.getPlatform() === 'android' ? 1 : fontScale)
  const siderOpen = useMobileSider((state) => state.open) && isMobile
  const settingsOpen = useSettingsDialog((state) => state.open)
  const [interruptedImport, setInterruptedImport] = useState<InterruptedImport>()
  const [settingsMounted, setSettingsMounted] = useState(false)
  useEffect(
    () =>
      onInterruptedImport((value) => {
        setInterruptedImport(value)
        setSettingsMounted(true)
      }),
    []
  )
  useEffect(() => {
    if (settingsOpen) {
      setSettingsMounted(true)
    }
  }, [settingsOpen])
  const searchOpen = useSearchPanel((state) => state.entry !== null)
  const agentGoalOpen = useChatStore((state) => state.agentGoalPrompt !== null)
  const previewImage = useImageViewer((state) => state.image)
  useSiderGesture(frameRef, isMobile && !storageBusy)
  const streaming = useChatStore((state) =>
    state.activeId === null ? false : Object.hasOwn(state.streaming, state.activeId)
  )
  const activeId = useChatStore((state) => state.activeId)
  const hasStreaming = useChatStore((state) => Object.keys(state.streaming).length > 0)
  const startupReady =
    ready &&
    startupHistoryCheck !== 'checking' &&
    migration.phase !== 'copying' &&
    !migration.awaitingRestore &&
    (activeId === null || loadedChatId !== null) &&
    !initError &&
    !sessionLoadError &&
    !historyMissing &&
    !restoringVault &&
    !importingHistory
  const startupBlocked =
    hasStreaming ||
    siderOpen ||
    settingsOpen ||
    searchOpen ||
    donationOpen ||
    !!previewImage ||
    !!vaultResult ||
    unreadableDelete !== null ||
    saveError
  const historyNeedsAttention =
    initError ||
    historyMissing ||
    restoringVault ||
    migration.awaitingRestore ||
    migration.phase === 'legacy' ||
    migration.phase === 'blocked' ||
    startupHistoryCheck === 'attention'
  const guidance = useStartupGuidance(
    startupReady,
    startupBlocked || milestone !== null,
    historyNeedsAttention
  )
  const { onboarding, intro } = guidance
  const authorNoteAtStartup = intro === 'author-note'
  const authorNoteOpen = authorNoteAtStartup || authorNoteFromDonation
  const idleAfterGuidance = startupReady && !startupBlocked && !guidance.pending
  const recoveredNotice = useHistoryVault((state) => state.recoveredNotice)
  useEffect(() => {
    if (recoveredNotice && idleAfterGuidance && milestone === null) {
      showToast(recoveredNotice)
      useHistoryVault.setState({ recoveredNotice: undefined })
    }
  }, [recoveredNotice, idleAfterGuidance, milestone])
  useAutomaticScreenTimeMilestones(idleAfterGuidance && activeId === null && !guidance.recoveredOnLaunch)
  useStartupPermissions(idleAfterGuidance && milestone === null, !guidance.recoveredOnLaunch)
  useAppShortcuts(
    ready && !onboarding && !intro && !donationOpen && milestone === null && !previewImage,
    isMobile,
    locale
  )
  const visibleChat =
    ready &&
    !importingHistory &&
    !sessionLoadError &&
    !siderOpen &&
    !settingsOpen &&
    !donationOpen &&
    !onboarding &&
    !intro
      ? loadedChatId
      : null

  useLayoutEffect(() => setScreenTimeChat(visibleChat), [visibleChat])
  useEffect(bindNativeGoalActivity, [])
  useEffect(() => reportViewedConversation(visibleChat), [visibleChat])

  usePreventPageScroll(isMobile || Capacitor.getPlatform() === 'android')
  useEffect(bindEdgeFeedback, [])

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  // 字体大小：Android 用原生 textZoom（只缩放文字，不改布局）；网页预览用 #root 等比缩放
  useEffect(() => {
    if (Capacitor.getPlatform() === 'android') {
      document.documentElement.style.setProperty('--fs-ui-scale', '1')
      void FontScale.setFontScale({ scale: fontScale }).catch(() => {})
      return
    }
    document.documentElement.style.setProperty('--fs-ui-scale', String(fontScale))
  }, [fontScale])

  // 文件数、存储空间达到上限时，附件上只显示「上传失败」，原因用 toast 说明
  useEffect(() => onUploadNotice(showToast), [])
  useEffect(bindChatPersistence, [])
  useEffect(watchStorageHeadroom, [])
  useEffect(() => {
    if (ready && !historyMissing && !initError && !restoringVault && !onboarding && !intro) {
      return bindAutomaticSync()
    }
    return undefined
  }, [ready, historyMissing, initError, restoringVault, onboarding, intro])
  useEffect(() => {
    void refreshAssistantLibrary()
  }, [])

  // 首屏就绪后利用浏览器空闲时间预热高频弹窗代码块，消除首次点击设置/搜索时的等待延迟。
  useEffect(() => {
    if (!ready || storageBusy) {
      return
    }
    const warm = () => {
      preloadSettingsDialog()
      preloadSearchPanel()
    }
    const ric = (window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
      cancelIdleCallback?: (id: number) => void
    }).requestIdleCallback
    const cic = (window as Window & { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback
    if (ric && cic) {
      const id = ric(warm, { timeout: 600 })
      return () => cic(id)
    }
    const timer = window.setTimeout(warm, 220)
    return () => window.clearTimeout(timer)
  }, [ready, storageBusy])

  // 搜索结果面板只属于当前会话
  useEffect(closeSearchPanel, [activeId])
  useEffect(() => {
    const onHidden = () => {
      if (document.visibilityState === 'hidden') {
        stopReadAloud()
      }
    }
    document.addEventListener('visibilitychange', onHidden)
    return () => document.removeEventListener('visibilitychange', onHidden)
  }, [])
  // 移动端选中会话、切换布局后收起抽屉
  useEffect(closeMobileSider, [activeId, isMobile])

  useEffect(() => {
    void initChat()
  }, [])

  // 系统栏图标跟随当前覆盖层。应用配色单独持久化，打开弹窗时无需重设。
  const theme = useTheme()
  const themeStyle = useSettings((state) => state.fsTheme)
  const followSystem = useSettings((state) => state.themePreference === 'system' && !usesDarkPalette(state.fsTheme))
  const nativeTheme = useRef<NativeAppearance>()
  const appDark = theme === 'dark'
  const darkMilestone = milestone !== null && milestone > 100
  const darkStatus = appDark || !!previewImage || (darkMilestone && !donationFullscreen && !authorNoteOpen)
  const darkNavigation = appDark || !!previewImage || (darkMilestone && !donationOpen && !authorNoteOpen)
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) {
      return
    }
    let stale = false
    const android = Capacitor.getPlatform() === 'android'
    const syncBars = async () => {
      if (android) {
        const key = themeStyle + ':' + appDark + ':' + followSystem
        await prepareNativeAppearance(nativeTheme, key, () =>
          Appearance.setTheme({ dark: appDark, style: themeStyle, followSystem })
        )
      }
      if (stale) {
        return
      }
      await SystemBars.setStyle({
        style: darkStatus ? SystemBarsStyle.Dark : SystemBarsStyle.Light,
        bar: SystemBarType.StatusBar,
      }).catch(() => {})
      if (stale) {
        return
      }
      await SystemBars.setStyle({
        style: darkNavigation ? SystemBarsStyle.Dark : SystemBarsStyle.Light,
        bar: SystemBarType.NavigationBar,
      })
    }
    void syncBars().catch(() => {})
    // A configuration change or IME transition can restore the activity theme,
    // while a preview or other overlay still owns the current bar appearance.
    let scheduled = 0
    const refresh = () => {
      if (scheduled || document.hidden || stale) { return }
      scheduled = requestAnimationFrame(() => {
        scheduled = 0
        if (!stale && !document.hidden) { void syncBars().catch(() => {}) }
      })
    }
    const root = document.documentElement
    const ime = android ? new MutationObserver(() => {
      if (!root.hasAttribute('data-ime-open')) { refresh() }
    }) : undefined
    if (android) {
      ime?.observe(root, { attributes: true, attributeFilter: ['data-ime-open'] })
      window.addEventListener('freeseek:native-foreground', refresh)
      screen.orientation?.addEventListener('change', refresh)
    }
    return () => {
      stale = true
      ime?.disconnect()
      cancelAnimationFrame(scheduled)
      if (android) {
        window.removeEventListener('freeseek:native-foreground', refresh)
        screen.orientation?.removeEventListener('change', refresh)
      }
    }
  }, [appDark, darkStatus, darkNavigation, themeStyle, followSystem])

  // Android 返回键：设置/弹窗 → 搜索面板 → 侧边抽屉 → 退出确认（双击），不吞掉任务栈返回
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) {
      return
    }
    let lastBack = 0
    const subscription = CapacitorApp.addListener('backButton', () => {
      if (closeTransientPanel() || closeTopModal() || handleSettingsBack()) {
        return
      }
      if (useSearchPanel.getState().entry !== null) {
        closeSearchPanel()
        return
      }
      if (useMobileSider.getState().open) {
        closeMobileSider()
        return
      }
      // 2. 在会话页按返回：回到欢迎页（官方 App 行为），而不是退出
      if (useChatStore.getState().activeId !== null) {
        returnToWelcome()
        return
      }
      // 3. 已在欢迎页：2 秒内再按一次才退出，避免误触直接回桌面
      const now = Date.now()
      if (now - lastBack < 2000) {
        void CapacitorApp.exitApp()
        return
      }
      lastBack = now
      showToast({ key: 'pressBackAgainToExit' })
    })
    return () => {
      void subscription.then((handle) => handle.remove())
    }
  }, [])

  // 网页版/PWA 的系统返回：浏览器的历史后退先交给应用内的层级，都关完才退出。
  useEffect(() => {
    if (Capacitor.isNativePlatform()) {
      return
    }
    // iOS 主屏幕 PWA 没有返回键，只有左边缘右滑：那是 Safari 的历史后退，滑动时 iOS 会画上
    // 一条记录的快照，守卫记录没渲染过，画出来就是白屏。所以这类环境完全不压历史记录，
    // 手势无事可做，层级改用设置页的 ‹ 和弹窗的 × 关闭。
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
    const homeScreenPwa = ios && (
      (navigator as Navigator & { standalone?: boolean }).standalone === true ||
      window.matchMedia('(display-mode: standalone)').matches
    )
    installWebBack(
      () => showToast({ key: 'pressBackAgainToExit' }),
      homeScreenPwa ? 'stay' : 'exit',
      !homeScreenPwa
    )
    return registerWebBack(() => {
      logEvent('app', 'web-back-state', {
        settings: hasSettingsOpen(),
        sider: useMobileSider.getState().open,
        search: useSearchPanel.getState().entry !== null,
        session: useChatStore.getState().activeId !== null,
      })
      if (closeTransientPanel() || closeTopModal() || handleSettingsBack()) {
        return true
      }
      if (useSearchPanel.getState().entry !== null) {
        closeSearchPanel()
        return true
      }
      if (useMobileSider.getState().open) {
        closeMobileSider()
        return true
      }
      if (useChatStore.getState().activeId !== null) {
        returnToWelcome()
        return true
      }
      return false
    })
  }, [])

  return (
    <>
      <div
        ref={frameRef}
        className={styles.frame}
        data-fs-app-frame=""
        data-sider-open={siderOpen ? '' : undefined}
      >
        {isMobile ? (
          <MobileSider
            listPosition={siderListPosition}
            donationOpen={donationOpen}
            onDonate={openDonation}
          />
        ) : siderCollapsed ? null : (
          <StableSider listPosition={siderListPosition} donationOpen={donationOpen} onDonate={openDonation} />
        )}
        <main className={styles.main} aria-hidden={siderOpen || undefined}>
          {ready && restoringVault && !migration.awaitingRestore ? (
            <section className={styles.historyNotice} aria-label={t('historyRestoreTitle')}>
              <HistoryRestoreProgress compact />
            </section>
          ) : !restoringVault && saveError ? <ChatSaveNotice /> : (lowStorage || migration.phase === 'legacy') && ready &&
            !historyMissing && !importingHistory && !initError && !onboarding && !intro ? (
            <section className={styles.historyNotice} role="status" data-testid="chat-storage-low">
              <span>{t(migration.phase === 'legacy'
                ? migration.lowSpace ? 'historyMigrationSpace' : 'historyMigrationDeferred'
                : 'historyLowStorage')}</span>
            </section>
          ) : null}
          <div className={styles.content}>
            {siderCollapsed ? <CollapsedSider /> : null}
            {!ready || (activeId !== null && loadedChatId === null) ? (
              <div className={styles.loadingView}>
                {isMobile && !storageBusy ? <MobileHeader /> : null}
                <div className={styles.loadingState}>
                  {!ready && migration.awaitingRestore ? (
                    <HistoryRestoreProgress startup />
                  ) : !ready && migration.phase === 'copying' ? (
                    <HistoryMigrationProgress />
                  ) : !ready && (initError || restoringVault) ? (
                    <HistoryStartupState
                      message={migration.phase === 'blocked'
                        ? migration.lowSpace ? 'historyMigrationBlockedSpace' : 'historyMigrationBlocked'
                        : historyMissing ? historyMissingMessage(historyRecoveryReason) :
                        historyUpgradeBlocked ? 'historyUpgradeBlocked' : 'historyStartupReadUnavailable'}
                      native={canUseVault} offerRestore={historyRecoveryReason === 'empty-after-known-history'}
                      disabled={importingHistory} allowFresh={historyMayStartFresh}
                      onRetry={() => void retryInitChat()} onSettings={() => openSettings('data')}
                      onFresh={() => void initChat(true)} onResult={setVaultResult}
                    />
                  ) : ready && activeId !== null && sessionLoadError ? (
                    <>
                      <span role="status">{t('sessionLoadFailed')}</span>
                      <Button variant="outlined" size="m" onClick={() => selectSession(activeId)}>{t('retry')}</Button>
                      <button className={styles.secondaryAction} type="button" onClick={() => setUnreadableDelete(activeId)}>
                        {t(canUseVault ? 'historyVaultDeleteUnreadable' : 'sessionLoadDelete')}
                      </button>
                    </>
                  ) : <span role="status" className={styles.loadingHint}>{t('sessionLoading')}</span>}
                </div>
              </div>
            ) : loadedChatId !== null ? (
              <ActiveConversation id={loadedChatId} streaming={streaming} siderCollapsed={siderCollapsed} />
            ) : (
              <Welcome
                motionActive={
                  !siderOpen &&
                  !settingsOpen &&
                  !donationOpen &&
                  !onboarding &&
                  !intro &&
                  milestone === null
                }
              />
            )}
          </div>
        </main>
        {searchOpen && (
          <LazyBoundary name="search" onDismiss={closeSearchPanel}>
            <SearchPanel />
          </LazyBoundary>
        )}
      </div>
      {authorNoteAtStartup && (
        <LazyBoundary name="author-note" onDismiss={guidance.deferIntro}>
          <AuthorNote
            covered={donationOpen}
            onClose={() => guidance.finishIntro('author-note')}
            onDonate={openDonation}
          />
        </LazyBoundary>
      )}
      {milestone !== null && (
        <LazyBoundary
          name="milestone"
          onDismiss={() => useScreenTimeMilestones.setState({ playing: null })}
        >
          <UsageMilestoneDialog hours={milestone} covered={donationOpen} onDonate={openDonation} />
        </LazyBoundary>
      )}
      {donationOpen && (
        <LazyBoundary
          name="donate"
          onDismiss={() => {
            setDonationFullscreen(false)
            setDonationOpen(false)
          }}
        >
          <DonateDialog
            onAuthorNote={() => {
              if (authorNoteAtStartup) {
                closeTopModal()
              } else {
                logEvent('app', 'onboarding.author-note.opened', { source: 'donation' })
                setAuthorNoteFromDonation(true)
              }
            }}
            onFullscreenChange={setDonationFullscreen}
            onClose={() => {
              setDonationFullscreen(false)
              setDonationOpen(false)
            }}
          />
        </LazyBoundary>
      )}
      {authorNoteFromDonation && (
        <LazyBoundary name="author-note" onDismiss={() => setAuthorNoteFromDonation(false)}>
          <AuthorNote onClose={() => {
            setAuthorNoteFromDonation(false)
            guidance.finishIntro('author-note')
          }} />
        </LazyBoundary>
      )}
      {(settingsOpen || settingsMounted) && (
        <LazyBoundary
          name="settings"
          onDismiss={() => {
            setSettingsMounted(false)
            useSettingsDialog.setState({ open: false, closing: false })
            if (interruptedImport) {
              releaseBackupImportSource(interruptedImport.selection)
            }
            setInterruptedImport(undefined)
          }}
        >
          <SettingsDialog
            onVaultResult={setVaultResult}
            interrupted={interruptedImport}
            onDismissInterrupted={() => setInterruptedImport(undefined)}
          />
        </LazyBoundary>
      )}
      {vaultResult && <HistoryVaultOutcome result={vaultResult} close={() => setVaultResult(undefined)} />}
      {unreadableDelete !== null && unreadableDelete === activeId && sessionLoadError && (
        <Modal centered title={t('deleteSessionModalContentTitle')} onClose={() => setUnreadableDelete(null)}
          footer={<>
            <Button variant="outlined" onClick={() => setUnreadableDelete(null)}>{t('cancel')}</Button>
            <Button variant="danger" onClick={() => {
              setUnreadableDelete(null)
              void removeSession(unreadableDelete).then(ok => {
                if (!ok) {
                  showToast({ key: 'sessionDeleteFailed', type: 'error' })
                }
              })
            }}>{t('delete')}</Button>
          </>}>
          {t(canUseVault ? 'historyVaultDeleteSession' : 'deleteSessionWithFilesDescription')}
        </Modal>
      )}
      {/* Memory consent must remain available even if an optional chunk fails. */}
      <MemoryDialogs />
      <CustomCompressionHost />
      <ChatModeDialog />
      {agentGoalOpen && (
        <LazyBoundary name="agent-goal" onDismiss={dismissAgentGoal}>
          <AgentGoalDialog />
        </LazyBoundary>
      )}
      {onboarding ? (
        <LazyBoundary name="onboarding" onDismiss={guidance.finishOnboarding}>
          <Onboarding
            initial={onboarding}
            hasExistingContent={guidance.hasExistingContent}
            onDone={guidance.finishOnboarding}
          />
        </LazyBoundary>
      ) : null}
      {intro === 'themes' && (
        <LazyBoundary name="theme-intro" onDismiss={guidance.deferIntro}>
          <ThemeIntro onDone={() => guidance.finishIntro('themes')} />
        </LazyBoundary>
      )}
      {intro === 'role-voice' && (
        <LazyBoundary name="role-voice-intro" onDismiss={guidance.deferIntro}>
          <RoleVoiceIntro onDone={() => guidance.finishIntro('role-voice')} />
        </LazyBoundary>
      )}
      {previewImage && (
        <LazyBoundary name="image-viewer" onDismiss={closeImageViewer}>
          <ImageViewer image={previewImage} />
        </LazyBoundary>
      )}
      <Toast />
    </>
  )
}
