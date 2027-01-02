import { useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import {
  COMPRESSION_DENSITIES,
  COMPRESSION_INSTRUCTION_LIMIT,
  COMPRESSION_STYLES,
  COMPRESSION_TEMPLATE_LIMIT,
  COMPRESSION_TEMPLATE_NAME_LIMIT,
  COMPRESSION_THRESHOLDS,
  type CompressionDensity,
  type CompressionStyleId,
  type CompressionTemplate,
} from '../../services/chat/compressionSettings.js'
import {
  deleteCompressionTemplate,
  saveCompressionTemplate,
  setAutoCompress,
  setCompressionPrefs,
  useSettings,
} from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import { showToast } from '../base/toastState.js'
import {
  decodeCompressionModel,
  encodeCompressionModel,
  useCompressionModelOptions,
} from '../messages/CustomCompressionModal.js'
import { SettingsDisclosure } from './SettingsDisclosure.js'
import { Section, SwitchRow } from './SettingsRows.js'
import settingsStyles from './Settings.module.css'
import styles from './CompressionPreferences.module.css'

const STYLE_LABELS: Record<CompressionStyleId, TranslationKey> = {
  balanced: 'compressionStyleBalanced',
  technical: 'compressionStyleTechnical',
  story: 'compressionStyleStory',
  concise: 'compressionStyleConcise',
}

const DENSITY_LABELS: Record<CompressionDensity, TranslationKey> = {
  brief: 'compressionDensityBrief',
  balanced: 'compressionDensityBalanced',
  detailed: 'compressionDensityDetailed',
}

const KEEP_OPTIONS = [2, 4, 6, 8] as const

type TemplateDraft = {
  id?: string
  name: string
  instruction: string
  style: CompressionStyleId
  density: CompressionDensity
}

export function CompressionPreferencesSection() {
  const t = useTranslate()
  const autoCompress = useSettings((s) => s.autoCompress)
  const prefs = useSettings((s) => s.compressionPrefs)
  const modelOptions = useCompressionModelOptions()
  const [saveFailed, setSaveFailed] = useState(false)
  const [editing, setEditing] = useState<TemplateDraft>()

  const encodedModel = encodeCompressionModel(prefs.model)
  const validEncodedModel = modelOptions.some((o) => o.value === encodedModel)
    ? encodedModel
    : 'follow'

  const keepOptions = KEEP_OPTIONS.includes(prefs.keepRecentRounds as (typeof KEEP_OPTIONS)[number])
    ? [...KEEP_OPTIONS]
    : [...KEEP_OPTIONS, prefs.keepRecentRounds].sort((a, b) => a - b)

  const updatePrefs = (patch: Parameters<typeof setCompressionPrefs>[0]) => {
    setSaveFailed(!setCompressionPrefs(patch))
  }

  const submitTemplate = (close: () => void) => {
    if (!editing) {
      return
    }
    const saved = saveCompressionTemplate(editing)
    if (!saved) {
      setSaveFailed(true)
      return
    }
    setSaveFailed(false)
    showToast({ key: 'compressionTemplateSaved' })
    close()
  }

  const openNewTemplate = () => {
    setEditing({
      name: '',
      instruction: '',
      style: prefs.style,
      density: prefs.density,
    })
  }

  const openEditTemplate = (tpl: CompressionTemplate) => {
    setEditing({ ...tpl })
  }

  return (
    <>
      <Section title={t('longChatsAndCompression')}>
        <SwitchRow
          label={t('autoCompress')}
          checked={autoCompress}
          change={(enabled) => setSaveFailed(!setAutoCompress(enabled))}
        />
        <div className={settingsStyles.rowNote}>{t('autoCompressHint')}</div>

        <div className={styles.rowCol}>
          <div className={styles.rowTitle}>{t('compressionThresholdTitle')}</div>
          <div className={styles.rowHint}>{t('compressionThresholdHint')}</div>
          <div
            className={styles.segments}
            role="radiogroup"
            aria-label={t('compressionThresholdTitle')}
          >
            {COMPRESSION_THRESHOLDS.map((val) => (
              <button
                key={val}
                type="button"
                role="radio"
                aria-checked={prefs.threshold === val}
                className={styles.segBtn}
                data-active={prefs.threshold === val}
                onClick={() => updatePrefs({ threshold: val })}
              >
                {val === 0.8 ? t('compressionThresholdDefault') : `${Math.round(val * 100)}%`}
              </button>
            ))}
          </div>
        </div>

        <Select
          ariaLabel={t('compressionDefaultKeepTitle')}
          settingRow="value"
          compactMenu
          value={String(prefs.keepRecentRounds)}
          options={keepOptions.map((count) => ({
            value: String(count),
            label: t('compressionDefaultKeepOption', { count }),
          }))}
          onChange={(val) => updatePrefs({ keepRecentRounds: Number(val) })}
        />
        <div className={settingsStyles.rowNote}>{t('compressionDefaultKeepHint')}</div>

        <Select
          ariaLabel={t('compressionDefaultStyleTitle')}
          settingRow="value"
          compactMenu
          value={prefs.style}
          options={COMPRESSION_STYLES.map((style) => ({
            value: style,
            label: t(STYLE_LABELS[style]),
          }))}
          onChange={(style) =>
            updatePrefs({ style: style as CompressionStyleId, activeTemplateId: null })
          }
        />
        <div className={settingsStyles.rowNote}>{t('compressionDefaultStyleHint')}</div>

        <div className={styles.rowCol}>
          <div className={styles.rowTitle}>{t('compressionDefaultDensityTitle')}</div>
          <div
            className={styles.segments}
            role="radiogroup"
            aria-label={t('compressionDefaultDensityTitle')}
          >
            {COMPRESSION_DENSITIES.map((density) => (
              <button
                key={density}
                type="button"
                role="radio"
                aria-checked={prefs.density === density}
                className={styles.segBtn}
                data-active={prefs.density === density}
                onClick={() => updatePrefs({ density })}
              >
                {t(DENSITY_LABELS[density])}
              </button>
            ))}
          </div>
        </div>

        <Select
          ariaLabel={t('compressionDefaultModelTitle')}
          settingRow="value"
          compactMenu
          value={validEncodedModel}
          options={modelOptions}
          onChange={(val) => updatePrefs({ model: decodeCompressionModel(val) })}
        />
        <div className={settingsStyles.rowNote}>{t('compressionDefaultModelHint')}</div>

        <SettingsDisclosure
          title={t('compressionTemplatesCount', { count: prefs.templates.length })}
          settingRow
        >
          <div className={styles.templateList}>
            {prefs.templates.length === 0 ? (
              <p className={styles.emptyHint}>{t('compressionTemplatesEmpty')}</p>
            ) : (
              prefs.templates.map((tpl) => (
                <div key={tpl.id} className={styles.templateItem}>
                  <div className={styles.templateCopy}>
                    <strong>{tpl.name}</strong>
                    <p>{tpl.instruction}</p>
                  </div>
                  <div className={styles.templateActions}>
                    <button type="button" onClick={() => openEditTemplate(tpl)}>
                      {t('sendQueueEditButton')}
                    </button>
                    <button
                      type="button"
                      className={styles.dangerBtn}
                      onClick={() => setSaveFailed(!deleteCompressionTemplate(tpl.id))}
                    >
                      {t('delete')}
                    </button>
                  </div>
                </div>
              ))
            )}
            <button
              type="button"
              className={styles.templateAdd}
              disabled={prefs.templates.length >= COMPRESSION_TEMPLATE_LIMIT}
              onClick={openNewTemplate}
            >
              {t('compressionTemplateNew')}
            </button>
          </div>
        </SettingsDisclosure>

        {saveFailed && (
          <p className={`${settingsStyles.rowNote} ${settingsStyles.errorNote}`} role="alert">
            {t('settingsPreferenceSaveFailed')}
          </p>
        )}
      </Section>

      {editing && (
        <Modal
          centered
          closable
          title={t(editing.id ? 'compressionTemplateEdit' : 'compressionTemplateCreate')}
          onClose={() => setEditing(undefined)}
          footer={(close) => (
            <>
              <Button variant="outlined" onClick={close}>
                {t('cancel')}
              </Button>
              <Button
                disabled={!editing.name.trim() || !editing.instruction.trim()}
                onClick={() => submitTemplate(close)}
              >
                {t('confirm')}
              </Button>
            </>
          )}
        >
          <div className={styles.editorForm}>
            <label className={styles.field}>
              <span>{t('compressionTemplateName')}</span>
              <input
                type="text"
                maxLength={COMPRESSION_TEMPLATE_NAME_LIMIT}
                placeholder={t('compressionTemplateNamePlaceholder')}
                value={editing.name}
                onChange={(e) => setEditing({ ...editing, name: e.target.value })}
              />
            </label>
            <label className={styles.field}>
              <span>{t('compressionTemplateInstruction')}</span>
              <textarea
                maxLength={COMPRESSION_INSTRUCTION_LIMIT}
                placeholder={t('compressionInstructionPlaceholder')}
                value={editing.instruction}
                onChange={(e) => setEditing({ ...editing, instruction: e.target.value })}
              />
              <span className={styles.fieldCount}>
                {editing.instruction.length} / {COMPRESSION_INSTRUCTION_LIMIT}
              </span>
            </label>
            <Select
              ariaLabel={t('compressionDefaultStyleTitle')}
              compactMenu
              value={editing.style}
              options={COMPRESSION_STYLES.map((style) => ({
                value: style,
                label: t(STYLE_LABELS[style]),
              }))}
              onChange={(style) => setEditing({ ...editing, style: style as CompressionStyleId })}
            />
            <div className={styles.segments} role="radiogroup" aria-label={t('compressionDensityTitle')}>
              {COMPRESSION_DENSITIES.map((density) => (
                <button
                  key={density}
                  type="button"
                  role="radio"
                  aria-checked={editing.density === density}
                  className={styles.segBtn}
                  data-active={editing.density === density}
                  onClick={() => setEditing({ ...editing, density })}
                >
                  {t(DENSITY_LABELS[density])}
                </button>
              ))}
            </div>
          </div>
        </Modal>
      )}
    </>
  )
}
