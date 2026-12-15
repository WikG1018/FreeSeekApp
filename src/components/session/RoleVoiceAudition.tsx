import { useTranslate } from '../../i18n/index.js'
import {
  IconChevronLeftOutline16, IconChevronRightOutline14, IconRefreshOutline16,
  IconResumeOutline16, IconStopFill16,
} from '../base/icons.js'
import { ReadingBars } from '../messages/ReadingBars.js'
import type { useRoleAudition } from './useRoleAudition.js'
import styles from './RoleVoiceDialog.module.css'

type Audition = ReturnType<typeof useRoleAudition>

export const RoleVoiceAudition = ({
  audio, available, described, voice, previewText, disabled, onStep, onValidate, onRestore,
}: {
  audio: Audition
  available: boolean
  described: boolean
  voice: string
  previewText: string
  disabled: boolean
  onStep: (step: number) => void
  onValidate: () => boolean
  onRestore?: () => void
}) => {
  const t = useTranslate()
  const { active, pending, status, candidate, reference, saved, comparing } = audio
  const working = Boolean(active || pending)
  const canGenerate = described && !reference
  const action = working
    ? t(pending === 'generate' ? 'roleVoiceCancelSample' : 'providerSpeechStopPreview')
    : t(canGenerate ? 'roleVoiceSampleCreate' : described ? 'roleVoiceSampleReplay' : 'roleVoiceAudition')
  const caption = pending === 'generate'
    ? t('roleVoiceSampleCreating')
    : pending || status === 'loading'
      ? t('ttsPreparing')
      : active ? t('roleVoiceListening') : action
  const hint = working ? t('roleVoiceTapToStop')
    : comparing === 'previous' ? t('roleVoiceEarlierTrial')
    : candidate ? t('roleVoiceTrialReady')
    : saved ? t('roleVoiceSampleFixed')
    : described ? t('roleVoiceTrialInstruction') : previewText

  return (
    <div className={styles.auditionArea}>
      {!available && !reference ? <p className={styles.note}>{t('roleVoiceSetupLater')}</p> : (
        <div className={styles.audition} data-role-audition="">
          <button type="button" className={styles.play} disabled={disabled && !working}
            aria-label={action} title={action} onClick={() => {
              if (working || onValidate()) {
                audio.play()
              }
            }}>
            <span className={styles.playIcon} aria-hidden>
              {working ? <IconStopFill16 /> : <IconResumeOutline16 />}
            </span>
            <span className={styles.track} aria-live="polite">
              <span className={styles.trackTitle}>
                {working && <ReadingBars mode={status === 'playing' ? 'playing' : 'loading'} />}
                <strong>{caption}</strong>
                {!working && !described && <span className={styles.trackName}>{voice}</span>}
              </span>
              <small>{hint}</small>
            </span>
          </button>
          {described ? (
            reference && available && (
              <button type="button" className={styles.another} disabled={disabled || !!pending}
                onClick={() => {
                  if (onValidate()) {
                    audio.regenerate()
                  }
                }}>
                <IconRefreshOutline16 />{t('roleVoiceSampleTryAgain')}
              </button>
            )
          ) : (
            <div className={styles.stepper}>
              {[-1, 1].map((step) => {
                const label = t(step < 0 ? 'roleVoicePrevious' : 'roleVoiceNext')
                return (
                  <button key={step} type="button" aria-label={label} title={label}
                    disabled={disabled} onClick={() => onStep(step)}>
                    {step < 0 ? <IconChevronLeftOutline16 /> : <IconChevronRightOutline14 />}
                  </button>
                )
              })}
            </div>
          )}
        </div>
      )}
      {(candidate || onRestore) && (
        <div className={styles.trialNote}>
          {comparing ? (
            <button type="button" className={styles.link} disabled={disabled || !!pending}
              onClick={audio.compare}>
              <IconResumeOutline16 />{t(comparing === 'previous' ? 'roleVoiceListenLatest' : 'roleVoiceListenPrevious')}
            </button>
          ) : <span>{t(onRestore ? 'roleVoiceChangingReference' : 'roleVoiceTrialHint')}</span>}
          <button type="button" className={styles.link} disabled={disabled || !!pending}
            onClick={onRestore ?? audio.discard}>
            {t(onRestore ? 'roleVoiceRestoreSample' : 'roleVoiceDiscardSample')}
          </button>
        </div>
      )}
      {audio.error && <p className={styles.error} role="alert">{audio.error}</p>}
    </div>
  )
}
