import { decimalText } from '../../i18n/numbers.js'
import clsx from 'clsx'
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import {
  newChat,
  saveSessionVoiceRole,
  selectSession,
  setConversationRoleVoiceLive,
  useChatStore,
} from '../../services/chat/store.js'
import { buildMessageVersions, type MessageVersions } from '../../services/chat/branches.js'
import { snapshotShareMessages, type ShareMessage } from '../../services/chat/conversationShare.js'
import type { Message, Session } from '../../services/chat/types.js'
import {
  hasUsageEstimate,
  summarizeSessionUsage,
  usageTokenCount,
  usePricing,
} from '../../services/usage.js'
import { useSettings } from '../../services/settings.js'
import { useProviders } from '../../services/providers.js'
import { sessionRoles } from '../../services/speech/roleTable.js'
import { roleVoiceProfile } from '../../services/speech/roleVoiceProfile.js'
import { describeReadAloudError, previewRoleVoice } from '../../services/speech/readAloud.js'
import { showToast } from '../base/toastState.js'
import { LazyBoundary, lazyDialog } from '../base/LazyBoundary.js'
import { RoleVoiceButton, type RoleEdit } from './RoleVoice.js'
import { conversationRounds, sessionArtifacts } from '../../services/tasks/sessionArtifacts.js'
import { IconLinkOutline16, IconNewChatOutline20 } from '../base/icons.js'
import { ChatInput } from '../chatInput/ChatInput.js'
import { applyComposerHandoff } from '../chatInput/composerHandoff.js'
import { MessageList } from '../messages/MessageList.js'
import { MobileHeader } from './MobileHeader.js'
import { SessionAssistant, useSessionAgent } from './SessionAssistant.js'
import { SessionArtifactsButton } from './SessionArtifacts.js'
import { SessionTitle } from './SessionTitle.js'
import styles from './SessionView.module.css'

const RoleVoiceDialog = lazyDialog(async () =>
  (await import(/* webpackChunkName: 'dialog-voices' */ './RoleVoiceDialog.js')).RoleVoiceDialog
)
const ConversationShare = lazyDialog(async () =>
  (await import(/* webpackChunkName: 'dialog-share' */ '../messages/ConversationShare.js')).ConversationShare
)

const formatTokens = (value: number) =>
  value >= 1000 ? `${decimalText(value / 1000, 1)}k` : String(value)

const formatCost = (value: number) =>
  value === 0 || value >= 0.01 ? `¥${decimalText(value, 2)}` : `¥${decimalText(value, 4)}`

// Text and thinking deltas replace a reply object, but usually carry no new billing data.
const sameUsage = (before: Session, after: Session) =>
  before.id === after.id && before.compressionUsage === after.compressionUsage &&
  before.messages.length === after.messages.length &&
  before.messages.every((message, index) => {
    const next = after.messages[index]
    return message === next || (message.role === 'assistant' && next.role === 'assistant' &&
      message.id === next.id && message.createdAt === next.createdAt &&
      message.usage === next.usage && message.usageHistory === next.usageHistory &&
      message.model === next.model && message.responseModel === next.responseModel &&
      message.connection?.providerId === next.connection?.providerId)
  })

const SessionUsage = memo(function SessionUsage({ session }: { session: Session }) {
  const pricing = usePricing()
  const t = useTranslate()
  const usage = summarizeSessionUsage(session, pricing)
  const tokens = usageTokenCount(usage)
  if (!tokens && !usage.costCny) {
    return null
  }
  return (
    <span
      className={styles.usage}
      title={
        usage.unpricedRequests > 0
          ? `${t('usageTokensTitle')} · ${t('usageMessagePartialCost', { count: usage.unpricedRequests })}`
          : t('usageTokensTitle')
      }
    >
      {formatTokens(tokens)} tok
      {hasUsageEstimate(usage) ? ` · ${formatCost(usage.costCny)}` : ''}
    </span>
  )
}, (before, after) => sameUsage(before.session, after.session))

