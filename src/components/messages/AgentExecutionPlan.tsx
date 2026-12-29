import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { approveAgentPlan } from '../../services/chat/store.js'
import type { AgentTaskRun } from '../../services/tasks/runState.js'
import type { TaskPlanStep, TaskProgress } from '../../services/tasks/tools.js'
import { Button } from '../base/Button.js'
import { IconCheckOutline16, IconChevronDownOutline14 } from '../base/icons.js'
import { useOptionPanel } from '../base/OptionPanel.js'
import styles from './AssistantTask.module.css'

const stepStatus = { todo: 'agentPlanTodo', working: 'agentRunRunning', done: 'taskDone' } as const

export const PlanChecks = ({
  steps,
  checks,
  inactive,
}: {
  steps: TaskPlanStep[]
  checks?: AgentTaskRun['checks']
  inactive?: TranslationKey
}) => {
  const t = useTranslate()
  return (
    <ol className={styles.checks}>
      {steps.map((step, i) => {
        const outcome = checks?.find((check) => check.criterion === i + 1)?.outcome
        const caption =
          outcome === 'mismatch'
            ? 'agentCheckMismatch'
            : outcome === 'review'
              ? 'agentCheckReview'
              : step.status === 'working' && inactive
                ? inactive
                : checks && step.status === 'todo'
                  ? 'taskTodo'
                  : stepStatus[step.status]
        return (
          <li
            key={i}
            data-status={step.status}
            data-inactive={step.status === 'working' && inactive ? true : undefined}
          >
            <span aria-hidden="true" className={styles.checkIcon}>
              {step.status === 'done' ? <IconCheckOutline16 /> : i + 1}
            </span>
            <span>{step.label}</span>
            <small>{t(caption)}</small>
          </li>
        )
      })}
    </ol>
  )
}

export const hasExecutionPlan = (task: TaskProgress) =>
  task.plan.length > 0 && (task.run?.mode !== 'plan' || task.run.approvedRevision !== undefined)

/** The composer follows the plan reported for this reply, independently of tool calls. */
export const AgentExecutionPlan = ({
  task,
  current = false,
  streaming = false,
  editorRef,
}: {
  task: TaskProgress
  current?: boolean
  streaming?: boolean
  editorRef?: RefObject<HTMLTextAreaElement>
}) => {
  const t = useTranslate()
  const list = useRef<HTMLDivElement>(null)
  const panel = useOptionPanel(t('agentExecutionPlan'), {
    kind: 'progress',
    side: 'top',
    align: current ? 'center' : 'start',
    editorRef,
    focusFirst: false,
  })
  const plan = task.plan
  const total = plan.length
  const done = plan.filter((step) => step.status === 'done').length
  const working = plan.filter((step) => step.status === 'working')
  const first = plan.findIndex((step) => step.status === 'working')
  const run = task.run
  const inactive =
    !run && !streaming
      ? 'agentPlanUnfinished'
      : run && run.status !== 'running'
        ? run.status === 'paused' || run.status === 'blocked' || run.status === 'awaiting-input'
          ? 'agentRunPaused'
          : 'agentPlanUnfinished'
        : undefined
  const count = { done, total }
  const pendingCheck = done === total && (run?.reason === 'runtime-offline' ||
    run?.reason === 'runtime-interrupted' || run?.reason === 'execution-failed' ||
    run?.reason === 'source-failed' || run?.reason === 'page-unverified' || run?.reason === 'deliverable-missing')
  let caption = t('agentPlanCount', count)
  if (pendingCheck) {
    caption = t('agentPlanNeedsCheck')
  } else if (done === total) {
    caption = t('agentPlanComplete', count)
  } else if (inactive) {
    caption = t(
      inactive === 'agentRunPaused' ? 'agentPlanPausedCount' : 'agentPlanUnfinishedCount',
      count
    )
  } else if (working.length > 1) {
    caption = t('agentPlanParallel', { count: working.length })
  } else if (first >= 0) {
    caption = t('agentRunCurrentStep', { step: first + 1, total, label: plan[first].label })
  }
  const locate = () => {
    const box = list.current
    const active = box?.querySelector<HTMLElement>('[data-status="working"]')
    if (!box || !active) {
      return
    }
    const top = active.getBoundingClientRect().top - box.getBoundingClientRect().top
    box.scrollTop += top - Math.max(0, (box.clientHeight - active.offsetHeight) / 2)
  }
  useLayoutEffect(() => {
    if (panel.positioned) {
      locate()
    }
  }, [panel.positioned])
  return (
    <>
      <button
        type="button"
        className={styles.progressButton}
        data-current={current}
        data-testid={current ? 'agent-progress-dock' : 'agent-history-progress'}
        aria-label={t('agentPlanButtonLabel', { status: caption })}
        ref={panel.anchorRef}
        {...panel.trigger}
      >
        {done === total && !pendingCheck ? (
          <IconCheckOutline16 />
        ) : (
          <span aria-hidden="true" className={styles.progressDot} />
        )}
        <span
          className={styles.progressText}
          title={caption}
          aria-live={current ? 'polite' : undefined}
        >
          {caption}
        </span>
        <IconChevronDownOutline14 />
      </button>
      {panel.render(
        <section
          className={styles.run}
          data-testid="agent-run-summary"
          aria-label={t('agentExecutionPlan')}
        >
          <div className={styles.runHeading}>
            <strong>{t('agentExecutionPlan')}</strong>
            <span className={styles.planTally}>{t(pendingCheck ? 'agentPlanMarkedCount' : 'agentPlanDoneCount', count)}</span>
            {total > 5 && first >= 0 && (
              <button type="button" className={styles.locate} onClick={locate}>
                {t('agentLocateStep')}
              </button>
            )}
          </div>
          <div
            ref={list}
            className={styles.runScroll}
            data-testid="agent-progress-scroll"
            data-scroll-edge=""
            tabIndex={0}
            role="region"
            aria-label={t('agentExecutionPlan')}
          >
            <div data-scroll-edge-content="">
              <PlanChecks steps={plan} inactive={inactive} />
            </div>
          </div>
        </section>
      )}
    </>
  )
}

