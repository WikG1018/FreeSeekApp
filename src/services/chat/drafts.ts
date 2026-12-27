import { useSettings } from '../settings.js'
import { create } from 'zustand'
import type { TranslationMessage } from '../../i18n/index.js'
import { createId } from '../../utils/id.js'
import {
  cancelUpload,
  markAttachmentLocal,
  localPdfRef,
  isImage,
  resolveMimeType,
  uploadAttachment,
  validateFiles,
  type UploadTask,
} from '../attachments.js'
import type { PendingSend, PendingSendRecord } from './pendingSend.js'
import type { FileAttachment } from './types.js'
import { diagnosticError, logEvent } from '../diagnostics/log.js'
import { useProviders, type ModelSelection } from '../providers.js'

export type DraftAttachment = {
  /** 本地标识，也是 IndexedDB 原件与上传任务的 key */
  id: string
  file: File
  isImage: boolean
  originalImage?: File
  cropBox?: import('../api/pictureMedia.js').CropBox
}

type PendingEdit = { id: string; base: string; originals: string[] }
type Draft = { text: string; attachments: DraftAttachment[]; pendingEdit?: PendingEdit }

export const EMPTY_DRAFT: Draft = { text: '', attachments: [] }

const DRAFT_TEXT_KEY = 'freeseek:draft-texts'
const DRAFT_TEXT_PREFIX = DRAFT_TEXT_KEY + ':'
const DRAFT_CLEAR_KEY = 'freeseek:drafts-cleared-at'
type DraftText = {
  text: string
  editedAt: number
  pending?: PendingEdit & { kept: string[] }
}
const restoredEdits = new Map<string, DraftText>()
type DraftEdit = DraftText & { baseText: string }
const draftTextKey = (id: string | null) => DRAFT_TEXT_PREFIX + JSON.stringify(id)
const draftClock = () => Number.isFinite(performance.timeOrigin) ? performance.timeOrigin + performance.now() : Date.now()

const parseDraftJson = (value: string | null): unknown => {
  try {
    return value === null ? undefined : JSON.parse(value)
  } catch {
    return undefined
  }
}

const decodeDraftText = (value: string | null): DraftText | undefined => {
  const record = parseDraftJson(value) as Partial<DraftText> | undefined
  return record && typeof record.text === 'string' && typeof record.editedAt === 'number' &&
    Number.isFinite(record.editedAt)
    ? { text: record.text, editedAt: record.editedAt, pending: record.pending }
    : undefined
}

const draftClearTime = () => Number(localStorage.getItem(DRAFT_CLEAR_KEY)) || 0

const restoreDraftTexts = () => {
  const drafts = new Map<string | null, Draft>()
  try {
    const cleared = draftClearTime()
    const legacy = parseDraftJson(localStorage.getItem(DRAFT_TEXT_KEY))
    if (!cleared && Array.isArray(legacy)) {
      for (const entry of legacy) {
        if (Array.isArray(entry) && (entry[0] === null || typeof entry[0] === 'string') &&
          typeof entry[1] === 'string' && entry[1]) {
          drafts.set(entry[0], { text: entry[1], attachments: [] })
        }
      }
    }
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (!key?.startsWith(DRAFT_TEXT_PREFIX)) {
        continue
      }
      const id = parseDraftJson(key.slice(DRAFT_TEXT_PREFIX.length))
      if (id !== null && typeof id !== 'string') {
        continue
      }
      const record = decodeDraftText(localStorage.getItem(key))
      if (record && record.editedAt > cleared) {
        if (record.pending && id !== null) {
          // Never treat an edit as a new, independently sendable message.
          drafts.delete(id)
          restoredEdits.set(id, record)
        } else if (record.text) {
          drafts.set(id, { text: record.text, attachments: [] })
        } else {
          drafts.delete(id)
        }
      }
    }
  } catch {
    // Saved drafts are optional when the WebView's storage is unavailable.
  }
  return drafts
}

