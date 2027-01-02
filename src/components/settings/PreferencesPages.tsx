import {
  languageLabel,
  languageNames,
  locales,
  systemLanguage,
  type LanguagePreference,
} from '../../i18n/locales.js'
import { useEffect, useId, useState } from 'react'
import { Capacitor } from '@capacitor/core'
import { markFor, setAppIcon, useAppIcon, type AppIcon } from '../../services/appIcon.js'
import { App as CapacitorApp } from '@capacitor/app'
import {
  hasAndroidBackgroundWork,
  openTaskNotificationSettings,
  readTaskNotificationPermission,
  setLiveTaskProgress,
} from '../../services/tasks/goalBridge.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { markNotificationPermissionHandled } from '../../services/notifications.js'
import {
  setFontScale,
  setComposerEnter,
  setFsTheme,
  setLocale,
  setShowModelSwitcher,
  setShowReasoningPicker,
  setShowUsage,
  setShowWelcomeIsle,
  setStartupPage,
  setThemePreference,
  setTtsVoice,
  setUseSystemFont,
  setRoleVoice,
  useSettings,
  usesDarkPalette,
  type FsTheme,
  type ThemePreference,
} from '../../services/settings.js'
import { MIMO_PRESET_VOICES, presetDisplayName } from '../../services/speech/roleMarkers.js'
import { stopReadAloud } from '../../services/speech/readAloud.js'
import { geminiSpeechProfile, roleVoiceProfile } from '../../services/speech/roleVoiceProfile.js'
import { geminiVoiceOptions } from '../../services/speech/geminiVoices.js'
import { useProviders } from '../../services/providers.js'
import { IconCheckOutline16 } from '../base/icons.js'
import { Select } from '../base/Select.js'
import { Row, Section, SwitchRow } from './SettingsRows.js'
import { SettingsDisclosure } from './SettingsDisclosure.js'
import { CompressionPreferencesSection } from './CompressionPreferences.js'
import { themeModeLabels, themeStyleLabels } from './appearanceOptions.js'
import { ThemeSwatch } from './ThemeSwatch.js'
import styles from './Settings.module.css'

const themeModes = Object.keys(themeModeLabels) as ThemePreference[]
const themeStyles = Object.keys(themeStyleLabels) as FsTheme[]
const fontChoices: { value: number; label: TranslationKey }[] = [
  { value: 0.9, label: 'fontSmall' },
  { value: 1, label: 'fontDefault' },
  { value: 1.1, label: 'fontLarge' },
  { value: 1.2, label: 'fontExtraLarge' },
]

const iconLabels = { whales: 'appIconWhales', classic: 'appIconClassic' } as const
const IconPicker = () => {
  const t = useTranslate()
  const name = useId()
  const current = useAppIcon()
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const choose = async (icon: AppIcon) => {
    setFailed(false)
    setPending(true)
    setFailed(!(await setAppIcon(icon)))
    setPending(false)
  }
  return (
    <Section title={t('appIconTitle')}>
      <div
        className={styles.themeChoices + ' ' + styles.iconChoices}
        role="radiogroup"
        aria-label={t('appIconTitle')}
        aria-busy={pending}
      >
        {(['whales', 'classic'] as const).map((icon) => (
          <label
            key={icon}
            className={styles.themeChoice}
            data-app-icon-choice={icon}
            data-selected={current === icon}
          >
            <input
              type="radio"
              name={name}
              checked={current === icon}
              disabled={pending}
              onChange={() => void choose(icon)}
            />
            <img src={markFor(icon)} alt="" draggable={false} />
            <span>{t(iconLabels[icon])}</span>
            {current === icon && <IconCheckOutline16 aria-hidden />}
          </label>
        ))}
      </div>
      {failed ? (
        <p className={styles.errorNote} role="alert">{t('appIconFailed')}</p>
      ) : (
        <p className={styles.iconNote}>
          {t(Capacitor.getPlatform() === 'android'
            ? 'appIconAndroidHint'
            : window.freeseekCaption ? 'appIconWindowsHint' : 'appIconWebHint')}
        </p>
      )}
    </Section>
  )
}

