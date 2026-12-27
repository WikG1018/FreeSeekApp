import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import { Capacitor } from '@capacitor/core'
import { useAppMark } from '../../services/appIcon.js'
import { LICENSE_TEXT } from '../../assets/licenseText.js'
import {
  IconBookOutline16,
  IconDownloadOutline16,
  IconShareOutline16,
  IconFileOutline16,
  IconRefreshOutline16,
  IconTrashOutline16,
  IconUploadOutline14,
} from '../base/icons.js'
import {
  BackupError,
  clearHistory,
  importHistory,
  saveHistoryBackup,
  type HistoryImportPreview,
  type HistoryImportResult,
} from '../../services/chat/backup.js'
import type { ArchivePartial } from '../../services/chat/history/importArchive.js'
import { useChatStore, selectSession } from '../../services/chat/store.js'
import { historyVaultAvailable, refreshHistoryVault, useHistoryVault } from '../../services/chat/historyVault.js'
import { useTranslate, type TranslationKey, type TranslationMessage } from '../../i18n/index.js'
import { hasHistoryVaultCopy, type HistoryVaultResult } from '../session/HistoryVaultRecovery.js'
import { Button } from '../base/Button.js'
import { Modal, closeTopModal } from '../base/Modal.js'
import { closeMobileSider } from '../sider/mobileSiderState.js'
import { showToast } from '../base/toastState.js'
import { onInterruptedImport, releaseBackupImportSource, saveBackup, type InterruptedImport } from '../../services/saveBackup.js'
import { formatSize } from '../../services/attachments.js'
import { diagnosticError, logEvent } from '../../services/diagnostics/log.js'
import { saveNativeDiagnostics } from '../../services/diagnostics/native.js'
import { shareDiagnostics } from '../../services/shareDiagnostics.js'
import { shareInstalledApk } from '../../services/androidShare.js'
import { UsageContent } from '../usage/UsagePanel.js'
import { PricingForm } from '../usage/PricingForm.js'
import {
  ModelUsageDetail,
  ModelUsagePage,
  initialModelUsageFilters,
  useModelUsage,
} from '../usage/ModelUsagePage.js'
import { ScreenTimePage } from './ScreenTimePage.js'
import { EasterEggsPage } from '../milestones/UsageMilestone.js'
import { useScreenTimeMilestones } from '../../services/screenTimeMilestones.js'
import { checkForUpdate, currentVersion, isNewer, useUpdate } from '../../services/update.js'
import { UpdateDialog, useUpdateStatusText } from '../update/Update.js'
import { GettingStarted, UsageNotice } from '../onboarding/Onboarding.js'
import { useSettings } from '../../services/settings.js'
import { closeSettings, openSettings, useSettingsDialog, type SettingsPageId } from './settingsDialogState.js'
import styles from './Settings.module.css'
import {
  newProviderConnection,
  ProviderAccessPage,
  ProviderCatalogPage,
  ProviderSettingsPage,
} from './ProviderSettings.js'
import {
  ProviderConnectionPage,
  ProviderModelPage,
  ProviderModelsPage,
  ProviderSearchPage,
  ProviderSpeechPage,
} from './ProviderEditors.js'
import { emptyProfile, useProviders } from '../../services/providers.js'
import { providerPreset, type ProviderPreset } from '../../services/providerPresets.js'
import type { ProviderCatalogModel } from '../../services/api/providerClient.js'
import { SettingsDisclosure } from './SettingsDisclosure.js'
import { Section, Row, TutorialSteps } from './SettingsRows.js'
import { AccountPage } from './AccountPage.js'
import { AppearancePage, ChatPreferencesPage } from './PreferencesPages.js'
import { SettingsShell } from './SettingsShell.js'
import { HistoryVaultSettings } from './HistoryVaultSettings.js'
import { StorageUsage } from './StorageUsage.js'
import { SyncCloudPage, SyncLanPage, SyncPage } from './SyncSettings.js'
import { AboutLinks } from './AboutLinks.js'
import { isBuiltin, type Persona } from '../../services/personas.js'
import { PersonaLibrary } from '../personas/PersonaLibrary.js'
import { PersonaEditor } from '../personas/PersonaEditor.js'

/** 构建期注入的应用版本（rspack HtmlRspackPlugin 的 application-version meta） */
const APP_VERSION =
  document.querySelector('meta[name="application-version"]')?.getAttribute('content') ?? '—'
const useDiagnosticExport = create(() => ({ busy: false }))

/** 导入任务跟随应用挂载。设置页可收起，原件和待确认的选择不会因切页丢失。 */
type VaultResultProps = { onVaultResult: (result: HistoryVaultResult) => void }

import type { AgentProfile } from '../../services/assistants/library.js'
import { MemoryActivityPage } from './MemoryActivityPage.js'
import { AgentDetailsPage, AgentToolsPage } from './AssistantWorkflowPages.js'
import { DeviceRuntimePage } from './DeviceRuntimePage.js'
import { AgentExtensionsPage } from './AgentExtensionsPage.js'
import {
  AgentEditor,
  AgentListPage,
  AssistantSettingsPage,
  MemoryDetailsPage,
  MemoryListPage,
  emptyAgent,
  type AgentDraft,
} from './AssistantSettings.js'

export const SettingsDialog = ({ onVaultResult }: VaultResultProps) => {
  const open = useSettingsDialog((state) => state.open)
  const historyImport = useHistoryImport()
  const [interrupted, setInterrupted] = useState<InterruptedImport>()
  useEffect(() => onInterruptedImport(setInterrupted), [])
  return (
    <>
      {open && <SettingsRoot onVaultResult={onVaultResult} historyImport={historyImport} />}
      <input
        ref={historyImport.inputRef}
        type="file"
        accept=".zip,application/zip,application/x-zip-compressed"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) {
            historyImport.select(file)
          }
        }}
      />
      {historyImport.file && !historyImport.minimized && (
        <ImportConfirm key={historyImport.preview ? 'review' : historyImport.phase === 'idle' ? 'select' : 'progress'}
          historyImport={historyImport} />
      )}
      {historyImport.result !== null && <ImportDone historyImport={historyImport} />}
      {interrupted && !historyImport.busy && !historyImport.file && (
        <ResumeSelection
          selection={interrupted}
          dismiss={() => setInterrupted(undefined)}
          resume={historyImport.openPicker}
        />
      )}
    </>
  )
}

