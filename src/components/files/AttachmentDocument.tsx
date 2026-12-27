import { useRef, useState, type ComponentProps } from 'react'
import { Capacitor } from '@capacitor/core'
import { loadBackupFile } from '../../services/chat/store.js'
import type { FileAttachment } from '../../services/chat/types.js'
import { diagnosticError, logEvent } from '../../services/diagnostics/log.js'
import { ACCEPT_FILE_EXTS } from '../../services/uploadExts.js'
import { saveBackup, saveHistoryArchive } from '../../services/saveBackup.js'
import { taskFileKind } from '../../services/tasks/artifacts.js'
import { openTaskOriginal, type SessionArtifact } from '../../services/tasks/sessionArtifacts.js'
import { ArtifactPreview } from '../session/SessionArtifacts.js'
import { showToast } from '../base/toastState.js'
import { FileCard } from './FileCard.js'

type Props = Omit<ComponentProps<typeof FileCard>, 'name' | 'size' | 'onOpen'> & {
  file: FileAttachment
  draft?: File
  sessionId: string | null
  createdAt: number
}

/** 两种入口共用阅读器。草稿直接读 File，不创建临时消息，也不依赖上传结果。 */
export const AttachmentDocument = ({ file, draft, sessionId, createdAt, ...card }: Props) => {
  const [document, setDocument] = useState<SessionArtifact>()
  const opening = useRef(false)
  const openFile = async () => {
    if (opening.current) {
      return
    }
    const kind = taskFileKind(file.name)
    if (kind && ['docx', 'xlsx', 'pptx', 'pdf', 'txt', 'md', 'csv', 'json'].includes(kind)) {
      setDocument({ ...file, createdAt })
      return
    }
    opening.current = true
    try {
      const blob = draft ?? await loadBackupFile(file.id)
      if (!blob) {
        showToast({ key: 'taskFileMissing' })
        return
      }
      // 网页端只下载原件，禁止在应用同源窗口直接打开不受信任的 HTML、SVG 等内容。
      const android = Capacitor.getPlatform() === 'android'
      const native = android || Boolean(window.freeseekOpenTaskOutput)
      const ext = file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase()
      const canSaveOriginal = ACCEPT_FILE_EXTS.includes(ext)
      // Preserve uploaded scripts without opening them or creating a runnable file in Downloads.
      if (android && canSaveOriginal && /^(bat|cmd|com|ps1|vbs)$/.test(ext)) {
        const name = file.name.replace(/[\p{Cc}/\\<>:"|?*\u202a-\u202e\u2066-\u2069]/gu, '_')
        if (await saveHistoryArchive(name + '.zip', [{ name, source: blob }])) {
          showToast({ key: 'attachmentArchived' })
        }
        return
      }
      const opened = native && await openTaskOriginal(file.name, blob).catch((error) => {
        logEvent('storage', 'attachment.open-failed', { fileId: file.id, ...diagnosticError(error) }, 'warn')
        return false
      })
      const original = native ? blob : blob.slice(0, blob.size, 'application/octet-stream')
      if (!opened && (await saveBackup(file.name, original, 'chat', canSaveOriginal))) {
        showToast({ key: 'taskOutputSaved' })
      }
    } catch (error) {
      logEvent('storage', 'attachment.open-or-save-failed', { fileId: file.id, ...diagnosticError(error) }, 'warn')
      showToast({ key: 'taskOutputSaveFailed' })
    } finally {
      opening.current = false
    }
  }

  return (
    <>
      <FileCard {...card} name={file.name} size={file.size} onOpen={() => void openFile()} />
      {document && (
        <ArtifactPreview file={document} sessionId={sessionId} draft={draft} close={() => setDocument(undefined)} />
      )}
    </>
  )
}
