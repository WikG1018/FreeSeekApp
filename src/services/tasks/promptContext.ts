import type { AgentToolPolicy } from './policy.js'
import { projectInstructionNames as ruleNames, type SourceProject } from './projectFiles.js'
import { unresolvedTaskSteps } from './runState.js'
import type { TaskProgress, TaskStep } from './tools.js'
import { containsCredential } from '../assistants/library.js'

export const projectRuleName = (path: string) => ruleNames.includes(path.split('/').at(-1) ?? '')

/** Only files inside this chat's chosen project qualify. A scoped file applies below its own directory. */
export const projectGuidance = (files: SourceProject, target: string) => {
  const selected = new Map<string, SourceProject[number]>()
  for (const file of files) {
    if (!projectRuleName(file.path) || !file.text.trim() || containsCredential(file.text)) {
      continue
    }
    const slash = file.path.lastIndexOf('/')
    const directory = file.path.slice(0, slash + 1)
    if (directory && !target.startsWith(directory)) {
      continue
    }
    const previous = selected.get(directory)
    if (
      !previous ||
      ruleNames.indexOf(file.path.slice(directory.length)) <
        ruleNames.indexOf(previous.path.slice(directory.length))
    ) {
      selected.set(directory, file)
    }
  }
  let budget = 8_000
  const guidance = []
  const ordered = [...selected].sort(([a], [b]) => b.length - a.length)
  for (const [directory, file] of ordered) {
    if (budget <= 0) {
      break
    }
    const text = file.text.trim().slice(0, Math.min(3_000, budget))
    guidance.push({
      path: file.path,
      scope: directory || '.',
      text,
      truncated: text.length < file.text.trim().length,
    })
    budget -= text.length + file.path.length + 64
  }
  return guidance
}

const permittedStep = (step: TaskStep, policy: AgentToolPolicy) => {
  switch (step.kind) {
    case 'read':
    case 'files':
      return policy.attachment
    case 'table':
      return policy.attachment && policy.table
    case 'calculate':
      return policy.table
    case 'web':
    case 'browser':
      return policy.web
    case 'github':
      return policy.github
    case 'search':
      return policy.search
    case 'project':
    case 'script':
      return policy.code
    case 'model3d':
      return policy.model3d && policy.output
    case 'delegate':
      return policy.review
    case 'xlsx':
    case 'docx':
    case 'md':
    case 'data':
      return policy.output
    case 'integration':
      return false // External service permissions can change between runs.
    default:
      return true
  }
}

const excerpt = (source: string | undefined, size: number) =>
  source && containsCredential(source)
    ? '[credential omitted]'
    : source && source.length > size
      ? source.slice(0, Math.floor(size / 2)) + '\n…\n' + source.slice(-Math.floor(size / 2))
      : source

/** Keep unresolved errors even if dozens of later operations succeeded; keep excerpts bounded. */
export const taskHandoff = (task: TaskProgress, policy: AgentToolPolicy) => {
  const allowed = task.steps.filter((step) => permittedStep(step, policy))
  const failures = unresolvedTaskSteps(allowed)
  const run = task.run
  const recent = new Set([...failures.slice(-8), ...allowed.slice(-16)])
  const steps = allowed
    .filter((step) => recent.has(step))
    .map((step) => ({
      id: step.id,
      kind: step.kind,
      status: step.status,
      file: step.file,
      operation: step.projectAction,
      runtime: step.language,
      exitCode: step.exitCode,
      cause: excerpt(step.detail ?? step.failure, 240),
      output: excerpt(step.output, step.status === 'failed' ? 768 : 160),
      checks: step.assertions,
      testCounts: step.testCounts,
      page: step.htmlCheck,
      evidence: step.evidence
        ?.slice(-3)
        .map(({ sourceId, range, nextOffset, partial }) => ({
          sourceId,
          range,
          nextOffset,
          partial,
        })),
    }))
  return {
    omittedSteps: allowed.length - steps.length,
    steps,
    plan: task.plan.filter((step) => step.status !== 'done').map((step) => step.label),
    ...(run?.mode === 'goal' && {
      pendingCriteria: run.criteria.filter((_, i) => !run.met.includes(i + 1)),
    }),
    artifacts: policy.output ? task.artifacts.map(({ id, name }) => ({ id, name })) : [],
  }
}
