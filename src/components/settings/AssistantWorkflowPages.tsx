import { useState } from 'react'
import { agentRunModeLabels } from '../../i18n/agentWorkflow.js'
import { useTranslate } from '../../i18n/index.js'
import { setAgentTool, useSettings } from '../../services/settings.js'
import type { AgentRunMode } from '../../services/tasks/runState.js'
import { Row, Section, SwitchRow } from './SettingsRows.js'
import styles from './AssistantSettings.module.css'
import type { SettingsPageId } from './settingsDialogState.js'
import { phoneAvailable } from '../../services/tasks/phone.js'
import { PhoneAssistSetting } from './PhoneAssistSetting.js'
import { deviceRuntimeAvailable } from '../../services/tasks/deviceRuntime.js'
import { useDeviceRuntimeInfo, runtimeStateLabel } from './DeviceRuntimePage.js'

const modeHelp = {
  task: 'agentModeTaskHelp',
  plan: 'agentModePlanHelp',
  goal: 'agentModeGoalHelp',
} as const
const modes: AgentRunMode[] = ['task', 'plan', 'goal']

export const AgentDetailsPage = () => {
  const t = useTranslate()
  return (
    <Section>
      {modes.map((mode) => (
        <Row key={mode} label={t(agentRunModeLabels[mode])} description={t(modeHelp[mode])} />
      ))}
    </Section>
  )
}

const toolGroups = [
  {
    label: 'agentCreatorTools',
    items: [
      ['code', 'agentToolCode', 'agentToolCodeHelp'],
      ['model3d', 'agentToolModel', 'agentToolModelHelp'],
      ['review', 'projectReviewTools', 'projectReviewToolsHelp'],
    ],
  },
  {
    label: 'assistantToolsNetwork',
    items: [
      ['search', 'assistantToolSearch', 'assistantToolSearchHelp'],
      ['web', 'assistantToolWeb'],
      ['github', 'assistantToolGitHub', 'assistantToolGitHubHelp'],
    ],
  },
  {
    label: 'assistantToolsFiles',
    items: [
      ['attachment', 'assistantToolAttachments', 'assistantToolAttachmentsHelp'],
      ['table', 'assistantToolTable'],
      ['output', 'assistantToolOutput', 'assistantToolOutputHelp'],
    ],
  },
] as const

export const AgentToolsPage = ({ open }: { open: (page: SettingsPageId) => void }) => {
  const t = useTranslate()
  const tools = useSettings((state) => state.agentTools)
  const [info, , statusFailed] = useDeviceRuntimeInfo()
  const [failed, setFailed] = useState(false)
  return (
    <>
      <p className={styles.hint}>{t('assistantToolsApplies')}</p>
      {toolGroups.map((group) => (
        <Section key={group.label} title={t(group.label)}>
          {group.label === 'agentCreatorTools' && deviceRuntimeAvailable() && (
            <Row
              label={t('agentRuntimeTitle')}
              description={t('agentRuntimeHelp')}
              value={t(runtimeStateLabel(info, statusFailed))}
              target="agentRuntime"
              onClick={() => open('agentRuntime')}
            />
          )}
          {group.items.map(([name, label, description]) => (
            <SwitchRow
              key={name}
              label={t(label)}
              description={description && t(description)}
              checked={tools[name]}
              change={(value) => setFailed(!setAgentTool(name, value))}
            />
          ))}
        </Section>
      ))}
      {phoneAvailable() && (
        <Section title={t('agentPhoneSection')}>
          <SwitchRow
            label={t('agentPhoneEnable')}
            description={t('agentPhoneHelp')}
            checked={tools.phone}
            change={value => setFailed(!setAgentTool('phone', value))}
          />
          <PhoneAssistSetting />
        </Section>
      )}
      <Section>
        <Row
          label={t('projectExtensions')}
          target="agentExtensions"
          onClick={() => open('agentExtensions')}
        />
      </Section>
      {failed && (
        <p className={styles.error} role="alert">
          {t('assistantSaveFailed')}
        </p>
      )}
    </>
  )
}
