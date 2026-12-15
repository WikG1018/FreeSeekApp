import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import {
  addPersona, availablePersonaName, isBuiltin, MAX_PERSONA_NAME, MAX_PERSONA_PROMPT, PersonaError,
  type Persona, setDefaultPersona, updatePersona, usePersonas,
} from '../../services/personas.js'
import { useSettings } from '../../services/settings.js'
import { setDraftPersona, useChatStore } from '../../services/chat/store.js'
import { Button } from '../base/Button.js'
import { IconCopyOutline16 } from '../base/icons.js'
import { SwitchRow } from '../settings/SettingsRows.js'
import { useSettingsLeave } from '../settings/useSettingsLeave.js'
import { PersonaMark, personaSummary, personaFailure } from './PersonaIdentity.js'
import styles from './PersonaManager.module.css'

export const copyOf = (persona: Persona, t: ReturnType<typeof useTranslate>): Persona => ({
  id: '', name: availablePersonaName(t('personaCopyName', { name: persona.name })), prompt: persona.prompt,
})

// Keep a pending Agent or an existing chat intact when changing the new-chat default.
export const followNewDefault = () => {
  const state = useChatStore.getState()
  if (state.activeId === null && !state.draftAgent && state.draftMode !== 'agent') {
    setDraftPersona(usePersonas.getState().defaultId)
  }
}

export const PersonaEditor = ({ persona, onDone, onCopy, actionBar }: {
  persona: Persona
  actionBar: HTMLDivElement | null
  onDone: (saved?: boolean) => void
  onCopy: (draft: Persona) => void
}) => {
  const t = useTranslate()
  const locale = useSettings((s) => s.locale)
  const builtIn = isBuiltin(persona)
  const originalDefault = usePersonas((s) => s.defaultId === persona.id)
  const [defaultForNew, setDefaultForNew] = useState(originalDefault)
  const [name, setName] = useState(persona.name)
  const [prompt, setPrompt] = useState(persona.prompt)
  const [error, setError] = useState<TranslationKey>()
  const dirty = name !== persona.name || prompt !== persona.prompt || defaultForNew !== originalDefault
  const leave = useSettingsLeave(dirty)
  const root = useRef<HTMLDivElement>(null)
  const nameField = useRef<HTMLInputElement>(null)
  const promptField = useRef<HTMLTextAreaElement>(null)
  const blankPrompt = !prompt.trim()
  const valid = name.trim() && !blankPrompt && name.length <= MAX_PERSONA_NAME && prompt.length <= MAX_PERSONA_PROMPT

  useLayoutEffect(() => {
    // Copying a template replaces the current page without a navigation event.
    const scroll = root.current?.closest('[data-scroll-edge]')
    if (scroll) {
      scroll.scrollTop = 0
    }
  }, [])

  const save = () => {
    if (!valid || builtIn) {
      return
    }
    try {
      if (persona.id) {
        updatePersona(persona.id, name, prompt, defaultForNew)
      } else {
        addPersona(name, prompt, defaultForNew)
      }
      if (originalDefault !== defaultForNew) {
        followNewDefault()
      }
      onDone(true)
    } catch (reason) {
      setError(personaFailure(reason))
      if (reason instanceof PersonaError && reason.reason === 'duplicate') {
        nameField.current?.focus()
      }
    }
  }

  if (builtIn) {
    return (
      <div className={styles.editor} ref={root}>
        <div className={styles.form}>
          <div className={styles.identity}>
            <PersonaMark id={persona.id} name={persona.name} />
            <div><strong>{persona.name}</strong><p>{personaSummary(persona, t)}</p></div>
          </div>
          <div className={styles.readonly}>{persona.prompt || t('personaDefaultExplanation')}</div>
        </div>
        <p className={styles.hint}>{t('personaBuiltInHint')}</p>
        {actionBar && createPortal(<div className={styles.footer}>
          {error && <p className={styles.error} role="alert">{t(error)}</p>}
          <div className={styles.actions}>
            <Button variant="outlined" disabled={originalDefault} onClick={() => {
              try {
                setDefaultPersona(persona.id)
                followNewDefault()
                onDone(true)
              } catch (reason) {
                setError(personaFailure(reason))
              }
            }}>{t(originalDefault ? 'personaAlreadyDefault' : 'personaMakeDefault')}</Button>
            <Button onClick={() => onCopy(copyOf(persona, t))}>
              <IconCopyOutline16 />{t('personaCopyEdit')}
            </Button>
          </div>
        </div>, actionBar)}
      </div>
    )
  }
  const tooLong = prompt.length > MAX_PERSONA_PROMPT || name.length > MAX_PERSONA_NAME
  const warning = tooLong ? 'personaLimits' : error
  return (
    <div className={styles.editor} ref={root}>
      <div className={styles.form}>
        <label className={styles.identity} htmlFor="persona-name">
          <PersonaMark id={persona.id} name={name || t('personaNewShort')} />
          <span>
            <span className={styles.label}>{t('personaNameLabel')}</span>
            <input id="persona-name" ref={nameField} value={name} autoComplete="off"
              enterKeyHint="next" placeholder={t('personaNameExample')}
              aria-invalid={name.length > MAX_PERSONA_NAME || error === 'personaDuplicate'}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                  event.preventDefault()
                  promptField.current?.focus()
                }
              }}
              onChange={(event) => {
                setName(event.target.value)
                setError(undefined)
              }} />
          </span>
        </label>
        <div className={styles.instructions}>
          <div className={styles.caption}>
            <label htmlFor="persona-prompt">{t('personaInstructions')}</label>
            {blankPrompt ? (
              <button type="button" className={styles.example} onClick={() => {
                setError(undefined)
                setPrompt(t('personaExample'))
                promptField.current?.focus()
              }}>{t('personaFillExample')}</button>
            ) : (
              <small aria-live="off" className={prompt.length > MAX_PERSONA_PROMPT ? styles.error : undefined}>
                {t('personaLength', { count: prompt.length.toLocaleString(locale) })}
              </small>
            )}
          </div>
          <div className={styles.promptArea}>
            <textarea ref={promptField} id="persona-prompt" value={prompt} rows={1}
              aria-describedby="persona-tip" aria-invalid={prompt.length > MAX_PERSONA_PROMPT}
              placeholder={t('personaPromptPlaceholder')} onChange={(event) => {
                setPrompt(event.target.value)
                setError(undefined)
              }} />
            <div className={styles.mirror} aria-hidden="true">{prompt || t('personaPromptPlaceholder')}{'\u200b'}</div>
          </div>
        </div>
      </div>
      <p id="persona-tip" className={styles.hint}>{t('personaPrivacy')}</p>
      <div className={styles.defaultRow}>
        <SwitchRow label={t('personaUseForNew')} checked={defaultForNew} change={setDefaultForNew} />
      </div>
      <p className={styles.hint}>{t(originalDefault && !defaultForNew ? 'personaUnsetting' : 'personaEditingHint')}</p>
      {actionBar && createPortal(<div className={styles.footer}>
        {warning && <p role="alert" className={styles.error}>{t(warning)}</p>}
        {!error && !tooLong && name.trim() && blankPrompt &&
          <p className={styles.hint} role="status">{t('personaPromptEmpty')}</p>}
        <div className={styles.actions}>
          <Button variant="outlined" onClick={() => leave.request(() => onDone())}>{t('cancel')}</Button>
          <Button disabled={!valid} onClick={save}>{t('personaSave')}</Button>
        </div>
      </div>, actionBar)}
      {leave.dialog}
    </div>
  )
}
