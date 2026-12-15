import { useDeferredValue, useMemo, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  exportPersonas, importPersonas, isBuiltin, localizePersona, removePersona,
  setDefaultPersona, usablePersona, usePersonas, type Persona,
} from '../../services/personas.js'
import { personaBusy, setSessionPersona, useChatStore } from '../../services/chat/store.js'
import { saveBackup } from '../../services/saveBackup.js'
import { useSettings } from '../../services/settings.js'
import { Menu } from '../base/Menu.js'
import { IconButton } from '../base/IconButton.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import {
  IconAddOutline16, IconCheckOutline16, IconEditOutline16, IconEllipsisOutline16,
  IconCopyOutline16, IconUploadOutline14, IconDownloadOutline16, IconSearchOutline16,
  IconTrashOutline16, IconStarOutline16, IconCloseOutline16,
} from '../base/icons.js'
import { copyOf, followNewDefault } from './PersonaEditor.js'
import { matchesSnapshot, PersonaMark, personaMatches, personaSummary, personaFailure } from './PersonaIdentity.js'
import styles from './PersonaManager.module.css'

type Props = {
  onEdit: (persona: Persona) => void
  search: string
  setSearch: (value: string) => void
}

export const PersonaLibrary = ({ onEdit, search, setSearch }: Props) => {
  const t = useTranslate()
  const { personas, defaultId } = usePersonas()
  const locale = useSettings((s) => s.locale)
  const [deleting, setDeleting] = useState<Persona>()
  const [deletionError, setDeletionError] = useState('')
  const [notice, setNotice] = useState<{ text: string; failed?: boolean }>()
  const [busy, setBusy] = useState(false)
  const query = useDeferredValue(search.trim().toLowerCase())
  const picker = useRef<HTMLInputElement>(null)
  const searchField = useRef<HTMLInputElement>(null)
  const activeId = useChatStore((s) => s.activeId)
  const waiting = useChatStore((s) => activeId ? personaBusy(s, activeId) : false)
  const current = useChatStore((s) => activeId ? s.sessionCache[activeId] : undefined)
  const canApply = current && current.mode !== 'agent' && !current.agent
  const appliedId = canApply ? personas.find((p) => matchesSnapshot(p, current.persona))?.id : undefined
  const items = useMemo(() => personas.map((p) => localizePersona(p, locale)), [personas, locale])
  const custom = items.filter((p) => !isBuiltin(p))
  const presets = items.filter(isBuiltin)
  const visible = (group: Persona[]) => group.filter((p) => personaMatches(p, query, t))
  const own = visible(custom)
  const builtIns = visible(presets)
  const selectDefault = (id: string) => {
    try {
      setDefaultPersona(id)
      followNewDefault()
      setNotice(undefined)
    } catch (error) {
      setNotice({ failed: true, text: t(personaFailure(error)) })
    }
  }
  const transfer = async (file?: File) => {
    if (busy) {
      return
    }
    setBusy(true)
    setNotice(undefined)
    try {
      if (file) {
        const count = await importPersonas(file)
        if (count) {
          setSearch('')
        }
        setNotice({ text: count ? t('personaImported', { count }) : t('personaAlreadyImported') })
      } else {
        const pack = exportPersonas()
        if (pack && await saveBackup(pack.name, pack.blob, 'persona')) {
          setNotice({ text: t('personaExportReady') })
        }
      }
    } catch (error) {
      const reason = personaFailure(error)
      setNotice({ failed: true, text: t(!file ? 'personaExportFailed'
        : reason === 'personaPromptEmpty' ? 'personaInvalid' : reason) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={styles.library}>
      <div className={styles.defaultRow}>
        <Select settingRow="value" ariaLabel={t('personaNewDefault')} value={defaultId}
          options={[...custom, ...presets].filter(usablePersona).map((p) => ({
            value: p.id, label: p.name, detail: personaSummary(p, t),
          }))}
          showSelectedDetail={false} onChange={selectDefault} />
      </div>
      <p className={styles.hint}>{t('personaManagerHint')}</p>
      <div className={styles.toolbar}>
        <div className={styles.search}>
          <IconSearchOutline16 />
          <input type="search" ref={searchField} value={search} autoComplete="off"
            aria-label={t('personaSearch')} placeholder={t('personaSearchShort')}
            onChange={(event) => setSearch(event.target.value)} />
          {search && (
            <button type="button" aria-label={t('personaClear')} onClick={() => {
              setSearch('')
              searchField.current?.focus()
            }}><IconCloseOutline16 /></button>
          )}
        </div>
        <button type="button" className={styles.newButton} aria-label={t('personaAdd')}
          onClick={() => onEdit({ id: '', name: '', prompt: '' })}>
          <IconAddOutline16 />{t('personaNewShort')}
        </button>
        <Menu options={[
          { key: 'import', label: t('personaImport'), icon: <IconUploadOutline14 />,
            onSelect: () => picker.current?.click() },
          { key: 'export', label: t('personaExport'), icon: <IconDownloadOutline16 />,
            disabled: !custom.length, onSelect: () => void transfer() },
        ]}>
          {({ toggle, open }) => (
            <IconButton size="xl" tone="primary" className={styles.files} icon={<IconEllipsisOutline16 />}
              aria-label={t('personaFiles')} tooltip={t('personaFiles')} aria-haspopup="menu"
              aria-expanded={open} disabled={busy} onClick={toggle} />
          )}
        </Menu>
      </div>
      <input ref={picker} type="file" hidden accept=".json,.txt,.md,.markdown"
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) {
            void transfer(file)
          }
        }} />
      {busy && <p className={styles.hint} role="status">{t('personaFileBusy')}</p>}
      {notice && (
        <p role={notice.failed ? 'alert' : 'status'} className={notice.failed ? styles.error : styles.hint}>
          {notice.text}
        </p>
      )}
      {!own.length && !builtIns.length && <p role="status" className={styles.empty}>{t('personaEmptyResults')}</p>}
      {[own, builtIns].map((group) => {
        if (!group.length) {
          return null
        }
        const builtin = isBuiltin(group[0])
        const heading = t(builtin ? 'personaBuiltinGroup' : 'personaCustomGroup')
        return (
          <section className={styles.group} key={heading} aria-label={heading}>
            <h2>{heading}<span>{group.length}</span></h2>
            <div className={styles.list}>
              {group.map((persona) => {
                const { id, name, prompt } = persona
                const selected = id === defaultId
                const applied = appliedId === id
                const ready = usablePersona(persona)
                return (
                  <div className={styles.item} key={id}>
                    <button type="button" className={styles.main}
                      aria-label={t(builtin ? 'personaView' : 'personaEditNamed', { name })}
                      onClick={() => onEdit(persona)}>
                      <PersonaMark id={id} name={name} />
                      <span className={styles.info}>
                        <span className={styles.itemHeader}>
                          <strong>{name}</strong>
                          {(applied || (selected && id !== 'builtin-default')) &&
                            <small>{t(applied ? 'personaCurrent' : 'personaDefaultBadge')}</small>}
                        </span>
                        <span className={styles.summary} data-incomplete={!ready || undefined}>
                          {personaSummary(persona, t)}
                        </span>
                      </span>
                    </button>
                    <Menu options={() => [
                      ...(!selected && ready ? [{
                        key: 'default', label: t('personaMakeDefault'), icon: <IconStarOutline16 />,
                        onSelect: () => selectDefault(id),
                      }] : []),
                      ...(canApply && ready ? [{
                        key: 'apply', label: t(applied ? 'personaAppliedHere' : 'personaApplyCurrent'),
                        icon: <IconCheckOutline16 />, disabled: waiting || applied,
                        onSelect: () => {
                          const ok = setSessionPersona(current.id, prompt ? { name, prompt } : null)
                          setNotice({ failed: !ok, text: t(ok ? 'personaApplied' : 'personaBusy') })
                        },
                      }] : []),
                      ...(!builtin ? [{ key: 'edit', label: t('personaEditAction'), icon: <IconEditOutline16 />,
                        onSelect: () => onEdit(persona) }] : []),
                      { key: 'copy', label: t('personaCopy'), icon: <IconCopyOutline16 />,
                        onSelect: () => onEdit(copyOf(persona, t)) },
                      ...(!builtin ? [{ key: 'delete', label: t('delete'), icon: <IconTrashOutline16 />,
                        danger: true, onSelect: () => {
                          setDeletionError('')
                          setDeleting(persona)
                        } }] : []),
                    ]}>
                      {({ toggle, open }) => (
                        <IconButton size="xl" className={styles.more} icon={<IconEllipsisOutline16 />}
                          aria-label={t('personaMore', { name })} aria-haspopup="menu"
                          aria-expanded={open} onClick={toggle} />
                      )}
                    </Menu>
                  </div>
                )
              })}
            </div>
          </section>
        )
      })}
      <p className={styles.hint}>{t(canApply ? 'personaCurrentHint' : 'personaImportHint')}</p>
      {deleting && (
        <Modal centered title={t('personaDeleteConfirm')} onClose={() => setDeleting(undefined)}
          footer={(close) => (
            <div className={styles.actions}>
              <Button variant="outlined" onClick={close}>{t('cancel')}</Button>
              <Button variant="danger" onClick={() => {
                try {
                  removePersona(deleting.id)
                  setNotice(undefined)
                  close()
                } catch (error) {
                  setDeletionError(t(personaFailure(error)))
                }
              }}>{t('delete')}</Button>
            </div>
          )}>
          <p className={styles.confirm}>{t(deleting.id === defaultId ? 'personaRemoveDefault' : 'personaRemove',
            { name: deleting.name })}</p>
          {deletionError && <p role="alert" className={styles.error}>{deletionError}</p>}
        </Modal>
      )}
    </div>
  )
}