/** 文字草稿恢复到原会话；附件仍由页面内存与上传任务持有。 */
export const useDrafts = create<{ drafts: Map<string | null, Draft>; editedId?: string | null }>(() => ({
  drafts: restoreDraftTexts(),
}))
const draftEdits = new Map<string | null, DraftEdit>()
let saveTimer: ReturnType<typeof setTimeout> | undefined
export const flushDraftTexts = () => {
  clearTimeout(saveTimer)
  saveTimer = undefined
  if (!draftEdits.size) {
    return
  }
  let cleared: number
  try {
    cleared = draftClearTime()
  } catch (error) {
    logEvent('storage', 'drafts.save-failed', diagnosticError(error), 'warn')
    return
  }
  for (const [id, edit] of draftEdits) {
    try {
      const key = draftTextKey(id)
      const saved = decodeDraftText(localStorage.getItem(key))
      // Compare edit times, independent of which window was closed first.
      if (edit.editedAt > cleared && (!saved || saved.editedAt <= edit.editedAt) &&
        (edit.text || edit.pending || !saved || saved.text === edit.baseText)) {
        const { text, editedAt, pending } = edit
        localStorage.setItem(key, JSON.stringify({ text, editedAt, pending }))
      }
      draftEdits.delete(id)
    } catch (error) {
      // A large draft can exceed the quota while smaller edits and clears still fit.
      // Keep only the failed write pending, with its original conflict timestamp.
      logEvent('storage', 'drafts.save-failed', diagnosticError(error), 'warn')
    }
  }
}

/** Only sent or queued originals are durable. Draft files live in the renderer. */
export const draftExitRisk = () => {
  flushDraftTexts()
  if (draftEdits.size) {return 'draft-unsaved' as const}
  for (const draft of useDrafts.getState().drafts.values()) {
    if (draft.attachments.some(file => !draft.pendingEdit?.originals.includes(file.id))) {
      return 'draft-attachments' as const
    }
  }
  return undefined
}

useDrafts.subscribe(({ drafts, editedId }, previous) => {
  // A keystroke changes one conversation. Only clearing all drafts needs a full pass.
  // null identifies the new-chat editor, so only undefined denotes a bulk change.
  for (const id of editedId === undefined ? previous.drafts.keys() : [editedId]) {
    const old = previous.drafts.get(id)
    const current = drafts.get(id)
    const before = old?.text ?? ''
    const text = current?.text ?? ''
    const edit = current?.pendingEdit
    if (before !== text || old?.pendingEdit !== edit || (edit && old?.attachments !== current?.attachments)) {
      const kept = edit && current.attachments.map(file => file.id).filter(id => edit.originals.includes(id))
      const unchanged = edit && text === edit.base && kept?.length === edit.originals.length
      // Opening the editor alone does not create a second copy of the queued item.
      if (unchanged && !old?.pendingEdit) { continue }
      if (id !== null) { restoredEdits.delete(id) }
      draftEdits.set(id, {
        text: unchanged ? '' : text, editedAt: draftClock(), baseText: draftEdits.get(id)?.baseText ?? before,
        pending: edit && kept && !unchanged ? { ...edit, kept } : undefined,
      })
    }
  }
  if (draftEdits.size) {
    clearTimeout(saveTimer)
    saveTimer = setTimeout(flushDraftTexts, 300)
  }
})
window.addEventListener('pagehide', flushDraftTexts)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    flushDraftTexts()
  }
})

export const getDraft = (sessionId: string | null): Draft =>
  useDrafts.getState().drafts.get(sessionId) ?? EMPTY_DRAFT

const updateDraft = (sessionId: string | null, update: (draft: Draft) => Draft) =>
  useDrafts.setState((state) => {
    const draft = update(state.drafts.get(sessionId) ?? EMPTY_DRAFT)
    const drafts = new Map(state.drafts)
    if (draft.pendingEdit || draft.text || draft.attachments.length > 0) {
      drafts.set(sessionId, draft)
    } else {
      drafts.delete(sessionId)
    }
    return { drafts, editedId: sessionId }
  })

export const setDraftText = (sessionId: string | null, text: string) =>
  updateDraft(sessionId, (draft) => ({ ...draft, text }))

type DraftRoute = { selection: ModelSelection; deferUpload: boolean }

const upload = (attachment: DraftAttachment, apiKey: string, local: boolean) => {
  if (local || attachment.isImage) {
    markAttachmentLocal(attachment.id)
    return
  }
  // 上传任务负责记录错误，输入框的附件卡片展示失败及重试入口。
  void uploadAttachment(
    apiKey,
    attachment.id,
    attachment.file,
    attachment.file.name,
    attachment.isImage
  ).catch(() => {})
}

