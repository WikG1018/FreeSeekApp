import { useTranslate } from '../../i18n/index.js'
import clsx from 'clsx'
import { httpLink } from '../../utils/openExternal.js'
import { watchUiMotion } from '../../utils/uiMotion.js'
import { useDisclosureMotion } from './useDisclosureMotion.js'
import { memo, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  IconBrowseOutline16,
  IconBrowseWarningOutline16,
  IconChevronRightOutline14,
  IconCheckedOutline14,
  IconCloseFill14,
  IconLinkOutline16,
  IconRightUpOutline14,
  IconSearchOutline16,
  IconSearchWarningOutline16,
  IconThinkOutline16,
} from '../base/icons.js'
import type { AssistantMessage } from '../../services/chat/types.js'
import {
  getTotalThinkingSeconds,
  isDeepSearchKind,
  isImageSearchKind,
  type FindStep,
  type OpenStep,
  type PageItem,
  type ReadLinkStep,
  type ReplyView,
  type SearchStep,
  type Source,
  type Step,
  type ThinkingStep,
} from '../../services/chat/view.js'
import { Tooltip } from '../base/Tooltip.js'
import { Markdown } from '../markdown/Markdown.js'
import { SiteThumbnails } from '../search/SiteLogo.js'
import { toggleSearchPanel, useSearchPanel } from '../search/searchPanelState.js'
import { replyActivityPhase } from '../../services/chat/activity.js'
import { ReplyActivity } from './ReplyActivity.js'
import { ThoughtPreview } from './ThoughtPreview.js'
import { useToolApprovals } from '../../services/tasks/extensions.js'
import { AgentTimeline } from './AgentTimeline.js'
import styles from './ReplyArea.module.css'
import './thinking.markdown.css'

/** 进行中时每秒刷新，用于思考用时与搜索词轮播 */
const useTicker = (active: boolean, interval: number) => {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!active) {
      return
    }
    let timer: number | undefined
    const sync = () => {
      window.clearInterval(timer)
      if (!document.hidden) {
        timer = window.setInterval(() => setTick((value) => value + 1), interval)
      }
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [active, interval])
  return tick
}

// Keep the outgoing row's height during the first glyphs. The previous status
// is visual only during this transition and cannot announce or receive input.
const ProgressSlot = ({ children, handoff }: { children: ReactNode; handoff: boolean }) => {
  const panel = useRef<HTMLDivElement>(null)
  const previous = useRef<ReactNode>(null)
  const [, clear] = useState(0)
  const closing = !children && handoff && !!previous.current && !document.hidden &&
    window.matchMedia('(prefers-reduced-motion: no-preference)').matches
  useLayoutEffect(() => {
    if (!closing) {
      previous.current = children
    }
  }, [children, closing])
  useLayoutEffect(() => {
    const element = panel.current
    if (!element) {
      return undefined
    }
    const supportsInert = 'inert' in HTMLElement.prototype
    if (supportsInert) {
      element.inert = closing
    }
    if (!closing) {
      return undefined
    }
    const finish = () => {
      previous.current = null
      clear((value) => value + 1)
    }
    if (!element.animate || (!supportsInert && element.querySelector('button, a[href], [tabindex]'))) {
      finish()
      return undefined
    }
    const animation = element.animate([
      { height: `${element.offsetHeight}px`, opacity: 1 },
      { height: '0px', opacity: 0 },
    ], { duration: 165, easing: 'cubic-bezier(0.2, 0.65, 0.3, 1)', fill: 'forwards' })
    return watchUiMotion(animation, finish)
  }, [closing])
  return children || closing ? (
    <div ref={panel} className={styles.progressSlot} data-exiting={closing || undefined} aria-hidden={closing || undefined}>
      {children || previous.current}
    </div>
  ) : null
}

