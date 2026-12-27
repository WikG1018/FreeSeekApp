import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { TASK_ANSWER_LIMIT, type TaskQuestion } from '../../services/tasks/runState.js'
import { questionDrafts, type QuestionDraft } from '../../services/chat/drafts.js'
import { useSettings } from '../../services/settings.js'
import { useTranslate } from '../../i18n/index.js'
import { Button } from '../base/Button.js'
import { useTransientPanel } from '../base/transientPanel.js'
import { IconCheckOutline16, IconEditOutline16, IconExpandOutline16, IconCollapseOutline16, IconSendOutline16 } from '../base/icons.js'
import inputStyles from './ChatInput.module.css'
import styles from './AgentQuestionPanel.module.css'

export const AgentQuestionPanel = ({
  question, sessionId, draftId, editorRef, disabled, onSubmit,
}: {
  question: TaskQuestion
  sessionId: string
  draftId: string
  editorRef?: RefObject<HTMLTextAreaElement>
  disabled: boolean
  onSubmit: (answer: string, typed: boolean) => boolean
}) => {
  const t = useTranslate()
  const titleId = useId()
  const hintId = useId()
  const { choices, multiple } = question
  const [draft, setDraft] = useState<QuestionDraft>(() => {
    const old = questionDrafts.get(sessionId)
    return old?.id === draftId ? old : { id: draftId, selection: [], writing: !choices.length, text: '' }
  })
  const { selection, writing, text } = draft
  const [failed, setFailed] = useState(false)
  const [expanded, expand] = useState(false)
  const sent = useRef(false)
  const composing = useRef(false)
  const localEditor = useRef<HTMLTextAreaElement>(null)
  const editor = editorRef ?? localEditor
  const list = useRef<HTMLDivElement>(null)
  const focusOnWrite = useRef(false)
  const enterSends = useSettings(s => s.composerEnter === 'send')
  const update = (patch: Partial<QuestionDraft>) => {
    if (sent.current) { return }
    const next = { ...draft, ...patch }
    questionDrafts.set(sessionId, next)
    setDraft(next)
    setFailed(false)
  }
  useTransientPanel(expanded, () => expand(false))
  useLayoutEffect(() => {
    // Restore each surface only when it mounts. Reapplying a selection on
    // every keystroke would interrupt IME composition and dragging handles.
    const saved = questionDrafts.get(sessionId)
    const options = list.current
    const field = editor.current
    if (field && focusOnWrite.current) { field.focus({ preventScroll: true }) }
    focusOnWrite.current = false
    if (saved?.id === draftId) {
      if (options) { options.scrollTop = saved.choiceTop ?? 0 }
      if (field && saved.cursor) {
        field.setSelectionRange(...saved.cursor)
        field.scrollTop = saved.editTop ?? 0
      }
    }
    return () => {
      const entry = questionDrafts.get(sessionId)
      if (entry?.id !== draftId || sent.current || entry.writing !== writing) { return }
      if (options) { questionDrafts.set(sessionId, { ...entry, choiceTop: options.scrollTop }) }
      if (field) {
        questionDrafts.set(sessionId, {
          ...entry, editTop: field.scrollTop,
          cursor: [field.selectionStart, field.selectionEnd, field.selectionDirection],
        })
      }
    }
  }, [writing, editor, draftId, sessionId])

  const picked = choices.filter(choice => selection.includes(choice))
  const answer = writing ? text.trim() :
    picked.length === 1 ? picked[0] : picked.map(choice => '- ' + choice).join('\n')
  const tooLong = answer.length > TASK_ANSWER_LIMIT
  const locked = disabled || !answer || tooLong
  const submit = () => {
    if (locked || sent.current || composing.current) { return }
    sent.current = true
    if (onSubmit(answer, writing)) {
      questionDrafts.delete(sessionId)
      editor.current?.blur()
    } else {
      sent.current = false
      setFailed(true)
    }
  }
  const error = (failed || tooLong) && (
    <p className={styles.error} role="alert">
      {tooLong ? t('agentQuestionTooLong', { limit: TASK_ANSWER_LIMIT }) : t('agentQuestionSubmitFailed')}
    </p>
  )
  return (
    <section className={styles.panel} aria-labelledby={titleId} data-testid="agent-task-question"
      data-writing={writing || undefined} data-expanded={expanded || undefined}>
      <div className={styles.heading}>
        <p id={titleId}>{question.question}</p>
        {!writing ? (
          <span id={hintId}>{t(multiple ? 'agentQuestionMultiple' : 'agentQuestionSingle')}</span>
        ) : choices.length > 0 && (
          <button type="button" className={styles.link} disabled={disabled} onClick={() => {
            const field = editor.current
            update({
              writing: false, editTop: field?.scrollTop,
              cursor: field ? [field.selectionStart, field.selectionEnd, field.selectionDirection] : undefined,
            })
            expand(false)
            field?.blur()
          }}>{t('agentQuestionBack')}</button>
        )}
      </div>
      {writing ? (
        <textarea ref={editor} value={text} rows={2} className={styles.answer} disabled={disabled}
          aria-labelledby={titleId} placeholder={t('agentPlanQuestionPlaceholder')}
          enterKeyHint={enterSends ? 'send' : 'enter'}
          onChange={event => update({ text: event.target.value })}
          onCompositionStart={() => { composing.current = true }}
          onCompositionEnd={() => { composing.current = false }}
          onBlur={() => { composing.current = false }}
          onKeyDown={event => {
            if (event.key === 'Escape' && expanded) {
              event.preventDefault()
              expand(false)
            } else if (enterSends && event.key === 'Enter' && !event.altKey && !event.shiftKey &&
              !event.ctrlKey && !event.metaKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229 && !composing.current) {
              event.preventDefault()
              if (!event.repeat) { submit() }
            }
          }}
        />
      ) : (
        <div ref={list} className={styles.scroll} data-testid="agent-question-scroll">
          <div
            className={styles.choices}
            data-pair={
              (choices.length === 2 && choices.every((choice) => choice.length <= 12)) || undefined
            }
            role={multiple ? 'group' : 'radiogroup'}
            aria-labelledby={titleId}
            aria-describedby={hintId}
          >
            {choices.map((choice) => (
              <label className={styles.choice} key={choice}>
                <input
                  type={multiple ? 'checkbox' : 'radio'}
                  name={titleId}
                  checked={selection.includes(choice)}
                  disabled={disabled}
                  onChange={(event) => {
                    const checked = event.target.checked
                    setFailed(false)
                    update({ selection: !multiple ? [choice] :
                      checked ? [...selection, choice] : selection.filter((item) => item !== choice) })
                  }}
                />
                <span className={styles.choiceBody}>
                  <span className={styles.check} aria-hidden="true">
                    <IconCheckOutline16 />
                  </span>
                  <span>{choice}</span>
                </span>
              </label>
            ))}
          </div>
        </div>
      )}
      {!writing && error}
      <div className={styles.actions}>
        {writing ? (
          <>
            <button type="button" className={styles.expand} aria-label={t(expanded ? 'composerCollapse' : 'composerExpand')}
              onPointerDown={e => e.preventDefault()} onClick={() => {
                expand(!expanded)
                editor.current?.focus({ preventScroll: true })
              }}>
              {expanded ? <IconCollapseOutline16 /> : <IconExpandOutline16 />}
            </button>
            {error}
            <button type="button" className={inputStyles.sendButton} aria-label={t('send')} disabled={locked}
              onClick={submit}><IconSendOutline16 /></button>
          </>
        ) : (
          <>
            <button type="button" className={styles.link} disabled={disabled}
              onClick={() => {
                focusOnWrite.current = true
                update({ writing: true, choiceTop: list.current?.scrollTop })
              }}>
              <span aria-hidden="true"><IconEditOutline16 /></span>{t('agentOwnAnswer')}
            </button>
            <Button size="s" className={styles.submit} disabled={locked} onClick={submit}>
              {t('agentQuestionSubmit')}
            </Button>
          </>
        )}
      </div>
    </section>
  )
}