export const AgentPlanDraft = ({
  task,
  sessionId,
  replyId,
  onEdit,
  onSubmit,
  canSubmit = false,
}: {
  task: TaskProgress
  sessionId: string
  replyId: string
  onEdit?: () => void
  onSubmit?: () => void
  canSubmit?: boolean
}) => {
  const t = useTranslate()
  const [editing, setEditing] = useState(false)
  const [failed, setFailed] = useState(false)
  const review = Boolean(onEdit && onSubmit)
  const revision = task.run?.revision ?? 0
  return (
    <section
      className={styles.planPrompt}
      data-current={review}
      aria-label={t('agentPlanReady')}
      data-testid={review ? 'agent-plan-review' : 'agent-plan-archive'}
    >
      {review && <strong className={styles.planPromptHeading}>{t('agentPlanDecision')}</strong>}
      <details className={styles.planDraft} open={review}>
        <summary>{t(task.plan.length === 1 ? 'agentSingleStepDraft' : 'agentPlanDraftSummary', { count: task.plan.length, revision })}</summary>
        <ol>
          {task.plan.map((step, i) => (
            <li key={i}>{step.label}</li>
          ))}
        </ol>
      </details>
      {review && (
        <div className={styles.planPromptActions}>
          <Button
            type="button"
            variant="outlined"
            size="s"
            onClick={() => {
              setFailed(false)
              setEditing(!editing)
              if (!editing) {
                onEdit?.()
              }
            }}
          >
            {t(editing ? 'cancel' : 'agentAskToRevise')}
          </Button>
          {editing ? (
            <Button type="button" size="s" disabled={!canSubmit} onClick={onSubmit}>
              {t('agentSubmitFeedback')}
            </Button>
          ) : (
            <Button
              type="button"
              size="s"
              onClick={() => setFailed(!approveAgentPlan(sessionId, replyId, revision))}
            >
              {t('agentApprovePlan')}
            </Button>
          )}
        </div>
      )}
      {failed && (
        <p role="alert" className={styles.runNote}>
          {t('agentPlanApprovalFailed')}
        </p>
      )}
    </section>
  )
}