/**
 * 思考与工具步骤的时间线：
 * 开启深度思考时带可折叠的标题（正在思考 / 正在搜索 / 正在浏览网页 / 已思考（用时 N 秒））；
 * 未开启时只有工具步骤（如普通搜索的「已阅读 N 个网页」）。
 */
export const ReplyArea = memo(function ReplyArea({
  message,
  view,
  streaming,
  hasResponse,
  agent,
  children,
  recovery,
  recoveryNotice,
  revealTrace = false,
  activityPaused = false,
  voiceControl,
  voiceDetails,
}: {
  message: AssistantMessage
  view: ReplyView
  streaming: boolean
  hasResponse: boolean
  agent?: { sessionId: string; current: boolean; busy: boolean; quickRecovery: boolean }
  children?: ReactNode
  recovery?: ReactNode
  recoveryNotice?: string
  revealTrace?: boolean
  activityPaused?: boolean
  voiceControl?: ReactNode
  voiceDetails?: ReactNode
}) {
  const t = useTranslate()
  const agentMode = Boolean(agent)
  const needsApproval = useToolApprovals(
    (state) =>
      !!agent?.current &&
      streaming &&
      state.requests.some((request) => request.sessionId === agent.sessionId)
  )
  const [open, setOpen] = useState(false)
  const id = useId()
  const area = useRef<HTMLDivElement>(null)
  const live = streaming && !activityPaused
  const visibleSteps = view.steps
  const phase = needsApproval ? 'agentWaitingToolApproval' : replyActivityPhase(message, view)
  const writing = streaming && (hasResponse || phase === 'replyActivityAnswer')
  const disclosure = useDisclosureMotion(open, writing && !agentMode)
  useEffect(() => {
    if (writing && !agentMode) {
      setOpen(false)
    }
  }, [writing, agentMode])
  useEffect(() => {
    const element = area.current
    if (!live || !element) {
      return undefined
    }
    let onScreen = true
    const sync = () => element.toggleAttribute('data-motion-paused', document.hidden || !onScreen)
    const observer = typeof IntersectionObserver === 'function'
      ? new IntersectionObserver(([entry]) => {
          onScreen = entry.isIntersecting
          sync()
        })
      : undefined
    observer?.observe(element)
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => {
      observer?.disconnect()
      document.removeEventListener('visibilitychange', sync)
      element.removeAttribute('data-motion-paused')
    }
  }, [live, agentMode])
  if (agent) {
    return (
      <div ref={area} className={styles.agentArea}>
        <AgentTimeline
          key={message.id}
          agent={agent}
          message={message}
          view={view}
          phase={phase}
          live={live}
          hasResponse={hasResponse}
          revealTrace={revealTrace}
          recovery={recovery}
          recoveryNotice={recoveryNotice}
          renderWeb={(step) => (
            <StepItem step={step} message={message} sources={view.sources} streaming={live} isLast />
          )}
        />
        {children}
      </div>
    )
  }
  const lastThought = visibleSteps.findLast(
    (step): step is ThinkingStep => step.type === 'thinking'
  )
  const waitingAfterThought = live && phase === 'replyActivityWaiting' &&
    lastThought === visibleSteps.at(-1) && lastThought?.blocks.at(-1)?.endedAt !== undefined
  const settledThought = (hasResponse || !live || waitingAfterThought) && lastThought
  const thoughtSeconds = settledThought ? getTotalThinkingSeconds(visibleSteps) : null
  const settledTitle = !waitingAfterThought && !hasResponse && message.status !== 'done'
    ? t('messageThinkStopped')
    : thoughtSeconds === null
      ? t('messageThoughtComplete')
      : t(thoughtSeconds === 1 ? 'messageThinkDuration' : 'messageThinkDurationPlural', { count: thoughtSeconds })
  const expanded = open && !writing
  const thinking = live && !writing && phase === 'agentThinkingActive'
  const preview = thinking && !expanded
  const shownSteps = expanded || (disclosure.leaving && !writing)
    ? visibleSteps
    : visibleSteps.filter((step) => step.type !== 'thinking')
  const showProgress = live && !hasResponse
  const hasSummary = !!lastThought || !!voiceControl
  const spaced = hasSummary || !!voiceDetails || shownSteps.length > 0
  return (
    <div ref={area} className={styles.area} data-spaced={spaced || undefined}>
      <ProgressSlot handoff={hasResponse && !hasSummary}>
        {!hasSummary && showProgress ? (
          <div className={styles.replySummary} data-testid="reply-summary" data-waiting>
            <ReplyActivity phase={phase} />
          </div>
        ) : null}
      </ProgressSlot>
      {hasSummary && (
        <div className={styles.replySummary} data-testid="reply-summary">
          {lastThought ? (
            <button
              type="button"
              className={styles.title}
              data-thinking={thinking || undefined}
              data-writing={writing || undefined}
              data-thought-state={thinking ? 'active' : settledThought ? 'settled' : 'waiting'}
              data-reading-toggle=""
              aria-expanded={expanded}
              aria-controls={id}
              disabled={writing}
              onClick={() => {
                disclosure.prepareToggle(visibleSteps.every((step) => step.type === 'thinking'))
                setOpen((value) => !value)
              }}
            >
              <span className={styles.titleIcon} aria-hidden="true">
                <IconThinkOutline16 />
              </span>
              {showProgress && !waitingAfterThought ? <ReplyActivity phase={phase} indicator={false} /> : (
                <span className={styles.titleText}>{settledTitle}</span>
              )}
              <span className={styles.thoughtChevron} aria-hidden="true">
                <IconChevronRightOutline14 />
              </span>
            </button>
          ) : (
            <div className={styles.summaryStatus}>
              {showProgress && <ReplyActivity phase={phase} />}
            </div>
          )}
          {voiceControl}
        </div>
      )}
      {voiceDetails}
      <div ref={disclosure.panel} id={id} className={styles.steps} data-expanded-thought={expanded || undefined}
        aria-hidden={disclosure.leaving || undefined}>
        {lastThought && <ThoughtPreview step={lastThought} show={preview} close={!expanded} />}
        {shownSteps.map((step, index) => (
          <StepItem
            key={stepKey(step, index)}
            step={step}
            message={message}
            sources={view.sources}
            streaming={streaming}
            isLast={index === shownSteps.length - 1}
          />
        ))}
      </div>
    </div>
  )
})