const SettingsRoot = ({ onVaultResult, historyImport }: VaultResultProps & {
  historyImport: ReturnType<typeof useHistoryImport>
}) => {
  const [guideOpen, setGuideOpen] = useState(
    () => !useSettings.getState().apiKey || useSettingsDialog.getState().showTutorial
  )
  const [persona, setPersona] = useState<Persona>({ id: '', name: '', prompt: '' })
  const [personaSearch, setPersonaSearch] = useState('')
  const [agentEditor, setAgentEditor] = useState<{ initial: AgentDraft; previous?: AgentProfile }>(
    () => ({ initial: emptyAgent() })
  )
  const historyDelete = useHistoryDelete()
  const ready = useChatStore((state) => state.ready)
  const initError = useChatStore((state) => state.initError)
  const replacing = useChatStore((state) => state.importingHistory)
  const restoringVault = useHistoryVault((state) => state.phase === 'restoring')
  const historyBusy = replacing || historyImport.busy || historyDelete.busy || restoringVault
  const pageId = useSettingsDialog((state) => state.page)
  const modelUsage = useModelUsage(pageId === 'usageModels' || pageId === 'usageModel')
  const [modelUsageFilters, setModelUsageFilters] = useState(initialModelUsageFilters)
  const [usageModelKey, setUsageModelKey] = useState<string | null>(null)
  const [preset, setPreset] = useState<ProviderPreset>()
  const [connection, setConnection] = useState(emptyProfile)
  const [connectionId, setConnectionId] = useState(
    () => useSettingsDialog.getState().providerModelTarget?.providerId ?? ''
  )
  const [model, setModel] = useState<ProviderCatalogModel>(
    () => ({ id: useSettingsDialog.getState().providerModelTarget?.model ?? '' })
  )
  const [catalog, setCatalog] = useState<{
    id: string
    revision: string
    models: ProviderCatalogModel[]
  }>()
  const profile = useProviders((state) => state.profiles.find((item) => item.id === connectionId))
  const connectionParent = connection.id
    ? 'providerModels'
    : (providerPreset(connection.preset?.id)?.access.length ?? 0) > 1
      ? 'providerAccess'
      : 'providerCatalog'
  return (
    <>
      <SettingsShell backTarget={pageId === 'providerConnection' ? connectionParent : undefined}
        pageTitle={pageId !== 'personaEdit' ? undefined
          : !persona.id ? 'personaAdd' : isBuiltin(persona) ? 'personaDetails' : 'settingsEditPersona'}>
        {(page, open, finish, actionBar) => {
          switch (page) {
            case 'account':
              return (
                <AccountPage
                  guideOpen={guideOpen}
                  toggleGuide={() => setGuideOpen((value) => !value)}
                  openAdvanced={() => open('providers')}
                />
              )
            case 'providers':
              return (
                <ProviderSettingsPage
                  add={() => open('providerCatalog')}
                  edit={(id) => {
                    setConnectionId(id)
                    open('providerModels')
                  }}
                  search={() => open('providerSearch')}
                  speech={() => open('providerSpeech')}
                  onOfficial={() => finish()}
                />
              )
            case 'providerCatalog':
              return (
                <ProviderCatalogPage
                  choose={(value) => {
                    setPreset(value)
                    if (value.access.length > 1) {
                      open('providerAccess')
                    } else {
                      setConnection(newProviderConnection(value, value.access[0]))
                      open('providerConnection')
                    }
                  }}
                  manual={() => {
                    setConnection(emptyProfile())
                    open('providerConnection')
                  }}
                />
              )
            case 'providerAccess':
              return (
                preset && (
                  <ProviderAccessPage
                    preset={preset}
                    choose={(access) => {
                      setConnection(newProviderConnection(preset, access))
                      open('providerConnection')
                    }}
                  />
                )
              )
            case 'providerConnection':
              return (
                <ProviderConnectionPage
                  initial={connection}
                  onSaved={(id) => {
                    setCatalog((previous) => previous?.id === id ? undefined : previous)
                    setConnectionId(id)
                    finish('providerModels')
                  }}
                  onDeleted={() => finish('providers')}
                />
              )
            case 'providerModels':
              return (
                profile && (
                  <ProviderModelsPage
                    profile={profile}
                    catalog={
                      catalog?.id === profile.id && catalog.revision === profile.revision
                        ? catalog.models
                        : []
                    }
                    setCatalog={(models) =>
                      setCatalog({ id: profile.id, revision: profile.revision, models })
                    }
                    editConnection={() => {
                      setConnection(profile)
                      open('providerConnection')
                    }}
                    editModel={(value) => {
                      setModel(value)
                      open('providerModel')
                    }}
                  />
                )
              )
            case 'providerModel':
              return (
                profile && (
                  <ProviderModelPage profile={profile} selected={model} onDone={() => finish()} />
                )
              )
            case 'providerSearch':
              return <ProviderSearchPage onDone={() => finish()} />
            case 'providerSpeech':
            case 'chatSpeech':
              return <ProviderSpeechPage onDone={() => finish()} />
            case 'plainSpeech':
              return <ProviderSpeechPage plain onDone={() => finish()} />
            case 'chat':
              return <ChatPreferencesPage openSpeech={() => open('chatSpeech')}
                openPlain={() => open('plainSpeech')} />
            case 'personas':
              return (
                <PersonaLibrary
                  search={personaSearch}
                  setSearch={setPersonaSearch}
                  onEdit={(value) => {
                    setPersona(value)
                    open('personaEdit')
                  }}
                />
              )
            case 'personaEdit':
              return <PersonaEditor key={persona.id} persona={persona} onCopy={setPersona} actionBar={actionBar}
                onDone={(saved) => {
                  if (saved && !persona.id) {
                    setPersonaSearch('')
                  }
                  finish('personas')
                }} />
            case 'appearance':
              return <AppearancePage />
            case 'assistantSettings':
              return <AssistantSettingsPage open={open} />
            case 'memoryDetails':
              return <MemoryDetailsPage />
            case 'memorySuggestions':
              return <MemoryActivityPage />
            case 'agentDetails':
              return <AgentDetailsPage />
            case 'agentTools':
              return <AgentToolsPage open={open} />
            case 'agentRuntime':
              return <DeviceRuntimePage />
            case 'agentExtensions':
              return <AgentExtensionsPage />
            case 'memories':
              return <MemoryListPage />
            case 'agents':
              return (
                <AgentListPage
                  edit={(initial, previous) => {
                    setAgentEditor({ initial, previous })
                    open('agentEdit')
                  }}
                />
              )
            case 'agentEdit':
              return <AgentEditor {...agentEditor} done={finish} />
            case 'data':
              return (
                <DataPage
                  historyImport={historyImport}
                  historyDelete={historyDelete}
                  disabled={!ready || historyBusy}
                  importDisabled={(!ready && !initError) || historyBusy}
                  openBackup={() => open('historyBackup')}
                  openSync={() => open('dataSync')}
                />
              )
            case 'dataSync':
              return <SyncPage open={open} />
            case 'syncCloud':
              return <SyncCloudPage />
            case 'syncLan':
              return <SyncLanPage />
            case 'historyBackup':
              return (
                <HistoryVaultSettings
                  disabled={(!ready && !initError) || historyBusy}
                  ready={ready}
                  onResult={onVaultResult}
                />
              )
            case 'usage':
              return (
                <UsageContent
                  onOpenPricing={() => open('usagePricing')}
                  onOpenModels={() => open('usageModels')}
                />
              )
            case 'usagePricing':
              return <PricingForm />
            case 'usageModels':
              return (
                <ModelUsagePage
                  source={modelUsage}
                  filters={modelUsageFilters}
                  change={setModelUsageFilters}
                  selected={usageModelKey}
                  openModel={(key) => {
                    setUsageModelKey(key)
                    open('usageModel')
                  }}
                />
              )
            case 'usageModel':
              return (
                <ModelUsageDetail
                  source={modelUsage}
                  modelKey={usageModelKey}
                  period={modelUsageFilters.period}
                />
              )
            case 'screenTime':
              return <ScreenTimePage />
            case 'about':
              return <AboutPage open={open} />
            case 'easterEggs':
              return <EasterEggsPage />
            case 'disclaimer':
              return (
                <Section>
                  <div className={styles.paragraph}>
                    <UsageNotice />
                  </div>
                </Section>
              )
            case 'guide':
              return (
                <GettingStarted
                  open={(next) => {
                    if (next === 'account') {
                      setGuideOpen(true)
                    }
                    open(next)
                  }}
                />
              )
            case 'aboutInfo':
              return <AboutInfoPage />
            default:
              return null
          }
        }}
      </SettingsShell>
      {historyDelete.opened && <DeleteAllConfirm historyDelete={historyDelete} />}
    </>
  )
}

