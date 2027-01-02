import { create } from 'zustand'
import { hasChatConnection, modelsInProfile, useProviders, type ModelSelection } from '../../services/providers.js'
import { logEvent } from '../../services/diagnostics/log.js'

/** 设置页路由：一级目录与各二级页面 */
export type SettingsPageId =
  | 'home'
  | 'account'
  | 'providers'
  | 'providerCatalog'
  | 'providerAccess'
  | 'providerConnection'
  | 'providerModels'
  | 'providerModel'
  | 'providerSearch'
  | 'providerSpeech'
  | 'chat'
  | 'chatSpeech'
  | 'plainSpeech'
  | 'personas'
  | 'personaEdit'
  | 'assistantSettings'
  | 'memories'
  | 'memoryDetails'
  | 'memorySuggestions'
  | 'agents'
  | 'agentDetails'
  | 'agentTools'
  | 'agentRuntime'
  | 'agentExtensions'
  | 'agentEdit'
  | 'appearance'
  | 'data'
  | 'dataSync'
  | 'syncCloud'
  | 'syncLan'
  | 'historyBackup'
  | 'usage'
  | 'usagePricing'
  | 'usageModels'
  | 'usageModel'
  | 'screenTime'
  | 'about'
  | 'aboutInfo'
  | 'easterEggs'
  | 'disclaimer'
  | 'guide'

/** 设置目录中各页面所属的上一级。 */
export const parentSettingsPage = (page: SettingsPageId): SettingsPageId => {
  if (page === 'agentExtensions' || page === 'agentRuntime') {
    return 'agentTools'
  }
  if (page === 'personaEdit') {
    return 'personas'
  }
  if (
    page === 'memories' ||
    page === 'agents' ||
    page === 'memoryDetails' ||
    page === 'memorySuggestions' ||
    page === 'agentDetails' ||
    page === 'agentTools'
  ) {
    return 'assistantSettings'
  }
  if (page === 'agentEdit') {
    return 'agents'
  }
  if (page === 'providers') {
    return 'account'
  }
  if (page === 'chatSpeech' || page === 'plainSpeech') {
    return 'chat'
  }
  if (page === 'syncCloud' || page === 'syncLan') {
    return 'dataSync'
  }
  if (page === 'historyBackup' || page === 'dataSync') {
    return 'data'
  }
  if (page === 'providerCatalog' || page === 'providerModels' || page === 'providerSearch' || page === 'providerSpeech') {
    return 'providers'
  }
  if (page === 'providerAccess' || page === 'providerConnection') {
    return 'providerCatalog'
  }
  if (page === 'providerModel') {
    return 'providerModels'
  }
  if (page === 'usageModel') {
    return 'usageModels'
  }
  if (page === 'usagePricing' || page === 'usageModels') {
    return 'usage'
  }
  if (page === 'aboutInfo' || page === 'easterEggs' || page === 'disclaimer' || page === 'guide') {
    return 'about'
  }
  return 'home'
}

/** 设置页所属的侧栏一级目录；任意深度的子页面都会归到它的一级入口。 */
export const topLevelSettingsPage = (page: SettingsPageId): SettingsPageId => {
  let current = page
  for (let depth = 0; depth < 16; depth += 1) {
    const parent = parentSettingsPage(current)
    if (parent === current || parent === 'home') {
      return current
    }
    current = parent
  }
  return current
}

/**
 * 设置页状态：open 控制挂载，closing 播放退出动画后再真正卸载。
 * 默认打开一级目录；account 用于首次配置与 401 引导。
 */
export const useSettingsDialog = create(() => ({
  open: false,
  closing: false,
  importMinimized: false,
  page: 'home' as SettingsPageId,
  showTutorial: false,
  backToConversation: false,
  installRuntimeOnOpen: false,
  providerModelTarget: undefined as ModelSelection | undefined,
}))

useSettingsDialog.subscribe((current, previous) => {
  if (current.open && !current.closing && (!previous.open || current.page !== previous.page)) {
    logEvent('settings', 'page.opened', { page: current.page })
  } else if (current.closing && !previous.closing) {
    logEvent('settings', 'page.closed', { page: current.page })
  }
})

const isWideSettingsViewport = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(min-width: 900px) and (min-height: 540px)').matches

export const openSettings = (
  page: SettingsPageId = 'home',
  { showTutorial = false, backToConversation = false, installRuntimeOnOpen = false, providerModelTarget }: {
    showTutorial?: boolean
    backToConversation?: boolean
    installRuntimeOnOpen?: boolean
    providerModelTarget?: ModelSelection
  } = {}
) => useSettingsDialog.setState({
  open: true,
  closing: false,
  page: page === 'home' && isWideSettingsViewport() ? 'account' : page,
  showTutorial,
  backToConversation,
  installRuntimeOnOpen,
  providerModelTarget,
})

export const openProviderModelSettings = (target: ModelSelection) => {
  const profile = useProviders.getState().profiles.find(({ id }) => id === target.providerId)
  if (!profile || !modelsInProfile(profile).includes(target.model)) {
    return false
  }
  openSettings('providerModel', { backToConversation: true, providerModelTarget: target })
  return true
}

/** 关闭：先进入 closing 相位（播放退出动画），由 SettingsRoot 在动画结束后真正卸载 */
export const closeSettings = () => {
  const { open, closing } = useSettingsDialog.getState()
  if (!open || closing) {
    return
  }
  useSettingsDialog.setState({ closing: true })
}

/** 退出动画结束：真正卸载。重复调用安全。 */
export const finishCloseSettings = () => {
  const { closing } = useSettingsDialog.getState()
  if (closing) {
    useSettingsDialog.setState({ open: false, closing: false })
  }
}

/** 是否有设置页处于打开状态（Android 返回键应先关闭它，不能直接退出 App） */
export const hasSettingsOpen = () => useSettingsDialog.getState().open

let backFromPage: (() => void) | undefined
export const bindSettingsBack = (back: () => void) => {
  backFromPage = back
  return () => {
    if (backFromPage === back) {backFromPage = undefined}
  }
}

/** The app owns Back even before the first settings chunk has mounted. */
export const handleSettingsBack = () => {
  if (!hasSettingsOpen()) {return false}
  if (backFromPage) {
    backFromPage()
  } else {
    // No page, unsaved edits or exit animation yet.
    useSettingsDialog.setState({ open: false, closing: false })
  }
  return true
}

/** 没有 API Key 时打开「API 服务」页，返回是否已有 Key */
export const ensureApiKey = () => {
  if (hasChatConnection()) {
    return true
  }
  openSettings('account')
  return false
}
