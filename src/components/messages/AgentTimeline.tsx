import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { httpLink } from '../../utils/webUrl.js'
import { watchUiMotion } from '../../utils/uiMotion.js'
import { containsCredential } from '../../services/assistants/library.js'
import { pauseAgentRun } from '../../services/chat/store.js'
import type { AssistantMessage } from '../../services/chat/types.js'
import { getTotalThinkingSeconds, type Step, type ReplyView } from '../../services/chat/view.js'
import { unresolvedTaskSteps } from '../../services/tasks/runState.js'
import type { TaskProgress, TaskStep } from '../../services/tasks/tools.js'
import {
  IconBookOutline16,
  IconCheckOutline16,
  IconChevronRightOutline14,
  IconEllipsisOutline16,
  IconFileOutline16,
  IconGlobeLanguageOutline14,
  IconPauseOutline16,
  IconSearchOutline16,
  IconThinkOutline16,
  IconWarningOutline16,
} from '../base/icons.js'
import { Markdown } from '../markdown/Markdown.js'
import {
  AgentBudget,
  AgentRunDetails,
  AgentToolInfo,
  agentToolDuration,
  liveStepLabel,
  runStatusLabel,
  stepIssue,
  stepLabel,
} from './AssistantTask.js'
import { useDisclosureMotion } from './useDisclosureMotion.js'
import { ThoughtPreview } from './ThoughtPreview.js'
import styles from './AgentTimeline.module.css'

type AgentContext = { sessionId: string; current: boolean; busy: boolean; quickRecovery: boolean }
type NativeStep = Exclude<Step, { type: 'agent-steps' | 'thinking' | 'text' }>
type Entry =
  | { kind: 'tool'; key: string; items: TaskStep[]; search?: Extract<Step, { type: 'search' }> }
  | { kind: 'activity'; key: string; label: TranslationKey }
  | { kind: 'record'; key: string; item: Exclude<Step, { type: 'agent-steps' }> }
type Translate = ReturnType<typeof useTranslate>

// buildReplyView already anchors every operation to its own text block. Only adjacent
// members of the same parallel read belong together. Never regroup across narration.
const orderedEntries = (
  steps: Step[],
  blocks: AssistantMessage['blocks'],
  batch?: TaskProgress['readBatch']
) => {
  const entries: Entry[] = []
  for (const step of steps) {
    if (step.type !== 'agent-steps') {
      // A standalone search produces both a task step and a server_tool_use for sources.
      // Pair only the call at the recorded block; adjacent independent searches stay distinct.
      const prev = entries.at(-1)
      if (
        step.type === 'search' &&
        step.key.startsWith('search-') &&
        prev?.kind === 'tool' &&
        prev.items.length === 1 &&
        prev.items[0].kind === 'search'
      ) {
        const block = blocks[prev.items[0].blockIndex ?? -1]
        if (block?.type === 'server_tool_use' && block.id === step.key) {
          prev.search = step
          continue
        }
      }
      const id =
        'key' in step
          ? step.key
          : step.type === 'open'
            ? step.pages[0]?.id
            : step.type === 'find'
              ? step.patterns[0]?.id
              : step.links[0]?.id
      entries.push({ kind: 'record', key: step.type + ':' + id, item: step })
      continue
    }
    for (const item of step.steps) {
      if (item.kind === 'clarification') {
        continue
      }
      const previous = entries.at(-1)
      if (
        previous?.kind === 'tool' &&
        ((item.parallelGroup && previous.items[0].parallelGroup === item.parallelGroup) ||
          (batch?.ids.includes(item.id) && batch.ids.includes(previous.items[0].id)))
      ) {
        previous.items.push(item)
      } else {
        entries.push({ kind: 'tool', key: 'action:' + item.id, items: [item] })
      }
    }
  }
  return entries
}

const webStatus = (step: NativeStep) => {
  if (step.type === 'search') {
    return step.status
  }
  const pages =
    step.type === 'open' ? step.pages : step.type === 'find' ? step.patterns : step.links
  return pages.some((p) => p.status === 'wip')
    ? 'wip'
    : pages.some((p) => p.status === 'failed')
      ? 'failed'
      : 'done'
}

const isWork = (row: Entry, phase: TranslationKey) => {
  if (row.kind === 'tool') {
    return row.items.some((step) => step.status === 'working')
  }
  if (row.kind === 'activity') {
    return true
  }
  if (row.item.type === 'thinking') {
    return phase === 'agentThinkingActive'
  }
  return row.item.type !== 'text' && webStatus(row.item) === 'wip'
}

