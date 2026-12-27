import clsx from 'clsx'
import { useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { useUploads } from '../../services/attachments.js'
import { useAttachmentImage } from '../files/useAttachmentImage.js'
import type { FileAttachment } from '../../services/chat/types.js'
import { AttachmentDocument } from '../files/AttachmentDocument.js'
import { logEvent } from '../../services/diagnostics/log.js'
import { IconPhotoErrorFill20, IconRefreshOutline16 } from '../base/icons.js'
import { Tooltip } from '../base/Tooltip.js'
import { showImageViewer } from './imageViewerState.js'
import styles from './MessageFile.module.css'

/** 历史或失效附件的补传状态：只在还没有 serverId 时显示 */
const useUploadState = (file: FileAttachment) =>
  useUploads((state) => {
    if (file.serverId) {
      return null
    }
    const task = state.tasks[file.id]
    return task?.status === 'uploading' || task?.status === 'error' ? task : null
  })

/**
 * 消息里的附件：
 * - 图片：纯图片显示 120×120 缩略图，与文件混排时为 64×64；上传中显示 loading 蒙层，
 *   上传失败显示品牌色描边 + 中心重试图标（可重试）或 photo-error 图标（不可重试）。
 * - 文件：显示文件卡片。
 */
export const MessageFile = ({
  file,
  onRetry,
  sessionId,
  createdAt,
  lazy = false,
}: {
  file: FileAttachment
  sessionId: string
  createdAt: number
  /** 本条消息补传失败且可重试时提供 */
  onRetry: (() => void) | null
  /** 附件还没进入视口附近：暂不读取原件，滚动到时再加载 */
  lazy?: boolean
}) => {
  const t = useTranslate()
  const url = useAttachmentImage(file.id, file.name, file.isImage, lazy)
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null)
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const upload = useUploadState(file)
  const uploading = upload?.status === 'uploading'
  const failed = upload?.status === 'error'
  const retryable = failed && upload.retryable
  const errorText = failed ? t(upload.error.key, upload.error.params) : undefined

  const retry = retryable ? onRetry : null
  if (file.isImage && url !== null && (!url || failedUrl !== url || failed || uploading)) {
    const preview = url ? (
      failedUrl === url ? (
        <span className={styles.failedIcon} role="img" aria-label={file.name}>
          <IconPhotoErrorFill20 />
        </span>
      ) : (
        <img
          src={url}
          alt={file.name}
          onLoad={() => setLoadedUrl(url)}
          onError={() => {
            logEvent(
              'ui',
              'attachment.preview.decode-failed',
              { fileId: file.id, bytes: file.size },
              'warn'
            )
            setFailedUrl(url)
          }}
        />
      )
    ) : null

    // 上传中：本地原件已在 IndexedDB，先垫在蒙层下显示，避免只有一块灰色占位
    if (uploading) {
      return (
        <div className={clsx(styles.image, styles.imageThumb)} title={file.name}>
          {preview}
          <div className={styles.overlay}>
            <span className={styles.spinner} />
          </div>
        </div>
      )
    }

    // 「上传失败」只显示状态，其余原因写在图片底部的渐变上
    const reason =
      errorText && errorText !== t('uploadFileStatusFailed') ? (
        <span className={styles.reason}>{errorText}</span>
      ) : null

    // 上传失败不可重试：保留缩略图，底部渐变显示原因
    if (failed && !retry) {
      return (
        <div
          className={clsx(styles.image, styles.imageThumb)}
          title={errorText}
          aria-label={errorText}
        >
          {preview ?? (
            <span className={styles.failedIcon}>
              <IconPhotoErrorFill20 />
            </span>
          )}
          {reason}
        </div>
      )
    }

    // 上传失败可重试：缩略图 + 红色描边 + 蒙层重试图标，原因在底部
    if (failed && retry) {
      const retryLabel = t('uploadRetry', { message: errorText ?? t('uploadFileStatusFailed') })
      return (
        <Tooltip content={retryLabel}>
          <button
            type="button"
            className={clsx(styles.image, styles.imageThumb, styles.retryImage)}
            aria-label={retryLabel}
            onClick={retry}
          >
            {preview}
            <div className={clsx(styles.overlay, styles.retryOverlay)}>
              <IconRefreshOutline16 />
            </div>
            {reason}
          </button>
        </Tooltip>
      )
    }

    if (!url || failedUrl === url) {
      return <div className={styles.image}>{preview}</div>
    }

    // Stay in the chat document. Android WebView may open a new-window link in the same window.
    return (
      <button
        type="button"
        className={clsx(styles.image, styles.imageThumb, styles.previewTrigger)}
        aria-label={t('messageImageOpen', { name: file.name })}
        aria-haspopup="dialog"
        disabled={loadedUrl !== url}
        title={file.name}
        onClick={(event) =>
          showImageViewer(url, file.name, event.currentTarget, { fileId: file.id, sessionId })
        }
      >
        {preview}
      </button>
    )
  }

  return (
    <AttachmentDocument
      file={file}
      sessionId={sessionId}
      createdAt={createdAt}
      status={uploading ? 'uploading' : failed ? 'error' : 'done'}
      error={errorText}
      onRetry={retry ?? undefined}
      progress={upload?.status === 'uploading' ? upload.progress : undefined}
      processing={upload?.status === 'uploading' && upload.processing}
    />
  )
}
