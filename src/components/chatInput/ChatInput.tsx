import { pictureIntent, usePictureApproval } from '../../services/api/imageSearch.js'
import { preparePictureDraft, pictureSearchEnabled } from '../../services/chat/photoTurn.js'
import { PictureApproval } from '../search/Pictures.js'
import clsx from 'clsx'
import { Capacitor } from '@capacitor/core'
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react'
import {
  IconAddOutline16,
  IconCameraOutline16,
  IconCloseOutline16,
  IconCollapseOutline16,
  IconExpandOutline16,
  IconFileOutline16,
  IconImageOutline16,
  IconSendOutline16,
  IconStopFill16,
} from '../base/icons.js'
import { useSettings } from '../../services/settings.js'
import { isAgentDesktop } from '../../services/tasks/agentPlatform.js'
import { WorkspacePicker } from '../session/WorkspacePicker.js'
import { useToolApprovals } from '../../services/tasks/extensions.js'
import { ToolApproval } from './ToolApproval.js'
import { useIsMobile } from '../../app/viewport.js'
import {
  canQueueSend,
  answerAgentQuestion,
  manualCompressionFor,
  sendMessage,
  stopReply,
  useChatStore,
} from '../../services/chat/store.js'
import { getVisibleMessages } from '../../services/chat/branches.js'
import {
  addDraftFiles,
  EMPTY_DRAFT,
  getDraft,
  prepareDraftMessage,
  removeDraftAttachment,
  retryDraftAttachment,
  setDraftText,
  useDrafts,
} from '../../services/chat/drafts.js'
import { stopReadAloud } from '../../services/speech/readAloud.js'
import { openAppPermissionSettings } from '../../services/speech/micPermission.js'
import { Button } from '../base/Button.js'
import { useOptionPanel } from '../base/OptionPanel.js'
import optionStyles from '../base/OptionPanel.module.css'
import { IconButton } from '../base/IconButton.js'
import { Modal } from '../base/Modal.js'
import { ensureApiKey, openSettings, useSettingsDialog } from '../settings/settingsDialogState.js'
import { DragMask, useFileDrop } from './DragMask.js'
import { showToast } from '../base/toastState.js'
import { ACCEPT, useUploads } from '../../services/attachments.js'
import { DraftAttachments } from './DraftAttachments.js'
import { useVoiceInput } from './useVoiceInput.js'
import { useComposerEditor } from './useComposerEditor.js'
import { VoiceButton } from './VoiceButton.js'
import { Spectrum } from './Spectrum.js'
import { useTranslate } from '../../i18n/index.js'
import { AgentExecutionPlan, AgentPlanDraft, hasExecutionPlan } from '../messages/AgentExecutionPlan.js'
import taskStyles from '../messages/AssistantTask.module.css'
import styles from './ChatInput.module.css'
import { useProviders } from '../../services/providers.js'
import { logEvent } from '../../services/diagnostics/log.js'
import { isAndroidCamera, takeAndroidPhoto } from '../../services/photoCapture.js'
import { ComposerToolbar } from './ComposerToolbar.js'
import { CompressionSendDock } from './CompressionSendDock.js'
import { AgentQuestionPanel } from './AgentQuestionPanel.js'
import { WebcamDialog } from './WebcamDialog.js'
import { useChatMode, useSessionAgent } from '../session/SessionAssistant.js'
import { useAssistantLibrary } from '../../services/assistants/library.js'
import { isPlanWaitingForUser } from '../../services/tasks/runState.js'
import assistantStyles from '../settings/AssistantSettings.module.css'