/** 二级页：数据管理 */
const DataPage = ({
  historyImport,
  historyDelete,
  disabled,
  importDisabled,
  openBackup,
  openSync,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
  historyDelete: ReturnType<typeof useHistoryDelete>
  disabled: boolean
  importDisabled: boolean
  openBackup: () => void
  openSync: () => void
}) => {
  const t = useTranslate()
  const hasHistory = useChatStore((state) => state.sessions.length > 0)
  const hasRecoveryCopy = useHistoryVault(hasHistoryVaultCopy)
  const supportsBackup = historyVaultAvailable()
  useEffect(() => {
    if (supportsBackup) {
      void refreshHistoryVault()
    }
  }, [supportsBackup])
  const showTutorial = useSettingsDialog((state) => state.showTutorial)
  return (
    <>
      <StorageUsage />
      <Section title={t('settingsBackupGroup')}>
        <ImportHistory historyImport={historyImport} disabled={importDisabled} />
        {hasHistory && <ExportHistory disabled={disabled} />}
        {supportsBackup && (
          <div>
            <Row
              icon={<IconFileOutline16 />}
              label={t('historyVaultTitle')}
              description={t('historyVaultEntry')}
              onClick={openBackup}
              target="historyBackup"
            />
          </div>
        )}
      </Section>
      <Section>
        <Row
          icon={<IconRefreshOutline16 />}
          label={t('syncTitle')}
          description={t('syncEntry')}
          onClick={openSync}
          target="dataSync"
          disabled={disabled}
        />
      </Section>
      <SettingsDisclosure
        guide
        defaultOpen={showTutorial}
        title={t('officialExportTitle')}
        icon={<IconBookOutline16 />}
      >
        <TutorialSteps
          steps={[
            'officialExportStep1',
            'officialExportStep2',
            'officialExportStep3',
            'officialExportStep4',
          ]}
        />
        <p className={styles.officialTipHint}>
          {t(hasHistory ? 'officialExportHint' : 'guideKeyFree')}
        </p>
      </SettingsDisclosure>
      {(hasHistory || (supportsBackup && hasRecoveryCopy)) && (
        <Section title={t('settingsRemoveGroup')}>
          <DeleteAllSetting historyDelete={historyDelete} disabled={disabled} />
        </Section>
      )}
    </>
  )
}

