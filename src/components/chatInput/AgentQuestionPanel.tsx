import { useId, useState } from 'react'
import type { TaskQuestion } from '../../services/tasks/runState.js'
import { useTranslate } from '../../i18n/index.js'
import { Button } from '../base/Button.js'
import { IconCheckOutline16, IconEditOutline16 } from '../base/icons.js'
import styles from './AgentQuestionPanel.module.css'

export const AgentQuestionPanel = ({
  question,
  hidden,
  writing,
  disabled,
  answerError,
  onWrite,
  onBack,
  onSubmit,
}: {
  question: TaskQuestion
  hidden: boolean
  writing: boolean
  disabled: boolean
  answerError?: string
  onWrite: () => void
  onBack: () => void
  onSubmit: (answer: string) => boolean
}) => {
  const t = useTranslate()
  const titleId = useId()
  const hintId = useId()
  const [selection, setSelection] = useState<string[]>([])
  const [failed, setFailed] = useState(false)
  const { choices, multiple } = question
  const showChoices = !writing && choices.length > 0

  return (
    <section
      className={styles.panel}
      hidden={hidden}
      aria-labelledby={titleId}
      data-writing={!showChoices || undefined}
      data-testid="agent-task-question"
    >
      <div className={styles.heading}>
        <p id={titleId}>{question.question}</p>
        {showChoices && (
          <span id={hintId}>{t(multiple ? 'agentQuestionMultiple' : 'agentQuestionSingle')}</span>
        )}
      </div>
      {showChoices && (
        <div className={styles.scroll} data-testid="agent-question-scroll">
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
                    setSelection((current) =>
                      !multiple
                        ? [choice]
                        : checked
                          ? [...current, choice]
                          : current.filter((item) => item !== choice)
                    )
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
      {!!choices.length && (
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.link}
            disabled={disabled}
            onClick={showChoices ? onWrite : onBack}
          >
            {showChoices && (
              <span aria-hidden="true">
                <IconEditOutline16 />
              </span>
            )}
            {t(showChoices ? 'agentOwnAnswer' : 'agentQuestionBack')}
          </button>
          {showChoices && (
            <Button
              size="s"
              className={styles.submit}
              disabled={disabled || !selection.length}
              onClick={() => {
                const picked = choices.filter((choice) => selection.includes(choice))
                const answer =
                  picked.length === 1 ? picked[0] : picked.map((choice) => `- ${choice}`).join('\n')
                setFailed(!onSubmit(answer))
              }}
            >
              {t('agentQuestionSubmit')}
            </Button>
          )}
        </div>
      )}
      {((showChoices && failed) || answerError) && (
        <p className={styles.error} role="alert">
          {showChoices && failed ? t('agentQuestionSubmitFailed') : answerError}
        </p>
      )}
    </section>
  )
}
