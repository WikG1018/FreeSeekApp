import clsx from 'clsx'
import { Capacitor } from '@capacitor/core'
import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { useUploads } from '../../services/attachments.js'
import { loadFile } from '../../services/chat/db.js'
import type { FileAttachment } from '../../services/chat/types.js'
import { isWindowsDesktop } from '../../services/api/windowsTransport.js'
import { saveBackup } from '../../services/saveBackup.js'
import { taskFileKind } from '../../services/tasks/artifacts.js'
import { openTaskOriginal, type SessionArtifact } from '../../services/tasks/sessionArtifacts.js'
import { ArtifactPreview } from '../session/SessionArtifacts.js'
import { diagnosticError, logEvent } from '../../services/diagnostics/log.js'
import { IconPhotoErrorFill20, IconRefreshOutline16 } from '../base/icons.js'
import { Tooltip } from '../base/Tooltip.js'
import { showToast } from '../base/toastState.js'
import { FileCard } from '../files/FileCard.js'
import { releaseMessageFileUrl, showImageViewer } from './imageViewerState.js'
import styles from './MessageFile.module.css'

/** 原件从 IndexedDB 读出并生成本地地址；undefined 表示加载中，null 表示原件缺失。 */
const useFileUrl = (id: string, lazy: boolean) => {
  const [fileUrl, setFileUrl] = useState<{ id: string; url: string | null } | null>(null)
  useEffect(() => {
    // 还没滚动到附件附近：先不读原件，避免整屏附件同时解码撑爆内存。
    if (lazy) {
      return
    }
    let objectUrl: string | null = null
    let cancelled = false
    void loadFile(id)
      .then((blob) => {
        if (!cancelled) {
          objectUrl = blob ? URL.createObjectURL(blob) : null
          if (!blob) {
            logEvent('storage', 'attachment.preview.missing', { fileId: id })
          }
          setFileUrl({ id, url: objectUrl })
        }
      })
      .catch((error) => {
        if (!cancelled) {
          logEvent('storage', 'attachment.preview.read-failed', diagnosticError(error), 'warn')
          setFileUrl({ id, url: null })
        }
      })
    return () => {
      cancelled = true
      if (objectUrl) {
        releaseMessageFileUrl(objectUrl)
      }
    }
  }, [id, lazy])
  return fileUrl?.id === id ? fileUrl.url : undefined
}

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
  const url = useFileUrl(file.id, lazy)
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null)
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const [document, setDocument] = useState<SessionArtifact>()
  const opening = useRef(false)
  const upload = useUploadState(file)
  const uploading = upload?.status === 'uploading'
  const failed = upload?.status === 'error'
  const retryable = failed && upload.retryable
  const errorText = failed ? t(upload.error.key, upload.error.params) : undefined

  const retry = retryable ? onRetry : null
  const openFile = async () => {
    const kind = taskFileKind(file.name)
    if (kind && ['docx', 'xlsx', 'pptx', 'pdf', 'txt', 'md', 'csv', 'json'].includes(kind)) {
      setDocument({ ...file, createdAt })
      return
    }
    if (Capacitor.getPlatform() !== 'android' && !isWindowsDesktop()) {
      if (url) {
        window.open(url, '_blank', 'noopener,noreferrer')
      }
      return
    }
    if (opening.current) {
      return
    }
    opening.current = true
    try {
      const blob = await loadFile(file.id)
      if (!blob) {
        showToast({ key: 'taskFileMissing' })
        return
      }
      const opened = await openTaskOriginal(file.name, blob).catch((error) => {
        logEvent('storage', 'attachment.open-failed', { fileId: file.id, ...diagnosticError(error) }, 'warn')
        return false
      })
      if (!opened && (await saveBackup(file.name, blob, 'chat'))) {
        showToast({ key: 'taskOutputSaved' })
      }
    } catch (error) {
      logEvent('storage', 'attachment.open-or-save-failed', { fileId: file.id, ...diagnosticError(error) }, 'warn')
      showToast({ key: 'taskOutputSaveFailed' })
    } finally {
      opening.current = false
    }
  }

  if (file.isImage && url !== null) {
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
        onClick={(event) => showImageViewer(url, file.name, event.currentTarget)}
      >
        {preview}
      </button>
    )
  }

  return (
    <>
      <FileCard
        name={file.name}
        size={file.size}
        status={uploading ? 'uploading' : failed ? 'error' : 'done'}
        error={errorText}
        onRetry={retry ?? undefined}
        onOpen={url && !upload ? () => void openFile() : undefined}
        progress={upload?.status === 'uploading' ? upload.progress : undefined}
        processing={upload?.status === 'uploading' && upload.processing}
      />
      {document && (
        <ArtifactPreview
          file={document}
          sessionId={sessionId}
          close={() => setDocument(undefined)}
        />
      )}
    </>
  )
}