const stepKey = (step: Step, index: number) => ('key' in step ? step.key : `${step.type}-${index}`)

const StepItem = ({
  step,
  message,
  sources,
  streaming,
  isLast,
}: {
  step: Step
  message: AssistantMessage
  sources: Source[]
  streaming: boolean
  isLast: boolean
}) => {
  switch (step.type) {
    case 'agent-steps':
      return null
    case 'thinking': {
      const lastBlock = step.blocks.at(-1)
      const thinking =
        streaming && lastBlock?.startedAt !== undefined && lastBlock.endedAt === undefined
      return (
        <ContentItem isLast={isLast} active={thinking}>
          <Markdown
            content={step.blocks.map((block) => block.thinking).join('')}
            loading={thinking}
            cacheKey={`${message.id}-${step.key}`}
            disableLink
            revealText={thinking}
            revealInitial={false}
          />
        </ContentItem>
      )
    }
    case 'text':
      return (
        <ContentItem isLast={isLast} active={false}>
          <Markdown
            content={step.markdown}
            loading={streaming && isLast}
            cacheKey={`${message.id}-${step.key}`}
            disableLink={false}
            sources={sources}
            stabilizeLinks
          />
        </ContentItem>
      )
    case 'search':
      return <SearchRow step={step} message={message} streaming={streaming} isLast={isLast} />
    case 'open':
      return <OpenRow step={step} sources={sources} isLast={isLast} />
    case 'find':
      return <FindRow step={step} isLast={isLast} />
    case 'read_link':
      return <ReadLinkRow step={step} isLast={isLast} />
    default:
      return null
  }
}