/** 整批校验通过后才创建预览和开始上传。 */
export const addDraftFiles = (
  sessionId: string | null,
  files: File[],
  apiKey: string,
  route?: DraftRoute
): TranslationMessage | null => {
  if (files.length === 0) {
    return null
  }
  const error = validateFiles(files, getDraft(sessionId).attachments.length)
  if (error) {
    logEvent(
      'upload',
      'attachments.rejected',
      { sessionId, count: files.length, localKey: error.key },
      'warn'
    )
    return error
  }
  const selection = route?.selection ?? useProviders.getState().selection
  const local = Boolean(route?.deferUpload || selection.providerId !== 'deepseek')
  if (
    selection.providerId === 'deepseek' &&
    selection.model === 'deepseek-v4-pro' &&
    !useSettings.getState().proSearchOn &&
    files.some((file) => isImage(resolveMimeType(file)))
  ) {
    logEvent(
      'upload',
      'attachments.rejected',
      { sessionId, count: files.length, localKey: 'providerProNoImages' },
      'warn'
    )
    return { key: 'providerProNoImages' }
  }
  const added = files.map((file): DraftAttachment => {
    const image = isImage(resolveMimeType(file))
    return {
      id: createId(),
      file,
      isImage: image,
    }
  })
  updateDraft(sessionId, (draft) => ({ ...draft, attachments: [...draft.attachments, ...added] }))
  logEvent('upload', 'attachments.added', {
    sessionId,
    count: added.length,
    imageCount: added.filter((attachment) => attachment.isImage).length,
    bytes: files.reduce((total, file) => total + file.size, 0),
    local,
  })
  added.forEach((attachment) => upload(attachment, apiKey, local))
  return null
}

export const retryDraftAttachment = (
  sessionId: string | null,
  attachmentId: string,
  apiKey: string,
  deferUpload = false
) => {
  const attachment = getDraft(sessionId).attachments.find((item) => item.id === attachmentId)
  if (attachment) {
    logEvent('upload', 'attachment.retry-requested', { sessionId, fileId: attachmentId })
    upload(
      attachment,
      apiKey,
      deferUpload || useProviders.getState().selection.providerId !== 'deepseek'
    )
  }
}

/** 发送和提交共用规则。照片在本地就绪，其他附件按连接要求完成上传。 */
export const prepareDraftMessage = (
  draft: Draft,
  tasks: Record<string, UploadTask>,
  route?: DraftRoute
) => {
  const text = draft.text.trim()
  if (!text && draft.attachments.length === 0) {
    return null
  }
  const local = (route?.selection ?? useProviders.getState().selection).providerId !== 'deepseek'
  const files: (FileAttachment & { blob: Blob })[] = []
  for (const attachment of draft.attachments) {
    const task = tasks[attachment.id]
    if (!local && !route?.deferUpload && (task?.status !== 'done' || !task.serverId)) {
      return null
    }
    files.push({
      id: attachment.id,
      serverId:
        !local && task?.status === 'done' && (!task.serverId.startsWith('local:') ||
          task.serverId === localPdfRef(attachment.id))
          ? task.serverId
          : null,
      name: attachment.file.name,
      size: attachment.file.size,
      isImage: attachment.isImage,
      mimeType: resolveMimeType(attachment.file),
      blob: attachment.file,
    })
  }
  return { text, files }
}

export const replaceDraftImage = (id: string, file?: File, cropBox?: DraftAttachment['cropBox']) => {
  const pair = [...useDrafts.getState().drafts].find(([, d]) =>
    d.attachments.some((a) => a.id === id && a.isImage)
  )
  if (!pair) {
    return false
  }
  const [sessionId, draft] = pair
  const old = draft.attachments.find((a) => a.id === id)
  if (!old) {
    return false
  }
  const original = old.originalImage ?? old.file
  const next = {
    id: createId(),
    file: file ?? original,
    originalImage: file ? original : undefined,
    cropBox: file ? cropBox : undefined,
    isImage: true,
  }
  markAttachmentLocal(next.id)
  updateDraft(sessionId, (d) => ({
    ...d,
    attachments: d.attachments.map((a) => (a.id === id ? next : a)),
  }))
  cancelUpload(id)
  return true
}

export const removeDraftAttachment = (sessionId: string | null, attachmentId: string) => {
  const attachment = getDraft(sessionId).attachments.find((item) => item.id === attachmentId)
  if (!attachment) {
    return
  }
  cancelUpload(attachment.id)
  logEvent('upload', 'attachment.removed', { sessionId, fileId: attachmentId })
  updateDraft(sessionId, (draft) => ({
    ...draft,
    attachments: draft.attachments.filter((item) => item.id !== attachmentId),
  }))
}