/** 二级页：关于 */
const AboutPage = ({ open }: { open: (page: SettingsPageId) => void }) => {
  const logo = useAppMark()
  const t = useTranslate()
  const hasEasterEggs = useScreenTimeMilestones((state) => state.triggered.length > 0)
  const [notes, setNotes] = useState<'installed' | 'incoming' | null>(null)
  const sharingInstaller = useRef(false)
  const [installerError, setInstallerError] = useState<TranslationKey>()
  const shareInstaller = async () => {
    if (sharingInstaller.current) {
      return
    }
    sharingInstaller.current = true
    setInstallerError(undefined)
    try {
      await shareInstalledApk()
      logEvent('app', 'installer.share-opened')
    } catch (error) {
      const split = error instanceof Error && 'code' in error && error.code === 'SPLIT_INSTALL'
      setInstallerError(split ? 'shareInstallerSplit' : 'shareInstallerFailed')
      logEvent('app', 'installer.share-failed', { split, ...diagnosticError(error) }, 'warn')
    } finally {
      sharingInstaller.current = false
    }
  }
  const diagnosticsBusy = useDiagnosticExport((state) => state.busy)
  const exportDiagnostics = async (share = true) => {
    if (useDiagnosticExport.getState().busy) {
      return
    }
    useDiagnosticExport.setState({ busy: true })
    let bundleReady = false
    try {
      const { createDiagnosticBundle } = await import('../../services/diagnostics/export.js')
      const pack = await createDiagnosticBundle()
      bundleReady = true
      const saved = await (share
        ? shareDiagnostics(pack.name, pack.blob)
        : saveBackup(pack.name, pack.blob, 'diagnostics').then((saved) =>
            saved ? ('saved' as const) : false
          ))
      logEvent(
        'diagnostics',
        saved ? (saved === 'shared' ? 'export.share-opened' : 'export.saved') : 'export.cancelled',
        {
          bytes: pack.blob.size,
        }
      )
      if (saved) {
        showToast({
          key:
            saved === 'shared'
              ? 'diagnosticsShareOpened'
              : Capacitor.getPlatform() === 'android'
                ? 'diagnosticsExported'
                : 'diagnosticsDownloadStarted',
        })
      }
    } catch (error) {
      logEvent(
        'diagnostics',
        'export.failed',
        { stage: bundleReady ? (share ? 'share' : 'save') : 'generate', ...diagnosticError(error) },
        'error'
      )
      if (Capacitor.getPlatform() === 'android' && (!bundleReady || share)) {
        showToast({ key: 'diagnosticsFallback' })
        try {
          if (await saveNativeDiagnostics(error, share)) {
            showToast({ key: share ? 'diagnosticsShareOpened' : 'diagnosticsExported' })
          }
        } catch (fallbackError) {
          logEvent(
            'diagnostics',
            'export.native-fallback-failed',
            diagnosticError(fallbackError),
            'error'
          )
          showToast({
            key: share ? 'diagnosticsShareFailed' : 'diagnosticsExportFailed',
            type: 'error',
          })
        }
      } else {
        showToast({
          key: share ? 'diagnosticsShareFailed' : 'diagnosticsExportFailed',
          type: 'error',
        })
      }
    } finally {
      useDiagnosticExport.setState({ busy: false })
    }
  }
  const updateStatus = useUpdate((state) => state.status)
  const updateRelease = useUpdate((state) => state.release)
  const updateStatusText = useUpdateStatusText()
  const hasIncoming = Boolean(updateRelease && isNewer(updateRelease.version, currentVersion()))
  return (
    <>
      <div className={styles.brandBlock}>
        <img
          className={clsx(styles.brandLogo, 'fs-whale-image')}
          src={logo}
          alt=""
          draggable={false}
        />
        <div className={styles.brandName}>FreeSeek</div>
        <div className={styles.brandVersion}>
          {t('settingsVersion')} {APP_VERSION}
        </div>
      </div>
      <Section title={t('updateSectionTitle')}>
        <button
          type="button"
          className={clsx(styles.row, styles.updateCheck)}
          disabled={updateStatus === 'checking' && !hasIncoming}
          onClick={async () => {
            if (hasIncoming || (await checkForUpdate({ force: true }))) {
              setNotes('incoming')
            }
          }}
        >
          <span className={styles.rowLabel}>{t('updateCheck')}</span>
          <span className={styles.rowValue} aria-live="polite">{updateStatusText}</span>
          <span className={styles.rowChevron}>
            <IconRefreshOutline16 />
          </span>
        </button>
        <Row
          label={t('updateInstalledNotes')}
          value={'v' + APP_VERSION}
          onClick={() => setNotes('installed')}
          target="installed-release-notes"
        />
        {Capacitor.getPlatform() === 'android' && (
          <>
            <button type="button" className={styles.row} onClick={() => void shareInstaller()}>
              <span className={styles.rowLabel}>{t('shareInstaller')}</span>
              <span className={styles.rowValue}>APK</span>
              <IconShareOutline16 />
            </button>
            {installerError && (
              <div className={clsx(styles.rowNote, styles.errorNote)} role="alert">
                {t(installerError)}
              </div>
            )}
          </>
        )}
      </Section>

      <Section title={t('diagnosticsTitle')}>
        <button
          type="button"
          className={styles.row}
          disabled={diagnosticsBusy}
          onClick={() => void exportDiagnostics()}
        >
          <span className={styles.rowLabel}>{t('diagnosticsShare')}</span>
          <span className={styles.rowValue}>
            {diagnosticsBusy ? t('diagnosticsPreparing') : null}
          </span>
          <IconShareOutline16 />
        </button>
        <button
          type="button"
          className={styles.row}
          disabled={diagnosticsBusy}
          onClick={() => void exportDiagnostics(false)}
        >
          <span className={styles.rowLabel}>{t('diagnosticsSaveFile')}</span>
          <IconDownloadOutline16 />
        </button>
        <p className={styles.paragraph}>{t('diagnosticsPrivacy')}</p>
      </Section>
      <AboutLinks />
      <Section>
        <Row label={t('guideTitle')} onClick={() => open('guide')} target="guide" />
        <Row label={t('disclaimerTitle')} onClick={() => open('disclaimer')} target="disclaimer" />
        {hasEasterEggs && (
          <Row
            label={t('milestoneEasterEggs')}
            onClick={() => open('easterEggs')}
            target="easterEggs"
          />
        )}
        <Row
          label={t('settingsPrivacyLicenses')}
          onClick={() => open('aboutInfo')}
          target="aboutInfo"
        />
      </Section>
      {notes && <UpdateDialog installed={notes === 'installed'} onClose={() => setNotes(null)} />}
    </>
  )
}