/** 思考或过程性文字：左侧圆点 + 竖线，小号 markdown */
const ContentItem = ({
  children,
  active,
  isLast,
}: {
  children: ReactNode
  active: boolean
  isLast: boolean
}) => (
  <div className={clsx(styles.content, 'ds-think-content', isLast && styles.lastItem)}>
    <span className={styles.dot}>
      <span className={clsx(styles.dotInner, !active && styles.inactive)} />
    </span>
    {children}
  </div>
)

/** 搜索：普通搜索为「已阅读 N 个网页」，边想边搜为「搜索到 N 个网页」，点击打开搜索结果 */
const SearchRow = ({
  step,
  message,
  streaming,
  isLast,
}: {
  step: SearchStep
  message: AssistantMessage
  streaming: boolean
  isLast: boolean
}) => {
  const t = useTranslate()
  const entry = useSearchPanel((state) => state.entry)
  const wip = step.status === 'wip'
  const tick = useTicker(wip && step.queries.length > 1, 2000)
  if (isImageSearchKind(step.kind) && step.key.startsWith('search-') && !wip) {
    return null
  }
  const count = step.results.length
  const clickable = !wip && count > 0
  const panelEntry = `${message.id}-search-${step.key}`
  const failed = step.status === 'failed'
  const interrupted = failed && !streaming && message.status === 'stopped'

  let body: ReactNode
  if (wip) {
    body = isImageSearchKind(step.kind)?<span>{t('photoSearching')}</span>:
      step.queries.length > 0 ? (
        <>
          <span className={styles.prefix}>{t('toolSearchIntro')}</span>
          <span className={styles.query} key={tick}>
            {step.queries[tick % step.queries.length]}
          </span>
        </>
      ) : (
        <span>{t(isImageSearchKind(step.kind) ? 'imageSearching' : 'messageSearching')}</span>
      )
  } else if (interrupted) {
    body = <span>{t('searchStopped')}</span>
  } else if (failed) {
    body = <span>{t('toolSearchFail')}</span>
  } else if (count === 0) {
    body = (
      <span>{t(isDeepSearchKind(step.kind) ? 'toolSearchNoResult' : 'messageSearchNoResult')}</span>
    )
  } else {
    const text = t(
      isDeepSearchKind(step.kind)
        ? count === 1
          ? 'toolSearch1Result'
          : 'toolSearchResults'
        : count === 1
          ? 'messageSearchResult'
          : 'messageSearchResults',
      { count }
    )
    body = (
      <>
        <span className={styles.summary}>{text}</span>
        <SiteThumbnails sources={step.results} />
      </>
    )
  }
  return (
    <div
      className={clsx(
        styles.row,
        !isLast && styles.withLine,
        clickable && styles.clickable,
        entry === panelEntry && styles.active
      )}
      onClick={clickable ? () => toggleSearchPanel(panelEntry, step.results) : undefined}
    >
      <span className={styles.rowIcon}>
        {failed ? <IconSearchWarningOutline16 /> : <IconSearchOutline16 />}
      </span>
      {body}
    </div>
  )
}

/** 工具行外壳：左侧图标，右侧可换行的内容 */
const ToolRow = ({
  icon,
  children,
  isLast,
}: {
  icon: ReactNode
  children: ReactNode
  isLast: boolean
}) => (
  <div className={clsx(styles.tool, !isLast && styles.withLine)}>
    <span className={clsx(styles.rowIcon, styles.toolIcon)}>{icon}</span>
    <div className={styles.toolBody}>{children}</div>
  </div>
)

