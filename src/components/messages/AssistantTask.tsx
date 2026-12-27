import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { agentRunStatusLabels } from '../../i18n/agentWorkflow.js'
import {
  endAgentRun,
  loadBackupFile,
  pauseAgentRun,
  resumeAgentRun,
  requestAgentRuntime,
  retryAgentArtifactSync,
} from '../../services/chat/store.js'
import { saveBackup } from '../../services/saveBackup.js'
import { useSettings } from '../../services/settings.js'
import {
  canResumeAgentRun,
  fileOutputRequired,
  needsConfirmedRetry,
  resumesInForeground,
  taskRequestLimit,
  unresolvedTaskSteps,
  type AgentStopReason,
  type AgentTaskRun,
} from '../../services/tasks/runState.js'
import type { TaskArtifact, TaskProgress, TaskStep } from '../../services/tasks/tools.js'
import type { SessionArtifact } from '../../services/tasks/sessionArtifacts.js'
import { Button } from '../base/Button.js'
import { useDisclosureMotion } from './useDisclosureMotion.js'
import {
  IconCheckOutline16,
  IconChevronDownOutline14,
  IconChevronRightOutline14,
  IconDownloadOutline16,
  IconFileOutline16,
  IconBrowseOutline16,
  IconWarningOutline16,
} from '../base/icons.js'
import { useOptionPanel } from '../base/OptionPanel.js'
import { ArtifactMeta, ArtifactName, ArtifactPreview } from '../session/SessionArtifacts.js'
import { TaskBrowserViewer } from './TaskBrowserViewer.js'
import { TaskReminder } from './TaskReminder.js'
import { openWorkspacePreview, workspaceDeviceFiles } from '../../services/tasks/workspacePlatform.js'
import { PlanChecks } from './AgentExecutionPlan.js'
import { runtimeInfo, runtimeInstallError } from '../../services/tasks/deviceRuntime.js'
import { openSettings } from '../settings/settingsDialogState.js'
import styles from './AssistantTask.module.css'

const labels = {
  todo: 'taskTodo',
  working: 'taskWorking',
  done: 'taskDone',
  failed: 'taskFailed',
  stopped: 'taskStopped',
} as const
const kinds: Record<TaskStep['kind'], TranslationKey> = {
  read: 'taskReadAttachment',
  search: 'taskSearch',
  xlsx: 'taskCreateSheet',
  docx: 'taskCreateDocument',
  md: 'taskCreateMarkdown',
  web: 'taskReadWeb',
  github: 'taskBrowseGitHub',
  browser: 'taskBrowser',
  table: 'taskAnalyzeTable',
  calculate: 'taskCalculate',
  data: 'taskCreateData',
  tool: 'agentStepTool',
  plan: 'taskPlan',
  clarification: 'agentPlanQuestion',
  files: 'agentStepFiles',
  verification: 'agentStepVerify',
  project: 'agentStepProject',
  script: 'agentStepScript',
  model3d: 'agentStepModel',
  delegate: 'projectDelegateStep',
  integration: 'projectIntegrationStep',
  phone: 'agentPhoneStep',
  animation: 'agentVideoStep',
  visual: 'agentInspectVisual',
}
const runtimeLabels = {
  connecting: 'agentRuntimeConnecting',
  preparing: 'agentRuntimePreparing',
  reading: 'agentRuntimeReading',
  writing: 'agentRuntimeWriting',
  verifying: 'agentRuntimeVerifying',
  packages: 'agentRuntimeDependencies',
  executing: 'agentRuntimeExecuting',
  testing: 'agentRuntimeTesting',
} as const

const projectLabels = {
  read: 'agentInspectFiles',
  edit: 'agentWriteFiles',
  import: 'agentImportFiles',
  export: 'agentExportFiles',
} as const
const stepLabel = (step: TaskStep): TranslationKey =>
  step.language === 'python'
    ? 'agentPythonStep'
    : step.language === 'node'
      ? 'agentNodeStep'
      : step.projectAction
        ? projectLabels[step.projectAction]
        : kinds[step.kind]

const liveStepLabel = (step: TaskStep): TranslationKey => {
  if (step.kind === 'phone' && step.detail === 'phone-running') { return 'agentPhoneRunning' }
  if (step.kind === 'animation') { return 'agentRecordingVideo' }
  if (step.kind === 'visual') { return 'agentCapturingVisual' }
  if (step.runtimeStage === 'verifying' && step.projectAction === 'export') {
    return 'agentPreviewingPage'
  }
  if (step.projectAction === 'read') {
    return 'agentReadingProjectFile'
  }
  return step.runtimeStage ? runtimeLabels[step.runtimeStage] : stepLabel(step)
}

const actionKind = (step: TaskStep): TranslationKey => {
  if (step.projectAction === 'read') {
    return 'agentTraceReads'
  }
  if (step.projectAction) {
    return 'agentTraceChanges'
  }
  switch (step.kind) {
    case 'read':
    case 'web':
    case 'github':
    case 'browser':
    case 'files':
      return 'agentTraceReads'
    case 'search':
      return 'agentTraceSearches'
    case 'script':
    case 'verification':
    case 'calculate':
    case 'table':
      return 'agentTraceRuns'
    case 'md':
    case 'docx':
    case 'xlsx':
    case 'data':
    case 'model3d':
      return 'agentTraceChanges'
    default:
      return 'agentTraceOther'
  }
}