const AboutInfoPage = () => {
  const t = useTranslate()
  return (
    <>
      <Section title={t('settingsPrivacyTitle')}>
        <p className={styles.paragraph}>{t('settingsPrivacyText')}</p>
      </Section>
      <Section title={t('settingsPrivacyServicesTitle')}>
        <dl className={styles.privacyServices}>
          {(['Chat', 'Search', 'Speech', 'Sync', 'Updates'] as const).map(service => (
            <div key={service}>
              <dt>{t(`settingsPrivacy${service}`)}</dt>
              <dd>{t(`settingsPrivacy${service}Help`)}</dd>
            </div>
          ))}
        </dl>
      </Section>
      <Section title={t('settingsPrivacyReportsTitle')}>
        <p className={styles.paragraph}>{t('settingsPrivacyReports')}</p>
      </Section>
      <Section title={t('settingsUpstreamTitle')}>
        <p className={styles.paragraph}>{t('settingsUpstreamText')}</p>
      </Section>
      <Section title={t('settingsFontCredits')}>
        <p className={styles.paragraph}>{t('settingsFontAttribution')}</p>
      </Section>
      <Section title={t('settingsLicense')}>
        <pre className={styles.licenseText}>{LICENSE_TEXT}</pre>
      </Section>
    </>
  )
}

/** 删除确认：危险操作使用居中弹窗，而不是底部 Sheet */
const DeleteAllConfirm = ({
  historyDelete,
}: {
  historyDelete: ReturnType<typeof useHistoryDelete>
}) => {
  const t = useTranslate()
  return (
    <Modal
      title={t('deleteAllSessionsModalTitle')}
      centered
      dismissible={!historyDelete.busy}
      onClose={historyDelete.cancel}
      footer={
        <div className={styles.deleteActions} aria-busy={historyDelete.busy}>
          <Button
            variant="outlined"
            data-modal-initial-focus
            disabled={historyDelete.busy}
            onClick={historyDelete.cancel}
          >
            {t('cancel')}
          </Button>
          <Button
            variant="danger"
            disabled={historyDelete.busy}
            onClick={() => void historyDelete.confirm()}
          >
            {t(historyDelete.busy ? 'historyDeleting' : 'deleteAllSessions')}
          </Button>
        </div>
      }
    >
      {t(historyVaultAvailable() ? 'historyVaultDeleteAll' : 'deleteAllSessionsModalDescription')}
    </Modal>
  )
}

const useHistoryDelete = () => {
  const [opened, setOpened] = useState(false)
  const [busy, setBusy] = useState(false)
  const deleting = useRef(false)

  const confirm = async () => {
    if (deleting.current) {
      return
    }
    deleting.current = true
    setBusy(true)
    try {
      await clearHistory()
      setOpened(false)
      showToast({ key: 'historyDeleted' })
    } catch {
      showToast({ key: 'historyDeleteFailed', type: 'error' })
    } finally {
      deleting.current = false
      setBusy(false)
    }
  }

  return {
    opened,
    busy,
    open: () => setOpened(true),
    cancel: () => {
      if (!deleting.current) {
        setOpened(false)
      }
    },
    confirm,
  }
}

/** 删除全部对话：危险行 */
const DeleteAllSetting = ({
  historyDelete,
  disabled,
}: {
  historyDelete: ReturnType<typeof useHistoryDelete>
  disabled: boolean
}) => {
  const t = useTranslate()
  return (
    <Row
      icon={<IconTrashOutline16 />}
      label={t('deleteAllSessions')}
      danger
      onClick={disabled ? undefined : historyDelete.open}
    />
  )
}

const ArchivePartialSummary = ({ partial }: { partial: ArchivePartial }) => {
  const t = useTranslate()
  return (
    <>
      {partial.skippedSessions > 0 && (
        <p className={styles.importSummary}>
          {t('historyImportArchiveMissingSessions', { count: partial.skippedSessions })}
        </p>
      )}
      {partial.missingOriginals > 0 && (
        <p className={styles.importSummary}>
          {t('historyImportArchiveMissingFiles', { count: partial.missingOriginals })}
        </p>
      )}
    </>
  )
}

const ImportReview = ({
  preview,
  useBackup,
  setUseBackup,
}: {
  preview: HistoryImportPreview
  useBackup: ReadonlySet<string>
  setUseBackup: (ids: Set<string>) => void
}) => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const [limit, setLimit] = useState(30)
  const focus = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    focus.current?.focus({ preventScroll: true })
  }, [])
  const date = new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
  return (
    <>
      <p ref={focus} tabIndex={-1} className={styles.importSummary}>
        {preview.conflicts.length
          ? t('historyImportConflictsBody', { added: preview.added, count: preview.conflicts.length })
          : t('historyImportAvailable', { count: preview.added })}
      </p>
      {preview.skipped > 0 && (
        <p className={styles.importSummary}>{t('historyImportWillSkip', { count: preview.skipped })}</p>
      )}
      {preview.archivePartial && <ArchivePartialSummary partial={preview.archivePartial} />}
      {preview.conflicts.length > 1 && (
        <div className={styles.importBulkChoices}>
          <button type="button" className={styles.quietAction} onClick={() => setUseBackup(new Set())}>
            {t('historyImportKeepAll')}
          </button>
          <button
            type="button"
            className={styles.quietAction}
            onClick={() => setUseBackup(new Set(preview.conflicts.map(({ local }) => local.id)))}
          >
            {t('historyImportUseAll')}
          </button>
        </div>
      )}
      {preview.conflicts.slice(0, limit).map(({ local, backup }) => (
        <fieldset className={styles.importConflict} key={local.id}>
          <legend title={local.title}>{local.title || t('newChat')}</legend>
          <div className={styles.importChoices}>
            {([['local', local], ['backup', backup]] as const).map(([source, session]) => {
              const selected = useBackup.has(local.id) === (source === 'backup')
              const timestamp = new Date(session.updatedAt)
              return (
                <label
                  className={clsx(styles.importChoice, selected && styles.importChoiceSelected)}
                  key={source}
                >
                  <input
                    type="radio"
                    name={'import-version-' + local.id}
                    checked={selected}
                    onChange={() => {
                      const next = new Set(useBackup)
                      if (source === 'backup') {
                        next.add(local.id)
                      } else {
                        next.delete(local.id)
                      }
                      setUseBackup(next)
                    }}
                  />
                  <span>{t(source === 'local' ? 'historyImportKeepLocal' : 'historyImportUseBackup')}</span>
                  {local.title !== backup.title && (
                    <span className={styles.importChoiceTitle} title={session.title}>
                      {session.title || t('newChat')}
                    </span>
                  )}
                  <time>{Number.isFinite(timestamp.getTime()) ? date.format(timestamp) : t('historyImportUnknownDate')}</time>
                </label>
              )
            })}
          </div>
        </fieldset>
      ))}
      {limit < preview.conflicts.length && (
        <Button variant="outlined" size="s" onClick={() => setLimit(limit + 30)}>
          {t('historyImportShowMore', { count: preview.conflicts.length - limit })}
        </Button>
      )}
    </>
  )
}