/** 会话页：标题栏（移动端为顶栏）+ 消息列表，输入框吸底 */
export const SessionView = ({
  session,
  streaming,
  siderCollapsed,
}: {
  session: Session
  streaming: boolean
  siderCollapsed: boolean
}) => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const showUsage = useSettings((state) => state.showUsage)
  const roleVoice = useSettings((state) => state.roleVoice)
  const profiles = useProviders((state) => state.profiles)
  const agent = useSessionAgent(session.id)
  const origin = session.branchFrom
  const hasBranchSource = useChatStore((state) =>
    !!origin && origin.sessionId !== session.id &&
    state.sessions.some(({ id }) => id === origin.sessionId)
  )
  const openBranchSource = origin && hasBranchSource
    ? () => selectSession(origin.sessionId, origin.messageId)
    : undefined
  const [assistantOpen, setAssistantOpen] = useState(false)
  const [share, setShare] = useState<{
    sessionId: string
    anchor: string
    entries: ShareMessage[]
    versions: ReadonlyMap<string, MessageVersions>
  }>()
  const openShare = useCallback((anchor: string, messages: readonly Message[]) => {
    const entries = snapshotShareMessages(messages)
    const current = useChatStore.getState().sessionCache[session.id]
    if (current && entries.some(({ id }) => id === anchor)) {
      setShare({ sessionId: session.id, anchor, entries, versions: buildMessageVersions(current, new Map()) })
    }
  }, [session.id])
  const activeShare = share?.sessionId === session.id ? share : undefined
  // The two headers replace one another on rotation. Keep the editor and its unsaved samples in the conversation.
  const [roleEdit, setRoleEdit] = useState<RoleEdit & { sessionId: string }>()
  const editing = roleEdit?.sessionId === session.id ? roleEdit : undefined
  useLayoutEffect(() => {
    setShare((value) => value?.sessionId === session.id ? value : undefined)
    setRoleEdit((value) => value?.sessionId === session.id ? value : undefined)
  }, [session.id])
  const { artifacts, rounds } = useMemo(() => {
    if (
      !session.messages.some(
        (message) => message.role === 'assistant' && message.task?.artifacts.length
      )
    ) {
      return { artifacts: [] }
    }
    const rounds = conversationRounds(session.messages)
    return { artifacts: sessionArtifacts(session.messages, rounds), rounds }
  }, [session.messages])
  const artifactsButton = artifacts.length > 0 && (
    <SessionArtifactsButton key={session.id} files={artifacts} sessionId={session.id} />
  )
  // Allow auto-reading to be enabled before the first named character appears.
  const hasVoice = roleVoice.enabled && session.mode !== 'agent'
  const roles = hasVoice ? sessionRoles(session) : []
  const roleProfile = hasVoice ? roleVoiceProfile(profiles, roleVoice) : null
  const previewRole = (role: (typeof roles)[number], context?: AudioContext) => {
    if (!roleProfile) {
      void context?.close().catch(() => {})
      showToast(t('settingsRoleVoiceNeedKey'))
      return
    }
    previewRoleVoice(
      {
        role,
        text: t('roleVoicePreviewText', { name: role.name }),
        messageId: `preview-${role.id}`,
        profile: roleProfile,
        extrasShareVoice: roleVoice.extrasShareVoice,
        extraVoice: roleVoice.extraVoice,
        context,
      },
      (error) => showToast(describeReadAloudError(error))
    )
  }
  const roleVoiceButton = hasVoice && (roles.length > 0 || session.roleVoiceLive ||
    (roleProfile && session.messages.length > 0)) && (
    <RoleVoiceButton
      key={session.id}
      roles={roles}
      live={!!session.roleVoiceLive}
      onLiveChange={(enabled) => setConversationRoleVoiceLive(session.id, enabled)}
      onPreview={previewRole}
      editing={editing}
      onEdit={(selection) => setRoleEdit({ sessionId: session.id, ...selection })}
    />
  )
  const agentName = agent?.name ?? session.agent?.name
  const conversationTitle =
    (session.title || t(session.inherited ? 'inheritedChatTitle' : 'untitledChat')) +
    (agentName ? ' · ' + agentName : '')
  const agentPrefix = session.mode === 'agent' ? 'Agent · ' : ''
  const title = agentPrefix + conversationTitle
  const openAssistant = () => setAssistantOpen(true)
  const viewRef = useRef<HTMLDivElement>(null),
    dockRef = useRef<HTMLDivElement>(null),
    headerRef = useRef<HTMLDivElement>(null)
  const dockInner = useRef<HTMLDivElement>(null)
  const editorRef = useRef<HTMLTextAreaElement>(null)
  const scrollToTopRef = useRef<() => void>(null)
  const backToTop = () => scrollToTopRef.current?.()
  useLayoutEffect(() => dockInner.current
    ? applyComposerHandoff(session.id, dockInner.current, editorRef.current) : undefined, [session.id])
  // 遮罩和末尾留白随输入框真实高度变化，长草稿、附件和字体缩放不会盖住最后一条消息。
  useLayoutEffect(() => {
    const view = viewRef.current,
      dock = dockRef.current,
      header = headerRef.current
    if (!view || !dock || !header) {
      return
    }
    const measure = () => {
      const height = view.clientHeight,
        top = header.offsetHeight,
        bottom = dock.offsetHeight,
        dockHeight = Math.min(bottom, height),
        compact = height < 260
      const asking = !!dock.querySelector('[data-testid=agent-task-question]')
      view.toggleAttribute('data-question-compact', asking && top + bottom + 8 > height)
      view.toggleAttribute('data-question-tight', asking && top + bottom + 146 > height)
      if (asking) { view.style.setProperty('--question-height', height + 'px') }
      view.style.setProperty('--composer-height', `${dockHeight}px`)
      view.style.setProperty('--composer-inset', `${bottom + (compact ? 8 : 40)}px`)
      view.style.setProperty('--message-list-top-inset', `${top ? top + 16 : 8}px`)
      // Start fading before the toolbar; the rest of the gradient continues under the dock.
      const fadeBottom = dockHeight + Math.min(40, Math.max(0, height - dockHeight - 24))
      view.style.setProperty('--message-fade-bottom', fadeBottom + 'px')
      view.style.setProperty(
        '--message-fade-top',
        Math.min(top ? top + 28 : 0, Math.max(0, height - fadeBottom - 24)) + 'px'
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(view)
    observer.observe(dock)
    observer.observe(header)
    return () => observer.disconnect()
  }, [isMobile, session.id])
  return (
    <div ref={viewRef} className={styles.view} data-testid="chat-view" data-composer-boundary="">
      {isMobile ? (
        <MobileHeader
          title={conversationTitle}
          prefix={agentPrefix}
          headerRef={headerRef}
          openAssistant={openAssistant}
          onTop={backToTop}
          artifactsButton={artifactsButton}
          voicesButton={roleVoiceButton}
          openBranchSource={openBranchSource}
        />
      ) : (
        <div ref={headerRef} className={styles.header} data-testid="chat-header">
          <div className={clsx(styles.headerPill, siderCollapsed && styles.withCollapsedSider)}>
            <SessionTitle
              title={title}
              className={clsx(styles.title, styles.assistantTitle)}
              headingClassName={styles.titleHeading}
              onTop={backToTop}
              onAssistant={openAssistant}
            />
            {showUsage && <SessionUsage session={session} />}
          </div>
          <div className={styles.headerActions}>
            {openBranchSource && (
              <button
                type="button"
                className={styles.headerAction}
                title={t('branchReturnToSource')}
                aria-label={t('branchReturnToSource')}
                onClick={openBranchSource}
              >
                <IconLinkOutline16 />
              </button>
            )}
            {artifactsButton}
            {roleVoiceButton}
            <button
              type="button"
              className={styles.headerAction}
              aria-label={t('newChat')}
              data-chat-mode-anchor
              onClick={(event) => newChat(event.currentTarget)}
            >
              <IconNewChatOutline20 />
            </button>
          </div>
        </div>
      )}
      {editing && hasVoice && (
        <LazyBoundary name="role-voice" onDismiss={() => setRoleEdit(undefined)}>
          <RoleVoiceDialog
            role={editing.role}
            roles={roles}
            profile={roleProfile}
            extraVoice={roleVoice.extraVoice}
            extrasShareVoice={roleVoice.extrasShareVoice}
            onClose={() => setRoleEdit(undefined)}
            onSave={(next, sample) => saveSessionVoiceRole(session.id, next, sample)}
          />
        </LazyBoundary>
      )}
      <MessageList
        session={session}
        streaming={streaming}
        rounds={rounds}
        scrollToTopRef={scrollToTopRef}
        onShareMessages={openShare}
      />
      <div ref={dockRef} className={styles.dock} data-testid="chat-dock">
        <div className={styles.dockInner} ref={dockInner}>
          <ChatInput sessionId={session.id} editorRef={editorRef} />
        </div>
      </div>
      {activeShare && (
        <LazyBoundary name="conversation-share" onDismiss={() => setShare(undefined)}>
          <ConversationShare
            key={session.id}
            anchor={activeShare.anchor}
            entries={activeShare.entries}
            versions={activeShare.versions}
            title={title}
            branched={!!origin}
            close={() => setShare(undefined)}
          />
        </LazyBoundary>
      )}
      {assistantOpen && (
        <SessionAssistant
          key={session.id}
          session={session}
          streaming={streaming}
          close={() => setAssistantOpen(false)}
        />
      )}
    </div>
  )
}
