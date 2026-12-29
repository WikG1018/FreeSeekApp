import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { localizePersona, PersonaError, type Persona } from '../../services/personas.js'
import { locales } from '../../i18n/locales.js'
import styles from './PersonaManager.module.css'

const errors: Record<PersonaError['reason'], TranslationKey> = {
  storage: 'personaSaveFailed',
  blank: 'personaPromptEmpty',
  invalid: 'personaInvalid',
  duplicate: 'personaDuplicate',
  limit: 'personaCapacity',
  changed: 'personaChanged',
  unreadable: 'personaUnreadable',
}

export const personaFailure = (error: unknown): TranslationKey =>
  error instanceof PersonaError ? errors[error.reason] : 'personaSaveFailed'

const summaries: Record<string, TranslationKey> = {
  'builtin-default': 'personaDefaultHint',
  'builtin-writer': 'personaWriterHint',
  'builtin-translator': 'personaTranslatorHint',
  'builtin-coder': 'personaCoderHint',
  'builtin-xiaohongshu': 'personaNotesHint',
  'builtin-brainstorm': 'personaIdeasHint',
}

export const personaSummary = (p: Persona, t: ReturnType<typeof useTranslate>) =>
  Object.hasOwn(summaries, p.id) ? t(summaries[p.id]) :
    p.prompt.trim() ? p.prompt.slice(0, 180).replace(/\s+/g, ' ') : t('personaIncomplete')

export const personaMatches = (p: Persona, query: string, t: ReturnType<typeof useTranslate>) =>
  !query || [p.name, personaSummary(p, t), p.prompt].some((text) => text.toLowerCase().includes(query))

export const matchesSnapshot = (p: Persona, snapshot: Pick<Persona, 'name' | 'prompt'> | null | undefined) => {
  if (!snapshot) {
    return p.id === 'builtin-default'
  }
  if (p.name === snapshot.name && p.prompt === snapshot.prompt) { return true }
  return Object.hasOwn(summaries, p.id) && locales.some((locale) => {
    const entry = localizePersona(p, locale)
    return entry.name === snapshot.name && entry.prompt === snapshot.prompt
  })
}

const marks: Record<string, string> = {
  'builtin-default': 'M5 17.5A8.5 8.5 0 1 1 9 20l-5 1 1-3.5ZM8 10v1m8-1v1m-7 3q3 3 6 0',
  'builtin-writer': 'M4 20l1-5L16 4a2.8 2.8 0 0 1 4 4L9 19l-5 1Zm10-14 4 4M13 20h7',
  'builtin-translator': 'M3 6h11m-5.5-3v3m3 0c-.6 5-4 8-8 10M6 9q1 3 4 5m1 7 5-12 5 12m-8-4h6',
  'builtin-coder': 'm7 7-5 5 5 5m10-10 5 5-5 5m-3-13-4 16',
  'builtin-xiaohongshu': 'M6 4h12q2 0 2 2v12q0 2-2 2H6q-2 0-2-2V6q0-2 2-2Zm2 4h8m-8 4h5m-5 4h3',
  'builtin-brainstorm': 'M9 17c0-3-4-3-4-8a7 7 0 1 1 14 0c0 5-4 5-4 8H9Zm1 4h4m-2-4v-6m-2-2 2 2 2-2',
  agent: 'M5 7h14q2 0 2 2v9q0 2-2 2H5q-2 0-2-2V9q0-2 2-2ZM12 3v4m-4 5v2m8-2v2m-6 2h4',
}

export const PersonaMark = ({ id, name }: { id: string; name: string }) => (
  <span className={styles.mark} aria-hidden="true">
    {Object.hasOwn(marks, id) ? (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
        strokeLinecap="round" strokeLinejoin="round"><path d={marks[id]} /></svg>
    ) : Array.from(name.trim().slice(0, 2))[0]?.toUpperCase() || '·'}
  </span>
)
