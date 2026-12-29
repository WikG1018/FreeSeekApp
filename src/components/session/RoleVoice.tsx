import { useId, useLayoutEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  IconChevronRightOutline14,
  IconMasksOutline16,
  IconPauseOutline16,
  IconPlayMediaOutline16,
  IconResumeOutline16,
  IconSearchOutline16,
  IconStopOutline16,
  IconWarningOutline16,
} from '../base/icons.js'
import { useOptionPanel } from '../base/OptionPanel.js'
import panelStyles from '../base/OptionPanel.module.css'
import { useSettings } from '../../services/settings.js'
import { useProviders } from '../../services/providers.js'
import { roleVoiceProfile } from '../../services/speech/roleVoiceProfile.js'
import { geminiCast } from '../../services/speech/geminiVoices.js'
import { effectiveVoice, sortRoles, visibleRoleCount } from '../../services/speech/roleTable.js'
import { stopReadAloud, toggleReadAloudPause, useReadAloud } from '../../services/speech/readAloud.js'
import { presetDisplayName, type VoiceRole } from '../../services/speech/roleMarkers.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { ReadingBars } from '../messages/ReadingBars.js'
import { RoleSpeechRecovery } from '../messages/RoleSpeechControls.js'
import { SwitchRow } from '../settings/SettingsRows.js'
import styles from './RoleVoice.module.css'

export type RoleEdit = { role: VoiceRole; query: string; extras: boolean; scrollTop: number }