const hostOrLabel = (value?: string) => {
  if (!value || !/^https?:\/\//i.test(value)) {
    return value
  }
  try {
    return new URL(value).hostname
  } catch {
    return undefined
  }
}
const queryLabel = (term?: string) =>
  term && !containsCredential(term) && !/https?:\/\//i.test(term)
    ? term.replace(/\s+/g, ' ').slice(0, 120)
    : undefined
const subject = (step: TaskStep) =>
  hostOrLabel(step.file || step.source || step.evidence?.[0]?.title)

// Keep technical output in the disclosure. Only a short, plain progress line from
// a running script can be previewed, never a path, link or a block of log text.
const progressLine = (step: TaskStep) => {
  if (step.kind !== 'script' || step.runtimeStage !== 'executing' || !step.output) {
    return
  }
  const line = step.output.trimEnd().split('\n').at(-1)?.trim()
  if (
    !line ||
    line.length > 72 ||
    !/^(?:正在|已载入|已完成|已读取|已生成|已处理|(?:Loading|Loaded|Reading|Processing|Writing|Processed|Generating|Checking)\s)/i.test(
      line
    )
  ) {
    return
  }
  return /^[\p{L}\d ，、。…％%.,-]+$/u.test(line) && !containsCredential(line) ? line : undefined
}

const marker = (step: TaskStep) => {
  if (step.projectAction === 'edit' || step.kind === 'script') {
    return (
      <svg
        viewBox="0 0 24 24"
        width="17"
        height="17"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="m7 6-5 6 5 6m10-12 5 6-5 6M14 4l-4 16" />
      </svg>
    )
  }
  if (step.kind === 'search') {
    return <IconSearchOutline16 />
  }
  if (step.kind === 'web' || step.kind === 'browser' || step.kind === 'github') {
    return <IconGlobeLanguageOutline14 />
  }
  if (step.kind === 'read' || step.projectAction === 'read') {
    return <IconBookOutline16 />
  }
  if (step.file || step.projectAction) {
    return <IconFileOutline16 />
  }
  return <IconCheckOutline16 />
}

