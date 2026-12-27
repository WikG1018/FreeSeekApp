import { useTranslate } from '../../i18n/index.js'
import { watchUiMotion } from '../../utils/uiMotion.js'
import { isAgentDesktop } from '../../services/tasks/agentPlatform.js'
import clsx from 'clsx'
import { memo, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { IconBranchOutline16, IconEllipsisOutline16, IconRefreshOutline16, IconWarningOutline16 } from '../base/icons.js'
import { contextReplyWasRejected, describeReply } from '../../services/chat/describe.js'
import { canContinueReply } from '../../services/chat/reply.js'
import { canBranchFromReply } from '../../services/chat/forkConversation.js'
import {
  continueReply,
  regenerateReply,
  newChat,
  resumeSendQueue,
  retryContextReply,
  setConversationRoleVoiceLive,
  useChatStore,
} from '../../services/chat/store.js'
import { stopReadAloud, useReadAloud } from '../../services/speech/readAloud.js'
import type { AssistantMessage as AssistantMessageType } from '../../services/chat/types.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { IconButton } from '../base/IconButton.js'
import { Button } from '../base/Button.js'
import { Markdown, type ReplySettling } from '../markdown/Markdown.js'
import { ExpandableContent } from './ExpandableContent.js'
import { SiteThumbnails } from '../search/SiteLogo.js'
import { toggleSearchPanel, useSearchPanel } from '../search/searchPanelState.js'
import { playReplyRoles, ReadAloudButton } from './ReadAloudButton.js'
import { useSettings } from '../../services/settings.js'
import { useProviders } from '../../services/providers.js'
import { roleVoiceProfile } from '../../services/speech/roleVoiceProfile.js'
import { roleVoiceActive } from '../../services/speech/roleVoiceBridge.js'
import { RoleSpeechControls, RoleSpeechDetails } from './RoleSpeechControls.js'
import { CopyButton } from './CopyButton.js'
import { PictureGrid } from '../search/Pictures.js'
import { ReplyArea } from './ReplyArea.js'
import { openContextSummary } from './ContextSummary.js'
import { useReplyView } from './useReplyView.js'
import {
  AgentOutputs,
  AgentRuntimePrompt,
  AgentRunRecovery,
  hasRunRecovery,
} from './AssistantTask.js'
import { AgentPlanDraft, AgentExecutionPlan, hasExecutionPlan } from './AgentExecutionPlan.js'
import { MessageUsage } from '../usage/MessageUsage.js'
import {
  BranchSwitcher,
  type MessageVersions,
  type SelectMessageVersion,
} from './BranchSwitcher.js'
import styles from './AssistantMessage.module.css'

const TOP_UP_URL = 'https://platform.deepseek.com/top_up'

const AttachmentNotice = ({ message }: { message: AssistantMessageType }) => {
  const t = useTranslate()
  const params = message.contextWarnings?.find(warning => warning.key === 'contextAttachmentsSkipped')?.params
  if (!params) {
    return null
  }
  const total = Number(params.count ?? 0) + Number(params.excerptCount ?? 0)
  const compact = params.compactImages || params.partialWordFiles ? <>
    {!!params.compactImages && <div>{t('historyFileCompact', params)}</div>}
    {!!params.partialWordFiles && <div>{t('historyWordPartial', { count: params.partialWordFiles })}</div>}
  </> : null
  return total > 0 ? (
    <details className={styles.attachmentNotice}>
      <summary>{t('historyFileNotice', { total })}</summary>
      {!!params.count && <div>{t('historyFileOmitted', params)}{Number(params.count) > 3 && '…'}</div>}
      {!!params.excerptCount && <div>{t('historyFileExcerpt', params)}{Number(params.excerptCount) > 3 && '…'}</div>}
      {!!params.skippedMissing && <div>{t('historyFileLocal', params)}</div>}
      {!!params.skippedUnsupported && <div>{t('historyFileFormat', params)}</div>}
      {!!params.skippedForSize && <div>{t('historyFileCapacity', params)}</div>}
      {compact}
      {(!!params.excerptCount || !!params.skippedForSize ||
        (!params.skippedMissing && !params.skippedUnsupported)) && <div>{t('historyFileHint')}</div>}
    </details>
  ) : compact ? <div className={styles.attachmentNotice}>{compact}</div> : null
}

export const AssistantMessage = memo(function AssistantMessage({
  sessionId,
  message,
  round,
  revealTrace,
  matchedText,
  isLast,
  streaming,
  busy,
  versions,
  onSelectVersion,
  onBranchReply,
  onMessageActions,
}: {
  sessionId: string
  message: AssistantMessageType
  round?: number
  revealTrace?: boolean
  matchedText?: string
  isLast: boolean
  streaming: boolean
  busy: boolean
  versions: MessageVersions
  onSelectVersion: SelectMessageVersion
  onBranchReply: (messageId: string) => void
  onMessageActions?: (event: MouseEvent<HTMLElement>) => void
}) {
  const t = useTranslate()
  const sessionAgent = useChatStore((state) => state.sessionCache[sessionId]?.mode === 'agent')
  const agentMode = sessionAgent || Boolean(message.task)
  const view = useReplyView(message, streaming, agentMode)
  const roleVoice = useSettings((state) => state.roleVoice)
  const providers = useProviders((state) => state.profiles)
  const speechProfile = !agentMode && roleVoiceActive(roleVoice, message.agent)
    ? roleVoiceProfile(providers, roleVoice)
    : null
  const roleSpeaking = useReadAloud((state) => state.messageId === message.id && state.roleReply)
  const root = useRef<HTMLDivElement>(null)
  const playback = useReadAloud((state) => state.messageId === message.id ? state.status : 'idle')
  // 新回复（含重新生成）挂载时创建不足 800ms 播放一次入场动画
  const [fresh] = useState(() => Date.now() - message.createdAt < 800)
  const [replySettling, setReplySettling] = useState<ReplySettling>(null)
  const panelEntry = useSearchPanel((state) => state.entry)
  const compressionPrompt = message.error?.localMessage?.key === 'compressionSuggested'
  const notice = streaming ? null : describeReply(message)
  const awaitingChoice = isLast && compressionPrompt
  const choosingBlocked = useChatStore((state) => {
    const queue = awaitingChoice && state.sendQueues.get(sessionId)
    return Boolean(queue && (queue.working || queue.editing))
  })
  const rejectedContext = contextReplyWasRejected(message.error?.localMessage)
  const compressionRefused = !rejectedContext && message.error?.localMessage?.key === 'compressionFailedRefused'
  const summaryExhausted = message.error?.localMessage?.key === 'compressionStillTooLong' ||
    message.error?.localMessage?.key === 'compressionRefusalTooLong'
  const summaryNeedsRestore = message.error?.localMessage?.key === 'compressionFailedRestoreRequired'
  const projection = compressionPrompt ? message.error?.localMessage?.params : undefined
  // 安全拒绝：已下发的思考与正文按协议丢弃，只显示模板答复。
  const refused = message.stopReason === 'refusal'
  const answer = refused ? null : view.answer
  const responseText = [answer?.text, notice?.presentation === 'response' ? notice.text : null]
    .filter(Boolean)
    .join('\n\n')
  const hasRoleSpeech = !refused && (roleSpeaking || !!speechProfile && (streaming || !!responseText))
  const startRoleSpeech = () => {
    if (streaming) {
      setConversationRoleVoiceLive(sessionId, true)
    } else if (speechProfile) {
      playReplyRoles(sessionId, message, speechProfile, roleVoice)
    }
  }
  const outputExhausted = !agentMode && !streaming && !notice && message.status === 'done' &&
    message.stopReason === 'max_tokens'
  const revealFooter = !!responseText && !notice && !outputExhausted && message.status === 'done'
  const holdFooter = revealFooter && replySettling !== null
  const layoutPending = holdFooter && replySettling === 'layout'
  const footerFrame = useRef<HTMLDivElement>(null)
  const footerStart = useRef<number>()
  const nearFooter = useRef(true)
  useLayoutEffect(() => {
    const frame = footerFrame.current
    if (!streaming || !frame || typeof IntersectionObserver !== 'function') { return }
    nearFooter.current = true
    const observer = new IntersectionObserver(([entry]) => {
      nearFooter.current = entry.isIntersecting
    }, { root: frame.closest('[data-testid="message-scroll"]'), rootMargin: '160px' })
    observer.observe(frame)
    return () => observer.disconnect()
  }, [streaming])
  useLayoutEffect(() => {
    const frame = footerFrame.current
    if (!frame) {
      return undefined
    }
    frame.style.removeProperty('height')
    if (streaming) {
      footerStart.current = 0
      return undefined
    }
    // If the reader is well above the tail, finish offscreen controls in
    // normal flow without synchronously measuring the full answer twice.
    if (!nearFooter.current) {
      footerStart.current = undefined
      return undefined
    }
    if (holdFooter) {
      if (layoutPending) {
        footerStart.current = frame.offsetHeight
      } else if (footerStart.current) {
        // Keep the layout message's space until the last glyph has appeared.
        frame.style.height = footerStart.current + 'px'
      }
      return undefined
    }
    const start = footerStart.current
    footerStart.current = undefined
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    if (start === undefined || !revealFooter || motion.matches || document.hidden || !frame.animate) {
      return undefined
    }
    // Measure after wrapping so every row enters in a single transition.
    const height = frame.offsetHeight
    const animation = frame.animate([
      { height: start + 'px', opacity: 0, easing: 'cubic-bezier(0.23, 0.65, 0.3, 1)' },
      { height: height + 'px', opacity: 0.12, offset: 0.55, easing: 'ease-out' },
      { height: height + 'px', opacity: 1 },
    ], { duration: 220, fill: 'both' })
    frame.dataset.opening = ''
    frame.setAttribute('inert', '')
    const unlock = () => {
      delete frame.dataset.opening
      frame.removeAttribute('inert')
    }
    const cancel = watchUiMotion(animation, () => {
      animation.cancel()
      unlock()
    })
    return () => {
      cancel()
      unlock()
    }
  }, [streaming, holdFooter, layoutPending, revealFooter])
  const thinkingOnly = !responseText.trim() && message.blocks.some((block) => block.type === 'thinking')
  const copyText = responseText || message.task?.run?.question || notice?.text
  const compressing = useChatStore((s) => (streaming ? s.compressing[sessionId] : undefined))
  const summaryEntry = `${message.id}-summary`
  const current = isLast && !isAgentDesktop()
  const task = message.task
  const run = task?.run
  const localError = message.error?.localMessage?.key
  const timeoutNotice = localError === 'streamProgressTimeout' || localError === 'streamIdleTimeout'
  const quickRecovery = !!(
    task &&
    current &&
    !busy &&
    !streaming &&
    (!notice || timeoutNotice) &&
    hasRunRecovery(task)
  )
  const directGallery = !!view.images.length && message.blocks.some(
    b => b.type === 'web_search_tool_result' && b.tool_use_id.startsWith('search-') && b.kind === 'image_search'
  )
  const showPages = view.searchResults.length > 0 && (!directGallery ||
    message.blocks.some(b => b.type === 'web_search_tool_result' && !b.kind.includes('image')))
  const galleryHeading = directGallery && answer?.text === t('photoCount', { count: view.images.length })
  const pictures = !refused && view.images.length ? (
    <PictureGrid
      items={view.images}
      entry={message.id + '-pictures'}
      sessionId={sessionId}
      heading={galleryHeading}
      interrupted={!agentMode && directGallery && message.status === 'error'}
    />
  ) : null
  const renderedAnswer = answer && !galleryHeading ? (
    <ExpandableContent
      text={answer.markdown}
      matchedText={matchedText}
      messageBody
      streaming={streaming}
      render={(content, expanded) => (
        <Markdown
          className="ds-assistant-message-main-content"
          expanded={expanded}
          exactLayout={!!matchedText}
          content={content}
          loading={streaming}
          cacheKey={message.id}
          disableLink={false}
          sources={view.sources}
          stabilizeLinks
          revealText={streaming || message.status === 'done'}
          onRevealSettling={setReplySettling}
          deferOffscreen={!isLast && message.status === 'done' && !agentMode && playback === 'idle' && !replySettling}
        />
      )}
    />
  ) : null
  return (
    <div
      ref={root}
      className={clsx(styles.message, fresh && styles.fresh)}
      data-message-id={message.id}
    >
      {!refused &&
        (agentMode ? (
          <div data-testid="assistant-task">
            <ReplyArea
              message={message}
              view={view}
              streaming={streaming}
              hasResponse={!!responseText}
              agent={{ sessionId, current, busy, quickRecovery }}
              revealTrace={revealTrace}
              activityPaused={!!compressing}
            >
              {renderedAnswer}
              {pictures}
              {task && (
                <AgentOutputs
                  task={task}
                  sessionId={sessionId}
                  createdAt={message.createdAt}
                  round={round}
                />
              )}
            </ReplyArea>
          </div>
        ) : (
          <>
            <ReplyArea
              message={message}
              view={view}
              streaming={streaming}
              hasResponse={!!responseText}
              activityPaused={!!compressing}
              voiceControl={
                hasRoleSpeech ? (
                  <RoleSpeechControls
                    messageId={message.id}
                    streaming={streaming}
                    onStart={startRoleSpeech}
                  />
                ) : undefined
              }
              voiceDetails={
                roleSpeaking ? <RoleSpeechDetails messageId={message.id} root={root} /> : undefined
              }
            />
            {renderedAnswer}
            {pictures}
          </>
        ))}
      {outputExhausted && (
        <div className={clsx(styles.notice, styles.outputNotice)} role="status">
          <IconWarningOutline16 />
          <div>{t(thinkingOnly ? 'replyThinkingOutputExhausted' : 'replyOutputExhausted')}</div>
        </div>
      )}
      {!refused && !current && task && (
        hasExecutionPlan(task) ? <AgentExecutionPlan task={task} />
          : run?.status === 'awaiting-review' && task.plan.length > 0
            ? <AgentPlanDraft task={task} sessionId={sessionId} replyId={message.id} /> : null
      )}
      {!refused && !current && run?.question && <p>{run.question}</p>}
      {!refused && current && !busy && run?.reason === 'waiting-runtime' && task?.pendingRuntime && (
        <AgentRuntimePrompt job={task.pendingRuntime} sessionId={sessionId} replyId={message.id} />
      )}
      {!refused && quickRecovery && task && (
        <AgentRunRecovery
          task={task}
          sessionId={sessionId}
          replyId={message.id}
          notice={timeoutNotice && notice ? notice.text : undefined}
        />
      )}
      {quickRecovery && timeoutNotice ? null : notice?.presentation === 'response' ? (
        <Markdown
          className="ds-assistant-message-main-content"
          content={notice.text}
          loading={false}
          cacheKey={`${message.id}-template`}
          disableLink={false}
        />
      ) : notice ? (
        <div className={clsx(styles.notice, compressionPrompt && styles.compressionPrompt)}>
          {compressionPrompt ? null : <IconWarningOutline16 />}
          <div>
            {compressionPrompt && <strong>{t(projection?.unknownLimit ? 'compressionLongHistoryTitle' : 'compressionPromptTitle')}</strong>}
            {compressionPrompt && projection?.unknownLimit ? t('compressionLongHistory') : notice.text}
            {notice.action === 'apiKey' ? (
              <>
                {' '}
                <button
                  type="button"
                  className={styles.noticeAction}
                  onClick={() => openSettings(message.connection && message.connection.providerId !== 'deepseek'
                    ? 'providers' : 'account')}
                >
                  {t('changeApiKey')}
                </button>
              </>
            ) : null}
            {notice.action === 'searchKey' && (
              <>
                {' '}
                <button
                  type="button"
                  className={styles.noticeAction}
                  onClick={() => openSettings(useSettings.getState().thirdPartySearch.keySource === 'official'
                    ? 'account' : 'providerSearch')}
                >
                  {t('changeApiKey')}
                </button>
              </>
            )}
            {notice.action === 'openCodeConsole' && (
              <>
                {' '}
                <a className={styles.noticeAction} href="https://opencode.ai/console" target="_blank" rel="noreferrer">
                  {t('providerOpenCodeConsole')}
                </a>
              </>
            )}
            {notice.action === 'topUp' ? (
              <>
                {' '}
                <a
                  className={styles.noticeAction}
                  href={TOP_UP_URL}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t('topUp')}
                </a>
              </>
            ) : null}
            {(notice.action === 'compression' || notice.action === 'newChat') && (
              <div className={styles.contextActions}>
                {!summaryExhausted && !summaryNeedsRestore && !compressionRefused &&
                  message.error?.localMessage?.key !== 'compressionUnavailable' && (
                    <Button
                      size="s"
                      variant={notice.action === 'compression' ? 'primary' : 'outlined'}
                      disabled={busy || choosingBlocked}
                      onClick={() => awaitingChoice ? resumeSendQueue(sessionId, 'compress') : retryContextReply(sessionId, message.id, 'compress')}
                    >
                      {t(
                        compressionPrompt
                          ? 'compressionConfirmSend'
                          : notice.action === 'newChat'
                            ? 'compressionRetry'
                            : 'compressionResume'
                      )}
                    </Button>
                  )}
                {compressionRefused && (
                  <Button
                    size="s"
                    variant="primary"
                    disabled={busy}
                    onClick={() => retryContextReply(sessionId, message.id, 'send')}
                  >
                    {t('compressionRetryWithHistory')}
                  </Button>
                )}
                {summaryNeedsRestore && (
                  <Button size="s" variant="outlined" disabled={busy}
                    onClick={() => openContextSummary(sessionId)}>
                    {t('compressionRestoreHistory')}
                  </Button>
                )}
                {rejectedContext && !compressionRefused && (
                  <Button
                    size="s"
                    variant={summaryExhausted ? 'primary' : 'outlined'}
                    disabled={busy}
                    onClick={() => retryContextReply(sessionId, message.id, 'recent')}
                  >
                    {t('compressionUseRecent')}
                  </Button>
                )}
                {!rejectedContext && !compressionRefused && notice.action === 'compression' && (
                  <button
                    type="button"
                    disabled={busy || choosingBlocked}
                    className={styles.noticeAction}
                    onClick={() => awaitingChoice ? resumeSendQueue(sessionId, 'send') : retryContextReply(sessionId, message.id, 'send')}
                  >
                    {t('compressionSendOnce')}
                  </button>
                )}
              </div>
            )}
            {notice.action && (rejectedContext || compressionRefused) && (
              <div className={styles.compressionEstimate}>
                {t(compressionRefused ? 'compressionRefusalKeepHint' : 'compressionRecentHint')}
              </div>
            )}
            {notice.action === 'newChat' ? (
              <button
                type="button"
                className={styles.noticeAction}
                onClick={(event) => newChat(event.currentTarget)}
              >
                {t('newChatWithoutHistory')}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      {!streaming && !message.error && message.contextWarnings?.length ? <AttachmentNotice message={message} /> : null}
      <div ref={footerFrame} className={styles.footerFrame} data-reveal-pending={holdFooter || undefined}>
        {!streaming && layoutPending && (
          <span className={styles.layoutProgress} role="status">{t('replyLayoutPending')}</span>
        )}
        {!streaming && (
          <div
            className={styles.footer}
            data-testid="reply-footer"
            aria-hidden={holdFooter || undefined}
          >
            <MessageUsage
              message={message}
              leading={
                <>
                  <BranchSwitcher versions={versions} disabled={busy} onSelect={onSelectVersion} />
                  {!refused && showPages ? (
                    <button
                      type="button"
                      className={clsx(styles.chip, panelEntry === summaryEntry && styles.chipActive)}
                      onClick={() => toggleSearchPanel(summaryEntry, view.searchResults)}
                    >
                      <SiteThumbnails sources={view.searchResults} />
                      <span className={styles.chipLabel}>
                        {t(
                          view.searchResults.length === 1
                            ? 'messageSearchSummary'
                            : 'messageSearchSummaries',
                          { count: view.searchResults.length }
                        )}
                      </span>
                    </button>
                  ) : null}
                </>
              }
            >
              <div
                className={clsx(styles.actions, (isLast || playback !== 'idle') && styles.alwaysShow)}
              >
                {playback === 'loading' && !roleSpeaking ? (
                  <span className={styles.speakingRole} role="status">
                    {t('ttsPreparing')}
                  </span>
                ) : null}
                {copyText ? <CopyButton text={copyText} /> : null}
                {responseText && !refused && !hasRoleSpeech ? (
                  <ReadAloudButton message={message} text={responseText} sessionId={sessionId} />
                ) : null}
                {canBranchFromReply(message) && (
                  <IconButton
                    hitArea="layout"
                    icon={<IconBranchOutline16 />}
                    tooltip={t('branchFromReply')}
                    tooltipPlacement="bottom"
                    onClick={() => onBranchReply(message.id)}
                  />
                )}
                <IconButton
                  hitArea="layout"
                  icon={<IconRefreshOutline16 />}
                  tooltip={t('regenerate')}
                  tooltipPlacement="bottom"
                  disabled={busy || refused}
                  onClick={() => void regenerateReply(sessionId, message.id)}
                />
                {answer && onMessageActions && (
                  <IconButton
                    hitArea="layout"
                    icon={<IconEllipsisOutline16 />}
                    tooltip={t('messageActions')}
                    tooltipPlacement="bottom"
                    aria-haspopup="dialog"
                    onClick={onMessageActions}
                  />
                )}
              </div>
            </MessageUsage>
            {isLast && !message.task?.run && canContinueReply(message) ? (
              <Button
                variant="outlined"
                size="s"
                className={styles.continueButton}
                disabled={busy}
                onClick={() => {
                  stopReadAloud()
                  continueReply(sessionId, message.id)
                }}
              >
                {t('continueGenerating')}
              </Button>
            ) : null}
          </div>
        )}
      </div>
    </div>
  )
})