/** 发送成功后原件与 serverId 已交给会话，释放预览但保留上传完成态。 */
export const clearSentDraft = (sessionId: string | null) => {
  updateDraft(sessionId, () => EMPTY_DRAFT)
  flushDraftTexts()
}

/** Open a saved pending message for editing without uploading its attachments. */
export const editPendingDraft = (
  sessionId: string,
  item: PendingSend,
  originals: ReadonlyMap<string, Blob>,
  restored?: DraftText
) => {
  const draft = getDraft(sessionId)
  if (draft.text.trim() || draft.attachments.length) {
    return false
  }
  const files = restored?.pending
    ? item.files.filter(f => restored.pending?.kept.includes(f.id)) : item.files
  const attachments = files.map(({ id, name, mimeType, isImage }) => {
    const blob = originals.get(id)
    if (!blob) {
      throw new Error('Missing pending attachment')
    }
    const file = new File([blob], name, { type: mimeType })
    markAttachmentLocal(id)
    return { id, file, isImage }
  })
  updateDraft(sessionId, () => ({
    text: restored?.text ?? item.text, attachments,
    pendingEdit: { id: item.id, base: item.text, originals: item.files.map(f => f.id) },
  }))
  return true
}

// A different session, a refreshed queue item, or saved edits in another
// window must never inherit this unfinished revision.
export const pendingDraftToRestore = (record: PendingSendRecord) => {
  const draft = restoredEdits.get(record.sessionId)
  const edit = draft?.pending
  if (!draft || !edit || !Array.isArray(edit.kept) || !Array.isArray(edit.originals)) { return }
  const item = record.items.find(i => i.id === edit.id)
  if (!item || item.text !== edit.base || item.files.length !== edit.originals.length ||
    !item.files.every((file, index) => file.id === edit.originals[index])) { return }
  return { item, draft }
}

/** The saved item owns this snapshot. Keep edits or new attachments added while it was being saved. */
export const clearQueuedDraft = (sessionId: string, captured: Draft) => {
  const files = new Set(captured.attachments)
  updateDraft(sessionId, (current) => ({
    text: current.text === captured.text ? '' : current.text,
    attachments: current.attachments.filter((attachment) => {
      if (!files.has(attachment)) {
        return true
      }
      cancelUpload(attachment.id)
      return false
    }),
  }))
  flushDraftTexts()
}

// Question replies are short-lived and must never be submitted as chat drafts.
// Keep only the current pending question for a session, in memory only.
export type QuestionDraft = {
  id: string
  writing: boolean
  selection: string[]
  text: string
  cursor?: [number, number, HTMLTextAreaElement['selectionDirection']]
  choiceTop?: number
  editTop?: number
}
export const questionDrafts = new Map<string, QuestionDraft>()

/** 删除会话或替换历史成功后，释放尚未发送的草稿及上传任务。 */
export const clearDraft = (sessionId: string | null) => {
  if (sessionId) { restoredEdits.delete(sessionId); questionDrafts.delete(sessionId) }
  getDraft(sessionId).attachments.forEach((attachment) => cancelUpload(attachment.id))
  updateDraft(sessionId, () => EMPTY_DRAFT)
  flushDraftTexts()
}

export const clearAllDrafts = () => {
  questionDrafts.clear()
  restoredEdits.clear()
  for (const draft of useDrafts.getState().drafts.values()) {
    draft.attachments.forEach((attachment) => cancelUpload(attachment.id))
  }
  useDrafts.setState({ drafts: new Map(), editedId: undefined })
  try {
    localStorage.setItem(DRAFT_CLEAR_KEY, String(draftClock()))
    draftEdits.clear()
    clearTimeout(saveTimer)
    saveTimer = undefined
    localStorage.removeItem(DRAFT_TEXT_KEY)
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i)
      if (key?.startsWith(DRAFT_TEXT_PREFIX)) {
        localStorage.removeItem(key)
      }
    }
  } catch (error) {
    logEvent('storage', 'drafts.save-failed', diagnosticError(error), 'warn')
  }
}

useProviders.subscribe((state, previous) => {
  if (
    state.selection.providerId !== previous.selection.providerId &&
    state.selection.providerId !== 'deepseek'
  ) {
    for (const draft of useDrafts.getState().drafts.values()) {
      for (const attachment of draft.attachments) {
        markAttachmentLocal(attachment.id)
      }
    }
  }
})
