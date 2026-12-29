import { displayLocale } from '../../i18n/numbers.js'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslate, type TranslationMessage } from '../../i18n/index.js'
import { formatSize } from '../../services/attachments.js'
import { addDraftFiles } from '../../services/chat/drafts.js'
import { useProviders } from '../../services/providers.js'
import { showToast } from '../base/toastState.js'
import { loadBackupFile, useChatStore } from '../../services/chat/store.js'
import { fileDigest, validOfficeReceipt, type OfficeSource } from '../../services/tasks/officeReceipt.js'
import { allSessionMessages } from '../../services/chat/sessionData.js'
import { diagnosticError, logEvent } from '../../services/diagnostics/log.js'
import { saveBackup } from '../../services/saveBackup.js'
import { useSettings } from '../../services/settings.js'
import { taskFileKind, taskFileLabel } from '../../services/tasks/artifacts.js'
import { DocumentPreviewError } from '../../services/tasks/documentPreview.js'
import type { ArtifactReading } from '../../services/tasks/preview.js'
import {
  openTaskOriginal,
  shareTaskOutput,
  type SessionArtifact,
} from '../../services/tasks/sessionArtifacts.js'
import { Button } from '../base/Button.js'
import {
  IconChevronLeftOutline16,
  IconDownloadOutline16,
  IconEllipsisOutline16,
  IconFileOutline16,
  IconSearchOutline16,
  IconShareOutline16,
} from '../base/icons.js'
import { Modal, closeTopModal } from '../base/Modal.js'
import { useOptionPanel } from '../base/OptionPanel.js'
import optionStyles from '../base/OptionPanel.module.css'
import { ArtifactReader } from './ArtifactReader.js'
import { useChatMode, useSessionAgent } from './SessionAssistant.js'
import styles from './SessionArtifacts.module.css'

/** Preserve the revision and extension when the file name is too long for the row. */
export const ArtifactName = ({ name, heading }: { name: string; heading?: boolean }) => {
  const ending = /(?:[_ -]v\d+(?:\.\d+){0,2})?\.[a-z0-9]{1,8}$/i.exec(name)
  const split = ending && ending.index > 0 ? ending.index : name.length
  return (
    <strong
      className={styles.fileName}
      title={name}
      tabIndex={heading ? -1 : undefined}
      data-modal-initial-focus={heading ? '' : undefined}
    >
      <span>{name.slice(0, split)}</span>
      {split < name.length && <span>{name.slice(split)}</span>}
    </strong>
  )
}

export const ArtifactMeta = ({ file }: { file: SessionArtifact }) => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const date = new Date(file.createdAt)
  const today = new Date()
  const dateTime = Number.isFinite(date.getTime()) ? date.toISOString() : undefined
  const displayTime =
    dateTime &&
    date.toLocaleString(
      locale,
      date.toDateString() === today.toDateString()
        ? { hour: '2-digit', minute: '2-digit' }
        : {
            month: 'numeric',
            day: 'numeric',
            ...(date.getFullYear() !== today.getFullYear() && { year: 'numeric' }),
          }
    )
  return (
    <span className={styles.meta} data-time={displayTime ? '' : undefined}>
      {file.round && (
        <span className={styles.round}>{t('agentConversationRound', { round: file.round })}</span>
      )}
      <span>{taskFileLabel(file.name)}</span>
      <span>{Math.max(1, Math.ceil(file.size / 1024))} KB</span>
      {displayTime && (
        <time dateTime={dateTime} title={date.toLocaleString(locale)}>
          {displayTime}
        </time>
      )}
    </span>
  )
}

