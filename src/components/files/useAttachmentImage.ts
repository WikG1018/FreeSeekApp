import { useEffect, useState } from 'react'
import { previewImageType } from '../../services/attachments.js'
import { loadFile } from '../../services/chat/db.js'
import { diagnosticError, logEvent } from '../../services/diagnostics/log.js'
import { releaseMessageFileUrl } from '../messages/imageViewerState.js'

/** 缩略图只解码允许的图片类型。非图片按需打开，离开视口时释放地址。 */
export const useAttachmentImage = (
  id: string, name: string, enabled: boolean, lazy: boolean, draft?: File
) => {
  const type = enabled ? previewImageType(name) : undefined
  const [state, setState] = useState<{ id: string; draft?: File; url: string | null }>()
  useEffect(() => {
    if (!type || lazy) {
      setState(undefined)
      return
    }
    let url: string | undefined
    let active = true
    void (async () => {
      try {
        const blob = draft ?? await loadFile(id)
        if (!active) {
          return
        }
        if (blob) {
          url = URL.createObjectURL(blob.slice(0, blob.size, type))
        } else {
          logEvent('storage', 'attachment.preview.missing', { fileId: id })
        }
      } catch (error) {
        logEvent('storage', 'attachment.preview.read-failed', diagnosticError(error), 'warn')
      }
      if (active) {
        setState({ id, draft, url: url ?? null })
      }
    })()
    return () => {
      active = false
      if (url) {
        releaseMessageFileUrl(url)
      }
    }
  }, [id, draft, type, lazy])
  if (!type) {
    return null
  }
  return !lazy && state?.id === id && state.draft === draft ? state.url : undefined
}