// Another attempt with the same File cannot repair its content or renew the picker grant.
const needsAnotherBackup = new Set<TranslationKey>([
  'backupSourceUnreadable', 'backupUnrecognized', 'backupUnsupportedZip', 'backupIncomplete',
  'backupInvalidJson', 'backupInvalidFiles', 'backupInvalidBranches', 'backupInvalidVersion',
  'backupNewerVersion', 'backupEmptyHistory', 'backupJsonTooLarge', 'backupSessionJsonTooLarge',
  'backupIndexJsonTooLarge', 'backupManifestJsonTooLarge',
])

const ImportProgressBar = ({ label, percent }: { label: string; percent: number | null }) => (
  <div className={styles.importProgressTrack} role="progressbar" aria-label={label}
    aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined}>
    <span className={percent === null ? styles.importProgressIndeterminate : styles.importProgressFill}
      style={percent === null ? undefined : { width: `${percent}%` }} />
  </div>
)

const ImportConfirm = ({
  historyImport,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
}) => {
  const t = useTranslate()
  const { busy, phase, progress, errorKey, preview, useBackup } = historyImport
  const showingProgress = busy && !preview
  const hasConflicts = Boolean(preview?.conflicts.length)
  const reselect = errorKey !== null && needsAnotherBackup.has(errorKey)
  const legacyStaging = errorKey === 'backupLegacyStaging'
  const unresolved = errorKey === 'backupUnresolvedHistory'
  const { percent, progressLabel } = historyImport
  const title = preview
    ? hasConflicts
      ? 'historyImportConflictsTitle'
      : preview.skipped > 0
        ? 'historyImportPartialTitle'
        : 'historyImportArchivePartialTitle'
    : busy
      ? 'historyImportBusyTitle'
      : errorKey
        ? 'historyImportFailedTitle'
        : 'importEmpty'
  const confirmLabel = preview
    ? hasConflicts
      ? 'historyImportMerge'
      : 'historyImportAvailableAction'
    : legacyStaging
      ? 'backupClearStagingAndImport'
      : reselect
      ? 'historyImportReselect'
      : errorKey
      ? 'historyImportRetry'
      : 'importStart'
  return (
    <Modal
      title={t(title)}
      centered
      onClose={showingProgress ? historyImport.minimize : historyImport.cancel}
      footer={
        <div className={styles.importFooter}>
          {showingProgress ? (
            <div className={styles.importBusy} role="status">
              <span className={styles.importSpinner} aria-hidden />
              <span>{progressLabel}</span>
              <Button variant="outlined" size="s" onClick={closeTopModal}>
                {t('historyImportMinimize')}
              </Button>
            </div>
          ) : (
            <>
              {preview && useBackup.size > 0 && (
                <div className={styles.importReplacementNote} aria-live="polite">
                  {t('historyImportReplacing', { count: useBackup.size })}
                </div>
              )}
              <div className={styles.importActions}>
                <Button variant="outlined" size="m" onClick={historyImport.cancel}>
                  {t(errorKey ? 'close' : 'cancel')}
                </Button>
                {!unresolved && (
                  <Button
                    size="m"
                    onClick={() => {
                      if (preview) {
                        historyImport.acceptChoices()
                      } else if (reselect) {
                        historyImport.openPicker()
                      } else {
                        void historyImport.confirm(legacyStaging)
                      }
                    }}
                  >
                    {t(confirmLabel)}
                  </Button>
                )}
              </div>
            </>
          )}
        </div>
      }
    >
      {preview ? (
        <ImportReview
          preview={preview}
          useBackup={useBackup}
          setUseBackup={historyImport.setUseBackup}
        />
      ) : !busy && !errorKey ? (
        <>
          <div className={styles.importFile}>
            <IconFileOutline16 />
            <span>{historyImport.file?.name}</span>
          </div>
          <p className={styles.importSummary}>{t('historyImportMergeBody')}</p>
        </>
      ) : null}
      {showingProgress && (
        <div className={styles.importProgress}>
          <ImportProgressBar label={t('historyImportBusyTitle')} percent={percent} />
          {phase === 'reading' && progress?.reading && progress.reading.total >= 1024 * 1024 && (
            <div className={styles.importProgressHint}>
              {t('historyImportReading', {
                read: (progress.reading.bytes / 1024 / 1024).toFixed(1),
                total: (progress.reading.total / 1024 / 1024).toFixed(1),
              })}
            </div>
          )}
          {progress?.sessions && (
            <div className={styles.importProgressHint}>{t('historyImportSessions', progress.sessions)}</div>
          )}
          <div className={styles.importProgressHint}>{t('historyImportNoClose')}</div>
        </div>
      )}
      {errorKey && (
        <div className={styles.importErrorBox} role="alert">
          <div className={styles.importErrorBody}>{t(errorKey)}</div>
          {!['backupEmptyHistory', 'backupJsonTooLarge', 'backupStorageFull', 'backupUnresolvedHistory',
            'backupProtectionNoSpace', 'backupProtectionFailed'].includes(errorKey) && (
            <div className={styles.importErrorHint}>{t('historyImportPreserved')}</div>
          )}
        </div>
      )}
    </Modal>
  )
}

const ImportDone = ({ historyImport }: { historyImport: ReturnType<typeof useHistoryImport> }) => {
  const t = useTranslate()
  const result = historyImport.result
  if (!result) {
    return null
  }
  const { firstImportedId: id, added, kept, replaced, skipped, archivePartial } = result
  return (
    <Modal
      title={t('historyImportDoneTitle')}
      centered
      onClose={historyImport.dismissResult}
      footer={
        <>
          {id && (
            <Button variant="outlined" size="m" onClick={historyImport.dismissResult}>
              {t('restartLater')}
            </Button>
          )}
          <Button
            size="m"
            onClick={() => {
              historyImport.dismissResult()
              if (id) {
                selectSession(id)
                closeMobileSider()
                closeSettings()
              }
            }}
          >
            {t(id ? 'importView' : 'importFinish')}
          </Button>
        </>
      }
    >
      <div className={styles.importDone}>{t('historyImportDoneBody', { added, kept, replaced })}</div>
      {skipped > 0 && (
        <div className={styles.importDone}>{t('historyImportSkipped', { count: skipped })}</div>
      )}
      {archivePartial && <ArchivePartialSummary partial={archivePartial} />}
    </Modal>
  )
}

