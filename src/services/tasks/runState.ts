import type { FileAttachment, Message } from '../chat/types.js'
import type { TaskStep } from './tools.js'

/** A successful check in another runtime cannot settle a failed check. A new atomic edit can replace a rejected edit. */
export const unresolvedTaskSteps = (steps: TaskStep[]) =>
  steps.filter(
    (step, index) =>
      step.status === 'failed' &&
      !steps
        .slice(index + 1)
        .some(
          (later) =>
            later.status === 'done' &&
            later.kind === step.kind &&
            later.language === step.language &&
            later.source === step.source &&
            later.projectAction === step.projectAction &&
            (later.file === step.file || step.projectAction === 'edit')
        )
  )

/**
 * Durable user-facing execution state. Model transcripts and credentials do not belong here.
 */
export type AgentRunMode = 'task' | 'plan' | 'goal'
export type AgentRunStatus =
  | 'planning'
  | 'awaiting-review'
  | 'awaiting-input'
  | 'running'
  | 'paused'
  | 'blocked'
  | 'partial'
  | 'completed'
  | 'stopped'
  | 'failed'

export type AgentStopReason =
  | 'budget-time'
  | 'budget-requests'
  | 'context-limit'
  | 'output-limit'
  | 'tools-unavailable'
  | 'provider-error'
  | 'source-failed'
  | 'execution-failed'
  | 'deliverable-missing'
  | 'page-unverified'
  | 'waiting-browser'
  | 'waiting-foreground'
  | 'waiting-runtime'
  | 'runtime-offline'
  | 'runtime-interrupted'
  | 'criteria-unmet'
  | 'no-progress'
  | 'interrupted'
  | 'storage'
  | 'host-unavailable'
  | 'checkpoint-missing'
  | 'host-busy'
  | 'request-unconfirmed'
  | 'tool-unconfirmed'
  | 'provider-rate-limit'
  | 'provider-timeout'
  | 'connection-changed'
  | 'notification-permission'
  | 'system-timeout'
  | 'user'

export type AgentBudgetMinutes = 5 | 15 | 30

export const goalBudgets = {
  5: 12,
  15: 40,
  30: 80,
} as const

export type AgentGoalDraft = {
  criteria: string[]
  minutes: AgentBudgetMinutes
}

export type TaskQuestion = { id: string; question: string; choices: string[]; multiple?: true }
export type TaskAnswer = { id: string; question: string; answer: string; typed?: true }
export const TASK_ANSWER_LIMIT = 2000
export const MAX_AGENT_PLAN_STEPS = 32

export const taskQuestion = (
  id: string,
  input: Record<string, unknown>
): TaskQuestion | undefined => {
  const question = typeof input.question === 'string' ? input.question.trim() : ''
  const choices = input.choices ?? []
  const multiple = input.multiple
  if (
    !id ||
    !question ||
    question.length > 400 ||
    (multiple !== undefined && typeof multiple !== 'boolean') ||
    !Array.isArray(choices) ||
    choices.length > 5 ||
    !choices.every(
      (choice): choice is string =>
        typeof choice === 'string' && choice.trim().length > 0 && choice.trim().length <= 100
    )
  ) {
    return undefined
  }
  const unique = [...new Set(choices.map((choice) => choice.trim()))]
  return { id, question, choices: unique, ...(multiple && unique.length > 1 && { multiple }) }
}

export const recordTaskAnswer = (
  run: AgentTaskRun,
  id: string,
  value: string,
  typed = false
): TaskAnswer[] | undefined => {
  const pending = run.pendingQuestion
  const answer = value.trim()
  if (
    run.status !== 'awaiting-input' ||
    !pending ||
    pending.id !== id ||
    !answer ||
    answer.length > TASK_ANSWER_LIMIT ||
    run.answers?.some((entry) => entry.id === id)
  ) {
    return undefined
  }
  return [...(run.answers ?? []).slice(-31), { id, question: pending.question, answer, ...(typed && { typed: true as const }) }]
}

export type AgentTaskRun = {
  id: string
  mode: AgentRunMode
  status: AgentRunStatus
  revision: number
  approvedRevision?: number
  question?: string
  pendingQuestion?: TaskQuestion
  answers?: TaskAnswer[]
  reason?: AgentStopReason
  criteria: string[]
  /** Criteria marked complete by the runtime after checking the referenced evidence or artifact. */
  met: number[]
  checks?: { criterion: number; outcome: 'verified' | 'mismatch' | 'review'; projectHash?: string; evidence?: string[] }[]
  budgetMinutes: AgentBudgetMinutes
  budgetRequests: number
  /** Cumulative limit across automatic rounds and user-directed resumes. */
  requestLimit?: number
  segmentRequests: number
  totalRequests: number
  startedAt: number
  elapsedMs: number
  elapsedBeforeResume?: number
  retryAt?: number
  foregroundTool?: { id: string; name: string }
  requestInFlight?: boolean
  background?: boolean
  toolMask?: number
  projectRulesDigest?: string
}

