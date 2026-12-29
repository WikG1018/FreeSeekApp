import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { agentRunStatusLabels } from '../../i18n/agentWorkflow.js'
import {
  endAgentRun,
  loadBackupFile,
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
export const stepLabel = (step: TaskStep): TranslationKey =>
  step.language === 'python'
    ? 'agentPythonStep'
    : step.language === 'node'
      ? 'agentNodeStep'
      : step.projectAction
        ? projectLabels[step.projectAction]
        : kinds[step.kind]

export const liveStepLabel = (step: TaskStep): TranslationKey => {
  if (step.kind === 'phone' && step.detail === 'phone-running') {
    return 'agentPhoneRunning'
  }
  if (step.kind === 'animation') {
    return 'agentRecordingVideo'
  }
  if (step.kind === 'visual') {
    return 'agentCapturingVisual'
  }
  if (step.runtimeStage === 'verifying' && step.projectAction === 'export') {
    return 'agentPreviewingPage'
  }
  if (step.projectAction === 'edit') {
    return 'agentTraceWriting'
  }
  if (step.runtimeStage === 'executing' && step.language === 'python') {
    return 'agentTracePython'
  }
  if (step.runtimeStage === 'executing' && step.language === 'node') {
    return 'agentTraceNode'
  }
  if (step.projectAction === 'read') {
    return 'agentReadingProjectFile'
  }
  return step.runtimeStage ? runtimeLabels[step.runtimeStage] : stepLabel(step)
}

export const agentToolDuration = (elapsedMs: number, t: ReturnType<typeof useTranslate>) =>
  elapsedMs < 100
    ? t('agentShortStepDuration')
    : t('agentStepDuration', { seconds: String(Math.round(elapsedMs / 100) / 10) })

export const runStatusLabel = (task: TaskProgress): TranslationKey => {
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
  return step.exitCode !== undefined && step.exitCode !== 0
    ? t('agentExitCode', { code: step.exitCode })
    : known
      ? t(known)
      : step.status === 'failed' && step.detail && !step.detail.startsWith('{')
        ? step.detail
        : undefined
}

export const stepIssue = (step: TaskStep, t: ReturnType<typeof useTranslate>) => {
  if (step.failure) {
    return t(webFailures[step.failure])
  }
  if (step.detail === 'project-html-invalid') {
    return t('agentTracePageFailed')
  }
  const key = step.detail && Object.hasOwn(stepDetails, step.detail) && stepDetails[step.detail]
  if (key) {
    return t(key)
  }
  return t(
    step.exitCode || step.kind === 'script' ? 'agentTraceScriptFailed' : 'agentStepCouldNotComplete'
  )
}

export const AgentToolInfo = ({ steps }: { steps: TaskStep[] }) => {
  const t = useTranslate()
  const [source, setSource] = useState<string>()
  return (
    <>
      {steps.map((step) => {
        const hint = stepMessage(step, t)
        const preview =
          step.kind === 'browser' || !step.evidence?.length
            ? safePublicLink(step.source)
            : undefined
        const detail =
          step.detail === 'waiting-approval'
            ? 'agentWaitingToolApproval'
            : step.kind === 'phone' && step.status === 'done' && !step.detail
              ? 'agentPhoneHandedOff'
              : labels[step.status]
        return (
          <div key={step.id} data-agent-step={step.id} className={styles.toolInfo}>
            {steps.length > 1 ? (
              <div className={styles.toolTitle}>
                <span>{step.file || step.evidence?.[0]?.title || t(stepLabel(step))}</span>
                <small>
                  {t(detail)}
                  {step.elapsedMs !== undefined && ' · ' + agentToolDuration(step.elapsedMs, t)}
                </small>
              </div>
            ) : (
              !hint &&
              !step.evidence?.length &&
              !step.output &&
              !step.htmlCheck &&
              !preview &&
              step.status !== 'failed' && (
                <span>{t('agentStepState', { kind: t(stepLabel(step)), status: t(detail) })}</span>
              )
            )}
            {step.status === 'working' &&
              step.projectAction === 'export' &&
              step.runtimeStage === 'verifying' && <p>{t('agentPageCheckingStartup')}</p>}
            {step.status === 'done' && step.htmlCheck && (
              <p>
                {t(step.htmlCheck === 'opened' ? 'agentPageOpened' : 'agentPageSyntaxOnly')}
                {step.htmlObserved &&
                  ' ' +
                    t(step.htmlObserved.motion ? 'agentPageMotion' : 'agentPageMotionUnchecked')}
                {step.htmlObserved?.paused &&
                  ' ' + t(step.htmlObserved.resumed ? 'agentPageResume' : 'agentPagePause')}
              </p>
            )}
            {(hint || step.status === 'failed') && <p>{hint ?? stepIssue(step, t)}</p>}
            {!!step.retryAt && step.retryAt > Date.now() && (
              <p>
                {t('agentStepRetryAfter', {
                  time: new Date(step.retryAt).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  }),
                })}
              </p>
            )}
            {!!step.evidence?.length && <EvidenceList items={step.evidence} />}
            {preview && (
              <button
                type="button"
                className={styles.browserLink}
                onClick={() => setSource(preview)}
              >
                {t('taskBrowserPreview')}
              </button>
            )}
            {step.output && (
              <pre aria-label={t('agentStepOutput')} className={styles.evidenceExcerpt}>
                {step.output}
              </pre>
            )}
          </div>
        )
      })}
      {source && <TaskBrowserViewer source={source} close={() => setSource(undefined)} />}
    </>
  )
}

