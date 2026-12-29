import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { watchUiMotion } from '../../utils/uiMotion.js'
import { useTranslate } from '../../i18n/index.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { IconCloseOutline16, IconEditOutline16, IconRefreshOutline16, IconStopFill16 } from '../base/icons.js'
import { Select } from '../base/Select.js'
import { SettingsDisclosure } from '../settings/SettingsDisclosure.js'
import {
  DEFAULT_NARRATOR_VOICE, MAX_ROLE_ALIASES, MAX_ROLE_NAME, MAX_ROLE_TEXT, MIMO_PRESET_VOICES,
  presetDisplayName, presetForGender, presetVoiceGender, roleNameKey, splitAliases, voiceGenderFromDescription,
  type MiMoPresetVoice, type RoleImportance, type VoiceGender, type VoiceRole,
} from '../../services/speech/roleMarkers.js'
import { ApiError } from '../../services/api/errorTypes.js'
import { regenerateVoiceDescription } from '../../services/speech/roleVoiceGenerate.js'
import { useSettings } from '../../services/settings.js'
import type { SpeechProfile } from '../../services/api/speech.js'
import { geminiCast, geminiVoiceOptions, matchesGeminiGender } from '../../services/speech/geminiVoices.js'
import { isMiMoHost } from '../../services/providerPresets.js'
import geminiIcon from '../../assets/providers/gemini.png'
import mimoIcon from '../../assets/providers/xiaomimimo.png'
import { useRoleAudition } from './useRoleAudition.js'
import { RoleVoiceAudition } from './RoleVoiceAudition.js'
import styles from './RoleVoiceDialog.module.css'

export type RoleVoiceSaveResult = 'saved' | 'conflict' | 'failed'

type EditorProps = {
  role: VoiceRole
  roles: ReadonlyArray<VoiceRole>
  profile: SpeechProfile | null
  extraVoice: MiMoPresetVoice
  extrasShareVoice: boolean
  onSave: (next: VoiceRole, sample?: Blob) => Promise<RoleVoiceSaveResult>
  onClose: () => void
}

const SpeechService = ({ profile }: Pick<EditorProps, 'profile'>) => {
  const t = useTranslate()
  if (!profile) {
    return <span className={styles.service}>{t('roleVoiceNoService')}</span>
  }
  const google = !!profile.geminiSpeech
  let mimo = false
  try {
    mimo = isMiMoHost(new URL(profile.url).hostname)
  } catch {
    // A legacy connection can be edited even if its address is no longer usable.
  }
  return (
    <span className={styles.service}>
      {(google || mimo) && <img src={google ? geminiIcon : mimoIcon} data-mimo={mimo || undefined} alt="" />}
      {google ? 'Gemini' : mimo ? 'MiMo' : t('roleVoiceCustomService')}
    </span>
  )
}

// Animate only the changing voice controls. Leave keyboard resize, scrolling and the footer alone.
const useVoiceLayout = (layout: string) => {
  const element = useRef<HTMLDivElement>(null)
  const previous = useRef<{ width: number; height: number }>()
  useLayoutEffect(() => {
    const panel = element.current
    if (!panel) {
      return
    }
    const before = previous.current
    const width = panel.offsetWidth
    const height = panel.offsetHeight
    previous.current = { width, height }
    if (!before || before.width !== width || before.height === height || document.hidden ||
      !panel.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return
    }
    return watchUiMotion(panel.animate([
      { height: before.height + 'px', overflow: 'hidden' },
      { height: height + 'px', overflow: 'hidden' },
    ], { duration: 175, easing: 'cubic-bezier(.2,.72,.25,1)' }))
  }, [layout])
  return element
}