/** `reason` 为失败原因的文案 key，展示时按当前语言翻译后填入 `message` 参数。 */
type Status = (TranslationMessage & { error?: boolean; reason?: TranslationKey }) | null

/** 导出失败附带原因：预期的错误用对应文案作原因，其他错误用错误信息。 */
const errorStatus = (key: TranslationKey, error: unknown): Status => ({
  key,
  ...(error instanceof BackupError
    ? { reason: error.key }
    : { params: { message: error instanceof Error ? error.message : String(error) } }),
  error: true,
})

const statusText = (t: ReturnType<typeof useTranslate>, status: Status): string =>
  status ? t(status.key, status.reason ? { message: t(status.reason) } : status.params) : ''

const useHistoryImport = () => {
  const t = useTranslate()
  const minimized = useSettingsDialog((state) => state.importMinimized)
  const minimize = () => {
    if (importing.current && !pendingChoice.current) {
      useSettingsDialog.setState({ importMinimized: true })
    }
  }
  const expand = () => useSettingsDialog.setState({ importMinimized: false })
  const inputRef = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [status, setStatus] = useState<Status>(null)
  const [result, setResult] = useState<HistoryImportResult | null>(null)
  const [phase, setPhase] = useState<'idle' | 'checking' | 'reading' | 'writing'>('idle')
  const [progress, setProgress] = useState<{
    processed: number
    total: number
    reading?: { bytes: number; total: number }
    sessions?: { processed: number; total: number }
  } | null>(null)
  const [errorKey, setErrorKey] = useState<TranslationKey | null>(null)
  const [preview, setPreview] = useState<HistoryImportPreview | null>(null)
  const [useBackup, setUseBackup] = useState(() => new Set<string>())
  const importing = useRef(false)
  const pendingChoice = useRef<(ids: ReadonlySet<string> | null) => void>()
  const source = useRef<string>()
  const mounted = useRef(false)
  const [preparing, setPreparing] = useState<{ bytes: number; total: number } | null>(null)

  const releaseSource = () => {
    if (source.current) {
      releaseBackupImportSource(source.current)
    }
    source.current = undefined
  }

  useEffect(() => {
    mounted.current = true
    let openingNotice: ReturnType<typeof setTimeout> | undefined
    const update = (event: Event) => {
      const { selection, state, bytes, total } = event as Event & {
        selection: string; state: string; bytes: number; total: number
      }
      if (state === 'opening') {
        clearTimeout(openingNotice)
        source.current = selection
        openingNotice = setTimeout(() => {
          if (source.current === selection) {
            setPreparing({ bytes: 0, total: -1 })
          }
        }, 350)
      } else if (source.current === selection) {
        clearTimeout(openingNotice)
        if (state === 'copying') {
          setPreparing({ bytes, total })
        } else {
          setPreparing(null)
          if (state !== 'ready') {
            source.current = undefined
          }
          if (state === 'no-space' || state === 'unreadable' || state === 'cache-write') {
            const key = state === 'no-space' ? 'backupStorageFull'
              : state === 'cache-write' ? 'backupTemporaryWriteFailed' : 'backupSourceUnreadable'
            setStatus({ key, error: true })
          }
        }
      }
    }
    window.addEventListener('freeseekBackupSource', update)
    return () => {
      mounted.current = false
      clearTimeout(openingNotice)
      window.removeEventListener('freeseekBackupSource', update)
      pendingChoice.current?.(null)
      if (!importing.current) {
        releaseSource()
      }
    }
  }, [])

  const clearFile = () => {
    releaseSource()
    setPreparing(null)
    if (inputRef.current) {
      inputRef.current.value = ''
    }
    setFile(null)
  }

  const resolveChoices = (ids: ReadonlySet<string> | null) => {
    const resolve = pendingChoice.current
    pendingChoice.current = undefined
    setPreview(null)
    setPhase('writing')
    resolve?.(ids)
  }

  const confirm = async (discardLegacyStaging = false) => {
    if (!file || importing.current) {
      return
    }
    importing.current = true
    setStatus(null)
    setErrorKey(null)
    setProgress(null)
    setPhase('checking')
    let nextPaint = 0
    try {
      const result = await importHistory(
        file,
        (processed, total, reading, sessions) => {
          const now = performance.now()
          if (processed < total && now < nextPaint) {
            return
          }
          nextPaint = now + 80
          setPhase(processed < total ? 'reading' : 'writing')
          setProgress({ processed, total, reading, sessions })
        },
        (preview) =>
          new Promise((resolve) => {
            if (!mounted.current) {
              resolve(null)
              return
            }
            // 有重复项或缺少原件时必须等用户选择，不能静默覆盖。
            expand()
            pendingChoice.current = resolve
            setUseBackup(new Set())
            setPreview(preview)
          }),
        discardLegacyStaging
      )
      clearFile()
      if (result) {
        const { added, kept, replaced } = result
        setStatus({ key: 'historyImportDoneBody', params: { added, kept, replaced } })
        if (useSettingsDialog.getState().importMinimized) {
          showToast({ key: 'historyImportDoneBody', params: { added, kept, replaced } })
        } else {
          setResult(result)
        }
      }
    } catch (error) {
      const key = error instanceof BackupError ? error.key : 'historyImportFailed'
      setErrorKey(key)
      setStatus({ key, error: true })
    } finally {
      importing.current = false
      expand()
      if (!mounted.current) {
        releaseSource()
      }
      setPhase('idle')
    }
  }

  const percent = progress && progress.total > 0
    ? Math.min(phase === 'writing' ? 100 : 99, Math.round(100 * (
        progress.processed + (progress.reading?.total ? progress.reading.bytes / progress.reading.total : 0)
      ) / progress.total))
    : null
  const progressLabel = phase === 'checking'
    ? t('historyImportChecking')
    : phase === 'reading' && progress
      ? t('historyImportProgress', { processed: progress.processed, total: progress.total })
      : t('historyImportWriting')
  return {
    minimized, minimize, expand, percent, progressLabel,
    inputRef,
    openPicker: (restoredId?: string) => {
      const input = inputRef.current
      if (!input || importing.current) {
        return
      }
      clearFile()
      const accept = input.accept
      try {
        if (restoredId) {
          input.accept = 'application/x-freeseek-resume-' + restoredId
        }
        input.click()
      } finally {
        input.accept = accept
      }
    },
    file,
    busy: phase !== 'idle' || (!file && preparing !== null),
    preparing,
    status,
    result,
    phase,
    progress,
    errorKey,
    preview,
    useBackup,
    setUseBackup,
    acceptChoices: () => resolveChoices(useBackup),
    select: (next: File) => {
      if (importing.current) {
        return
      }
      logEvent('backup', 'import.file-selected', { bytes: next.size })
      setErrorKey(null)
      setStatus(null)
      expand()
      setProgress(null)
      setFile(next)
    },
    cancel: () => {
      if (pendingChoice.current) {
        resolveChoices(null)
      } else if (!importing.current) {
        logEvent('backup', 'import.confirmation-cancelled')
        clearFile()
      }
    },
    dismissResult: () => setResult(null),
    confirm,
  }
}