const PageLink = ({ page, failedTip }: { page: PageItem; failedTip?: string }) => (
  <span
    className={clsx(styles.page, page.status === 'failed' || !page.url ? styles.pageFailed : styles.pageDone)}
  >
    {page.status === 'failed' ? (
      <Tooltip content={failedTip}>
        <span className={styles.pageText}>{page.title}</span>
      </Tooltip>
    ) : !page.url ? (
      <span className={styles.pageText}>{page.title}</span>
    ) : (
      <a className={styles.pageText} href={httpLink(page.url)} target="_blank" rel="noopener noreferrer">
        {page.title}
      </a>
    )}
    {page.url && page.status !== 'failed' && (
      <span className={styles.pageIcon}>
        <IconRightUpOutline14 />
      </span>
    )}
  </span>
)

/** 边想边搜打开的网页：「浏览 N 个页面」+ 最多 5 个页面 */
const OpenRow = ({
  step,
  sources,
  isLast,
}: {
  step: OpenStep
  sources: Source[]
  isLast: boolean
}) => {
  const t = useTranslate()
  const allFailed = step.pages.every((page) => page.status === 'failed')
  const count = step.pages.length
  const intro = t(count === 1 ? 'toolOpenOneIntro' : 'toolOpensIntro', { count })
  const panelEntry = `open-${step.pages[0]?.id}`
  return (
    <ToolRow
      icon={allFailed ? <IconBrowseWarningOutline16 /> : <IconBrowseOutline16 />}
      isLast={isLast}
    >
      {allFailed ? (
        t('toolOpenFail')
      ) : (
        <>
          <span className={styles.intro}>{intro}</span>
          {step.pages.slice(0, 5).map((page) => (
            <PageLink key={page.id} page={page} failedTip={t('toolOpenFailTooltip')} />
          ))}
          {count > 5 ? (
            <span
              className={styles.chip}
              onClick={() =>
                toggleSearchPanel(
                  panelEntry,
                  sources.filter((source) => step.pages.some((page) => page.url === source.url))
                )
              }
            >
              {t('toolOpenViewAll')}
            </span>
          ) : null}
        </>
      )}
    </ToolRow>
  )
}

/** 边想边搜的页内查找：「查找关键词」+ 关键词标签 */
const FindRow = ({ step, isLast }: { step: FindStep; isLast: boolean }) => {
  const t = useTranslate()
  const allFailed = step.patterns.every((item) => item.status === 'failed')
  return (
    <ToolRow
      icon={allFailed ? <IconBrowseWarningOutline16 /> : <IconBrowseOutline16 />}
      isLast={isLast}
    >
      {allFailed ? (
        t('toolFindFail')
      ) : (
        <>
          <span className={styles.intro}>{t('toolFindIntro')}</span>
          {step.patterns.map((item) => (
            <Tooltip
              key={item.id}
              content={item.status === 'failed' ? t('toolFindFailTooltip') : null}
            >
              <span className={clsx(styles.chip, item.status === 'failed' && styles.chipFailed)}>
                {item.status === 'wip' ? null : (
                  <span className={styles.chipIcon}>
                    {item.status === 'failed' ? <IconCloseFill14 /> : <IconCheckedOutline14 />}
                  </span>
                )}
                <span className={styles.chipText}>{item.pattern}</span>
              </span>
            </Tooltip>
          ))}
        </>
      )}
    </ToolRow>
  )
}

/** 阅读用户消息中的链接：视图只保留仍在读取的链接。 */
const ReadLinkRow = ({ step, isLast }: { step: ReadLinkStep; isLast: boolean }) => {
  const t = useTranslate()
  return (
    <ToolRow icon={<IconLinkOutline16 />} isLast={isLast}>
      <span
        className={clsx(
          styles.intro,
          step.links.some((link) => link.status === 'wip') && styles.shimmer
        )}
      >
        {t(
          step.links.some((link) => link.status === 'wip')
            ? 'readingLink'
            : step.links.every((link) => link.status === 'failed')
              ? 'taskFailed'
              : 'taskReadWeb'
        )}
      </span>
      {step.links.map((link) => (
        <PageLink key={link.id} page={link} />
      ))}
    </ToolRow>
  )
}