export const ArtifactPreview = ({
  file,
  sessionId,
  draft,
  back,
  close,
  location,
  showEvidence = false,
  openPageFromChat = false,
}: {
  file: SessionArtifact
  sessionId: string | null
  draft?: File
  back?: () => void
  close: () => void
  location?: OfficeSource
  showEvidence?: boolean
  openPageFromChat?: boolean
}) => {
  const t = useTranslate()
  const [revision, setRevision] = useState(0)
  const [blob, setBlob] = useState<Blob>()
  const [preview, setPreview] = useState<ArtifactReading>()
  const [loading, setLoading] = useState(true)
  const [textOnly, setTextOnly] = useState(false)
  const hasTextMode = taskFileKind(file.name) === 'docx'
  const [readError, setReadError] = useState<TranslationMessage['key']>()
  const [original, setOriginal] = useState<{ file: SessionArtifact; location: OfficeSource }>()
  const [verifiedOutput, setVerifiedOutput] = useState(false)
  const receipt = validOfficeReceipt(file.officeReceipt) && verifiedOutput ? file.officeReceipt : undefined
  const evidencePanel = useOptionPanel(t('agentCheckEvidence'), { kind: 'details', align: 'end', initiallyOpen: showEvidence })
  const showOriginal = (source: OfficeSource) => {
    if (!sessionId) {
      return
    }
    const session = useChatStore.getState().sessionCache[sessionId]
    const messages = session && allSessionMessages(session)
    const tree = new Map(messages?.map((m, i) => [m.id, { m, parent: m.parentId === undefined ? messages[i-1]?.id : m.parentId }]))
    let node = [...tree.values()].find(({ m }) => m.role === 'assistant' && m.task?.artifacts.some(a => a.id === file.id))
    const visited = new Set<string>()
    while (node && !visited.has(node.m.id)) {
      visited.add(node.m.id)
      const input = node.m.role === 'user' && node.m.files.find(f => f.id === source.fileId && f.name === source.name)
      if (input) {
        evidencePanel.close()
        setOriginal({ file: { ...input, createdAt: node.m.createdAt }, location: source })
        return
      }
      node = node.parent ? tree.get(node.parent) : undefined
    }
    setNotice({ key: 'agentOriginalFileUnavailable', error: true })
  }
  const [pending, setPending] = useState<'save' | 'share' | 'open'>()
  const lock = useRef(false)
  const [notice, setNotice] = useState<TranslationMessage & { error?: boolean }>()
  const agent = useSessionAgent(sessionId)
  const mode = useChatMode(sessionId)
  const attachmentsAllowed = useSettings((state) => mode !== 'agent' || state.agentTools.attachment)
  const actions = useOptionPanel(t('more'), {
    kind: 'compact-choices',
    align: 'end',
    disabled: !!pending,
  })

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let closeDocument: (() => void) | undefined
    setPreview(undefined)
    setBlob(undefined)
    setVerifiedOutput(false)
    setReadError(undefined)
    setLoading(true)
    void (async () => {
      let hasFile = false
      try {
        const next = draft ?? await loadBackupFile(file.id)
        signal.throwIfAborted()
        if (!next || next.size !== file.size) {
          throw new Error('Task file is missing')
        }
        hasFile = true
        if (location && await fileDigest(next) !== location.sha256) {throw new Error('Source fingerprint changed')}
        if (validOfficeReceipt(file.officeReceipt) && file.sha256 &&
            file.officeReceipt.outputs[taskFileKind(file.name) as keyof typeof file.officeReceipt.outputs] === file.sha256) {
          const intact = await fileDigest(next) === file.sha256
          signal.throwIfAborted()
          setVerifiedOutput(intact)
        }
        setBlob(next)
        const { readArtifact } = await import('../../services/tasks/preview.js')
        const value = await readArtifact(file, next, signal, textOnly)
        if (value.kind === 'pages') {
          if (signal.aborted) {
            value.document.close()
          } else {
            closeDocument = value.document.close
          }
        }
        if (!signal.aborted) {
          setPreview(value)
        }
      } catch (error) {
        if (!signal.aborted) {
          setReadError(
            !hasFile
              ? 'taskFileMissing'
              : error instanceof DocumentPreviewError && error.reason === 'password'
                ? 'readerPassword'
                : error instanceof DocumentPreviewError && error.reason === 'limit'
                  ? 'readerFileTooLarge'
                  : 'taskFilePreviewFailed'
          )
          logEvent(
            'chat',
            'task.file-preview.failed',
            { hasFile, ...diagnosticError(error) },
            'warn'
          )
        }
      } finally {
        if (!signal.aborted) {
          setLoading(false)
        }
      }
    })()
    return () => {
      controller.abort()
      closeDocument?.()
    }
  }, [file, revision, textOnly, location, draft])

  const act = async (action: 'save' | 'share' | 'open') => {
    if (!blob || lock.current) {
      return
    }
    lock.current = true
    setPending(action)
    setNotice(undefined)
    try {
      if (action === 'save') {
        if (await saveBackup(file.name, blob, 'chat')) {
          setNotice({ key: 'taskOutputSaved' })
        }
      } else if (action === 'open') {
        await openTaskOriginal(file.name, blob)
      } else {
        const result = await shareTaskOutput(file.name, blob)
        const keys = {
          opened: 'taskFileShareOpened',
          copied: 'taskFileCopied',
          unavailable: 'taskFileShareUnavailable',
        } as const
        if (result !== 'cancelled') {
          setNotice({ key: keys[result] })
        }
      }
    } catch (error) {
      setNotice({
        key:
          action === 'save'
            ? 'taskOutputSaveFailed'
            : action === 'open'
              ? 'readerOpenFailed'
              : 'taskFileShareFailed',
        error: true,
      })
      logEvent('chat', 'task.file-action.failed', { action, ...diagnosticError(error) }, 'warn')
    } finally {
      lock.current = false
      setPending(undefined)
    }
  }
  const reuse = () => {
    if (!blob || lock.current || !attachmentsAllowed || agent?.attachments === false) {
      return
    }
    const error = addDraftFiles(sessionId, [new File([blob], file.name, { type: blob.type })], '', {
      selection: agent?.model ?? useProviders.getState().selection,
      deferUpload: true,
    })
    if (error) {
      setNotice({ ...error, error: true })
      return
    }
    close()
    showToast({ key: 'agentFileReused' })
  }
  const feedback =
    pending === 'share'
      ? t('taskFileSharing')
      : pending === 'save'
        ? t('taskOutputSaving')
        : pending === 'open'
          ? t('readerOpening')
          : notice && t(notice.key, notice.params)

  return (
    <><Modal
      title={
        <div className={styles.readerHeader}>
          <button
            type="button"
            className={styles.readerBack}
            aria-label={t(location ? 'agentBackToReport' : back ? 'taskFileBack' : 'agentFileBackChat')}
            disabled={!!pending}
            onClick={closeTopModal}
          >
            <IconChevronLeftOutline16 />
          </button>
          <div className={styles.detailTitle}>
            <ArtifactName name={file.name} heading />
            {draft ? <span className={styles.meta}>{taskFileLabel(file.name)} · {formatSize(file.size)}</span> : <ArtifactMeta file={file} />}
          </div>
          {blob ? (
            <button
              type="button"
              className={styles.readerBack}
              aria-label={t('more')}
              disabled={!!pending}
              ref={actions.anchorRef}
              {...actions.trigger}
            >
              <IconEllipsisOutline16 />
            </button>
          ) : (
            <span aria-hidden />
          )}
        </div>
      }
      ariaLabel={t('taskFilePreview', { name: file.name })}
      className={styles.readerPanel}
      titleClassName={styles.readerTitle}
      mainClassName={styles.readerMain}
      dismissible={!pending}
      onClose={back ?? close}
      footer={blob && (
        <div className={styles.detailFooter}>
          {feedback && (
            <p
              className={styles.feedback}
              role={notice?.error ? 'alert' : 'status'}
              data-error={notice?.error}
            >
              {feedback}
            </p>
          )}
          <div className={styles.detailActions}>
            <Button
              size="m"
              variant="outlined"
              disabled={!!pending}
              onClick={() => void act('share')}
            >
              <IconShareOutline16 />
              <span>{t('taskFileShare')}</span>
            </Button>
            <Button size="m" disabled={!!pending} onClick={() => void act('save')}>
              <IconDownloadOutline16 />
              <span>{t('agentArtifactSaveOriginal')}</span>
            </Button>
          </div>
        </div>
      )}
    >
      {receipt && (
        <div className={styles.evidenceControl}>
          <button type="button" className={styles.evidenceLink} ref={evidencePanel.anchorRef} {...evidencePanel.trigger}>{t('agentCheckEvidence')}</button>
          {evidencePanel.render(<div className={styles.evidenceBody}>
            <strong>{t(receipt.basis === 'gross' ? 'agentGrossDifference' : 'agentNetDifference')}</strong>
            <b>{new Intl.NumberFormat(displayLocale(), { style: 'currency', currency: receipt.currency, signDisplay: 'exceptZero' }).format(receipt.differenceCents / 100)}</b>
            {receipt.sources.map(s => <button type="button" data-panel-item="" key={s.fileId}
              className={optionStyles.option} onClick={() => showOriginal(s)}>
              <span className={optionStyles.copy}><span>{s.name}</span><small>{s.sheet} · {s.cell}</small></span>
              <span>{(s.cents / 100).toLocaleString(displayLocale())} ›</span>
            </button>)}
            <small>{t(receipt.sources.every(s => s.controlVerified) ? 'agentOfficeTotalRows' : 'agentOfficeRows', { a: receipt.sources[0].rows, b: receipt.sources[1].rows, issues: receipt.unresolved })}</small>
          </div>)}
        </div>
      )}
      {actions.render(
        <>
          <button
            type="button"
            className={optionStyles.option}
            data-panel-item=""
            onClick={() => {
              actions.close(true)
              void act('open')
            }}
          >
            {t('readerOpenOriginal')}
          </button>
          {hasTextMode && (
            <button
              type="button"
              className={optionStyles.option}
              data-panel-item=""
              onClick={() => {
                actions.close(true)
                setTextOnly((previous) => !previous)
              }}
            >
              {t(textOnly ? 'readerLayoutMode' : 'readerTextMode')}
            </button>
          )}
          {!draft && attachmentsAllowed && agent?.attachments !== false && (
            <button
              type="button"
              className={optionStyles.option}
              data-panel-item=""
              onClick={() => {
                actions.close(true)
                reuse()
              }}
            >
              {t('agentFileReuse')}
            </button>
          )}
        </>
      )}
      {preview ? (
        <ArtifactReader value={preview} fileId={file.id} fileName={file.name} location={location}
          onOpenPage={openPageFromChat ? close : undefined} />
      ) : loading ? (
        <div className={styles.readerState} role="status">
          <span className={styles.fileIcon} aria-hidden><IconFileOutline16 /></span>
          <p>{t('taskFileLoading')}</p>
        </div>
      ) : (
        readError && (
          <div className={styles.readerState}>
            <span className={styles.fileIcon} aria-hidden><IconFileOutline16 /></span>
            <p role="alert">{t(readError)}</p>
            <div className={styles.retryActions}>
              <Button
                variant={blob ? 'outlined' : 'primary'}
                disabled={!!pending}
                onClick={() => {
                  setLoading(true)
                  setReadError(undefined)
                  setRevision((value) => value + 1)
                }}
              >
                {t('retry')}
              </Button>
              {blob && (
                <Button variant="outlined" disabled={!!pending} onClick={() => void act('open')}>
                  {t('readerOpenOriginal')}
                </Button>
              )}
            </div>
          </div>
        )
      )}
    </Modal>
    {original && <ArtifactPreview key={original.file.id} sessionId={sessionId} file={original.file} location={original.location}
      back={() => { setOriginal(undefined); evidencePanel.show() }} close={() => setOriginal(undefined)} />}
    </>
  )
}