export const agentActionSummary = (steps: TaskStep[], t: ReturnType<typeof useTranslate>) => {
  const counts = new Map<TranslationKey, number>()
  for (const step of steps) {
    if (step.kind === 'plan' || step.kind === 'clarification') {
      continue
    }
    const kind = actionKind(step)
    counts.set(kind, (counts.get(kind) ?? 0) + 1)
  }
  return [...counts].map(([kind, count]) => t(kind, { count })).join(' · ')
}

export const agentToolDuration = (elapsedMs: number, t: ReturnType<typeof useTranslate>) =>
  elapsedMs < 100
    ? t('agentShortStepDuration')
    : t('agentStepDuration', { seconds: (elapsedMs / 1000).toFixed(1) })

const runStatusLabel = (task: TaskProgress): TranslationKey => {
  const run = task.run
  if (!run) {
    return 'agentStepsDetails'
  }
  if (run.status === 'running' && run.background) {
    return 'agentRunBackground'
  }
  if (
    run.status === 'completed' &&
    unresolvedTaskSteps(task.steps).some((step) => step.kind === 'script')
  ) {
    return 'agentEndedWithFailedCheck'
  }
  if (run.status === 'completed' && task.plan.some((step) => step.status !== 'done')) {
    return 'agentEndedWithOpenPlan'
  }
  return agentRunStatusLabels[run.status]
}

const webFailures = {
  blocked: 'taskWebBlocked',
  dns: 'taskWebDns',
  redirect: 'taskWebRedirect',
  timeout: 'taskWebTimeout',
  unsupported: 'taskWebUnsupported',
  network: 'taskWebNetwork',
  browser: 'taskWebBrowser',
  http: 'taskWebHttp',
  'rate-limit': 'taskWebRateLimit',
  empty: 'taskWebEmpty',
} as const

const stepDetails: Partial<Record<string, TranslationKey>> = {
  'read-budget': 'agentStepReadBudget',
  'phone-read': 'agentPhoneRead',
  'phone-read-partial': 'agentPhoneReadPartial',
  'phone-read-preview': 'agentPhoneReadPreview',
  'phone-read-unavailable': 'agentPhoneReadUnavailable',
  'phone-read-clarify': 'agentPhoneReadClarify',
  'phone-results': 'agentPhoneResults',
  'phone-empty': 'agentPhoneEmpty',
  'phone-found': 'agentPhoneFound',
  'phone-detail': 'agentPhoneDetail',
  'phone-expanded': 'agentPhoneExpanded',
  'phone-detail-unverified': 'agentPhoneDetailUnverified',
  'phone-expand-unverified': 'agentPhoneExpandUnverified',
  'phone-unreadable': 'agentPhoneUnreadable',
  'phone-scrolled': 'agentPhoneScrolled',
  'phone-stopped': 'agentPhoneStop',
  'phone-permission': 'agentPhoneNotGranted',
  'phone-app': 'agentPhoneNoMatch',
  'phone-clarify': 'agentPhoneClarify',
  'phone-disconnected': 'agentPhoneConnecting',
  'phone-handoff': 'agentPhonePaused',
  'phone-sensitive': 'agentPhoneSensitive',
  'phone-occupied': 'agentPhoneOccupied',
  'phone-no-search': 'agentPhoneNoSearch',
  'phone-manual-search': 'agentPhoneManualSearch',
  'phone-left': 'agentPhoneLeft',
  'phone-not-found': 'agentPhoneNotFound',
  'phone-end': 'agentPhoneEnd',
  'phone-unchanged': 'agentPhoneUnchanged',
  'phone-timeout': 'agentPhoneTimeout',
  'phone-unverified': 'agentPhoneUnverified',
  'phone-unsupported': 'agentPhoneUnsupported',
  'phone-cancelled': 'agentPhoneCancelled',
  'phone-unavailable': 'agentPhoneUnavailable',
  'capture-failed': 'agentCaptureUnavailable',
  'animation-static': 'agentNoVideo',
  'invalid-arguments': 'agentStepArguments',
  'empty-range': 'agentStepEmptyRange',
  'unverified-revision': 'agentStepRevision',
  'attachment-missing': 'agentStepMissing',
  'attachment-unreadable': 'agentStepUnreadable',
  'source-truncated': 'agentReadTruncated',
  'waiting-browser': 'agentReasonBrowser',
  'project-patch-rejected': 'agentStepPatchRejected',
  'project-archive-invalid': 'agentStepArchiveInvalid',
  'project-html-invalid': 'agentStepHtmlInvalid',
  'project-export-failed': 'agentFileExportFailed',
  'runtime-provider-unavailable': 'agentRuntimeProviderMissing',
  'runtime-io': 'agentRuntimeProviderMissing',
  'runtime-provider-denied': 'agentRuntimeDenied',
  'runtime-invalid-request': 'agentRuntimeRequestInvalid',
  'runtime-interrupted': 'agentRuntimeInterrupted',
  'runtime-output': 'agentRuntimeOutputInvalid',
  'runtime-timed-out': 'agentStepScriptTimeout',
  'runtime-busy': 'agentDeviceBusy',
  'runtime-cancelled': 'agentRunStopped',
  'runtime-input-missing': 'agentStepMissing',
  'runtime-input-changed': 'projectOldVersion',
  'runtime-project-changed': 'projectOldVersion',
  'runtime-invalid-input': 'agentStepArguments',
  'runtime-unsupported': 'agentRuntimeUnsupported',
  'runtime-not-installed': 'agentRuntimeNeeded',
  'runtime-space': 'agentRuntimeSpaceLow',
  'runtime-storage': 'agentRuntimeSaveError',
  'runtime-storage-error': 'agentRuntimeSaveError',
  'project-outdated': 'projectOldVersion',
  'project-workspace-missing': 'projectMissing',
  'project-script-error': 'agentStepScriptError',
  'project-timeout': 'agentStepScriptTimeout',
  'project-runtime-unavailable': 'agentStepRuntimeUnavailable',
  'runtime-dependency-conflict': 'agentRuntimeDependencyConflict',
  'model-invalid': 'agentStepModelInvalid',
  'artifact-save-failed': 'agentStepSaveFailed',
  'external-denied': 'projectToolDenied',
  'external-failed': 'projectToolFailed',
}