export const RoleVoiceDialog = ({ role, roles, profile, extraVoice, extrasShareVoice, onSave, onClose }: EditorProps) => {
  const t = useTranslate()
  const id = useId()
  const locale = useSettings((s) => s.locale)
  const settings = useSettings((s) => s.roleVoice)
  const gemini = settings.source === 'gemini' ? settings.gemini : null
  const [name, setName] = useState(role.name)
  const [aliases, setAliases] = useState(role.aliases)
  const [aliasDraft, setAliasDraft] = useState('')
  const [nature, setNature] = useState(role.nature)
  const [importance, setImportance] = useState(role.importance)
  const [voiceGender, setVoiceGender] = useState(role.voiceGender)
  const [mode, setMode] = useState<'preset' | 'description'>(
    role.description && !role.preset ? 'description' : 'preset'
  )
  const [preset, setPreset] = useState<MiMoPresetVoice>(() =>
    role.source === 'model' && roleNameKey(role.name) === '旁白'
      ? settings.narratorVoice : presetForGender(role.preset ?? DEFAULT_NARRATOR_VOICE, role.voiceGender)
  )
  const [googleVoice, setGoogleVoice] = useState(role.geminiVoice &&
    matchesGeminiGender(role.geminiVoice, role.voiceGender) ? role.geminiVoice : undefined)
  const [description, setDescription] = useState(role.description ?? '')
  const [beforeRewrite, setBeforeRewrite] = useState<string>()
  const [rewriting, setRewriting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [descriptionError, setDescriptionError] = useState('')
  const [expanded, setExpanded] = useState(false)
  const alive = useRef(true)
  const rewriteController = useRef<AbortController>()
  const nameInput = useRef<HTMLInputElement>(null)
  const descriptionInput = useRef<HTMLTextAreaElement>(null)
  const form = useRef<HTMLDivElement>(null)
  const details = useRef<HTMLDivElement>(null)
  const revealingDetails = useRef(false)
  const narrator = roleNameKey(name) === '旁白'
  const shared = !gemini && !narrator && importance === 'extra' && extrasShareVoice && role.source === 'model'
  const presetOnly = narrator || importance === 'extra'
  const described = !gemini && !presetOnly && mode === 'description'
  const gender = narrator ? undefined : voiceGender
  const renamed = !!name.trim() && roleNameKey(name) !== roleNameKey(role.name)

  // The exact draft used for preview is also committed. Keep a Gemini override separate from MiMo samples.
  const draft: VoiceRole = {
    ...role, name: name.trim() || role.name, nature: nature.trim(), importance, voiceGender: gender, source: 'user',
    ...(gemini ? { geminiVoice: googleVoice } : {
      preset: described ? undefined : presetForGender(preset, gender),
      description: described ? description.trim() : undefined,
      voiceSample: undefined,
    }),
  }
  const automatic = gemini ? geminiCast(gemini, roles.map((item) =>
    item.id === role.id ? { ...draft, geminiVoice: undefined } : item
  ), extrasShareVoice).get(role.id) ?? gemini.narrator : undefined
  const audio = useRoleAudition(role,
    gemini ? { ...draft, geminiVoice: googleVoice ?? automatic } : draft,
    profile, described, extraVoice)
  const busy = !!audio.pending || saving
  const canRestore = !gemini && !narrator && role.voiceSample && (!audio.saved || audio.candidate)
  const voiceLayout = useVoiceLayout([narrator, presetOnly, described, !!canRestore, !!audio.candidate].join('-'))

  useLayoutEffect(() => {
    // The details disclosure can still be expanding when the keyboard settles.
    const fields = form.current
    const scroller = fields?.closest('[data-scroll-edge]')
    if (!fields || !scroller) {
      return
    }
    const resize = new ResizeObserver(() => {
      const focus = document.activeElement
      if (focus?.matches('input, textarea') && fields.contains(focus)) {
        revealingDetails.current = false
        focus.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      } else if (revealingDetails.current && details.current) {
        // Follow only the user's expansion. Never keep snapping back while they scroll or add aliases.
        const section = details.current.closest('section')
        const shelf = details.current.closest<HTMLElement>('[aria-hidden]')
        section?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        if (!shelf || shelf.offsetHeight >= shelf.scrollHeight) {
          revealingDetails.current = false
        }
      }
    })
    resize.observe(fields)
    resize.observe(scroller)
    return () => resize.disconnect()
  }, [])

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      rewriteController.current?.abort()
    }
  }, [])

  const collectAliases = () => {
    const seen = new Set([roleNameKey(name)])
    return [...aliases, ...splitAliases(aliasDraft, name, MAX_ROLE_ALIASES + 1)]
      .map((alias) => alias.trim())
      .filter((alias) => {
        const key = roleNameKey(alias)
        if (!key || seen.has(key)) {
          return false
        }
        seen.add(key)
        return true
      })
  }
  const addAlias = () => {
    if (!aliasDraft.trim()) {
      return
    }
    const next = collectAliases()
    if (next.length > MAX_ROLE_ALIASES) {
      setError(t('roleVoiceAliasLimit', { count: MAX_ROLE_ALIASES }))
      return
    }
    setAliases(next)
    setAliasDraft('')
  }

  const stopRewrite = () => {
    rewriteController.current?.abort()
    rewriteController.current = undefined
    setRewriting(false)
  }
  const resetFeedback = () => {
    stopRewrite()
    audio.stop()
    setDescriptionError('')
    setError('')
  }
  const rewrite = async () => {
    if (rewriteController.current) {
      stopRewrite()
      return
    }
    resetFeedback()
    const request = new AbortController()
    rewriteController.current = request
    setRewriting(true)
    try {
      const value = await regenerateVoiceDescription({
        name: draft.name, nature, importance, aliases: collectAliases(), voiceGender, description,
      }, request.signal)
      if (!request.signal.aborted) {
        setBeforeRewrite(description)
        setDescription(value)
      }
    } catch (reason) {
      if (request.signal.aborted) {
        return
      }
      const message = reason instanceof ApiError && reason.status !== undefined && reason.status >= 500
        ? { key: 'roleVoiceRewriteServiceUnavailable' as const, params: { status: reason.status } }
        : reason instanceof ApiError ? reason.localMessage : undefined
      setDescriptionError(message ? t(message.key, message.params) : t('roleVoiceRewriteFailed'))
    } finally {
      if (rewriteController.current === request) {
        rewriteController.current = undefined
        setRewriting(false)
      }
    }
  }

  const validateVoice = () => {
    if (described) {
      const expected = voiceGenderFromDescription(description)
      if (!description.trim() || (gender && expected && gender !== expected)) {
        setDescriptionError(t(!description.trim() ? 'roleVoiceDescriptionRequired' : 'roleVoiceDescriptionGenderMismatch'))
        descriptionInput.current?.focus()
        return false
      }
    }
    return true
  }
  const save = async (close: () => void) => {
    if (busy || rewriting) {
      return
    }
    if (!name.trim()) {
      setError(t('roleVoiceNameRequired'))
      nameInput.current?.focus()
      return
    }
    if (!validateVoice()) {
      return
    }
    const editedAliases = collectAliases()
    // Keep old lines playable after renaming, without dropping another alias silently.
    if (renamed && !editedAliases.some((alias) => roleNameKey(alias) === roleNameKey(role.name))) {
      editedAliases.unshift(role.name)
    }
    if (editedAliases.length > MAX_ROLE_ALIASES) {
      setExpanded(true)
      setError(t('roleVoiceAliasLimit', { count: MAX_ROLE_ALIASES }))
      return
    }
    const next = { ...draft, aliases: editedAliases, voiceSample: gemini ? role.voiceSample : audio.reference }
    setSaving(true)
    setError('')
    audio.stop()
    const result = await onSave(next, audio.candidate?.blob).catch(() => 'failed')
    if (!alive.current) {
      return
    }
    if (result === 'saved') {
      close()
    } else {
      setSaving(false)
      if (result === 'conflict') {
        setExpanded(true)
      }
      setError(t(result === 'conflict' ? 'roleVoiceNameConflict' : 'roleVoiceEditSaveFailed'))
    }
  }

  const catalog = preset === 'mimo_default'
    ? [...MIMO_PRESET_VOICES, { id: 'mimo_default' as const, tone: null }]
    : MIMO_PRESET_VOICES
  const presets = catalog
    .filter((item) => !gender || presetVoiceGender(item.id) === gender)
    .map((item) => ({
      value: item.id,
      label: item.id === 'mimo_default' ? t('roleVoiceDefaultPreset') : presetDisplayName(item.id, locale),
      detail: item.tone ? t(item.tone) : undefined,
    }))
  const googleOptions = gemini ? geminiVoiceOptions(t, gender) : []
  const selectGender = (next?: VoiceGender) => {
    resetFeedback()
    setVoiceGender(next)
    if (googleVoice && !matchesGeminiGender(googleVoice, next)) {
      setGoogleVoice(undefined)
    }
    setPreset((current) => presetForGender(current, next))
  }
  const selectPreset = (next: MiMoPresetVoice) => {
    resetFeedback()
    setPreset(next)
  }
  const selectGoogle = (next: typeof googleVoice | '') => {
    resetFeedback()
    setGoogleVoice(next || undefined)
  }
  const stepVoice = (step: number) => {
    if (gemini) {
      const index = googleOptions.findIndex((item) => item.value === (googleVoice ?? automatic))
      selectGoogle(googleOptions[(index + step + googleOptions.length) % googleOptions.length].value)
    } else {
      const index = presets.findIndex((item) => item.value === preset)
      selectPreset(presets[(index + step + presets.length) % presets.length].value)
    }
  }
  const voiceLabel = gemini ? googleVoice ?? automatic ?? gemini.narrator
    : presets.find((item) => item.value === preset)?.label ?? preset
  const restoreSample = () => {
    resetFeedback()
    audio.discard()
    setDescription(role.description ?? '')
    setBeforeRewrite(undefined)
    setVoiceGender(role.voiceGender)
    setMode('description')
    if (importance === 'extra') {
      setImportance(role.importance)
    }
  }

  return (
    <Modal
      title={
        <div className={styles.heading}>
          <h2 tabIndex={-1} data-modal-initial-focus>{t('roleVoiceEditTitle')}</h2>
          <SpeechService profile={profile} />
        </div>
      }
      titleClassName={styles.title}
      ariaLabel={t('roleVoiceEditTitle')}
      className={styles.editor}
      scrollEdgeFeedback
      dismissible={!saving}
      onDismissStart={() => {
        stopRewrite()
        audio.stop()
      }}
      onClose={onClose}
      footer={(close) => (
        <div className={styles.footer}>
          {error && <p className={styles.error} role="alert">{error}</p>}
          <div className={styles.actions}>
            <Button variant="outlined" size="m" disabled={saving} onClick={close}>
              {t('cancel')}
            </Button>
            <Button size="m" disabled={busy || rewriting} onClick={() => void save(close)}>
              {t(saving ? 'roleVoiceSaving' : audio.candidate ? 'roleVoiceSampleSave' : 'roleVoiceSave')}
            </Button>
          </div>
        </div>
      )}
    >
      <div ref={form} className={styles.form} data-role-editor="">
        <div className={styles.identity}>
          <label className={styles.name}>
            <input ref={nameInput} aria-label={t('roleVoiceName')} placeholder={t('roleVoiceName')}
              maxLength={MAX_ROLE_NAME} value={name} disabled={busy}
              autoComplete="off" enterKeyHint="done"
              onChange={(event) => {
                resetFeedback()
                setName(event.target.value)
              }} />
            <IconEditOutline16 />
          </label>
          {!narrator && (
            <Select
              ariaLabel={t('roleVoiceImportance')}
              compactMenu
              pill
              value={importance}
              options={(['lead', 'supporting', 'extra'] as const).map((value) => ({
                value, label: t(`roleVoiceImportance_${value}`),
              }))}
              disabled={busy}
              onChange={(level: RoleImportance) => {
                resetFeedback()
                setImportance(level)
              }}
            />
          )}
        </div>
        {renamed && <p className={styles.note}>{t('roleVoiceRenameHint', { name: role.name })}</p>}

        <div ref={voiceLayout} className={styles.voiceLayout}>
          <div className={styles.settings}>
            {!narrator && (
              <Select ariaLabel={t('roleVoiceGender')} settingRow="value" compactMenu
                value={voiceGender ?? 'auto'}
                options={(['auto', 'female', 'male'] as const).map((value) => ({
                  value, label: t(`roleVoiceGender_${value}`),
                }))}
                disabled={busy} onChange={(choice) => selectGender(choice === 'auto' ? undefined : choice)} />
            )}
            {!gemini && !presetOnly && (
              <Select ariaLabel={t('roleVoiceVoiceMode')} settingRow="value" compactMenu
                value={mode}
                options={[
                  { value: 'preset', label: t('roleVoicePreset') },
                  { value: 'description', label: t('roleVoiceDescriptionShort') },
                ]}
                disabled={busy} onChange={(next) => {
                  resetFeedback()
                  setMode(next)
                }} />
            )}
            {gemini ? (
              <Select ariaLabel={t('geminiSpeechVoice')} settingRow="value" compactMenu
                value={googleVoice ?? ''}
                options={[
                  { value: '' as const, label: t('geminiSpeechAuto', { voice: automatic ?? gemini.narrator }) },
                  ...googleOptions,
                ]}
                disabled={busy} onChange={selectGoogle} />
            ) : !described && (
              <Select ariaLabel={t('roleVoicePreset')} settingRow="value"
                value={preset} options={presets} disabled={busy} onChange={selectPreset} />
            )}
          </div>

          {described && (
            <div className={styles.description}>
              <div className={styles.fieldHeader}>
                <label htmlFor={id + '-description'}>{t('roleVoiceDescription')}</label>
                <div className={styles.tools}>
                  {beforeRewrite !== undefined && !rewriting && (
                    <button type="button" className={styles.link} disabled={busy} onClick={() => {
                      resetFeedback()
                      setDescription(beforeRewrite)
                      setBeforeRewrite(undefined)
                    }}>{t('roleVoiceUndoRewrite')}</button>
                  )}
                  <button type="button" className={styles.link} disabled={busy} onClick={() => void rewrite()}>
                    {rewriting ? <IconStopFill16 /> : <IconRefreshOutline16 />}
                    {t(rewriting ? 'roleVoiceCancelRewrite' : 'roleVoiceRewrite')}
                  </button>
                </div>
              </div>
              <textarea ref={descriptionInput} id={id + '-description'} maxLength={MAX_ROLE_TEXT}
                value={description} aria-label={t('roleVoiceDescription')} aria-busy={rewriting}
                aria-invalid={!!descriptionError} placeholder={t('roleVoiceDescribeExample')}
                rows={3} readOnly={busy} onChange={(event) => {
                  resetFeedback()
                  setBeforeRewrite(undefined)
                  setDescription(event.target.value)
                }} />
              {rewriting && <span className={styles.note} role="status">{t('roleVoiceRewriting')}</span>}
              {descriptionError && <p className={styles.error} role="alert">{descriptionError}</p>}
            </div>
          )}
          {shared && <p className={styles.note}>{t('roleVoiceSharedEditHint', {
            voice: presetDisplayName(presetForGender(extraVoice, voiceGender ?? presetVoiceGender(preset)), locale),
          })}</p>}
          {gemini && role.voiceSample && <p className={styles.note}>{t('geminiVoiceEditHint')}</p>}

          <RoleVoiceAudition audio={audio} available={!!profile} voice={voiceLabel}
            previewText={t('roleVoicePreviewText', { name: draft.name })} described={described}
            disabled={saving || rewriting} onStep={stepVoice} onValidate={validateVoice}
            onRestore={canRestore ? restoreSample : undefined} />
        </div>

        <SettingsDisclosure title={t('roleVoiceDetails')} settingRow
          description={expanded ? undefined : aliases.length
            ? t('roleVoiceAliasCount', { count: aliases.length }) : t('roleVoiceDetailsHint')}
          open={expanded} onToggle={() => {
            revealingDetails.current = !expanded
            setExpanded(!expanded)
          }}>
          <div className={styles.details} ref={details}>
            <label htmlFor={id + '-alias'}>{t('roleVoiceAliases')}</label>
            <div className={styles.aliasField}>
              {aliases.map((alias) => (
                <button key={alias} className={styles.alias} type="button"
                  aria-label={t('roleVoiceRemoveAlias', { name: alias })} disabled={busy}
                  onClick={() => {
                    stopRewrite()
                    setError('')
                    setAliases(aliases.filter((value) => value !== alias))
                  }}>
                  <span>{alias}</span><IconCloseOutline16 />
                </button>
              ))}
              <input id={id + '-alias'} aria-label={t('roleVoiceAddAlias')}
                value={aliasDraft} placeholder={t(aliases.length ? 'roleVoiceAddAlias' : 'roleVoiceAliasHint')}
                autoComplete="off" enterKeyHint="done" disabled={busy} maxLength={MAX_ROLE_TEXT}
                onChange={(event) => {
                  stopRewrite()
                  setError('')
                  setAliasDraft(event.target.value)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                    event.preventDefault()
                    addAlias()
                  }
                }} onBlur={addAlias} />
            </div>
            <label htmlFor={id + '-nature'}>{t('roleVoiceNature')}</label>
            <textarea id={id + '-nature'} maxLength={MAX_ROLE_TEXT} rows={2}
              value={nature} readOnly={busy} placeholder={t('roleVoiceNatureExample')} onChange={(event) => {
                resetFeedback()
                setNature(event.target.value)
              }} />
            <p className={styles.note}>{t('roleVoiceNatureHint')}</p>
          </div>
        </SettingsDisclosure>
      </div>
    </Modal>
  )
}
