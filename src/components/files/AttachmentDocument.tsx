import { useRef, useState, type ComponentProps } from 'react'
import { Capacitor } from '@capacitor/core'
import { loadBackupFile } from '../../services/chat/store.js'
import type { FileAttachment } from '../../services/chat/types.js'
import { diagnosticError, logEvent } from '../../services/diagnostics/log.js'
import { saveBackup } from '../../services/saveBackup.js'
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
      const native = Capacitor.getPlatform() === 'android' || Boolean(window.freeseekOpenTaskOutput)
      const opened = native && await openTaskOriginal(file.name, blob).catch((error) => {
        logEvent('storage', 'attachment.open-failed', { fileId: file.id, ...diagnosticError(error) }, 'warn')
        return false
      })
      const original = native ? blob : blob.slice(0, blob.size, 'application/octet-stream')
      if (!opened && (await saveBackup(file.name, original, 'chat'))) {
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