export const AgentBudget = ({ run, active }: { run: AgentTaskRun; active: boolean }) => {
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
  const seconds = Math.floor(elapsed / 1000)
  const label =
    seconds < 1
      ? t('agentTraceInstant')
      : t(seconds < 60 ? 'agentTraceSeconds' : 'agentTraceMinutes', {
          seconds: seconds % 60,
          minutes: Math.floor(seconds / 60),
        })
  const budget = t(elapsed < 60000 ? 'agentSpentSeconds' : 'agentSpent', {
    elapsed: Math.floor(elapsed / (elapsed < 60000 ? 1000 : 60000)),
    used: run.totalRequests,
    requests: taskRequestLimit(run),
  })
  return (
    <span title={budget} aria-label={budget} data-testid="agent-run-budget">
      {label}
      {active &&
        ' · ' +
          t(run.totalRequests === 1 ? 'agentTraceOneRequest' : 'agentTraceUsed', {
            used: run.totalRequests,
          })}
    </span>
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
                  : run.status === 'partial' && !run.reason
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
  quickRecovery,
  expanded,
  hasVisibleIssue,
  notice,
}: {
  task: TaskProgress
  sessionId: string
  replyId: string
  current: boolean
  busy: boolean
  quickRecovery: boolean
  expanded: boolean
  hasVisibleIssue: boolean
  notice?: string
}) => {
  const t = useTranslate()
  const [confirmEnd, setConfirmEnd] = useState(false)
  const [sync, setSync] = useState<'working' | 'failed'>()
  const run = task.run
  const canResume = Boolean(run && current && !busy && canResumeAgentRun(run))
  const reason = useRecoveryReason(run)
  const explained =
    hasVisibleIssue && (reason === 'agentExecutionFailed' || reason === 'agentReasonSource')
  const canEnd =
    canResume ||
    (current && !busy && (run?.status === 'awaiting-review' || run?.status === 'awaiting-input'))
  return (
    <>
      {quickRecovery && !confirmEnd && (
        <AgentRunRecovery
          task={task}
          sessionId={sessionId}
          replyId={replyId}
          notice={notice}
          inline={hasVisibleIssue}
          onEnd={() => setConfirmEnd(true)}
        />
      )}
      <section
        className={styles.runDetails}
        data-testid="agent-run-details"
        data-status={run?.status}
        aria-label={t('agentRunDetails')}
      >
        <div className={styles.scrollContent}>
          {reason && run && !quickRecovery && !explained && (
            <p className={styles.runNote}>{t(reason, { minutes: run.budgetMinutes })}</p>
          )}
          {expanded && current && !busy && workspaceDeviceFiles() && (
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
          {expanded && run?.mode === 'goal' && run.criteria.length > 0 && (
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
        </div>
        {canEnd && !confirmEnd && !quickRecovery && (
          <div className={styles.actions}>
            {canResume && run && run.reason !== 'waiting-runtime' && (
              <ResumeAction run={run} sessionId={sessionId} replyId={replyId} />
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
    </>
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

const AgentRunRecovery = ({
  task,
  sessionId,
  replyId,
  notice,
  inline,
  onEnd,
}: {
  task: TaskProgress
  sessionId: string
  replyId: string
  notice?: string
  inline: boolean
  onEnd: () => void
}) => {
  const t = useTranslate()
  const run = task.run
  const reason = useRecoveryReason(run)
  if (!run || !reason || run.reason === 'waiting-runtime' || !canResumeAgentRun(run)) {
    return null
  }
  const reconnect = run.reason === 'runtime-offline'
  const path = reconnect ? task.pendingRuntime?.args.path : undefined
  const explained =
    inline && !notice && (reason === 'agentExecutionFailed' || reason === 'agentReasonSource')
  return (
    <div
      className={styles.recovery}
      data-inline={inline || undefined}
      role="status"
      data-testid="agent-run-recovery"
    >
      {!inline && <IconWarningOutline16 />}
      {!explained && (
        <span>
          {notice ?? t(reason, { minutes: run.budgetMinutes })}
          {typeof path === 'string' && path && (
            <small className={styles.recoveryNote}>
              {t('agentRuntimeSavedStep', { name: path.slice(-96) })}
            </small>
          )}
          {notice && run.reason === 'request-unconfirmed' && (
            <small className={styles.recoveryNote}>{t('agentReasonUnconfirmed')}</small>
          )}
        </span>
      )}
      <div className={styles.actions}>
        <ResumeAction run={run} sessionId={sessionId} replyId={replyId} outlined={!inline} />
        {reconnect && (
          <Button
            size="s"
            variant="outlined"
            onClick={() => openSettings('agentRuntime', { backToConversation: true })}
          >
            {t('agentRuntimeInvestigate')}
          </Button>
        )}
        <button type="button" className={styles.endLink} onClick={onEnd}>
          {t('agentEnd')}
        </button>
      </div>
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
  const sheet = /\.xlsx?$/i.test(file.name)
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
          <span className={styles.fileIcon} aria-hidden="true" data-sheet={sheet || undefined}>
            {sheet ? (
              <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6">
                <rect x="2.5" y="2.5" width="15" height="15" rx="3" />
                <path d="M3 7.5h14M3 12.5h14M8 7.5v10" />
              </svg>
            ) : /\.html?$/i.test(file.name) ? <IconBrowseOutline16 /> : <IconFileOutline16 />}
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