const runReasons: Partial<Record<AgentStopReason, TranslationKey>> = {
  'runtime-interrupted': 'agentRuntimeInterrupted',
  'waiting-runtime': 'agentRuntimeWait',
  'runtime-offline': 'agentRuntimeOffline',
  'budget-time': 'agentReasonTime',
  'budget-requests': 'agentReasonRequests',
  'context-limit': 'agentReasonContext',
  'output-limit': 'agentReasonOutput',
  'tools-unavailable': 'agentReasonTools',
  'provider-error': 'agentReasonProvider',
  'request-unconfirmed': 'agentReasonUnconfirmed',
  'tool-unconfirmed': 'agentReasonToolUnconfirmed',
  'provider-rate-limit': 'agentReasonRateLimit',
  'provider-timeout': 'agentReasonModelTimeout',
  'connection-changed': 'agentReasonConnectionChanged',
  'source-failed': 'agentReasonSource',
  'execution-failed': 'agentExecutionFailed',
  'deliverable-missing': 'agentDeliveryMissing',
  'page-unverified': 'agentPageUnverified',
  'waiting-browser': 'agentReasonBrowser',
  'waiting-foreground': 'agentReasonForeground',
  'criteria-unmet': 'agentReasonCriteria',
  'no-progress': 'agentReasonNoProgress',
  interrupted: 'agentReasonInterrupted',
  'host-busy': 'agentReasonHostBusy',
  'host-unavailable': 'agentReasonHostUnavailable',
  'checkpoint-missing': 'agentReasonCheckpointMissing',
  storage: 'agentReasonStorage',
  'notification-permission': 'agentReasonNotification',
  'system-timeout': 'agentReasonSystemTimeout',
}

const safePublicLink = (value: string | undefined) => {
  if (!value) {
    return undefined
  }
  try {
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
      ? url.href
      : undefined
  } catch {
    return undefined
  }
}