export type AgentResumeOptions = {
  retryUnconfirmed?: boolean
  addRequests?: boolean
  useCurrentConnection?: boolean
}

export const taskRequestLimit = (run: AgentTaskRun) =>
  run.requestLimit ?? Math.max(0, run.totalRequests - run.segmentRequests) + run.budgetRequests

export const resumeLimit = (run: AgentTaskRun, options?: AgentResumeOptions) =>
  taskRequestLimit(run) + (options?.addRequests ? run.budgetRequests : 0)

export const isAgentRunMode = (value: unknown): value is AgentRunMode =>
  value === 'task' || value === 'plan' || value === 'goal'

export const isAgentBudgetMinutes = (value: unknown): value is AgentBudgetMinutes =>
  value === 5 || value === 15 || value === 30

export const defaultAgentGoal = (): AgentGoalDraft => ({ criteria: [], minutes: 15 })

export const beginAgentRun = (
  id: string,
  mode: AgentRunMode,
  goal: AgentGoalDraft = defaultAgentGoal(),
  now = Date.now()
): AgentTaskRun => ({
  id,
  mode,
  status: mode === 'plan' ? 'planning' : 'running',
  revision: mode === 'plan' ? 1 : 0,
  criteria: mode === 'goal' ? goal.criteria : [],
  met: [],
  budgetMinutes: goal.minutes,
  budgetRequests: goalBudgets[goal.minutes],
  requestLimit: goalBudgets[goal.minutes],
  segmentRequests: 0,
  totalRequests: 0,
  startedAt: now,
  elapsedMs: 0,
})

export const canResumeAgentRun = (run: AgentTaskRun) =>
  run.status === 'paused' ||
  run.status === 'blocked' ||
  run.status === 'partial' ||
  run.status === 'failed'
export const fileOutputRequired = (run: AgentTaskRun | undefined, outputEnabled: boolean) =>
  run?.reason === 'deliverable-missing' && !outputEnabled
export const needsConfirmedRetry = (run: AgentTaskRun) => Boolean(run.requestInFlight ||
  run.reason === 'request-unconfirmed' || run.reason === 'tool-unconfirmed' || run.reason === 'runtime-interrupted')
export const resumesInForeground = (reason: AgentStopReason | undefined) =>
  reason === 'context-limit' ||
  reason === 'waiting-browser' ||
  reason === 'waiting-foreground' ||
  reason === 'waiting-runtime' ||
  reason === 'runtime-offline' ||
  reason === 'checkpoint-missing' ||
  reason === 'host-busy' ||
  reason === 'host-unavailable' ||
  reason === 'notification-permission'
export const isPlanWaitingForUser = (
  run: AgentTaskRun | undefined
): run is AgentTaskRun & { status: 'awaiting-review' | 'awaiting-input' } =>
  run?.mode === 'plan' &&
  !run.pendingQuestion &&
  (run.status === 'awaiting-review' || run.status === 'awaiting-input')

export const planConversation = (history: readonly Message[]) => {
  const last = history.at(-1)
  const waiting = last?.role === 'assistant' ? last.task?.run : undefined
  if (!isPlanWaitingForUser(waiting)) {
    return undefined
  }
  const files = new Map<string, FileAttachment>()
  const userTurns: string[] = []
  let draft: string[] | undefined
  // Stay on this branch and carry only the files from the current, unresolved planning exchange.
  for (let index = history.length - 1; index >= 1; index -= 2) {
    const reply = history[index]
    const input = history[index - 1]
    if (
      input.role !== 'user' ||
      reply.role !== 'assistant' ||
      !isPlanWaitingForUser(reply.task?.run)
    ) {
      break
    }
    userTurns.push(input.content)
    if (!draft && reply.task?.run?.status === 'awaiting-review') {
      draft = reply.task.plan.map(({ label }) => label)
    }
    for (const file of input.files) {
      if (files.size < 16 && !files.has(file.id)) {
        files.set(file.id, file)
      }
    }
  }
  return {
    revision: waiting.revision + (waiting.status === 'awaiting-review' ? 1 : 0),
    request: userTurns.at(-1) ?? '',
    userTurns,
    draft,
    question: waiting.question,
    files: [...files.values()],
  }
}
