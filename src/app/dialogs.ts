import { lazyDialog } from '../components/base/LazyBoundary.js'

export const ImageViewer = lazyDialog(async () =>
  (await import(/* webpackChunkName: 'dialog-image' */ '../components/messages/ImageViewer.js')).ImageViewer
)
export const AuthorNote = lazyDialog(async () =>
  (await import(/* webpackChunkName: 'dialog-intro' */ '../components/onboarding/AuthorNote.js')).AuthorNote
)
export const Onboarding = lazyDialog(async () =>
  (await import(/* webpackChunkName: 'dialog-intro' */ '../components/onboarding/Onboarding.js')).Onboarding
)
export const ThemeIntro = lazyDialog(async () =>
  (await import(/* webpackChunkName: 'dialog-intro' */ '../components/onboarding/ThemeIntro.js')).ThemeIntro
)
export const RoleVoiceIntro = lazyDialog(async () =>
  (await import(/* webpackChunkName: 'dialog-intro' */ '../components/onboarding/RoleVoiceIntro.js')).RoleVoiceIntro
)
export const SettingsDialog = lazyDialog(async () =>
  (await import(/* webpackChunkName: 'dialog-settings' */ '../components/settings/SettingsDialog.js')).SettingsDialog
)
export const SearchPanel = lazyDialog(async () =>
  (await import(/* webpackChunkName: 'dialog-search' */ '../components/search/SearchPanel.js')).SearchPanel
)
export const AgentGoalDialog = lazyDialog(async () =>
  (await import(/* webpackChunkName: 'dialog-goal' */ '../components/session/AgentGoalDialog.js')).AgentGoalDialog
)
export const DonateDialog = lazyDialog(async () =>
  (await import(/* webpackChunkName: 'dialog-support' */ '../components/donate/DonateDialog.js')).DonateDialog
)
export const UsageMilestoneDialog = lazyDialog(async () =>
  (await import(/* webpackChunkName: 'dialog-support' */ '../components/milestones/UsageMilestone.js')).UsageMilestoneDialog
)

export const preloadSettingsDialog = () => {
  void SettingsDialog.preload().catch(() => {})
}

export const preloadDonateDialog = () => {
  void DonateDialog.preload().catch(() => {})
}

export const preloadSearchPanel = () => {
  void SearchPanel.preload().catch(() => {})
}

export const preloadImageViewer = () => {
  void ImageViewer.preload().catch(() => {})
}