const EvidenceList = ({ items }: { items: NonNullable<TaskStep['evidence']> }) => {
  const t = useTranslate()
  return (
    <ul className={styles.evidenceList}>
      {items.map((item, index) => {
        const { range, url } = item
        const href = safePublicLink(url)
        return (
          <li key={item.sourceId + '-' + index} className={styles.evidenceItem}>
            <strong>{item.title}</strong>
            {(item.path || item.revision) && (
              <span className={styles.evidenceLocation}>
                {[item.path, item.revision].filter(Boolean).join(' · ')}
              </span>
            )}
            <p className={styles.evidenceLocation}>
              {[
                range
                  ? t(range.unit === 'lines' ? 'agentReadLines' : 'agentReadChars', {
                      from: range.unit === 'lines' ? range.start : range.start + 1,
                      to: range.end,
                    })
                  : undefined,
                item.sourceTruncated
                  ? t('agentReadTruncated')
                  : item.partial
                    ? t('agentReadPartial')
                    : undefined,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            {item.excerpt && <pre className={styles.evidenceExcerpt}>{item.excerpt}</pre>}
            {href && (
              <a href={href} target="_blank" rel="noreferrer">
                {t('taskBrowserOriginal')}
              </a>
            )}
          </li>
        )
      })}
    </ul>
  )
}

const stepMessage = (step: TaskStep, t: ReturnType<typeof useTranslate>) => {
  if (step.failure) {
    return t(webFailures[step.failure])
  }
  if (step.detail === 'project-html-invalid' && step.output) {
    const startup = 'Fix the page startup error and publish again: '
    if (step.output.startsWith(startup)) {
      return t('agentHtmlStartupIssue', {
        detail: step.output.slice(startup.length, startup.length + 180),
      })
    }
    const script = /^Fix inline script (\d+):/.exec(step.output)
    if (script) {
      return t('agentHtmlSyntaxIssue', { index: script[1] })
    }
    if (step.output.startsWith('Embed this resource')) {
      return t('agentHtmlExternalResource')
    }
  }
  const known = step.detail && Object.hasOwn(stepDetails, step.detail) && stepDetails[step.detail]
  const diagnostic = step.output
    ?.split(/\r?\n/)
    .find((line) => /(?:\w*Error:|Cannot find |Assertion failed|not found)/i.test(line))
  return step.exitCode !== undefined && step.exitCode !== 0
    ? t('agentExitCode', { code: step.exitCode }) +
        (diagnostic ? ' · ' + diagnostic.trim().slice(0, 160) : '')
    : known
      ? t(known)
      : step.status === 'failed' && step.detail && !step.detail.startsWith('{')
        ? step.detail
        : undefined
}

const ToolStep = ({
  step,
  onPreview,
  detailOnly = false,
}: {
  step: TaskStep
  onPreview: (source: string) => void
  detailOnly?: boolean
}) => {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const contentId = useId()
  const kind = t(stepLabel(step))
  const failureText = stepMessage(step, t)
  const state = t(
    step.detail === 'waiting-approval' ? 'agentWaitingToolApproval'
      : step.kind === 'phone' && step.status === 'done' && !step.detail ? 'agentPhoneHandedOff'
      : labels[step.status]
  )
  const hasEvidence = Boolean(step.evidence?.length)
  const previewSource = step.kind === 'browser' || !hasEvidence ? step.source : undefined
  const icon =
    step.status === 'failed' ? (
      <IconWarningOutline16 />
    ) : step.status === 'done' ? (
      <IconCheckOutline16 />
    ) : (
      <span className={styles.stepDot} />
    )
  return (
    <li
      className={styles.step}
      data-status={step.status}
      data-agent-step={step.id}
      data-detail-only={detailOnly || undefined}
    >
      {!detailOnly && (
        <span className={styles.stepIcon} aria-hidden="true">
          {icon}
        </span>
      )}
      <div className={styles.stepMain}>
        <div className={styles.stepTop}>
          <span className={styles.stepText}>
            <strong>{kind}</strong>
            {step.file && <span className={styles.stepSubject}>{step.file}</span>}
          </span>
          <span
            className={styles.stepStatus}
            aria-label={t('agentStepState', { kind, status: state })}
          >
            {state}
            {step.elapsedMs !== undefined && (
              <small className={styles.stepDuration}>
                {agentToolDuration(step.elapsedMs, t)}
              </small>
            )}
          </span>
        </div>
        {!detailOnly && step.status === 'working' && step.runtimeStage && (
          <small role="status">{t(liveStepLabel(step))}</small>
        )}
        {!detailOnly && step.failure && <p className={styles.stepFailure}>{failureText}</p>}
        {step.status === 'done' && step.htmlCheck && (
          <p className={styles.stepDetail}>
            {t(step.htmlCheck === 'opened' ? 'agentPageOpened' : 'agentPageSyntaxOnly')}
            {step.htmlObserved && ' ' + t(step.htmlObserved.motion ? 'agentPageMotion' : 'agentPageMotionUnchecked')}
            {step.htmlObserved?.paused && ' ' + t(step.htmlObserved.resumed ? 'agentPageResume' : 'agentPagePause')}
          </p>
        )}
        {!detailOnly && !step.failure && failureText && (
          <p className={styles.stepDetail}>{failureText}</p>
        )}
        {step.retryAt && step.retryAt > Date.now() ? (
          <p className={styles.stepDetail}>
            {t('agentStepRetryAfter', {
              time: new Date(step.retryAt).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              }),
            })}
          </p>
        ) : null}
        {hasEvidence && step.evidence && (
          <>
            <button
              className={styles.browserLink}
              type="button"
              aria-expanded={open}
              aria-controls={open ? contentId : undefined}
              onClick={() => setOpen((value) => !value)}
            >
              <IconChevronDownOutline14 />
              {t('agentStepEvidence')}
            </button>
            {open && (
              <div id={contentId} className={styles.evidenceReveal}>
                <EvidenceList items={step.evidence} />
              </div>
            )}
          </>
        )}
        {previewSource && (
          <button
            className={styles.browserLink}
            type="button"
            onClick={() => onPreview(previewSource)}
          >
            {t('taskBrowserPreview')}
          </button>
        )}
        {step.output && (
          <details className={styles.toolHistory}>
            <summary>{t('agentStepOutput')}</summary>
            <pre className={styles.evidenceExcerpt}>{step.output}</pre>
          </details>
        )}
      </div>
    </li>
  )
}

const VISIBLE_STEPS = 4
const AgentToolSteps = ({
  steps,
  onPreview,
}: {
  steps: TaskStep[]
  onPreview: (source: string) => void
}) => {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(false)
  const contentId = useId()
  // Fold a successful batch. Mixed batches keep the latest actions and count earlier failures.
  const group = steps.length >= 3 && steps.every((step) => step.status === 'done')
    ? agentActionSummary(steps, t)
    : ''
  const hidden = group ? steps.length : Math.max(0, steps.length - VISIBLE_STEPS)
  const previousFailures = steps.slice(0, hidden).filter(({ status }) => status === 'failed').length
  return (
    <div className={styles.timeline} data-testid="agent-inline-tool-steps">
      {hidden > 0 && (
        <button
          className={styles.more}
          type="button"
          aria-expanded={expanded}
          aria-controls={expanded || !group ? contentId : undefined}
          onClick={() => setExpanded((value) => !value)}
        >
          <IconChevronRightOutline14 />
          <span>
            {group || t(expanded ? 'agentStepsFewer' : 'agentStepsMore', { count: hidden })}
          </span>
          {previousFailures > 0 && (
            <span className={styles.stepFailure}>
              {t('agentEarlierFailures', { count: previousFailures })}
            </span>
          )}
        </button>
      )}
      {(!group || expanded) && (
        <ol id={contentId} className={styles.stepList} aria-label={t('agentStepsDetails')}>
          {steps.slice(expanded ? 0 : hidden).map((step) => (
            <ToolStep key={step.id} step={step} onPreview={onPreview} />
          ))}
        </ol>
      )}
    </div>
  )
}