export const AppearancePage = () => {
  const t = useTranslate()
  const { themePreference, fsTheme, fontScale, useSystemFont, showWelcomeIsle } =
    useSettings()
  const [fontSaveFailed, setFontSaveFailed] = useState(false)
  const [sizeSaveFailed, setSizeSaveFailed] = useState(false)
  const name = useId()
  const [themeSaveFailed, setThemeSaveFailed] = useState(false)
  const darkModeLocked = usesDarkPalette(fsTheme)
  return (
    <>
      <Section title={t('avatarMenuSettingsDialogThemeItemLabel')}>
        <div className={styles.themeStyleHeading} aria-hidden="true">
          {t('settingsThemeStyle')}
        </div>
        <div
          className={styles.themeStyleGrid}
          role="radiogroup"
          aria-label={t('settingsThemeStyle')}
        >
          {themeStyles.map((value) => (
            <label
              key={value}
              className={styles.themeChoice}
              data-theme-style-choice={value}
              data-selected={fsTheme === value}
            >
              <input
                type="radio"
                name={name + '-style'}
                checked={fsTheme === value}
                onChange={() => setThemeSaveFailed(!setFsTheme(value))}
              />
              <ThemeSwatch theme={value} preview />
              <span>{t(themeStyleLabels[value])}</span>
              {fsTheme === value && <IconCheckOutline16 aria-hidden />}
            </label>
          ))}
        </div>
        {themeSaveFailed && (
          <p className={styles.errorNote} role="alert">
            {t('settingsThemeSaveFailed')}
          </p>
        )}
        {darkModeLocked ? (
          <p className={styles.themeLockedHint}>{t('themeDisabledByFsTheme')}</p>
        ) : (
          <div
            className={styles.themeChoices}
            role="radiogroup"
            aria-label={t('avatarMenuSettingsDialogThemeItemLabel')}
          >
            {themeModes.map((mode) => (
              <label
                key={mode}
                className={styles.themeChoice}
                data-selected={themePreference === mode}
              >
                <input
                  type="radio"
                  name={name + '-theme'}
                  checked={themePreference === mode}
                  onChange={() => setThemeSaveFailed(!setThemePreference(mode))}
                />
                <span className={styles.themeSwatch} data-theme={mode} aria-hidden>
                  <i />
                  <i />
                </span>
                <span>{t(themeModeLabels[mode])}</span>
                {themePreference === mode && <IconCheckOutline16 aria-hidden />}
              </label>
            ))}
          </div>
        )}
        {fsTheme !== 'classic' && (
          <SwitchRow
            label={t('settingsWelcomeIsle')}
            checked={showWelcomeIsle}
            change={(enabled) => setThemeSaveFailed(!setShowWelcomeIsle(enabled))}
          />
        )}
      </Section>
      <IconPicker />
      <Section title={t('settingsFont')}>
        <Select
          ariaLabel={t('settingsFontFamily')}
          settingRow="value"
          value={useSystemFont ? 'system' : 'misans'}
          options={[
            { value: 'system', label: t('settingsFontSystem') },
            { value: 'misans', label: t('settingsFontMiSans') },
          ]}
          onChange={(font) => setFontSaveFailed(!setUseSystemFont(font === 'system'))}
        />
        {fontSaveFailed && (
          <p className={styles.errorNote} role="alert">
            {t('settingsFontSaveFailed')}
          </p>
        )}
        <div className={styles.fontPreview}>{t('settingsFontPreview')}</div>
        <div className={styles.segments} role="radiogroup" aria-label={t('settingsFontSize')}>
          {fontChoices.map((option) => (
            <label key={option.value} data-selected={Math.abs(fontScale - option.value) < 0.001}>
              <input
                type="radio"
                name={name + '-font'}
                checked={Math.abs(fontScale - option.value) < 0.001}
                onChange={() => setSizeSaveFailed(!setFontScale(option.value))}
              />
              {t(option.label)}
            </label>
          ))}
        </div>
        {sizeSaveFailed && <PreferenceSaveError />}
      </Section>
      <LanguagePicker />
    </>
  )
}

const LanguagePicker = () => {
  const t = useTranslate()
  const locale = useSettings((s) => s.locale)
  const preference = useSettings((s) => s.languagePreference)
  const loading = useSettings((s) => s.loadingLanguage)
  const error = useSettings((s) => s.languageError)
  const system = systemLanguage()
  return (
    <Section title={t('settingsLocalePreference')}>
      <Select<LanguagePreference>
        ariaLabel={t('languageSetting')}
        settingRow="value"
        value={preference}
        showSelectedDetail={preference === 'system'}
        options={[
          { value: 'system', label: t('languageSystem'), detail: languageNames[system] },
          ...locales.map((value) => {
            const label = languageNames[value]
            const local = languageLabel(value, locale)
            return {
              value,
              label,
              lang: value,
              detail: label === local ? undefined : local,
              keywords: [value, languageLabel(value, 'en-US'), languageLabel(value, 'zh-CN')],
            }
          }),
        ]}
        onChange={(chosen) => {
          void setLocale(chosen)
        }}
      />
      {loading && (
        <p className={styles.iconNote} role="status">
          {t('languageLoading', { language: languageNames[loading] })}
        </p>
      )}
      {error === 'save' && <PreferenceSaveError />}
      {error === 'load' && (
        <p className={styles.errorNote} role="alert">
          {t('languageFailed')}
        </p>
      )}
    </Section>
  )
}