export const RoleVoiceButton = ({
  roles,
  live,
  onLiveChange,
  onPreview,
  editing,
  onEdit,
}: {
  roles: ReadonlyArray<VoiceRole>
  live: boolean
  onLiveChange: (enabled: boolean) => void
  onPreview: (role: VoiceRole, context?: AudioContext) => void
  editing?: RoleEdit
  onEdit: (selection: RoleEdit) => void
}) => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const roleVoice = useSettings((state) => state.roleVoice)
  const profiles = useProviders((state) => state.profiles)
  const [showExtras, setShowExtras] = useState(editing?.extras ?? false)
  const [query, setQuery] = useState(editing?.query ?? '')
  const searchable = roles.length > 8
  const needle = searchable ? query.trim().toLocaleLowerCase() : ''
  const extraList = useId()
  const listRef = useRef<HTMLDivElement>(null)
  const listTop = useRef(editing?.scrollTop ?? 0)
  const wasEditing = useRef(!!editing)
  const count = visibleRoleCount(roles) || roles.length
  const playback = useReadAloud((state) => state.roleReply ? state : null)
  const playingId = playback?.messageId
  const profile = roleVoiceProfile(profiles, roleVoice)
  const disabled = !roleVoice.enabled || (!count && !live && !profile && !playback)
  const panel = useOptionPanel(t('settingsRoleVoice'), {
    kind: 'artifacts',
    align: 'end',
    measureKey: needle,
    disabled,
  })
  useLayoutEffect(() => {
    if (wasEditing.current && !editing) {
      panel.show()
    }
    wasEditing.current = !!editing
  }, [editing, panel])
  useLayoutEffect(() => {
    if (panel.positioned && listRef.current) {
      listRef.current.scrollTop = useReadAloud.getState().roleReply ? 0 : listTop.current
      listTop.current = 0
    }
  }, [panel.positioned])
  if (disabled) {
    return null
  }

  const googleVoices = panel.open && roleVoice.source === 'gemini'
    ? geminiCast(roleVoice.gemini, roles, roleVoice.extrasShareVoice) : null
  const ordered = panel.open ? sortRoles(roles) : []
  const named = needle
    ? ordered.filter((role) => [role.name, ...role.aliases].some((name) => name.toLocaleLowerCase().includes(needle)))
    : ordered.filter((role) => role.importance !== 'extra')
  const extras = needle ? [] : ordered.filter((role) => role.importance === 'extra')
  const filter = (value: string) => {
    setQuery(value)
    if (listRef.current) {
      listRef.current.scrollTop = 0
    }
  }
  const renderRole = (role: VoiceRole) => {
    const voice = effectiveVoice(role, roleVoice)
    const googleVoice = googleVoices?.get(role.id)
    const label = googleVoice ?? (role.voiceSample && voice.description
      ? t('roleVoiceSampleFixed')
      : voice.description
      ? t('roleVoiceDescriptionShort')
      : voice.preset === 'mimo_default'
        ? t('roleVoiceDefaultPreset')
        : presetDisplayName(voice.preset ?? roleVoice.extraVoice, locale))
    return (
      <VoiceRoleRow
        key={role.id}
        role={role}
        label={label}
        canPreview={!!profile}
        onEdit={() => {
          const current = useReadAloud.getState().messageId
          if (current && roles.some((item) => current === 'preview-' + item.id)) {
            stopReadAloud()
          }
          listTop.current = listRef.current?.scrollTop ?? 0
          panel.close()
          onEdit({ role, query, extras: showExtras, scrollTop: listTop.current })
        }}
        onPreview={() => onPreview(googleVoice ? { ...role, geminiVoice: googleVoice } : role)}
      />
    )
  }

  return (
    <>
      <button
        type="button"
        className={styles.trigger}
        aria-label={count ? t('roleVoiceButtonLabel', { count }) : t('settingsRoleVoice')}
        title={t('settingsRoleVoice')}
        ref={panel.anchorRef}
        data-role-voice-trigger=""
        data-open={panel.open || undefined}
        {...panel.trigger}
        onClick={() => {
          filter('')
          panel.trigger.onClick()
        }}
      >
        {playback?.failure ? <IconWarningOutline16 /> : playback?.status === 'paused'
          ? <IconPauseOutline16 /> : playback?.status === 'loading' || playback?.status === 'playing'
            ? <ReadingBars mode={playback.status} /> : <IconMasksOutline16 />}
        {count > 0 && <span aria-hidden>{count}</span>}
      </button>
      {panel.open &&
        panel.render(
          <>
            <div className={styles.heading}>
              <strong>{t('settingsRoleVoice')}</strong>
              {roles.length > 0 && <span>{needle
                ? t('roleVoiceMatches', { count: named.length })
                : t('roleVoiceCount', { count: roles.length })}</span>}
            </div>
            {searchable && (
              <div className={panelStyles.filter}>
                <IconSearchOutline16 />
                <input type="text" inputMode="search" enterKeyHint="search" autoComplete="off"
                  aria-label={t('roleVoiceSearch')} placeholder={t('roleVoiceSearch')} value={query}
                  onChange={(event) => filter(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                      event.currentTarget.blur()
                    }
                  }} />
                {query && <button type="button" className={styles.clear} onClick={() => filter('')}>
                  {t('roleVoiceClear')}
                </button>}
              </div>
            )}
            <div ref={listRef} className={styles.scroll} data-testid="role-voice-list" data-scroll-edge="">
              <div data-scroll-edge-content="">
                {playingId && (
                  <div className={styles.player}>
                    <div className={styles.playerStatus}>
                      <strong>{t(playback.failure ? 'roleVoicePlaybackFailed'
                        : playback.status === 'paused' ? 'roleVoiceControlPaused'
                        : playback.retrying ? 'roleVoiceControlRetrying'
                        : playback.speakingRole ? 'roleVoiceNowReading'
                        : playback.waitingForText ? 'roleVoiceControlWaiting' : 'roleVoiceControlPreparing',
                      { name: playback.speakingRole ?? '' })}</strong>
                      {!playback.failure && (
                        <button type="button" data-panel-item="" className={styles.preview}
                          aria-label={t(playback.status === 'paused' ? 'ttsResume' : 'ttsPause')}
                          onClick={() => toggleReadAloudPause(playingId)}>
                          {playback.status === 'paused' ? <IconResumeOutline16 /> : <IconPauseOutline16 />}
                        </button>
                      )}
                      <button type="button" data-panel-item="" className={styles.preview}
                        aria-label={t('ttsStop')} onClick={stopReadAloud}><IconStopOutline16 /></button>
                    </div>
                    {playback.failure
                      ? <RoleSpeechRecovery messageId={playingId} />
                      : playback.speakingText && <p className={styles.currentLine}>{playback.speakingText}</p>}
                  </div>
                )}
                {!needle && (profile || live) && <div className={styles.livePreference}>
                  <SwitchRow panelItem label={t('roleVoiceLive')} checked={live}
                    change={onLiveChange} description={t(live ? 'roleVoiceLiveEnabled' : 'roleVoiceLiveDescription')} />
                </div>}
                {profile && !count && <p className={styles.empty}>{t('roleVoiceEmpty')}</p>}
                {!profile && !needle && (
                  <button
                    type="button"
                    className={styles.configuration}
                    data-panel-item=""
                    onClick={() => {
                      panel.close()
                      openSettings('chatSpeech', { backToConversation: true })
                    }}
                  >
                    <span>
                      <strong>{t('settingsRoleVoiceModelMissing')}</strong>
                      <small>{t('settingsRoleVoiceModelGo')}</small>
                    </span>
                    <IconChevronRightOutline14 />
                  </button>
                )}
                {!!needle && !named.length && <p className={styles.empty}>{t('roleVoiceNoMatches')}</p>}
                {named.length > 0 && <ul className={styles.list}>{named.map(renderRole)}</ul>}
                {extras.length > 0 && (
                  <>
                    <button
                      type="button"
                      className={styles.foldRow}
                      data-panel-item=""
                      aria-expanded={showExtras}
                      aria-controls={extraList}
                      onClick={() => setShowExtras(!showExtras)}
                    >
                      <IconChevronRightOutline14 />
                      <span>{t('roleVoiceOthers', { count: extras.length })}</span>
                      <span>
                        {roleVoice.extrasShareVoice
                          ? t('roleVoiceSharedVoice')
                          : t('roleVoiceOwnVoices')}
                      </span>
                    </button>
                    <ul id={extraList} className={styles.list} hidden={!showExtras}>
                      {showExtras && extras.map(renderRole)}
                    </ul>
                  </>
                )}
              </div>
            </div>
          </>
        )}
    </>
  )
}