export const AgentInlineToolSteps = ({ steps }: { steps: TaskStep[] }) => {
  const [source, setSource] = useState<string>()
  const visible = steps.filter((step) => step.kind !== 'clarification')
  if (!visible.length) {
    return null
  }
  return (
    <div className={styles.inlineSteps} data-testid="agent-inline-tools">
      <AgentToolSteps steps={visible} onPreview={setSource} />
      {source && <TaskBrowserViewer source={source} close={() => setSource(undefined)} />}
    </div>
  )
}

/** Live work and its failure reason belong to the reply that produced them. */
export const AgentProcessAction = ({
  step,
  batch,
  readings,
  phase,
  failed,
  children,
}: {
  step?: TaskStep
  batch?: { id: string; total: number; completed: number }
  readings?: TaskStep[]
  phase: TranslationKey
  failed?: boolean
  children?: ReactNode
}) => {
  const t = useTranslate()
  const [openFor, setOpenFor] = useState<string>()
  const actionId = batch?.id ?? step?.id ?? phase
  const open = openFor === actionId
  const [source, setSource] = useState<string>()
  const id = useId()
  let caption = t(phase)
  if (batch && readings) {
    caption = t('agentBatchReading', { count: batch.completed + readings.filter(s => s.status !== 'working').length, total: batch.total })
  } else if (step && failed) {
    caption =
      step.detail === 'project-html-invalid'
        ? t('agentStepHtmlInvalid')
        : t('agentStepState', { kind: t(stepLabel(step)), status: t('taskFailed') })
  } else if (step && phase !== 'agentWaitingToolApproval') {
    caption = t(
      step.detail === 'waiting-approval' ? 'agentWaitingToolApproval' : liveStepLabel(step)
    )
  }
  const content = (
    <>
      {failed ? <IconWarningOutline16 /> : <span aria-hidden="true" className={styles.actionDot} />}
      <span className={styles.actionVerb}>{caption}</span>
      {!batch && step?.file && (
        <span className={styles.actionFile} title={step.file}>
          {step.file}
        </span>
      )}
      {(step || children) && <IconChevronRightOutline14 />}
    </>
  )
  return (
    <div
      className={styles.currentAction}
      data-failed={failed || undefined}
      data-testid={failed ? 'agent-action-error' : 'agent-live-step'}
      data-phase={phase}
    >
      {step || batch || children ? (
        <button
          className={styles.actionLine}
          type="button"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          onClick={() => setOpenFor(open ? undefined : actionId)}
        >
          {content}
        </button>
      ) : (
        <div className={styles.actionLine} role="status">
          {content}
        </div>
      )}
      {failed && step && (
        <p className={styles.actionError} role="status">
          {stepMessage(step, t) || t('agentStepCouldNotComplete')}
        </p>
      )}
      {open && (
        <div className={styles.actionDetails} id={id}>
          {!failed && step?.projectAction === 'export' && step.runtimeStage === 'verifying' && (
            <p className={styles.stepDetail}>{t('agentPageCheckingStartup')}</p>
          )}
          {batch && readings ? (
            <ol className={styles.stepList}>
              {readings.map(item => <ToolStep key={item.id} step={item} onPreview={setSource} />)}
            </ol>
          ) : step && (
            <ol className={styles.stepList}>
              <ToolStep step={step} onPreview={setSource} detailOnly />
            </ol>
          )}
          {children}
        </div>
      )}
      {source && <TaskBrowserViewer source={source} close={() => setSource(undefined)} />}
    </div>
  )
}

const AgentBudget = ({ run, active }: { run: AgentTaskRun; active: boolean }) => {
  const t = useTranslate()
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!active) {
      return
    }
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [active])
  const elapsed =
    (run.elapsedBeforeResume ?? 0) + Math.max(run.elapsedMs, active ? now - run.startedAt : 0)
  return (
    <div className={styles.budget} data-testid="agent-run-budget">
      <span>
        {t(elapsed < 60000 ? 'agentSpentSeconds' : 'agentSpent', {
          elapsed: Math.floor(elapsed / (elapsed < 60000 ? 1000 : 60000)),
          used: run.totalRequests,
          requests: taskRequestLimit(run),
        })}
      </span>
    </div>
  )
}

const useRecoveryReason = (run: AgentTaskRun | undefined) => {
  const outputEnabled = useSettings((state) => state.agentTools.output)
  return fileOutputRequired(run, outputEnabled) ? 'agentFileOutputDisabled' : run?.reason && runReasons[run.reason]
}