const ResumeSelection = ({ selection, dismiss, resume }: {
  selection: InterruptedImport
  dismiss: () => void
  resume: (id: string) => void
}) => {
  const t = useTranslate()
  const ready = useChatStore((state) => (state.ready || !!state.initError) && !state.importingHistory)
  const restoring = useHistoryVault((state) => state.phase === 'restoring')
  const cancel = () => {
    releaseBackupImportSource(selection.selection)
    dismiss()
  }
  if (!ready || restoring) {
    return null
  }
  return (
    <Modal
      centered
      title={t('historyImportInterrupted')}
      onClose={cancel}
      footer={
        <>
          <Button variant="outlined" size="m" onClick={cancel}>{t('cancel')}</Button>
          <Button size="m" onClick={() => {
            openSettings('data')
            resume(selection.selection)
            dismiss()
          }}>
            {t(selection.readable ? 'historyImportResume' : 'historyImportReselect')}
          </Button>
        </>
      }
    >
      <p className={styles.importSummary}>
        {t(selection.readable ? 'historyImportResumeHint' : 'historyImportLostAccess')}
      </p>
    </Modal>
  )
}

const ImportHistory = ({
  historyImport,
  disabled,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
  disabled: boolean
}) => {
  const t = useTranslate()
  return (
    <div>
      <Row
        icon={<IconUploadOutline14 />}
        label={t('historyImport')}
        description={historyImport.minimized ? historyImport.progressLabel : t('guideFileType')}
        value={historyImport.minimized ? t('historyImportExpand') : undefined}
        target={historyImport.minimized ? 'import-progress' : undefined}
        disabled={disabled && !historyImport.minimized}
        onClick={() => {
          if (historyImport.minimized && historyImport.file) {
            historyImport.expand()
          } else if (!disabled) {
            historyImport.openPicker()
          }
        }}
      />
      {historyImport.minimized && historyImport.file && (
        <div className={styles.importSourceProgress}>
          <ImportProgressBar label={t('historyImportBusyTitle')} percent={historyImport.percent} />
          {historyImport.progress?.sessions && (
            <div className={styles.importProgressHint}>{t('historyImportSessions', historyImport.progress.sessions)}</div>
          )}
        </div>
      )}
      {!historyImport.file && historyImport.preparing && (
        <div className={styles.importSourceProgress}>
          <div className={styles.importSourceLine}>
            <span>
              {t('historyImportPreparingSource')} · {formatSize(historyImport.preparing.bytes)}
              {historyImport.preparing.total > 0 && ` / ${formatSize(historyImport.preparing.total)}`}
            </span>
            <Button size="s" variant="outlined" onClick={historyImport.cancel}>{t('cancel')}</Button>
          </div>
          <ImportProgressBar
            label={t('historyImportPreparingSource')}
            percent={historyImport.preparing.total > 0
              ? Math.min(100, Math.round(100 * historyImport.preparing.bytes / historyImport.preparing.total)) : null}
          />
        </div>
      )}
      {historyImport.status && !historyImport.file ? (
        <div className={clsx(styles.rowNote, historyImport.status.error && styles.errorNote)}>
          {statusText(t, historyImport.status)}
        </div>
      ) : null}
    </div>
  )
}

/** 将全部会话及图片导出为 ZIP 文件并下载 */
const ExportHistory = ({ disabled }: { disabled: boolean }) => {
  const t = useTranslate()
  const empty = useChatStore((state) => state.sessions.length === 0)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<Status>(null)
  const [report, setReport] = useState<Awaited<ReturnType<typeof saveHistoryBackup>>>()

  const onExport = async () => {
    if (disabled || busy || empty) {
      return
    }
    setBusy(true)
    setStatus(null)
    setReport(undefined)
    try {
      const result = await saveHistoryBackup()
      setReport(result)
    } catch (error) {
      setStatus(errorStatus('historyExportFailed', error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <Row
        icon={<IconDownloadOutline16 />}
        label={t('exportAllLabel')}
        disabled={disabled || busy || empty}
        onClick={() => void onExport()}
      />
      {status ? (
        <div className={clsx(styles.rowNote, styles.errorNote)} role="alert">{statusText(t, status)}</div>
      ) : null}
      {report ? (
        <div className={styles.rowNote} role="status">
          {t(report.destination === 'document' ? 'historyExportSaved' : 'historyExportDownloadStarted')}
        </div>
      ) : null}
      {report && report.skipped > 0 ? (
        <div className={clsx(styles.rowNote, styles.warnNote)}>
          {t('historyExportSkipped', { count: report.skipped })}
        </div>
      ) : null}
      {report && report.missingOriginals > 0 ? (
        <div className={clsx(styles.rowNote, styles.warnNote)}>
          {t('historyExportMissingOriginals', { count: report.missingOriginals })}
        </div>
      ) : null}
    </div>
  )
}