/** 输入框：自适应高度的文本框 + 文件 + 深度思考与智能搜索开关 + 语音输入 + 发送 / 停止 */
export const ChatInput = memo(function ChatInput({
  sessionId,
  editorRef,
}: {
  sessionId: string | null
  editorRef?: RefObject<HTMLTextAreaElement>
}) {
  const decisionReply = useChatStore((state) => {
    const session = sessionId !== null ? state.sessionCache[sessionId] : undefined
    const tail = !isAgentDesktop() && session?.mode === 'agent' ? getVisibleMessages(session).at(-1) : undefined
    return tail?.role === 'assistant' && tail.task?.run?.status === 'awaiting-input' &&
      tail.task.run.pendingQuestion ? tail : undefined
  })
  const decision = decisionReply?.task?.run?.pendingQuestion
  const blocked = useChatStore(state => !!decision &&
    (state.importingHistory || (sessionId !== null && Object.hasOwn(state.streaming, sessionId))))
  if (sessionId && decision && decisionReply?.task?.run) {
    const id = JSON.stringify([sessionId, decisionReply.task.run.id, decision.id])
    return (
      <div className={styles.wrapper} data-testid="chat-composer">
        <AgentQuestionPanel key={id} draftId={id} sessionId={sessionId} question={decision}
          editorRef={editorRef} disabled={blocked}
          onSubmit={(answer, typed) => answerAgentQuestion(sessionId, decisionReply.id, decision.id, answer, typed)}
        />
      </div>
    )
  }
  // 切换目标时释放录音、转写和 DOM 状态；文字与附件由草稿服务保留。
  return (
    <Input
      key={sessionId === null ? 'new' : `session:${sessionId}`}
      sessionId={sessionId}
      editorRef={editorRef}
    />
  )
})

const AgentPlanDock = ({
  sessionId,
  streaming,
  editorRef,
}: {
  sessionId: string
  streaming: boolean
  editorRef: RefObject<HTMLTextAreaElement>
}) => {
  const reply = useChatStore((state) => {
    const session = state.sessionCache[sessionId]
    const tail = session && getVisibleMessages(session).at(-1)
    return tail?.role === 'assistant' &&
      tail.stopReason !== 'refusal' &&
      tail.task &&
      hasExecutionPlan(tail.task)
      ? tail
      : undefined
  })
  return reply?.task && !isAgentDesktop() ? (
    <div className={styles.progressRow}>
      <AgentExecutionPlan
        key={reply.id}
        task={reply.task}
        current
        streaming={streaming}
        editorRef={editorRef}
      />
    </div>
  ) : null
}