const ResumeAction = ({
  run,
  sessionId,
  replyId,
  outlined = false,
}: {
  run: AgentTaskRun
  sessionId: string
  replyId: string
  outlined?: boolean
}) => {
  const t = useTranslate()
  const [now, setNow] = useState(Date.now)
  const outputEnabled = useSettings((state) => state.agentTools.output)
  const [failed, setFailed] = useState(false)
  const retryAt = run.retryAt ?? 0
  useEffect(() => {
    setNow(Date.now())
    if (retryAt <= Date.now()) {
      return
    }
    const timer = window.setTimeout(() => setNow(Date.now()), retryAt - Date.now())
    return () => window.clearTimeout(timer)
  }, [retryAt])
  if (fileOutputRequired(run, outputEnabled)) {
    return <Button size="s" variant={outlined ? 'outlined' : undefined}
      onClick={() => openSettings('agentTools', { backToConversation: true })}>{t('assistantAgentGlobalTools')}</Button>
  }
  const addRequests = run.totalRequests >= taskRequestLimit(run)
  const retryUnconfirmed = needsConfirmedRetry(run)
  const useCurrentConnection =
    run.reason === 'connection-changed' || run.reason === 'tools-unavailable'
  const label =
    now < retryAt
      ? t('agentRetryAvailableAt', {
          time: new Date(retryAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        })
      : addRequests
        ? t(retryUnconfirmed ? 'agentRetryWithBudget' : 'agentAddRequestBudget', {
            requests: run.budgetRequests,
          })
        : retryUnconfirmed
          ? t('agentRetryUnconfirmed')
          : useCurrentConnection
            ? t('agentResumeWithSelected')
            : run.reason === 'runtime-offline'
              ? t('agentRuntimeReconnect')
              : t(
                resumesInForeground(run.reason)
                  ? 'agentResumeForeground'
                  : run.status === 'partial' && !outlined
                    ? 'agentContinueRemaining'
                    : 'agentResume'
              )
  return (
    <>
      {retryUnconfirmed &&
        run.reason !== 'request-unconfirmed' &&
        run.reason !== 'tool-unconfirmed' && (
          <small className={styles.runNote}>{t('agentReasonUnconfirmed')}</small>
        )}
      <Button
        size="s"
        variant={outlined ? 'outlined' : undefined}
        disabled={now < retryAt}
        onClick={() => {
          setFailed(
            !resumeAgentRun(sessionId, replyId, {
              addRequests,
              retryUnconfirmed,
              useCurrentConnection,
            })
          )
        }}
      >
        {label}
      </Button>
      {failed && (
        <small className={styles.runNote} role="alert">
          {t('agentResumeNotReady')}
        </small>
      )}
    </>
  )
}

export const AgentRunDetails = ({
  task,
  sessionId,
  replyId,
  current,
  busy,
  streaming,
  quickRecovery,
}: {
  task: TaskProgress
  sessionId: string
  replyId: string
  current: boolean
  busy: boolean
  streaming: boolean
  quickRecovery: boolean
}) => {
  const t = useTranslate()
  const [confirmEnd, setConfirmEnd] = useState(false)
  const [sync, setSync] = useState<'working' | 'failed'>()
  const run = task.run
  const canResume = Boolean(run && current && !busy && canResumeAgentRun(run))
  const canPause = Boolean(
    run && current && streaming && (run.status === 'running' || run.status === 'planning')
  )
  const reason = useRecoveryReason(run)
  const canEnd =
    canResume ||
    canPause ||
    (current && !busy && (run?.status === 'awaiting-review' || run?.status === 'awaiting-input'))
  return (
    <section
      className={styles.runDetails}
      data-testid="agent-run-details"
      data-status={run?.status}
      aria-label={t('agentRunDetails')}
    >
      <div className={styles.scrollContent}>
        {run && <strong>{t(runStatusLabel(task))}</strong>}
        {reason && run && !quickRecovery && (
          <p className={styles.runNote}>{t(reason, { minutes: run.budgetMinutes })}</p>
        )}
        {current && workspaceDeviceFiles() && (
          <TaskReminder sessionId={sessionId} canResume={canResume} />
        )}
        {!!task.artifactSyncPending && (
          <div className={styles.syncNote} role="status">
            <span>{t('agentArtifactSyncPending', { count: task.artifactSyncPending })}</span>
            {!busy && (
              <Button
                variant="outlined"
                size="s"
                disabled={sync === 'working'}
                onClick={() => {
                  setSync('working')
                  void retryAgentArtifactSync(sessionId, replyId).then((ok) =>
                    setSync(ok ? undefined : 'failed')
                  )
                }}
              >
                {t('agentArtifactSyncRetry')}
              </Button>
            )}
            {sync === 'failed' && <span>{t('agentArtifactSyncFailed')}</span>}
          </div>
        )}
        {task.warning && !reason && (
          <p className={styles.runNote} role="status">
            {t(task.warning === 'limit' ? 'taskLimit' : 'taskToolsUnavailable')}
          </p>
        )}
        {run?.mode === 'goal' && run.criteria.length > 0 && (
          <div className={styles.plan}>
            <small className={styles.budget}>
              {t('agentGoalProgress', { met: run.met.length, total: run.criteria.length })}
            </small>
            <PlanChecks
              checks={run.checks ?? []}
              steps={run.criteria.map((label, index) => ({
                label,
                status: run.met.includes(index + 1) ? 'done' : 'todo',
              }))}
            />
          </div>
        )}
        {run && <AgentBudget run={run} active={canPause} />}
      </div>
      {canEnd && !confirmEnd && (
        <div className={styles.actions}>
          {canResume && run && !quickRecovery && run.reason !== 'waiting-runtime' && (
            <ResumeAction run={run} sessionId={sessionId} replyId={replyId} />
          )}
          {canPause && (
            <Button size="s" onClick={() => pauseAgentRun(sessionId, replyId)}>
              {t('agentPause')}
            </Button>
          )}
          <Button size="s" variant="outlined" onClick={() => setConfirmEnd(true)}>
            {t('agentEnd')}
          </Button>
        </div>
      )}
      {confirmEnd && canEnd && (
        <div className={styles.endConfirmation}>
          <strong>{t('agentConfirmEnd')}</strong>
          <small>{t('agentEndExplanation')}</small>
          <div className={styles.actions}>
            <Button size="s" variant="outlined" onClick={() => setConfirmEnd(false)}>
              {t('cancel')}
            </Button>
            <Button
              size="s"
              variant="danger"
              onClick={() => {
                endAgentRun(sessionId, replyId)
                setConfirmEnd(false)
              }}
            >
              {t('agentEnd')}
            </Button>
          </div>
        </div>
      )}
    </section>
  )
}

export const hasRunRecovery = ({ run }: TaskProgress) =>
  !!(
    run &&
    run.reason &&
    run.reason !== 'waiting-runtime' &&
    runReasons[run.reason] &&
    canResumeAgentRun(run)
  )

export const AgentRunRecovery = ({
  task,
  sessionId,
  replyId,
  notice,
}: {
  task: TaskProgress
  sessionId: string
  replyId: string
  notice?: string
}) => {
  const t = useTranslate()
  const run = task.run
  const reason = useRecoveryReason(run)
  if (!run || !reason || run.reason === 'waiting-runtime' || !canResumeAgentRun(run)) {
    return null
  }
  const reconnect = run.reason === 'runtime-offline'
  const path = reconnect ? task.pendingRuntime?.args.path : undefined
  return (
    <div className={styles.recovery} data-reconnect={reconnect || undefined} role="status" data-testid="agent-run-recovery">
      <IconWarningOutline16 />
      <span>
        {notice ?? t(reason, { minutes: run.budgetMinutes })}
        {typeof path === 'string' && path && (
          <small className={styles.recoveryNote}>{t('agentRuntimeSavedStep', { name: path.slice(-96) })}</small>
        )}
        {notice && run.reason === 'request-unconfirmed' && (
          <small className={styles.recoveryNote}>{t('agentReasonUnconfirmed')}</small>
        )}
      </span>
      {reconnect ? (
        <div className={styles.actions}>
          <Button size="s" variant="outlined" onClick={() => openSettings('agentRuntime', { backToConversation: true })}>
            {t('agentRuntimeInvestigate')}
          </Button>
          <ResumeAction run={run} sessionId={sessionId} replyId={replyId} />
        </div>
      ) : (
        <ResumeAction run={run} sessionId={sessionId} replyId={replyId} outlined />
      )}
    </div>
  )
}

export const AgentRuntimePrompt = ({
  job,
  sessionId,
  replyId,
}: {
  job: NonNullable<TaskProgress['pendingRuntime']>
  sessionId: string
  replyId: string
}) => {
  const t = useTranslate()
  const [runtimeError, setRuntimeError] = useState<TranslationKey>()
  const [runtimeInstalling, setRuntimeInstalling] = useState(false)
  const panel = useOptionPanel(t('agentRuntimeNeeded'), {
    kind: 'details',
    side: 'top',
    focusFirst: false,
  })
  return (
    <>
      <button
        type="button"
        ref={panel.anchorRef}
        {...panel.trigger}
        className={styles.runtimeLink}
        data-testid="agent-runtime-entry"
      >
        <IconWarningOutline16 />
        {t('agentRuntimeWait')}
        <IconChevronRightOutline14 />
      </button>
      {panel.render(
        <div className={styles.runtimePrompt} data-testid="agent-runtime-prompt">
          <strong>{t('agentRuntimeNeeded')}</strong>
          <p>
            {t('agentRuntimeContinueFile', {
              name:
                typeof job.args.path === 'string'
                  ? job.args.path
                  : job.tool === 'create_office_report'
                    ? t('agentRuntimeOffice')
                    : t('agentPythonStep'),
            })}
          </p>
          <div className={styles.actions}>
            <Button
              variant="outlined"
              size="s"
              disabled={runtimeInstalling}
              onClick={() => {
                void requestAgentRuntime(sessionId, replyId, false)
                panel.close()
              }}
            >
              {t('agentRuntimeLater')}
            </Button>
            <Button
              size="s"
              disabled={runtimeInstalling}
              onClick={async () => {
                setRuntimeError(undefined)
                setRuntimeInstalling(true)
                try {
                  if (!(await requestAgentRuntime(sessionId, replyId, true))) {
                    setRuntimeError('agentRuntimeActionFailed')
                    return
                  }
                  const info = await runtimeInfo()
                  if (!info.installed) {
                    openSettings('agentRuntime', {
                      backToConversation: true,
                      installRuntimeOnOpen: true,
                    })
                  }
                  panel.close()
                } catch (error) {
                  setRuntimeError(runtimeInstallError(error))
                } finally {
                  setRuntimeInstalling(false)
                }
              }}
            >
              {t(runtimeInstalling ? 'agentRuntimePreparing' : 'agentRuntimeInstall')}
            </Button>
          </div>
          {runtimeError && <small role="alert">{t(runtimeError)}</small>}
        </div>
      )}
    </>
  )
}

const OutputFile = ({
  file,
  sessionId,
  createdAt,
  round,
}: {
  file: TaskArtifact
  sessionId: string
  createdAt: number
  round?: number
}) => {
  const t = useTranslate()
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle')
  const [preview, setPreview] = useState(false)
  const [pageState, setPageState] = useState<'idle' | 'opening' | 'failed'>('idle')
  const opening = useRef(false)
  const open = async () => {
    if (!/\.html?$/i.test(file.name) || !workspaceDeviceFiles()) {
      setPreview(true)
      return
    }
    if (opening.current) { return }
    opening.current = true
    setPageState('opening')
    try {
      const blob = await loadBackupFile(file.id)
      if (!blob || blob.size !== file.size) { throw new Error('missing') }
      await openWorkspacePreview([{ path: 'index.html', text: await blob.text() }], 'index.html', {
        label: file.name, back: t('agentFileBackChat'), loading: t('agentOpeningPage'),
        failed: t('taskFilePreviewFailed'), dark: document.body.hasAttribute('data-ds-dark-theme'), waitForClose: true,
      })
      setPageState('idle')
    } catch {
      setPageState('failed')
    } finally {
      opening.current = false
    }
  }
  const artifact = useMemo<SessionArtifact>(
    () => ({ ...file, createdAt: file.createdAt ?? createdAt, round }),
    [file, createdAt, round]
  )
  const save = async () => {
    setStatus('saving')
    try {
      const blob = await loadBackupFile(file.id)
      if (!blob || blob.size !== file.size) {
        setStatus('failed')
        return
      }
      setStatus((await saveBackup(file.name, blob)) ? 'saved' : 'idle')
    } catch {
      setStatus('failed')
    }
  }
  return (
    <div className={styles.output}>
      <div className={styles.outputRow}>
        <button
          type="button"
          className={styles.file}
          aria-label={t('agentReadyOutput', { name: file.name })}
          onClick={() => void open()}
          aria-busy={pageState === 'opening' || undefined}
          data-testid="task-output"
        >
          <span className={styles.fileIcon} aria-hidden="true">
            {/\.html?$/i.test(file.name) ? <IconBrowseOutline16 /> : <IconFileOutline16 />}
          </span>
          <span className={styles.fileDetails}>
            <ArtifactName name={file.name} />
            {pageState === 'opening' ? <small role="status">{t('agentOpeningPage')}</small> : <ArtifactMeta file={artifact} />}
          </span>
        </button>
        <button
          type="button"
          className={styles.outputSave}
          aria-label={t('taskSaveOutput', { name: file.name })}
          disabled={status === 'saving'}
          onClick={() => void save()}
        >
          <IconDownloadOutline16 />
        </button>
      </div>
      {pageState === 'failed' && <p role="alert" className={styles.fileStatus} data-status="failed">
        {t('taskFilePreviewFailed')}
      </p>}
      {status !== 'idle' && (
        <p
          className={styles.fileStatus}
          role={status === 'failed' ? 'alert' : 'status'}
          data-status={status}
        >
          {t(
            status === 'saving'
              ? 'taskOutputSaving'
              : status === 'saved'
                ? 'taskOutputSaved'
                : 'taskOutputSaveFailed'
          )}
        </p>
      )}
      {preview && (
        <ArtifactPreview file={artifact} sessionId={sessionId} openPageFromChat close={() => setPreview(false)} />
      )}
    </div>
  )
}

export const AgentOutputs = ({
  task,
  sessionId,
  createdAt,
  round,
}: {
  task: TaskProgress
  sessionId: string
  createdAt: number
  round?: number
}) => {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(false)
  const id = useId()
  const files = task.artifacts
  const grouped = files.length > 3
  const disclosure = useDisclosureMotion(expanded, !grouped)
  if (files.length === 0) { return null }
  const output = (file: TaskArtifact) => (
    <OutputFile file={file} createdAt={createdAt} sessionId={sessionId} round={round} key={file.id} />
  )
  return (
    <div className={styles.outputs}>
      {(grouped ? files.slice(0, 2) : files).map(output)}
      {grouped && (
        <div className={styles.outputGroup}>
          <button
            type="button"
            className={styles.more}
            data-reading-toggle=""
            aria-expanded={expanded}
            aria-controls={id}
            onClick={() => {
              disclosure.prepareToggle(true)
              setExpanded(value => !value)
            }}
          >
            <IconChevronDownOutline14 />
            {t(expanded ? 'agentFoldOutputs' : 'agentMoreOutputs', { count: files.length - 2 })}
          </button>
          <div ref={disclosure.panel} id={id} aria-hidden={!expanded}>
            {(expanded || disclosure.leaving) && (
              <div className={styles.outputs}>{files.slice(2).map(output)}</div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