const BackgroundNotifications = () => {
  const t = useTranslate()
  const [status, setStatus] = useState<Awaited<ReturnType<typeof readTaskNotificationPermission>>>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<TranslationKey>()
  useEffect(() => {
    let active = true
    const refresh = () => {
      void readTaskNotificationPermission()
        .then((current) => {
          if (active) {
            setStatus(current)
          }
        })
        .catch(() => {})
    }
    refresh()
    const listener = CapacitorApp.addListener('appStateChange', ({ isActive }) => {
      if (isActive) {
        refresh()
      }
    })
    return () => {
      active = false
      void listener.then((handle) => handle.remove()).catch(() => {})
    }
  }, [])
  const granted = status?.granted
  const liveProgress = status?.liveProgressEnabled
  const saveLiveProgress = async (enabled: boolean) => {
    setBusy(true)
    setError(undefined)
    try {
      setStatus(await setLiveTaskProgress(enabled))
    } catch {
      setError('settingsLiveProgressSaveError')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Section title={t('settingsBackgroundSection')}>
      <Row
        label={t('settingsBackgroundNotifications')}
        description={t('settingsBackgroundNotificationsHelp')}
        value={
          granted === undefined
            ? undefined
            : t(granted ? 'settingsBackgroundAllowed' : 'settingsBackgroundDenied')
        }
        disabled={busy}
        onClick={async () => {
          setBusy(true)
          setError(undefined)
          try {
            setStatus(await openTaskNotificationSettings())
            markNotificationPermissionHandled()
          } catch {
            setError('settingsBackgroundOpenError')
          } finally {
            setBusy(false)
          }
        }}
      />
      {liveProgress !== undefined && (
        <SwitchRow
          label={t('settingsLiveProgress')}
          prominent={false}
          description={t(
            liveProgress && status?.liveProgressAllowed === false
              ? 'settingsLiveProgressPermission'
              : 'settingsLiveProgressHelp'
          )}
          checked={liveProgress}
          disabled={busy}
          change={saveLiveProgress}
        />
      )}
      {error && (
        <p className={`${styles.paragraph} ${styles.errorNote}`} role="alert">
          {t(error)}
        </p>
      )}
    </Section>
  )
}

const PreferenceSaveError = () => {
  const t = useTranslate()
  return <p className={styles.errorNote} role="alert">{t('settingsPreferenceSaveFailed')}</p>
}

const PreferenceSwitch = ({ label, checked, change }: {
  label: string
  checked: boolean
  change: (enabled: boolean) => boolean
}) => {
  const [failed, setFailed] = useState(false)
  return (
    <>
      <SwitchRow label={label} checked={checked} change={(value) => setFailed(!change(value))} />
      {failed && <PreferenceSaveError />}
    </>
  )
}

type SpeechNavigation = { openSpeech: () => void; openPlain: () => void }
export const ChatPreferencesPage = ({ openSpeech, openPlain }: SpeechNavigation) => {
  const t = useTranslate()
  const startupPage = useSettings((s) => s.startupPage)
  const [startupSaveFailed, setStartupSaveFailed] = useState(false)
  const composerEnter = useSettings((s) => s.composerEnter)
  const [composerSaveFailed, setComposerSaveFailed] = useState(false)
  const showModelSwitcher = useSettings((s) => s.showModelSwitcher),
    showReasoningPicker = useSettings((s) => s.showReasoningPicker),
    showUsage = useSettings((s) => s.showUsage)
  return (
    <>
      <Section title={t('settingsStartupAndInput')}>
        <Select
          ariaLabel={t('settingsStartupPage')}
          settingRow="value"
          compactMenu
          value={startupPage}
          options={[
            { value: 'last-chat', label: t('settingsStartupLastChat') },
            { value: 'new-chat', label: t('settingsStartupNewChat') },
          ]}
          onChange={(page) =>
            void setStartupPage(page).then((saved) => setStartupSaveFailed(!saved))
          }
        />
        {startupSaveFailed && (
          <p className={`${styles.paragraph} ${styles.errorNote}`} role="alert">
            {t('settingsStartupSaveFailed')}
          </p>
        )}
        <Select
          ariaLabel={t('settingsComposerEnter')}
          settingRow="value"
          compactMenu
          value={composerEnter}
          options={[
            { value: 'send', label: t('settingsComposerSend') },
            { value: 'newline', label: t('settingsComposerNewline') },
          ]}
          onChange={(value) => setComposerSaveFailed(!setComposerEnter(value))}
        />
        {composerSaveFailed && (
          <p className={`${styles.paragraph} ${styles.errorNote}`} role="alert">
            {t('settingsComposerSaveFailed')}
          </p>
        )}
      </Section>
      <Section title={t('settingsChatDisplay')}>
        <PreferenceSwitch
          label={t('providerShowSwitcher')}
          checked={showModelSwitcher}
          change={setShowModelSwitcher}
        />
        {showModelSwitcher && (
          <PreferenceSwitch
            label={t('showReasoningPicker')}
            checked={showReasoningPicker}
            change={setShowReasoningPicker}
          />
        )}
        <PreferenceSwitch label={t('settingsShowUsage')} checked={showUsage} change={setShowUsage} />
      </Section>
      <ReadAloudPreferences openSpeech={openSpeech} openPlain={openPlain} />
      <CompressionPreferencesSection />
      {hasAndroidBackgroundWork() && <BackgroundNotifications />}
    </>
  )
}

const ReadAloudPreferences = ({ openSpeech, openPlain }: SpeechNavigation) => {
  const t = useTranslate()
  const roleVoice = useSettings((s) => s.roleVoice)
  const locale = useSettings((s) => s.locale)
  const voice = useSettings((s) => s.ttsVoice)
  const hasDeepSeekKey = useSettings((s) => Boolean(s.apiKey?.trim()))
  const profiles = useProviders((s) => s.profiles)
  const [failed, setFailed] = useState<'mode' | 'plain' | 'roles'>()
  const saveRole = (patch: Parameters<typeof setRoleVoice>[0]) => {
    setFailed(setRoleVoice(patch) ? undefined : 'roles')
  }
  const mode = roleVoice.enabled ? 'characters' : 'plain'
  const profile = roleVoice.enabled ? roleVoiceProfile(profiles, roleVoice) : null
  const google = roleVoice.source === 'gemini'
  const googlePlain = roleVoice.plainSource === 'gemini'
  const hasGoogle = Boolean(geminiSpeechProfile(profiles, roleVoice.gemini))
  const hasPlain = googlePlain ? hasGoogle : hasDeepSeekKey
  const voiceOptions = MIMO_PRESET_VOICES.map((voice) => ({
    value: voice.id,
    label: t('settingsRoleVoicePresetOption', {
      name: presetDisplayName(voice.id, locale),
      kind: t(voice.tone),
    }),
    shortLabel: presetDisplayName(voice.id, locale),
  }))
  const plainVoice = (
    <>
      <Select
        ariaLabel={t(roleVoice.enabled ? 'settingsFallbackService' : 'settingsReadAloudService')}
        settingRow="value"
        compactMenu
        value={roleVoice.plainSource}
        options={[
          { value: 'deepseek', label: 'DeepSeek' },
          { value: 'gemini', label: 'Google Gemini' },
        ]}
        onChange={(plainSource) => {
          if (plainSource === 'gemini' && !hasGoogle) {
            openPlain()
          } else if (setRoleVoice({ plainSource })) {
            stopReadAloud()
            setFailed(undefined)
          } else {
            setFailed('plain')
          }
        }}
      />
      {googlePlain ? (
        <Row label={t('geminiSpeechTitle')} target="plainSpeech" onClick={openPlain}
          value={hasGoogle ? roleVoice.gemini.voice : t('settingsSpeechNeedsSetup')} />
      ) : <Select
        ariaLabel={t(roleVoice.enabled ? 'settingsFallbackReadVoice' : 'settingsTtsVoice')}
        settingRow="value"
        compactMenu
        value={voice}
        options={[
          { value: 'stella', label: t('settingsTtsVoiceStella') },
          { value: 'tide', label: t('settingsTtsVoiceTide') },
        ]}
        onChange={(next) => setFailed(setTtsVoice(next) ? undefined : 'plain')}
      />}
      {failed === 'plain' ? (
        <div className={`${styles.rowNote} ${styles.errorNote}`} role="alert">
          {t('settingsReadAloudSaveFailed')}
        </div>
      ) : roleVoice.enabled || !hasPlain ? (
        <div className={styles.rowNote}>
          {t(hasPlain ? 'settingsFallbackReadVoiceHint' : googlePlain ? 'ttsGeminiNeedsSetup' : 'settingsPlainReadAloudNeedKey')}
        </div>
      ) : null}
    </>
  )
  return (
    <Section title={t('settingsReadAloud')}>
      <Select
        ariaLabel={t('settingsReadAloudMode')}
        settingRow="value"
        compactMenu
        showSelectedDetail={false}
        value={mode}
        options={[
          {
            value: 'plain',
            label: t('settingsPlainReadAloud'),
            detail: t('settingsPlainReadAloudHint'),
          },
          {
            value: 'characters',
            label: t('settingsRoleVoice'),
            detail: t('settingsRoleVoiceHint'),
          },
        ]}
        onChange={(next) => {
          if (next === mode) {
            return
          }
          if (setRoleVoice({ enabled: next === 'characters' })) {
            stopReadAloud()
            setFailed(undefined)
          } else {
            setFailed('mode')
          }
        }}
      />
      {failed === 'mode' && (
        <div className={`${styles.rowNote} ${styles.errorNote}`} role="alert">
          {t('settingsReadAloudSaveFailed')}
        </div>
      )}
      {roleVoice.enabled ? (
        <>
          <Row
            label={t('providerSpeechTitle')}
            className={styles.readAloudService}
            target="chatSpeech"
            value={
              profile
                ? roleVoice.source === 'custom'
                  ? t('providerSpeechCustom')
                  : profile.name
                : t('settingsSpeechNeedsSetup')
            }
            description={!profile && hasPlain && !google ? t('settingsSpeechFallbackActive') : undefined}
            onClick={openSpeech}
          />
          <SettingsDisclosure title={t('settingsRoleVoiceDefaults')} settingRow>
            {google ? (
              <Select
                ariaLabel={t('settingsRoleVoiceNarrator')}
                settingRow="value"
                compactMenu
                value={roleVoice.gemini.narrator}
                options={geminiVoiceOptions(t)}
                onChange={(narrator) => saveRole({ gemini: { ...roleVoice.gemini, narrator } })}
              />
            ) : <Select
              ariaLabel={t('settingsRoleVoiceNarrator')}
              settingRow="value"
              compactMenu
              value={roleVoice.narratorVoice}
              options={voiceOptions}
              onChange={(narratorVoice) => saveRole({ narratorVoice })}
            />}
            <div className={styles.rowNote}>{t('settingsRoleVoiceNarratorHint')}</div>
            <Select
              ariaLabel={t('settingsRoleVoiceLead')}
              settingRow="value"
              compactMenu
              showSelectedDetail={false}
              value={roleVoice.leadVoice}
              options={[
                {
                  value: 'description',
                  label: t(google ? 'geminiVoiceStyled' : 'settingsLeadVoiceDescribed'),
                  detail: t(google ? 'geminiVoiceStyledHint' : 'settingsLeadVoiceDescribedHint'),
                },
                {
                  value: 'preset',
                  label: t('settingsLeadVoicePreset'),
                  detail: t('settingsLeadVoicePresetHint'),
                },
              ]}
              onChange={(leadVoice) => saveRole({ leadVoice })}
            />
            <SwitchRow
              label={t('settingsRoleVoiceShare')}
              checked={roleVoice.extrasShareVoice}
              change={(extrasShareVoice) => saveRole({ extrasShareVoice })}
            />
            {roleVoice.extrasShareVoice && (
              <>
                {google ? (
                  <Select
                    ariaLabel={t('settingsRoleVoiceExtra')}
                    settingRow="value"
                    compactMenu
                    value={roleVoice.gemini.extra}
                    options={geminiVoiceOptions(t)}
                    onChange={(extra) => saveRole({ gemini: { ...roleVoice.gemini, extra } })}
                  />
                ) : <Select
                  ariaLabel={t('settingsRoleVoiceExtra')}
                  settingRow="value"
                  compactMenu
                  value={roleVoice.extraVoice}
                  options={voiceOptions}
                  onChange={(extraVoice) => saveRole({ extraVoice })}
                />}
                <div className={styles.rowNote}>{t('settingsRoleVoiceShareHint')}</div>
              </>
            )}
            {failed === 'roles' && (
              <div className={`${styles.rowNote} ${styles.errorNote}`} role="alert">
                {t('settingsReadAloudSaveFailed')}
              </div>
            )}
            {plainVoice}
          </SettingsDisclosure>
        </>
      ) : (
        plainVoice
      )}
    </Section>
  )
}