export const SessionArtifactsButton = ({
  files,
  sessionId,
}: {
  files: SessionArtifact[]
  sessionId: string
}) => {
  const t = useTranslate()
  const panel = useOptionPanel(t('taskFilesTitle'), {
    kind: 'artifacts',
    align: 'end',
    focusFirst: false,
  })
  const [selected, setSelected] = useState<SessionArtifact>()
  const [showEvidence, setShowEvidence] = useState(false)
  const [query, setQuery] = useState('')
  const listRef = useRef<HTMLDivElement>(null)
  const restore = useRef<{ id: string; scrollTop: number }>()
  const needle = query.trim().toLocaleLowerCase()
  const condensedNeedle = needle.replace(/\s/g, '')
  const results = needle
    ? files.filter(
        ({ name, round }) =>
          name.toLocaleLowerCase().includes(needle) ||
          (round !== undefined &&
            (String(round) === needle ||
              t('agentConversationRound', { round })
                .toLocaleLowerCase()
                .replace(/\s/g, '')
                .includes(condensedNeedle)))
      )
    : files
  useLayoutEffect(() => {
    const list = listRef.current
    if (panel.open && panel.positioned && list && restore.current) {
      list.scrollTop = restore.current.scrollTop
      Array.from(list.querySelectorAll<HTMLButtonElement>('[data-artifact-id]'))
        .find((button) => button.dataset.artifactId === restore.current?.id)
        ?.focus({ preventScroll: true })
      restore.current = undefined
    }
  }, [panel.open, panel.positioned])
  return (
    <>
      <button
        type="button"
        className={styles.trigger}
        aria-label={t('taskFiles')}
        title={t('agentArtifactCount', { count: files.length })}
        ref={panel.anchorRef}
        {...panel.trigger}
        data-testid="session-artifacts-button"
      >
        <IconFileOutline16 />
        <span>{t('agentArtifactCount', { count: files.length })}</span>
        <span aria-hidden className={styles.count}>{files.length}</span>
      </button>
      {panel.open &&
        panel.render(
          <>
            <div className={styles.listHeading}>
              <strong>{t('taskFilesTitle')}</strong>
              <span>{files.length}</span>
            </div>
            {files.length > 6 && (
              <label className={optionStyles.filter}>
                <IconSearchOutline16 />
                <input
                  type="search"
                  value={query}
                  data-panel-input=""
                  aria-label={t('agentArtifactSearch')}
                  placeholder={t('agentArtifactSearch')}
                  onChange={(event) => {
                    setQuery(event.target.value)
                    if (listRef.current) {
                      listRef.current.scrollTop = 0
                    }
                  }}
                />
              </label>
            )}
            <div
              ref={listRef}
              className={styles.listScroll}
              data-testid="agent-artifact-list"
              data-scroll-edge=""
            >
              {results.length > 0 ? (
                <ul className={styles.list} data-scroll-edge-content="">
                  {results.map((file) => (
                    <li key={file.id}>
                      <button
                        type="button"
                        className={styles.row}
                        data-artifact-id={file.id}
                        data-panel-item=""
                        aria-label={t('taskFilePreview', { name: file.name })}
                        onClick={() => {
                          restore.current = {
                            id: file.id,
                            scrollTop: listRef.current?.scrollTop ?? 0,
                          }
                          panel.close()
                          setShowEvidence(false)
                          setSelected(file)
                        }}
                      >
                        <span className={styles.fileIcon} data-sheet={file.name.endsWith('.xlsx')}>
                          <IconFileOutline16 />
                        </span>
                        <span className={styles.fileInfo}>
                          <ArtifactName name={file.name} />
                          <ArtifactMeta file={file} />
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className={styles.listEmpty} role="status">
                  {t('agentArtifactSearchEmpty')}
                </p>
              )}
            </div>
            {results.some(f => validOfficeReceipt(f.officeReceipt)) && <button type="button" className={styles.evidenceLink}
              data-panel-item="" onClick={() => {
                const report = results.find(f => validOfficeReceipt(f.officeReceipt))
                if (report) { restore.current = { id: report.id, scrollTop: listRef.current?.scrollTop ?? 0 }; setShowEvidence(true); panel.close(); setSelected(report) }
              }}>{t('agentCheckEvidence')}</button>}
          </>
        )}
      {selected && (
        <ArtifactPreview
          key={selected.id}
          file={selected}
          showEvidence={showEvidence}
          sessionId={sessionId}
          back={() => {
            setSelected(undefined)
            panel.show()
          }}
          close={() => {
            restore.current = undefined
            setSelected(undefined)
          }}
        />
      )}
    </>
  )
}