function describe(entry: Entry, live: boolean, t: Translate, batch?: TaskProgress['readBatch']) {
  if (entry.kind === 'activity') {
    return { label: t(entry.label) }
  }
  if (entry.kind === 'tool') {
    const steps = entry.items
    const working = live && batch && batch.ids.includes(steps[0].id)
    const first = steps[0]
    const label = working
      ? t('agentBatchReading', {
          count: Math.min(
            batch.total,
            batch.completed + steps.filter((s) => s.status !== 'working').length
          ),
          total: batch.total,
        })
      : steps.length > 1
        ? t(
            steps.every((s) => s.kind === 'web' || s.kind === 'browser')
              ? 'agentTraceWeb'
              : steps.every((s) => s.kind === 'read' || s.projectAction === 'read')
                ? 'agentTraceRead'
                : 'agentTraceParallel',
            { count: steps.length }
          )
        : live
          ? t(
              first.detail === 'waiting-approval'
                ? 'agentWaitingToolApproval'
                : liveStepLabel(first)
            )
          : t(
              first.kind === 'search'
                ? 'agentTraceSearch'
                : first.projectAction === 'edit' && /\.(?:py|[cm]?js|ts)$/i.test(first.file ?? '')
                  ? 'agentTraceEditScript'
                  : stepLabel(first)
            )
    const took = Math.max(...steps.map((s) => s.elapsedMs ?? -1))
    return {
      label,
      subject: entry.search
        ? queryLabel(entry.search.queries[0])
        : steps.length === 1 && !working
          ? subject(first)
          : undefined,
      duration: !live && took >= 0 ? agentToolDuration(took, t) : undefined,
      icon: marker(first),
    }
  }
  const step = entry.item
  if (step.type === 'thinking') {
    const duration = live ? null : getTotalThinkingSeconds([step])
    return {
      label: t(live ? 'agentThinkingActive' : 'agentThinking'),
      duration: duration === null ? undefined : t('agentTraceSeconds', { seconds: duration }),
      icon: <IconThinkOutline16 />,
    }
  }
  if (step.type === 'text') {
    return {
      label: t('agentTraceNote'),
      subject: step.markdown
        .trim()
        .replace(/[*`#_>[\]]/g, '')
        .slice(0, 80),
      icon: <IconEllipsisOutline16 />,
    }
  }
  if (step.type === 'search') {
    return {
      label: t(live ? 'replyActivitySearch' : 'agentTraceSearch'),
      subject: queryLabel(step.queries[0]),
      icon: <IconSearchOutline16 />,
    }
  }
  const name =
    step.type === 'open'
      ? step.pages[0]?.title
      : step.type === 'read_link'
        ? step.links[0]?.title
        : step.patterns[0]?.pattern
  return {
    label: t(live ? 'replyActivityReading' : 'taskReadWeb'),
    subject: hostOrLabel(name),
    icon: <IconBookOutline16 />,
  }
}

type RowProps = {
  entry: Entry
  live: boolean
  issue?: TaskStep
  reconnect?: boolean
  message: AssistantMessage
  batch?: TaskProgress['readBatch']
  selected: boolean
  choose: (key?: string) => void
  renderWeb: (step: NativeStep) => ReactNode
  sources: ReplyView['sources']
}

function ProcessRow({
  entry,
  live,
  issue,
  reconnect,
  message,
  batch,
  selected,
  choose,
  renderWeb,
  sources,
}: RowProps) {
  const t = useTranslate()
  const id = useId()
  const item = entry.kind === 'record' ? entry.item : undefined
  const thought = item?.type === 'thinking' ? item : undefined
  const note = item?.type === 'text' ? item : undefined
  const failed = entry.kind === 'tool' && entry.items.some((s) => s.status === 'failed')
  const stopped = entry.kind === 'tool' && entry.items.some((s) => s.status === 'stopped')
  const web = item && item.type !== 'text' && item.type !== 'thinking' ? item : undefined
  const search = entry.kind === 'tool' ? entry.search : web?.type === 'search' ? web : undefined
  const error = failed || (web && webStatus(web) === 'failed')
  const { label, subject, duration, icon } = describe(entry, live, t, batch)
  const expanded = selected && entry.kind !== 'activity'
  const hint =
    live && !expanded && entry.kind === 'tool' && entry.items.length === 1
      ? progressLine(entry.items[0])
      : undefined
  // The live line stays mounted between phases. Do not carry a closing log into the next tool.
  const previousKey = useRef(entry.key)
  const changed = previousKey.current !== entry.key
  useLayoutEffect(() => {
    previousKey.current = entry.key
  }, [entry.key])
  const motion = useDisclosureMotion(expanded, changed)
  const shown = expanded || (motion.leaving && !changed)
  const status = live ? 'working' : error ? 'failed' : stopped ? 'stopped' : 'done'
  const toggle = () => {
    motion.prepareToggle(true)
    choose(expanded ? '' : entry.key)
  }
  const line = (
    <>
      <span aria-hidden="true" className={styles.symbol}>
        {live && !thought ? (
          <span className={styles.spinner} />
        ) : entry.kind === 'activity' ? (
          <IconPauseOutline16 />
        ) : error ? (
          <IconWarningOutline16 />
        ) : stopped ? (
          <IconPauseOutline16 />
        ) : (
          icon
        )}
      </span>
      <span className={styles.label} role={live ? 'status' : undefined}>
        <span>{label}</span>
        {subject && (!note || !expanded) && (
          <span className={styles.subject} title={subject}>
            {subject}
          </span>
        )}
      </span>
      {duration && <span className={styles.duration}>{duration}</span>}
      {entry.kind !== 'activity' && (
        <span aria-hidden="true" className={styles.arrow}>
          <IconChevronRightOutline14 />
        </span>
      )}
    </>
  )
  return (
    <li
      className={styles.row}
      data-status={status}
      data-issue={!!issue || undefined}
      data-kind={item?.type ?? entry.kind}
      data-live={live || undefined}
      data-testid={
        thought
          ? 'agent-thinking'
          : live
            ? 'agent-live-step'
            : issue && !reconnect
              ? 'agent-action-error'
              : entry.kind === 'tool'
                ? 'agent-inline-tools'
                : undefined
      }
    >
      {entry.kind === 'activity' ? (
        <div className={styles.line}>{line}</div>
      ) : (
        <button
          type="button"
          className={styles.line}
          data-reading-toggle=""
          aria-expanded={expanded}
          aria-controls={expanded ? id : undefined}
          onClick={toggle}
        >
          {line}
        </button>
      )}
      {hint && <div className={styles.progress}>{hint}</div>}
      {issue && !reconnect && !expanded && (
        <div className={styles.reason} role="status">
          {stepIssue(issue, t)}
        </div>
      )}
      <div
        id={id}
        ref={motion.panel}
        aria-hidden={motion.leaving || undefined}
        className={styles.detail}
      >
        {thought && <ThoughtPreview step={thought} show={live && !expanded} close={!live} />}
        {shown && (
          <div className={styles.content}>
            {thought && (
              <Markdown
                className="ds-think-content"
                content={thought.blocks.map((b) => b.thinking).join('')}
                loading={live}
                cacheKey={message.id + '-' + thought.key}
                disableLink
                revealText={live}
                revealInitial={false}
              />
            )}
            {entry.kind === 'tool' && (!entry.search || failed) && (
              <AgentToolInfo steps={entry.items} />
            )}
            {note && (
              <Markdown
                className="ds-assistant-message-main-content"
                content={note.markdown}
                loading={false}
                cacheKey={message.id + '-' + note.key}
                disableLink={false}
                sources={sources}
                stabilizeLinks
              />
            )}
            {search?.results.length ? (
              <ul className={styles.sources}>
                {search.results.map((site) => (
                  <li key={site.url}>
                    <a href={httpLink(site.url)} target="_blank" rel="noopener noreferrer">
                      {site.title || site.siteName}
                    </a>
                  </li>
                ))}
              </ul>
            ) : search && !failed ? (
              renderWeb(search)
            ) : (
              web && renderWeb(web)
            )}
          </div>
        )}
      </div>
    </li>
  )
}

export const AgentTimeline = ({
  agent,
  message,
  view,
  phase,
  live,
  hasResponse,
  revealTrace,
  renderWeb,
  recovery,
  recoveryNotice,
}: {
  agent: AgentContext
  message: AssistantMessage
  view: ReplyView
  phase: TranslationKey
  live: boolean
  hasResponse: boolean
  revealTrace: boolean
  renderWeb: RowProps['renderWeb']
  recovery?: ReactNode
  recoveryNotice?: string
}) => {
  const t = useTranslate()
  const id = useId()
  const task = message.task
  const run = task?.run
  const active = live && (!run || run.status === 'running' || run.status === 'planning')
  const batch = active ? task?.readBatch : undefined
  const actions = task?.steps
  const unresolved = useMemo(() => (actions ? unresolvedTaskSteps(actions) : []), [actions])
  const issue = unresolved.at(-1)
  const entries = useMemo(
    () => orderedEntries(view.steps, message.blocks, batch),
    [view.steps, message.blocks, batch]
  )
  const last = entries.at(-1)
  const pending = !!run && (run.status === 'awaiting-input' || run.status === 'awaiting-review')
  const working = active && last && isWork(last, phase) ? last : undefined
  const extra =
    active && !working && (!hasResponse || phase !== 'replyActivityAnswer')
      ? phase
      : pending && agent.current
        ? run.pendingQuestion
          ? 'agentTraceWait'
          : run.status === 'awaiting-input'
            ? 'agentRunInput'
            : 'agentRunReview'
        : undefined
  const current: Entry | undefined =
    working || (extra ? { kind: 'activity', key: 'progress', label: extra } : undefined)
  const previous = working ? entries.slice(0, -1) : entries
  const latestIssue = issue
    ? previous.findIndex((x) => x.kind === 'tool' && x.items.includes(issue))
    : -1
  const isInterrupted =
    !!issue ||
    !!recovery ||
    (!!run && ['failed', 'blocked', 'partial', 'paused'].includes(run.status))
  const reveal =
    revealTrace && entries.some((row) => row.kind === 'record' && row.item.type === 'text')
  const [selected, select] = useState<string>()
  // Keep the same first row while someone reads, including the transition to a finished turn.
  const [readingFrom, setReadingFrom] = useState<string>()
  const [all, setAll] = useState(reveal)
  const [open, setOpen] = useState(active || isInterrupted || pending || reveal)
  const disclosure = useDisclosureMotion(open)
  const previousActive = useRef(active)
  const autoFold = useRef(false)
  const liveStart = useRef(0)
  const previousReveal = useRef(reveal)
  // A completed turn closes gently unless the reader has opened an entry or older history.
  useLayoutEffect(() => {
    if (reveal && !previousReveal.current) {
      select(undefined)
      setReadingFrom(undefined)
      setOpen(true)
      setAll(true)
    } else if (!open && !disclosure.leaving && active === previousActive.current) {
      // Reset after the last frame so a resumed run does not revive a previously read log.
      if (readingFrom !== undefined) {
        setReadingFrom(undefined)
      }
      if (all) {
        setAll(false)
      }
      if (selected !== undefined && selected !== current?.key) {
        select(undefined)
      }
    } else if (active !== previousActive.current) {
      if (active || isInterrupted || pending) {
        setOpen(true)
      } else if (open && !selected && !all && !reveal) {
        autoFold.current = true
        disclosure.prepareToggle(true)
        setOpen(false)
      }
    }
    previousActive.current = active
    previousReveal.current = reveal
  }, [
    active,
    isInterrupted,
    pending,
    reveal,
    all,
    selected,
    open,
    disclosure,
    current?.key,
    readingFrom,
  ])
  const show = open || disclosure.leaving
  const selectedIndex = selected ? previous.findIndex((x) => x.key === selected) : -1
  // On auto-close keep the previous time window until the exit animation ends.
  // Mounting the full history here would briefly push the answer off screen.
  const closingLive =
    (previousActive.current && !active && !all && !selected && !pending && !isInterrupted) ||
    (disclosure.leaving && autoFold.current)
  const recent = active || pending || isInterrupted
  const limit = pending ? 2 : previous.length > 4 ? 3 : 4
  const anchor = readingFrom ? previous.findIndex((entry) => entry.key === readingFrom) : -1
  const cut = closingLive
    ? Math.min(previous.length, Math.max(liveStart.current, previous.length - 5))
    : anchor >= 0
      ? anchor
      : recent
        ? Math.max(
            0,
            Math.min(previous.length - limit, selectedIndex < 0 ? Infinity : selectedIndex)
          )
        : 0
  const start = all ? 0 : cut
  useLayoutEffect(() => {
    if (active && open) {
      liveStart.current = start
    }
  }, [active, open, start])
  const hiddenIssue = latestIssue >= 0 && latestIssue < start
  const history = show ? previous.slice(start) : []
  const newest = history.at(-1)?.key
  const previousHeight = useRef<number>()
  const panel = disclosure.panel
  // Animate only a change of activity, never a token or an in-progress disclosure.
  useLayoutEffect(() => {
    const element = panel.current
    const from = previousHeight.current
    if (!element || !active || !open || selected || all) {
      previousHeight.current = undefined
      return
    }
    const to = element.offsetHeight
    previousHeight.current = to
    if (
      from === undefined ||
      from === to ||
      !element.animate ||
      document.hidden ||
      matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return
    }
    return watchUiMotion(
      element.animate(
        [
          { height: from + 'px', overflow: 'hidden' },
          { height: to + 'px', overflow: 'hidden' },
        ],
        { duration: 185, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }
      )
    )
  }, [panel, active, newest, open, selected, all])
  const actionCount = entries.reduce(
    (n, row) =>
      n +
      (row.kind === 'tool'
        ? row.items.filter((step) => step.kind !== 'plan' && step.status === 'done').length
        : row.kind === 'record' &&
            row.item.type !== 'thinking' &&
            row.item.type !== 'text' &&
            webStatus(row.item) === 'done'
          ? 1
          : 0),
    0
  )
  const stopped = run?.status === 'stopped' || (!run && message.status === 'stopped')
  const finished =
    !live &&
    !pending &&
    !isInterrupted &&
    !entries.some(
      (row) => row.kind === 'tool' && row.items.some((step) => step.status === 'stopped')
    ) &&
    !stopped &&
    message.status === 'done' &&
    (!task ||
      (!task.warning &&
        !task.artifactSyncPending &&
        (!run || run.status === 'completed') &&
        task.plan.every((s) => s.status === 'done')))
  const heading =
    active || pending
      ? t('agentTrace')
      : stopped
        ? t('agentRunStopped')
        : run && task && run.status !== 'completed' && run.status !== 'running'
          ? t(runStatusLabel(task))
          : issue
            ? t('agentTraceIssue')
            : finished && actionCount
              ? t(actionCount === 1 ? 'agentTraceOne' : 'agentTraceDone', { count: actionCount })
              : run && task
                ? t(runStatusLabel(task))
                : t('agentTrace')
  const canPause = !!run && agent.current && active
  const row = (entry: Entry, isCurrent = false) => (
    <ProcessRow
      key={isCurrent ? 'current' : entry.key}
      entry={entry}
      message={message}
      sources={view.sources}
      renderWeb={renderWeb}
      live={isCurrent && active}
      selected={
        selected === entry.key ||
        (reveal && entry.kind === 'record' && entry.item.type === 'text' && selected === undefined)
      }
      choose={(key) => {
        if (key && !all) {
          setReadingFrom(previous[start]?.key ?? current?.key)
        } else if (active || all) {
          setReadingFrom(undefined)
        }
        select(key)
      }}
      batch={batch}
      reconnect={agent.quickRecovery && run?.reason === 'runtime-offline'}
      issue={entry.kind === 'tool' && issue && entry.items.includes(issue) ? issue : undefined}
    />
  )
  const canFold = previous.length > 0
  const summary = (
    <>
      {finished && (
        <span className={styles.success}>
          <IconCheckOutline16 />
        </span>
      )}
      <span className={styles.headText}>{heading}</span>
      {canFold && !finished && (
        <span className={styles.arrow}>
          <IconChevronRightOutline14 />
        </span>
      )}
      {run && (
        <span className={styles.meta}>
          <AgentBudget run={run} active={active} />
        </span>
      )}
      {canFold && finished && (
        <span className={styles.arrow}>
          <IconChevronRightOutline14 />
        </span>
      )}
    </>
  )
  if (
    !entries.length &&
    !current &&
    !run &&
    !task?.warning &&
    !task?.artifactSyncPending &&
    !recovery
  ) {
    return null
  }
  return (
    <section
      className={styles.process}
      data-state={finished ? 'complete' : active ? 'live' : 'idle'}
      aria-label={t('agentTrace')}
    >
      <div className={styles.head}>
        {canFold ? (
          <button
            className={styles.heading}
            type="button"
            data-testid="agent-trace-toggle"
            data-reading-toggle=""
            aria-controls={id}
            aria-expanded={open}
            onClick={() => {
              autoFold.current = false
              disclosure.prepareToggle(true)
              setOpen(!open)
            }}
          >
            {summary}
          </button>
        ) : (
          <div className={styles.heading}>{summary}</div>
        )}
        {canPause && (
          <button
            type="button"
            className={styles.pause}
            onClick={() => pauseAgentRun(agent.sessionId, message.id)}
          >
            <IconPauseOutline16 />
            {t('agentPause')}
          </button>
        )}
      </div>
      <div
        id={id}
        ref={disclosure.panel}
        className={styles.history}
        aria-hidden={disclosure.leaving || undefined}
      >
        {show && !!previous.length && (
          <ol data-testid="agent-trace" className={styles.rows} data-next={!!current || undefined}>
            {(cut > 0 || (all && recent && previous.length > limit)) && (
              <li className={styles.row}>
                <button
                  type="button"
                  className={styles.line}
                  data-reading-toggle=""
                  aria-expanded={all}
                  onClick={() => {
                    setAll(!all)
                    if (all) {
                      setReadingFrom(undefined)
                      select(undefined)
                    }
                  }}
                >
                  <span className={styles.symbol}>
                    <IconEllipsisOutline16 />
                  </span>
                  <span className={styles.earlier}>
                    {all ? t('agentTraceLess') : t('agentTraceEarlier', { count: cut })}
                    {hiddenIssue && ' · ' + t('agentTraceIssue')}
                  </span>
                  <span className={styles.arrow}>
                    <IconChevronRightOutline14 />
                  </span>
                </button>
              </li>
            )}
            {history.map((entry) => row(entry))}
          </ol>
        )}
      </div>
      {current && (
        <ol className={styles.rows} data-prev={(show && history.length > 0) || undefined}>
          {row(current, true)}
        </ol>
      )}
      {recovery}
      {task && (run || task.warning || task.artifactSyncPending) && (
        <AgentRunDetails
          task={task}
          sessionId={agent.sessionId}
          replyId={message.id}
          current={agent.current}
          busy={agent.busy}
          quickRecovery={agent.quickRecovery}
          expanded={show || !canFold}
          hasVisibleIssue={open && latestIssue >= start}
          notice={recoveryNotice}
        />
      )}
    </section>
  )
}