const VoiceRoleRow = ({
  role,
  label,
  canPreview,
  onEdit,
  onPreview,
}: {
  role: VoiceRole
  label: string
  canPreview: boolean
  onEdit: () => void
  onPreview: () => void
}) => {
  const t = useTranslate()
  const playback = useReadAloud((state) =>
    state.messageId === 'preview-' + role.id ? state.status : 'idle'
  )
  const previewLabel =
    playback === 'idle' ? t('roleVoicePreview', { name: role.name }) : t('ttsStop')
  const meta = [t(`roleVoiceImportance_${role.importance}`), ...role.aliases].join(' · ')
  return (
    <li className={styles.row}>
      {canPreview && (
        <button
          type="button"
          className={styles.preview}
          aria-label={previewLabel}
          title={previewLabel}
          data-panel-item=""
          onClick={onPreview}
        >
          {playback === 'loading' || playback === 'playing' ? <ReadingBars mode={playback} /> : <IconPlayMediaOutline16 />}
        </button>
      )}
      <button
        type="button"
        className={styles.editRole}
        aria-label={t('roleVoiceEdit', { name: role.name })}
        data-panel-item=""
        onClick={onEdit}
      >
        <span className={styles.copy}>
          <span className={styles.copyName}>{role.name}</span>
          <span className={styles.copyMeta}>{meta}</span>
        </span>
        <span className={styles.copyVoice}>{label}</span>
        <IconChevronRightOutline14 />
      </button>
    </li>
  )
}
