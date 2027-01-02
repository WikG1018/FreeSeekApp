import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { isAgentDesktop } from '../../services/tasks/agentPlatform.js'
import { useChatStore } from '../../services/chat/store.js'
import { useSettings } from '../../services/settings.js'
import { modelLabel, useProviders } from '../../services/providers.js'
import { localizePersona, usePersonas } from '../../services/personas.js'
import {
  IconBrowseOutline16,
  IconBookOutline16,
  IconClockOutline16,
  IconDataOutline16,
  IconFileOutline16,
  IconInfoOutline16,
  IconLightOutline16,
  IconSettingsOutline16,
  IconUserOutline16,
} from '../base/icons.js'
import { prewarmScreenTime } from '../../services/screenTime.js'
import { prewarmUsageLedger } from '../../services/usage.js'
import { prewarmStorageUsage } from './StorageUsage.js'
import { Row, Section } from './SettingsRows.js'
import { themeModeLabels, themeStyleLabels } from './appearanceOptions.js'
import { topLevelSettingsPage, type SettingsPageId } from './settingsDialogState.js'
import styles from './Settings.module.css'

export const pageTitles: Record<SettingsPageId, TranslationKey> = {
  home: 'settings',
  account: 'settingsApiService',
  providers: 'providerAdvanced',
  providerCatalog: 'providerCatalog',
  providerAccess: 'providerChooseAccess',
  providerConnection: 'providerConnection',
  providerModels: 'providerManageModels',
  providerModel: 'providerModelSettings',
  providerSearch: 'thirdPartySearchTitle',
  providerSpeech: 'providerSpeechTitle',
  chat: 'settingsChatPreferences',
  chatSpeech: 'providerSpeechTitle',
  plainSpeech: 'geminiSpeechTitle',
  personas: 'personaManagerTitle',
  personaEdit: 'settingsEditPersona',
  assistantSettings: isAgentDesktop() ? 'assistantMemory' : 'assistantSettings',
  memories: 'assistantMemories',
  memoryDetails: 'assistantMemoryDetails',
  memorySuggestions: 'assistantPendingMemories',
  agents: 'assistantAgents',
  agentDetails: 'assistantAgentDetails',
  agentTools: 'assistantAgentGlobalTools',
  agentRuntime: 'agentRuntimeTitle',
  agentExtensions: 'projectExtensions',
  agentEdit: 'assistantAgentEdit',
  appearance: 'settingsAppearanceLanguage',
  usage: 'usageTitle',
  usagePricing: 'usagePricingTitle',
  usageModels: 'usageModelsTitle',
  usageModel: 'usageModelTitle',
  screenTime: 'screenTimeTitle',
  data: 'settingsDataManage',
  dataSync: 'syncTitle',
  syncCloud: 'syncCloudTitle',
  syncLan: 'syncLanTitle',
  historyBackup: 'historyVaultTitle',
  about: 'settingsAboutApp',
  aboutInfo: 'settingsPrivacyLicenses',
  easterEggs: 'milestoneEasterEggs',
  disclaimer: 'disclaimerTitle',
  guide: 'guideTitle',
}
const assistantExperimental = pageTitles.assistantSettings === 'assistantSettings'

const groups = [
  {
    title: 'settingsChatGroup',
    items: [
      ['account', IconBrowseOutline16],
      ['chat', IconSettingsOutline16],
      ['personas', IconUserOutline16],
      ['assistantSettings', IconBookOutline16],
    ],
  },
  {
    title: 'settingsSectionApp',
    items: [
      ['appearance', IconLightOutline16],
      ['usage', IconDataOutline16],
      ['screenTime', IconClockOutline16],
      ['data', IconFileOutline16],
      ['about', IconInfoOutline16],
    ],
  },
] as const

const preloaders: Partial<Record<SettingsPageId, () => void>> = {
  usage: prewarmUsageLedger,
  screenTime: prewarmScreenTime,
  data: prewarmStorageUsage,
}

export const SettingsDirectory = ({
  open,
  active,
  rail = false,
}: {
  open: (page: SettingsPageId) => void
  active: SettingsPageId
  rail?: boolean
}) => {
  const t = useTranslate()
  const apiKey = useSettings((s) => s.apiKey),
    theme = useSettings((s) => s.themePreference)
  const themeStyle = useSettings((s) => s.fsTheme)
  const selection = useProviders((s) => s.selection)
  const locale = useSettings((s) => s.locale)
  const persona = usePersonas((s) => s.personas.find((p) => p.id === s.defaultId))
  const count = useChatStore((s) => s.sessions.length)
  const values: Partial<Record<SettingsPageId, string>> = {
    account:
      selection.providerId === 'deepseek' && !apiKey
        ? t('settingsApiKeyMissing')
        : modelLabel(selection.model),
    assistantSettings: assistantExperimental ? t('assistantSettingsExperimental') : undefined,
    personas: persona ? localizePersona(persona, locale).name : undefined,
    appearance: t(themeStyle === 'classic' ? themeModeLabels[theme] : themeStyleLabels[themeStyle]),
    data: t(count === 1 ? 'settingsOneSession' : 'settingsSessionsCount', { count }),
    about:
      document.querySelector('meta[name="application-version"]')?.getAttribute('content') ??
      undefined,
  }
  return (
    <nav aria-label={t('settings')} data-testid={rail ? 'settings-rail' : 'settings-directory'}>
      {groups.map((group) => (
        <Section key={group.title} title={t(group.title)}>
          {group.items.map(([id, Icon]) => (
            <Row
              key={id}
              className={rail ? undefined : styles.directoryRow}
              label={t(id === 'assistantSettings' && assistantExperimental ? 'assistantSettingsLabel' : pageTitles[id])}
              icon={<Icon />}
              value={rail ? undefined : values[id]}
              onClick={() => open(id)}
              onPreload={preloaders[id]}
              target={id}
              current={rail && (active === id || topLevelSettingsPage(active) === id)}
            />
          ))}
        </Section>
      ))}
    </nav>
  )
}