const Input = ({
  sessionId,
  editorRef,
}: {
  sessionId: string | null
  editorRef?: RefObject<HTMLTextAreaElement>
}) => {
  const t = useTranslate()
  const draft = useDrafts((state) => state.drafts.get(sessionId) ?? EMPTY_DRAFT)
  const { text, attachments } = draft
  const setText = (value: string) => setDraftText(sessionId, value)
  const agent = useSessionAgent(sessionId)
  const mode = useChatMode(sessionId)
  const planReview = useChatStore((state) => {
    const session = sessionId !== null ? state.sessionCache[sessionId] : undefined
    const tail = session?.mode === 'agent' ? getVisibleMessages(session).at(-1) : undefined
    return !isAgentDesktop() &&
      tail?.role === 'assistant' &&
      tail.stopReason !== 'refusal' &&
      isPlanWaitingForUser(tail.task?.run)
      ? tail
      : undefined
  })
  const planStatus = planReview?.task?.run?.status
  const askMode = useSettings((state) => !isAgentDesktop() && state.askChatMode)
  const queueing = useChatStore((state) => sessionId !== null && canQueueSend(state, sessionId))
  const queue = useChatStore((state) => sessionId === null ? undefined : state.sendQueues.get(sessionId))
  const deferUpload = Boolean(
    agent || mode === 'agent' || queueing || (sessionId === null && mode === null && askMode)
  )
  const selectedAgent = useChatStore((state) =>
    sessionId === null ? state.draftAgent : state.sessionCache[sessionId]?.agent
  )
  const selection = useProviders((state) => agent?.model ?? state.selection)
  const route = deferUpload ? { selection, deferUpload } : undefined
  const invalidAgent = !isAgentDesktop() && Boolean(selectedAgent && !agent)
  const assistantReady = useAssistantLibrary((state) => state.ready)
  const attachmentToolOff = useSettings((state) => mode === 'agent' && !state.agentTools.attachment)
  const filesDisabled = agent?.attachments === false || invalidAgent || attachmentToolOff
  const hasText = /\S/.test(text)
  const draftReady = useUploads((state) =>
    attachments.length ? prepareDraftMessage(draft, state.tasks, route) !== null : hasText
  )
  const busy = useChatStore(
    (state) => sessionId !== null && Object.hasOwn(state.streaming, sessionId)
  )
  const manualCompression = useChatStore((state) =>
    sessionId === null ? undefined : manualCompressionFor(state, sessionId)
  )
  const streaming = busy && !manualCompression
  const replyStop = streaming && !queueing
  const importingHistory = useChatStore((state) => state.importingHistory)
  const importMinimized = useSettingsDialog((state) => state.importMinimized)
  const isMobile = useIsMobile()
  const enterSends = useSettings((state) => state.composerEnter) === 'send'
  const custom = selection.providerId !== 'deepseek'
  const hasVoiceKey = useSettings((state) => Boolean(state.apiKey?.trim()))
  const fileInputRef = useRef<HTMLInputElement>(null)
  const imageInputRef = useRef<HTMLInputElement>(null)
  const cameraInputRef = useRef<HTMLInputElement>(null)
  const cameraBusy = useRef(false)
  const [webcamOpen, setWebcamOpen] = useState(false)
  const localEditorRef = useRef<HTMLTextAreaElement>(null)
  const textareaRef = editorRef ?? localEditorRef
  const composing = useRef(false)
  const keepLineBreak = useRef(false)
  const composerEditor = useComposerEditor(textareaRef, text, sessionId, importingHistory)
  const { textareaWrapperRef, mirrorRef } = composerEditor
  /** 附件面板展开状态：点 + 展开拍照/相册/文件，选完或点外部收起 */
  const attachmentPanel = useOptionPanel(t('attachPanelLabel'), {
    side: 'top',
    kind: 'actions',
    align: 'end',
    editorRef: textareaRef,
    disabled: importingHistory || filesDisabled,
  })
  const attachOpen = attachmentPanel.open
  const pendingPicker = useRef<(() => void) | undefined>()
  useEffect(() => () => pendingPicker.current?.(), [sessionId])

  const chooseAttachment = (picker: HTMLInputElement | null) => {
    if (!picker) {
      return
    }
    pendingPicker.current?.()
    const editor = textareaRef.current
    if (editor && document.activeElement === editor) {
      const { selectionStart, selectionEnd, selectionDirection, value } = editor
      const clear = () => {
        picker.removeEventListener('cancel', finish)
        picker.removeEventListener('change', finish)
        pendingPicker.current = undefined
      }
      const finish = () => {
        clear()
        // Some pickers report an empty change on cancellation. Never reclaim
        // focus from another input, a different draft or a newly opened dialog.
        if (editor !== textareaRef.current || !editor.isConnected || editor.disabled ||
            editor.value !== value || useChatStore.getState().importingHistory ||
            (document.activeElement !== document.body && document.activeElement !== picker)) {
          return
        }
        editor.focus({ preventScroll: true })
        editor.setSelectionRange(selectionStart, selectionEnd, selectionDirection)
      }
      pendingPicker.current = clear
      picker.addEventListener('cancel', finish)
      picker.addEventListener('change', finish)
    }
    picker.click()
  }

  const checkAttachmentAccess = useCallback(() => {
    const state = useChatStore.getState()
    if (filesDisabled || state.importingHistory) {
      return null
    }
    const stageLocally = sessionId !== null && canQueueSend(state, sessionId)
    if (!stageLocally && !agent?.model && !ensureApiKey()) {
      return null
    }
    return { stageLocally }
  }, [agent?.model, filesDisabled, sessionId])

  const acceptFiles = (files: File[]) => {
    if (files.length === 0) {
      return
    }
    const access = checkAttachmentAccess()
    if (!access) {
      return
    }
    const error = addDraftFiles(
      sessionId,
      files,
      useSettings.getState().apiKey ?? '',
      access.stageLocally
        ? { selection: agent?.model ?? useProviders.getState().selection, deferUpload: true }
        : route
    )
    if (error) {
      showToast(error)
    }
  }
  const acceptSelection = (source: 'camera' | 'gallery' | 'files', input: HTMLInputElement) => {
    const files = Array.from(input.files ?? [])
    input.value = ''
    if (files.length) {
      logEvent('upload', 'picker.' + source + '.completed', { count: files.length })
      acceptFiles(files)
    }
  }
  const capture = async () => {
    if (!Capacitor.isNativePlatform()) {
      logEvent('upload', 'picker.camera.started')
      setWebcamOpen(true)
      return
    }
    if (!isAndroidCamera()) {
      logEvent('upload', 'picker.camera.started')
      chooseAttachment(cameraInputRef.current)
      return
    }
    if (cameraBusy.current) {
      return
    }
    cameraBusy.current = true
    logEvent('upload', 'picker.camera.started')
    try {
      const photo = await takeAndroidPhoto()
      logEvent('upload', photo ? 'picker.camera.completed' : 'picker.camera.cancelled')
      if (photo && textareaRef.current) {
        acceptFiles([photo])
      }
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
      const key =
        code === 'camera-unavailable'
          ? 'attachCameraUnavailable'
          : code === 'camera-too-large'
            ? 'uploadTooLarge'
            : 'attachCameraFailed'
      logEvent('upload', 'picker.camera.failed', { localKey: key }, 'warn')
      showToast({ key, type: 'error' })
    } finally {
      cameraBusy.current = false
    }
  }
  const retryFile = useCallback(
    (id: string) => {
      const access = checkAttachmentAccess()
      if (access) {
        retryDraftAttachment(
          sessionId,
          id,
          useSettings.getState().apiKey ?? '',
          deferUpload || access.stageLocally
        )
      }
    },
    [checkAttachmentAccess, deferUpload, sessionId]
  )
  const removeFile = useCallback(
    (id: string) => {
      if (!useChatStore.getState().importingHistory) {
        removeDraftAttachment(sessionId, id)
      }
    },
    [sessionId]
  )
  const dragging = useFileDrop(acceptFiles)

  /** 转写结果插入到光标处，并把光标移到插入内容之后 */
  const voice = useVoiceInput(sessionId, (transcript) => {
    const textarea = textareaRef.current
    const current = getDraft(sessionId).text
    const start = textarea?.selectionStart ?? current.length
    const end = textarea?.selectionEnd ?? current.length
    setText(current.slice(0, start) + transcript + current.slice(end))
    requestAnimationFrame(() => {
      textarea?.focus({ preventScroll: true })
      textarea?.setSelectionRange(start + transcript.length, start + transcript.length)
    })
  })

  // 欢迎页导入后会话 ID 不变，不能依赖卸载取消语音；订阅开始事件也覆盖快速完成的导入。
  const cancelVoice = voice.cancel
  useEffect(
    () =>
      useChatStore.subscribe((state, previous) => {
        if (state.importingHistory && !previous.importingHistory) {
          cancelVoice()
          setWebcamOpen(false)
        }
      }),
    [cancelVoice]
  )

  const recording = voice.status === 'recording'
  const voiceAvailable = (voice.active || !custom || hasVoiceKey) && voice.status !== 'failed'
  const voiceTime = `${Math.floor(voice.seconds / 60)}:${String(voice.seconds % 60).padStart(2, '0')}`

  // Pressing send during compression saves a local item. The usual upload gate applies to direct sends.
  const canSend =
    !importingHistory &&
    (!busy || queueing) &&
    !queue?.working &&
    !voice.active &&
    draftReady &&
    !invalidAgent &&
    !(filesDisabled && attachments.length)
  const hasDraft = hasText || attachments.length > 0
  const stopSession = replyStop ? sessionId : null
  const sendLabel = t(queue?.editing ? 'sendQueueEditSave' : queueing ? 'sendQueueAdd' : 'send')
  const approvalControl = useRef<AbortController>()
  useEffect(() => () => approvalControl.current?.abort(), [sessionId, draft, selection])
  const showingPermission = usePictureApproval(s => s.items.some(a => a.sessionId === sessionId))
  const toolPrompt = useToolApprovals(
    (state) =>
      mode === 'agent' && state.requests.some((request) => request.sessionId === sessionId)
  )
  const deciding = showingPermission || toolPrompt || !!planStatus
  const explicitPicture = useMemo(() =>
    hasText && text.length <= 10000 && mode !== 'agent' && agent?.search !== false &&
    !attachments.some((a) => !a.isImage) && !!pictureIntent(text, !!attachments.length),
    [hasText, text, attachments, mode, agent?.search]
  )
  const photoOn = useSettings((s) => pictureSearchEnabled(s, selection.providerId, selection.model))
  const sendWithApproval = (approved = false) => {
    if (
      (busy && !queueing) || queue?.working ||
      useChatStore.getState().importingHistory ||
      voice.active ||
      !prepareDraftMessage(getDraft(sessionId), useUploads.getState().tasks, route)
    ) {
      return
    }
    if (!approved && explicitPicture && photoOn) {
      if (approvalControl.current && !approvalControl.current.signal.aborted) {
        return
      }
      const controller = (approvalControl.current = new AbortController())
      const captured = getDraft(sessionId)
      composerEditor.finish()
      void preparePictureDraft(
        sessionId,
        selection,
        captured.text,
        captured.attachments,
        controller.signal
      )
        .then((accepted) => {
          if (
            !controller.signal.aborted &&
            accepted !== false &&
            getDraft(sessionId) === captured &&
            useChatStore.getState().activeId === sessionId
          ) {
            sendWithApproval(true)
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            showToast({ key: 'photoNoAccess' })
          }
        })
        .finally(() => {
          if (approvalControl.current === controller) {
            approvalControl.current = undefined
          }
        })
      return
    }
    // 文本与上传完成态由提交动作读取最新快照，不使用上一次渲染的草稿。
    if (invalidAgent || (!queueing && !agent?.model && !ensureApiKey()) || !sendMessage(sessionId)) {
      return
    }
    composerEditor.finish()
    if (queueing) {
      return
    }
    cancelVoice()
    if (isMobile) {
      textareaRef.current?.blur()
    } else {
      textareaRef.current?.focus()
    }
  }

  const send = () => sendWithApproval()
  const latestSend = useRef(send)
  latestSend.current = send
  useEffect(() => {
    const input = textareaRef.current
    if (!enterSends || !input) {
      return
    }
    // Some software keyboards commit a line break directly, without an Enter keydown.
    const submitLineBreak = (event: InputEvent) => {
      const isLineBreak =
        event.inputType === 'insertLineBreak' ||
        event.inputType === 'insertParagraph' ||
        (event.inputType === 'insertText' && event.data === '\n')
      if (!isLineBreak || event.defaultPrevented || !event.cancelable) {
        return
      }
      if (!composing.current && !event.isComposing && !keepLineBreak.current) {
        event.preventDefault()
        latestSend.current()
      }
      keepLineBreak.current = false
    }
    input.addEventListener('beforeinput', submitLineBreak)
    return () => input.removeEventListener('beforeinput', submitLineBreak)
  }, [enterSends, textareaRef])

  const voiceControl = (
    <VoiceButton
      status={voice.status}
      disabled={!voice.available}
      onClick={() => {
        if (!voice.active) {
          if (useChatStore.getState().importingHistory) {return}
          if (!hasVoiceKey) {
            showToast({ key: 'voiceInputConnectionRequired' })
            openSettings('account')
            return
          }
          textareaRef.current?.blur()
        }
        void voice.toggle()
      }}
    />
  )
  return (
    <div data-testid="chat-composer" className={styles.wrapper} data-editor-expanded={composerEditor.open || undefined}>
      <div className={styles.composerTools} aria-hidden={composerEditor.open || undefined}>
        <PictureApproval sessionId={sessionId} />
        {!showingPermission && toolPrompt && sessionId !== null && <ToolApproval sessionId={sessionId} />}
        {mode === 'agent' && !deciding && (
          <div className={styles.agentDockRow}>
            <WorkspacePicker
              sessionId={sessionId}
              busy={importingHistory || busy}
              editorRef={textareaRef}
            />
            {sessionId !== null && (
              <AgentPlanDock sessionId={sessionId} streaming={streaming} editorRef={textareaRef} />
            )}
          </div>
        )}
        {sessionId !== null && (mode !== 'agent' || !deciding) && <CompressionSendDock key={sessionId} sessionId={sessionId}
          editorRef={textareaRef} hasDraft={hasDraft} busy={busy} selection={selection} />}
        {!showingPermission && !toolPrompt && sessionId !== null && !busy && planReview?.task && planStatus === 'awaiting-review' && (
          <AgentPlanDraft key={planReview.id} task={planReview.task} sessionId={sessionId} replyId={planReview.id}
            onEdit={() => textareaRef.current?.focus({ preventScroll: true })}
            canSubmit={canSend && hasText} onSubmit={send} />
        )}
        {!showingPermission && !toolPrompt && planStatus === 'awaiting-input' && planReview?.task?.run?.question && (
          <section className={taskStyles.planPrompt} data-current="true" data-testid="agent-plan-question">
            <p className={taskStyles.planPromptText}>{planReview.task.run.question}</p>
            <Button variant="outlined" size="s" onClick={() => textareaRef.current?.focus({ preventScroll: true })}>
              {t('agentAnswerQuestion')}
            </Button>
          </section>
        )}
        {importMinimized ? (
          <div className={styles.progressRow}>
            <Button variant="outlined" size="s" onClick={() => {
              openSettings('data')
              useSettingsDialog.setState({ importMinimized: false })
            }}>
              {t('historyImportBusyTitle')} · {t('historyImportExpand')}
            </Button>
          </div>
        ) : (
          <ComposerToolbar
            editorRef={textareaRef}
            sessionId={sessionId}
            draftImage={attachments.some((item) => item.isImage)}
            disabled={importingHistory}
            modelLocked={replyStop || voice.active}
            planLocked={!!planStatus}
          />
        )}
      </div>
      <div
        ref={composerEditor.slotRef}
        className={styles.surfaceSlot}
        data-expanded={composerEditor.open || undefined}
      >
        <div
          ref={composerEditor.surfaceRef}
          className={styles.surface}
          data-testid="composer-input-surface"
          role={composerEditor.open ? 'dialog' : undefined}
          aria-modal={composerEditor.open || undefined}
          tabIndex={composerEditor.open ? -1 : undefined}
          aria-label={composerEditor.open ? t('composerExpandedLabel') : undefined}
        >
          <div className={styles.surfaceDetails} onPointerDown={(event) => {
            // Removing a file must not transfer focus to a button that is
            // about to disappear. Keep keyboard navigation and click intact.
            if (event.button === 0 && document.activeElement === textareaRef.current &&
                (event.target as Element).closest('[data-draft-remove]')) {
              event.preventDefault()
            }
          }}>
            {explicitPicture && !showingPermission && (
              <small className="fs-picture-cost">{t(photoOn ? 'photoSearchCost' : 'photoOff')}</small>
            )}
            <DraftAttachments items={attachments} onRetry={retryFile} onRemove={removeFile} />
            {(voice.error || voice.status === 'failed') && (
              <div className={styles.voiceFeedback}>
                {voice.error && <p role="alert">{t(voice.error.key, voice.error.params)}</p>}
                {voice.status === 'failed' && (
                  <div className={styles.voiceRecovery}>
                    <Button size="s" onClick={() => void voice.toggle()}>
                      {t('voiceInputRetry')}
                    </Button>
                    <Button size="s" variant="outlined" onClick={cancelVoice}>{t('voiceInputDiscard')}</Button>
                  </div>
                )}
              </div>
            )}
            {(invalidAgent || (filesDisabled && attachments.length > 0)) && (
              <p className={assistantStyles.hint + ' ' + assistantStyles.toolbarNote} role="status">
                {t(
                  invalidAgent
                    ? assistantReady
                      ? 'assistantAgentMissing'
                      : 'assistantLibraryLoading'
                    : attachmentToolOff
                      ? 'agentAttachmentToolDisabled'
                      : 'assistantAttachmentsDisabled'
                )}
              </p>
            )}
          </div>
          <div
            className={styles.inputRow}
            data-testid="composer-input-row"
            onClick={(event) => {
              if (event.target === event.currentTarget) {
                textareaRef.current?.focus({ preventScroll: true })
              }
            }}
          >
            <IconButton
              size="xl"
              className={styles.attachTrigger}
              tone="primary"
              icon={attachOpen ? <IconCloseOutline16 /> : <IconAddOutline16 />}
              tooltip={
                filesDisabled
                  ? t('assistantAttachmentsDisabled')
                  : attachOpen
                    ? t('close')
                    : t('attachPanelLabel')
              }
              buttonRef={attachmentPanel.anchorRef}
              {...attachmentPanel.trigger}
              disabled={importingHistory || filesDisabled}
            />
            <div ref={textareaWrapperRef} className={styles.textareaWrapper} data-voice-active={voice.active || undefined}>
              <textarea
                ref={textareaRef}
                dir={text ? "auto" : undefined}
                className={clsx(styles.textarea, voice.active && styles.textareaHidden)}
                placeholder={t(
                  planStatus === 'awaiting-review'
                    ? 'agentPlanFeedbackPlaceholder'
                    : planStatus === 'awaiting-input'
                      ? 'agentPlanQuestionPlaceholder'
                      : 'composerMessage'
                )}
                rows={1}
                enterKeyHint={enterSends ? 'send' : 'enter'}
                // 移动端不自动聚焦，避免一打开就弹出键盘
                autoFocus={!isMobile}
                disabled={importingHistory || voice.active}
                value={text}
                onChange={(event) => setText(event.target.value)}
                onCompositionStart={() => (composing.current = true)}
                onCompositionEnd={() => (composing.current = false)}
                onMouseDown={(event) => {
                  // 首次点击时手动聚焦，避免 Safari 把整个页面滚到输入框位置。
                  if (
                    isMobile &&
                    event.button === 0 &&
                    document.activeElement !== event.currentTarget
                  ) {
                    event.preventDefault()
                    event.currentTarget.focus({ preventScroll: true })
                  }
                }}
                onKeyDown={(event) => {
                  keepLineBreak.current =
                    event.key === 'Enter' &&
                    (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey)
                  if (
                    enterSends &&
                    event.key === 'Enter' &&
                    !keepLineBreak.current &&
                    !composing.current &&
                    !event.nativeEvent.isComposing &&
                    event.nativeEvent.keyCode !== 229
                  ) {
                    event.preventDefault()
                    send()
                  }
                }}
                onKeyUp={() => (keepLineBreak.current = false)}
                onBlur={() => (keepLineBreak.current = false)}
                onPaste={(event) => {
                  const files = Array.from(event.clipboardData.files)
                  if (files.length > 0) {
                    event.preventDefault()
                    acceptFiles(files)
                  }
                }}
              />
              {voice.active && (
                <div className={styles.voiceInline}>
                  <span className={styles.voiceState} role="status">
                    {recording ? t('voiceInputRecording') : t(voice.status === 'starting'
                      ? 'voiceInputStarting'
                      : voice.limitReached ? 'voiceInputLimitTranscribing' : 'voiceInputTranscribing')}
                  </span>
                  {recording && (
                    <>
                      <span className={styles.voiceClock} aria-hidden>{voiceTime}</span>
                      <div className={styles.voiceWave}><Spectrum getAnalyser={voice.getAnalyser} /></div>
                      <button type="button" className={styles.voiceDiscard} aria-label={t('voiceInputDiscard')} onClick={cancelVoice}>
                        <IconCloseOutline16 />
                      </button>
                    </>
                  )}
                </div>
              )}
              <div ref={mirrorRef} className={styles.mirror} dir="auto" aria-hidden>
                {!voice.active && composerEditor.mirrorText}
                {'\u200b'}
              </div>
              {composerEditor.open && (
                <span className={styles.editorScrollbar} ref={composerEditor.scrollbarRef} aria-hidden="true" />
              )}
            </div>

            <div className={styles.actionColumn} data-reserve-send={
              isMobile && voiceAvailable && !voice.active && !replyStop && !composerEditor.open && !hasDraft || undefined
            }>
              {!composerEditor.open && composerEditor.overflow && !voice.active && (
                <button
                  type="button"
                  className={styles.expandButton}
                  aria-label={t('composerExpand')}
                  title={t('composerExpand')}
                  disabled={importingHistory}
                  onPointerDown={(event) => {
                    if (event.button === 0 && document.activeElement === textareaRef.current) {
                      event.preventDefault()
                    }
                  }}
                  onClick={composerEditor.expand}
                >
                  <IconExpandOutline16 />
                </button>
              )}
              <div className={styles.right}>
                {composerEditor.open && (
                  <button
                    type="button"
                    className={styles.expandButton}
                    aria-label={t('composerCollapse')}
                    title={t('composerCollapse')}
                    onPointerDown={(event) => {
                      if (event.button === 0 && document.activeElement === textareaRef.current) {
                        event.preventDefault()
                      }
                    }}
                    onClick={composerEditor.collapse}
                  >
                    <IconCollapseOutline16 />
                  </button>
                )}
                {voiceAvailable && !replyStop && !composerEditor.open && voiceControl}
                {(stopSession || !voice.active && (composerEditor.open || !isMobile || hasDraft || !voiceAvailable || queueing)) && (
                  <button
                    type="button"
                    className={styles.sendButton}
                    aria-label={stopSession ? t('chatInputStopButtonTooltip') : sendLabel}
                    title={stopSession ? undefined : sendLabel}
                    data-chat-mode-send={stopSession ? undefined : ''}
                    disabled={!stopSession && !canSend}
                    onClick={() => {
                      if (stopSession) {
                        stopReadAloud()
                        stopReply(stopSession)
                      } else {
                        send()
                      }
                    }}
                  >
                    {stopSession ? <IconStopFill16 key="stop" /> : <IconSendOutline16 key="send" />}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        accept={ACCEPT}
        onChange={(event) => acceptSelection('files', event.currentTarget)}
      />
      <input
        ref={imageInputRef}
        type="file"
        multiple
        hidden
        accept="image/*"
        onChange={(event) => acceptSelection('gallery', event.currentTarget)}
      />
      {/* 只有未实现相机插件的原生端才使用系统文件控件。 */}
      <input
        ref={cameraInputRef}
        type="file"
        hidden
        accept="image/*"
        capture="environment"
        onChange={(event) => acceptSelection('camera', event.currentTarget)}
      />
      {attachmentPanel.render(
        <>
          <button
            type="button"
            className={optionStyles.option}
            data-panel-item=""
            onClick={() => {
              attachmentPanel.close(true)
              if (checkAttachmentAccess()) {
                void capture()
              }
            }}
          >
            <IconCameraOutline16 />
            <span>{t('attachCamera')}</span>
          </button>
          <button
            type="button"
            className={optionStyles.option}
            data-panel-item=""
            onClick={() => {
              attachmentPanel.close(true)
              if (checkAttachmentAccess()) {
                logEvent('upload', 'picker.gallery.started')
                chooseAttachment(imageInputRef.current)
              }
            }}
          >
            <IconImageOutline16 />
            <span>{t('attachGallery')}</span>
          </button>
          <button
            type="button"
            className={optionStyles.option}
            data-panel-item=""
            onClick={() => {
              attachmentPanel.close(true)
              if (checkAttachmentAccess()) {
                logEvent('upload', 'picker.files.started')
                chooseAttachment(fileInputRef.current)
              }
            }}
          >
            <IconFileOutline16 />
            <span>{t('attachFiles')}</span>
          </button>
        </>
      )}
      {webcamOpen && !importingHistory && (
        <WebcamDialog
          onClose={() => setWebcamOpen(false)}
          onGallery={() => {
            if (checkAttachmentAccess()) {
              logEvent('upload', 'picker.gallery.started')
              chooseAttachment(imageInputRef.current)
            }
          }}
          onPhoto={(photo) => {
            logEvent('upload', 'picker.camera.completed', { count: 1 })
            acceptFiles([photo])
          }}
        />
      )}
      {dragging ? <DragMask /> : null}
      {voice.permissionBlocked ? (
        <Modal
          title={t('voiceInputPermissionTitle')}
          centered
          onClose={voice.dismissPermission}
          footer={
            <>
              <Button variant="outlined" data-modal-initial-focus onClick={voice.dismissPermission}>
                {t('cancel')}
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  void openAppPermissionSettings()
                  voice.dismissPermission()
                }}
              >
                {t('openSystemSettings')}
              </Button>
            </>
          }
        >
          {t('voiceInputPermissionText')}
        </Modal>
      ) : null}
    </div>
  )
}
