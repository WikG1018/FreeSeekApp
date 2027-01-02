import { displayLocale } from '../../i18n/numbers.js'
import { getVisibleMessages } from '../../services/chat/branches.js'
import type { Session } from '../../services/chat/types.js'
import { loadSession } from '../../services/chat/db.js'
import { useDeferredValue, useMemo, useRef, useState } from 'react'
import { API_ORIGIN } from '../../services/api/client.js'
import { isAgentDesktop } from '../../services/tasks/agentPlatform.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { modelInputLabel } from '../../i18n/modelInputs.js'
import {
  AGENT_PROMPT_LIMIT,
  containsCredential,
  resolveMemoryConflict,
  clearSensitiveMemories,
  exportAssistantLibrary,
  importAssistantBackup,
  memoryReplacementConflict,
  readAssistantBackup,
  refreshAssistantLibrary,
  removeAgent,
  revokeMemory,
  saveAgent,
  setAutomaticMemory,
  automaticConnectionAllowed,
  setAutomaticMemoryProvider,
  useAssistantLibrary,
  usesAutomaticMemory,
  type AgentMemory,
  type AgentProfile,
  type MemoryGrant,
  type MemoryNote,
} from '../../services/assistants/library.js'
import { useChatStore } from '../../services/chat/store.js'
import { localizePersona, usePersonas } from '../../services/personas.js'
import {
  modelInputCapabilities,
  modelsInProfile,
  OFFICIAL_MODELS,
  providerModelLabel,
  useProviders,
} from '../../services/providers.js'
import { saveBackup } from '../../services/saveBackup.js'
import { setAskChatMode, useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import {
  IconAddOutline16,
  IconLinkOutline14,
  IconPinOutline16,
  IconSearchOutline16,
} from '../base/icons.js'
import { Modal, closeTopModal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import { showToast } from '../base/toastState.js'
import { assistantErrorKey } from './MemoryDialogs.js'
import { openMemoryEditor } from './memoryEditorState.js'
import { SettingsDisclosure } from './SettingsDisclosure.js'
import { Row, Section, SwitchRow } from './SettingsRows.js'
import type { SettingsPageId } from './settingsDialogState.js'
import { useSettingsLeave } from './useSettingsLeave.js'
import styles from './AssistantSettings.module.css'

export const AssistantLibraryStatus = () => {
  const t = useTranslate()
  const failed = useAssistantLibrary((state) => state.failed)
  return (
    <div className={styles.stack} role="status">
      {t(failed ? 'assistantLibraryFailure' : 'assistantLibraryLoading')}
      {failed && (
        <Button variant="outlined" onClick={() => void refreshAssistantLibrary()}>
          {t('retry')}
        </Button>
      )}
    </div>
  )
}

export const AssistantSettingsPage = ({ open }: { open: (page: SettingsPageId) => void }) => {
  const t = useTranslate()
  const askMode = useSettings((state) => state.askChatMode)
  const { data, ready, failed } = useAssistantLibrary()
  const toolCount = useSettings((state) => Object.values(state.agentTools).filter(Boolean).length)
  const [saving, setSaving] = useState(false)
  const [memoryError, setMemoryError] = useState<TranslationKey>()
  const [agentError, setAgentError] = useState(false)
  const reportMemoryError = (error: unknown) => setMemoryError(assistantErrorKey(error))
  if (!ready) {
    return <AssistantLibraryStatus />
  }
  const legacyMemory = data.automaticVersion !== 2 && (data.enabled || data.automatic)
  return (
    <>
      <Section title={t('assistantMemory')}>
        <SwitchRow
          label={t('assistantAutoSuggest')}
          description={t('assistantAutoSuggestHelp')}
          checked={usesAutomaticMemory(data) || (data.automaticVersion === 1 && data.automatic)}
          disabled={saving}
          change={(enabled) => {
            setMemoryError(undefined)
            setSaving(true)
            void setAutomaticMemory(enabled)
              .catch(reportMemoryError)
              .finally(() => setSaving(false))
          }}
        />
        {failed && (
          <p className={styles.settingError} role="alert">
            {t('memoryMissing')}
          </p>
        )}
        {legacyMemory && <p className={styles.settingNote}>{t('assistantMemoryUpgrade')}</p>}
        {memoryError && (
          <p className={styles.settingError} role="alert">
            {t(memoryError)}
          </p>
        )}
        <Row
          label={t('assistantMemories')}
          value={t('assistantMemoryCount', { count: data.memories.length })}
          target="memories"
          onClick={() => open('memories')}
        />
        <Row
          label={t('assistantPendingMemories')}
          description={
            data.enabled && data.automatic && data.result
              ? t(
                  (
                    {
                      waiting: 'memoryStateWaiting',
                      running:
                        Date.now() - (data.maintenance.lastAt ?? 0) > 25000
                          ? 'memoryStateFailed'
                          : 'memoryStateRunning',
                      saved: 'memoryStateSaved',
                      empty: 'memoryStateEmpty',
                      failed: 'memoryStateFailed',
                      invalid: 'memoryStateInvalid',
                      cancelled: 'memoryStateCancelled',
                    } as const
                  )[data.result]
                )
              : undefined
          }
          target="memorySuggestions"
          onClick={() => open('memorySuggestions')}
        />
        <Row
          label={t('assistantMemoryDetails')}
          target="memoryDetails"
          onClick={() => open('memoryDetails')}
        />
      </Section>
      {!isAgentDesktop() && (
        <Section title="Agent">
          <SwitchRow
            label={t('assistantAskMode')}
            description={t('assistantAskModeHelp')}
            checked={askMode}
            change={(value) => setAgentError(!setAskChatMode(value))}
          />
          {agentError && (
            <p className={styles.settingError} role="alert">
              {t('assistantSaveFailed')}
            </p>
          )}
          <Row
            label={t('assistantAgents')}
            value={t('assistantAgentCount', { count: data.agents.length })}
            target="agents"
            onClick={() => open('agents')}
          />
          <Row
            label={t('assistantAgentGlobalTools')}
            value={t('assistantToolsEnabled', { count: toolCount })}
            target="agentTools"
            onClick={() => open('agentTools')}
          />
          <Row
            label={t('assistantAgentDetails')}
            target="agentDetails"
            onClick={() => open('agentDetails')}
          />
        </Section>
      )}
    </>
  )
}

const LegacyMemoryGrants = ({ grants }: { grants: MemoryGrant[] }) => {
  const t = useTranslate()
  const profiles = useProviders((state) => state.profiles)
  const sessions = useChatStore((state) => state.sessions)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<TranslationKey>()
  const connections = new Set([
    'deepseek:' + API_ORIGIN,
    ...profiles.map(({ id, revision }) => id + ':' + revision),
  ])
  const titles = new Map(sessions.map(({ id, title }) => [id, title || t('untitledChat')]))
  const active = grants.filter(({ connection }) => connections.has(connection))
  if (!active.length) {
    return null
  }
  const revoke = async ({ connection, sessionId }: MemoryGrant) => {
    setBusy(true)
    setError(undefined)
    try {
      await revokeMemory(connection, { sessionId })
      showToast({ key: 'assistantMemoryAccessRevoked' })
    } catch (failure) {
      setError(assistantErrorKey(failure))
    } finally {
      setBusy(false)
    }
  }
  return (
    <SettingsDisclosure settingRow title={t('assistantMemoryGrants')}>
      <ul className={styles.memoryGrants} role="list">
        {active.map((grant) => {
          const chatTitle = grant.sessionId && titles.get(grant.sessionId)
          const scope =
            grant.sessionId === undefined
              ? t('assistantMemoryGrantConnection')
              : chatTitle
                ? t('assistantMemoryGrantChat', { title: chatTitle })
                : t('assistantAllowConversation')
          return (
            <li key={JSON.stringify([grant.connection, grant.sessionId])}>
              <div>
                <strong>{grant.name}</strong>
                <small>{scope}</small>
              </div>
              <Button
                size="m"
                variant="outlined"
                disabled={busy}
                aria-label={t('assistantRevokeNamedGrant', { name: grant.name, scope })}
                onClick={() => void revoke(grant)}
              >
                {t('assistantRevokeGrant')}
              </Button>
            </li>
          )
        })}
      </ul>
      {error && (
        <p className={styles.settingError} role="alert">
          {t(error)}
        </p>
      )}
    </SettingsDisclosure>
  )
}

export const MemoryDetailsPage = () => {
  const t = useTranslate()
  const { data, ready } = useAssistantLibrary()
  const profiles = useProviders((state) => state.profiles)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<TranslationKey>()
  const changeProvider = async (id: string, revision: string, enabled: boolean) => {
    setPending(true)
    setError(undefined)
    try {
      await setAutomaticMemoryProvider(id, enabled, revision)
    } catch (failure) {
      setError(assistantErrorKey(failure))
    } finally {
      setPending(false)
    }
  }
  if (!ready) {
    return <AssistantLibraryStatus />
  }
  return (
    <>
      <Section title={t('assistantMemoryRecallDetails')}>
        <Row label={t('assistantPinnedMemories')} description={t('assistantMemoryPinnedHelp')} />
        <Row
          label={t('assistantMemoryRelatedTitle')}
          description={t('assistantMemoryRelatedHelp')}
        />
        <Row label={t('assistantMemoryPaused')} description={t('assistantMemoryPauseHelp')} />
        {usesAutomaticMemory(data) && profiles.length > 0 && (
          <SettingsDisclosure settingRow title={t('assistantMemoryConnectionsTitle')}>
            {profiles.map(({ id, name, revision, url }) => (
              <SwitchRow
                key={id}
                label={name}
                disabled={pending}
                description={new URL(url).host}
                checked={automaticConnectionAllowed(data, id + ':' + revision)}
                change={(enabled) => void changeProvider(id, revision, enabled)}
              />
            ))}
            {error && (
              <p className={styles.settingError} role="alert">
                {t(error)}
              </p>
            )}
          </SettingsDisclosure>
        )}
        {data.enabled && !usesAutomaticMemory(data) && data.grants.length > 0 && (
          <LegacyMemoryGrants grants={data.grants} />
        )}
      </Section>
      <Section>
        <Row
          label={t('assistantMaintenanceTitle')}
          detail={
            data.maintenance.unreported
              ? t('memoryUnknownUsage', { count: data.maintenance.unreported })
              : undefined
          }
          description={t('assistantMaintenanceUsage', {
            requests: data.maintenance.requests,
            input: data.maintenance.input,
            output: data.maintenance.output,
          })}
        />
        <p className={styles.settingNote}>{t('assistantMaintenanceHelp')}</p>
      </Section>
    </>
  )
}

type Backup = Awaited<ReturnType<typeof readAssistantBackup>>
const LibraryBackup = () => {
  const t = useTranslate()
  const picker = useRef<HTMLInputElement>(null)
  const [backup, setBackup] = useState<Backup>()
  const localMemories = useAssistantLibrary((state) => state.data.memories)
  const conflict = backup && memoryReplacementConflict(localMemories, backup)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<TranslationKey>()
  const handle = async (operation: () => Promise<unknown>) => {
    setBusy(true)
    setError(undefined)
    try {
      await operation()
    } catch (error) {
      setError(assistantErrorKey(error))
    } finally {
      setBusy(false)
    }
  }
  const importAll = (replace: boolean) => {
    if (!backup) {
      return
    }
    void handle(async () => {
      await importAssistantBackup(backup, replace)
      setBackup(undefined)
      showToast({ key: 'assistantBackupImported' })
    })
  }
  return (
    <SettingsDisclosure title={t('assistantBackup')}>
      <p className={styles.hint}>{t('assistantBackupHelp')}</p>
      <div className={styles.toolActions}>
        <Button variant="outlined" disabled={busy} onClick={() => picker.current?.click()}>
          {t('assistantBackupImport')}
        </Button>
        <Button
          variant="outlined"
          disabled={busy}
          onClick={() =>
            void handle(async () => {
              await saveBackup('freeseek-memory-agents.json', await exportAssistantLibrary())
            })
          }
        >
          {t('assistantBackupExport')}
        </Button>
      </div>
      <input
        ref={picker}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) {
            void handle(async () => setBackup(await readAssistantBackup(file)))
          }
        }}
      />
      {!backup && error && (
        <p className={styles.error + ' ' + styles.toolbarNote} role="alert">
          {t(error)}
        </p>
      )}
      {backup && (
        <Modal
          title={t('assistantBackupPreview')}
          dismissible={!busy}
          onClose={() => {
            setBackup(undefined)
            setError(undefined)
          }}
          footer={
            <div className={styles.actions}>
              <Button variant="outlined" disabled={busy} onClick={closeTopModal}>
                {t('cancel')}
              </Button>
              <Button
                variant="outlined"
                disabled={busy || conflict}
                onClick={() => importAll(true)}
              >
                {t('assistantReplaceMatches')}
              </Button>
              <Button disabled={busy} onClick={() => importAll(false)}>
                {t('assistantKeepLocal')}
              </Button>
            </div>
          }
        >
          <p className={styles.hint}>
            {t('assistantMemoryCount', { count: backup.memories.length })} ·{' '}
            {t('assistantAgentCount', { count: backup.agents.length })}
          </p>
          {!!backup.skipped && (
            <p className={styles.hint}>{t('memorySkipped', { count: backup.skipped })}</p>
          )}
          {conflict && (
            <p className={styles.error} role="alert">
              {t('assistantReplaceConflict')}
            </p>
          )}
          <ul className={styles.noteList}>
            {backup.agents.map((agent) => (
              <li key={'agent-' + agent.id}>{agent.name}</li>
            ))}
            {backup.memories.map((note) => (
              <li key={note.id}>{note.text}</li>
            ))}
          </ul>
          {error && (
            <p className={styles.error} role="alert">
              {t(error)}
            </p>
          )}
        </Modal>
      )}
    </SettingsDisclosure>
  )
}

function HistoryMemoryPicker() {
  const t = useTranslate()
  const sessions = useChatStore((s) => s.sessions)
  const agents = useAssistantLibrary((s) => s.data.agents)
  const [id, setId] = useState('')
  const [session, setSession] = useState<Session>()
  const [query, setQuery] = useState('')
  const [failed, setFailed] = useState(false)
  const [limit, setLimit] = useState(12)
  const current = useRef('')
  const needle = useDeferredValue(query.trim().toLowerCase())
  const available =
    session &&
    !session.memoryPaused &&
    (!session.agent || agents.some((a) => a.id === session.agent?.id && a.memory !== 'off'))
  const matches = useMemo(() => {
    if (!session || !available) {
      return []
    }
    const list = getVisibleMessages(session)
    const results = []
    for (let i = list.length - 1; i >= 0 && results.length <= limit; i--) {
      const msg = list[i]
      if (
        msg.role === 'user' &&
        msg.content.trim() &&
        (!needle || msg.content.toLowerCase().includes(needle)) &&
        !containsCredential(msg.content)
      ) {
        results.push(msg)
      }
    }
    return results
  }, [available, session, needle, limit])
  const choose = async (next: string) => {
    current.current = next
    setId(next)
    setSession(undefined)
    setFailed(false)
    setQuery('')
    setLimit(12)
    try {
      const saved = await loadSession(next)
      if (current.current === next) {
        setSession(saved)
        setFailed(!saved)
      }
    } catch {
      if (current.current === next) {
        setFailed(true)
      }
    }
  }
  return (
    <SettingsDisclosure title={t('memoryFromHistory')}>
      <p className={styles.hint}>{t('memoryFromHint')}</p>
      <Select
        value={id}
        ariaLabel={t('memoryHistoryPick')}
        placeholder={t('memoryHistoryPick')}
        settingRow="value"
        options={sessions.map((s) => ({ value: s.id, label: s.title || t('untitledChat') }))}
        onChange={(next) => void choose(next)}
      />
      {failed && (
        <p role="alert" className={styles.error}>
          {t('assistantMemorySourceUnavailable')}
        </p>
      )}
      {available && (
        <label className={styles.memorySearch}>
          <IconSearchOutline16 />
          <input
            type="search"
            aria-label={t('memoryHistoryFind')}
            placeholder={t('memoryHistoryFind')}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setLimit(12)
            }}
          />
        </label>
      )}
      {session && matches.length === 0 && <p className={styles.hint}>{t('memoryNoHistory')}</p>}
      {session && matches.length > 0 && (
        <Section title={t('memoryRecentChoice')}>
          {matches.slice(0, limit).map((m) => (
            <Row
              key={m.id}
              label={m.content.slice(0, 88) + (m.content.length > 88 ? '…' : '')}
              onClick={() =>
                openMemoryEditor({
                  text: m.content,
                  agentId: session.agent?.id,
                  source: { sessionId: session.id, messageId: m.id },
                })
              }
            />
          ))}
        </Section>
      )}
      {matches.length > limit && (
        <Button variant="outlined" onClick={() => setLimit(limit + 12)}>
          {t('assistantMoreMemories')}
        </Button>
      )}
    </SettingsDisclosure>
  )
}

export const MemoryListPage = () => {
  const t = useTranslate()
  const { ready, data } = useAssistantLibrary()
  const sessions = useChatStore((state) => state.sessions)
  const [search, setSearch] = useState('')
  const [kind, setKind] = useState('all')
  const [issue, setIssue] = useState<TranslationKey>()
  const sensitive = useMemo(
    () => data.memories.filter((n) => containsCredential(n.text)),
    [data.memories]
  )
  const [selectedScope, setScope] = useState(':all')
  const [limit, setLimit] = useState(48)
  const query = useDeferredValue(search).trim().normalize('NFKC').toLowerCase()
  const agentNames = useMemo(
    () => new Map(data.agents.map(({ id, name }) => [id, name])),
    [data.agents]
  )
  const titles = useMemo(
    () => new Map(sessions.map(({ id, title }) => [id, title || t('untitledChat')])),
    [sessions, t]
  )
  const formerAgent = data.memories.some(({ agentId }) => agentId && !agentNames.has(agentId))
  const validScope =
    selectedScope === ':all' ||
    selectedScope === '' ||
    (selectedScope === ':former' ? formerAgent : agentNames.has(selectedScope))
  const scope = validScope ? selectedScope : ':all'
  if (ready && !validScope) {
    setScope(':all')
    setLimit(48)
  }
  const visible = useMemo(
    () =>
      data.memories
        .filter(
          (n) => !sensitive.includes(n) && (kind === 'all' || (kind === 'auto') === !!n.observedAt)
        )
        .filter(
          ({ agentId, text }) =>
            (scope === ':all' ||
              (scope === ':former'
                ? Boolean(agentId && !agentNames.has(agentId))
                : (agentId ?? '') === scope)) &&
            (!query || text.normalize('NFKC').toLowerCase().includes(query))
        )
        .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt),
    [data.memories, scope, agentNames, query, kind, sensitive]
  )
  if (!ready) {
    return <AssistantLibraryStatus />
  }
  const subset = visible.slice(0, limit)
  const record = (note: MemoryNote) => {
    const sourceTitle = note.source && titles.get(note.source.sessionId)
    return (
      <button
        key={note.id}
        className={styles.record}
        type="button"
        onClick={() => openMemoryEditor(note, note)}
      >
        <span className={styles.recordText}>
          {note.pinned && (
            <span className={styles.memoryPin} aria-hidden="true">
              <IconPinOutline16 />
            </span>
          )}
          {note.text}
        </span>
        <span className={styles.recordMeta}>
          <span>
            {note.contextId
              ? t('memoryContext')
              : note.agentId
                ? (agentNames.get(note.agentId) ?? t('assistantFormerAgentMemories'))
                : t('assistantGlobal')}
          </span>
          {sourceTitle && (
            <span className={styles.recordSource}>
              <IconLinkOutline14 />
              {sourceTitle}
            </span>
          )}
          <span>{new Date(note.updatedAt).toLocaleDateString(displayLocale())}</span>
        </span>
      </button>
    )
  }
  const pinned = subset.filter((note) => note.pinned)
  const relevant = subset.filter((note) => !note.pinned)
  return (
    <div className={styles.stack}>
      <div className={styles.memoryTools}>
        {data.memories.length > 0 && (
          <label className={styles.memorySearch}>
            <IconSearchOutline16 />
            <input
              type="search"
              value={search}
              placeholder={t('assistantSearchMemories')}
              aria-label={t('assistantSearchMemories')}
              onChange={(event) => {
                setSearch(event.target.value)
                setLimit(48)
              }}
            />
          </label>
        )}
        <Button
          className={styles.memoryAdd}
          size="m"
          aria-label={t('assistantAddMemory')}
          onClick={() => openMemoryEditor()}
        >
          <IconAddOutline16 />
          <span>{t('assistantAddMemory')}</span>
        </Button>
      </div>
      {sessions.length > 0 && <HistoryMemoryPicker />}
      {data.memories.length > 0 && (data.agents.length > 0 || formerAgent) && (
        <Select
          settingRow="value"
          ariaLabel={t('assistantMemoryScope')}
          value={scope}
          options={[
            { value: ':all', label: t('assistantAllScopes') },
            { value: '', label: t('assistantGlobal') },
            ...data.agents.map((agent) => ({ value: agent.id, label: agent.name })),
            ...(formerAgent
              ? [{ value: ':former', label: t('assistantFormerAgentMemories') }]
              : []),
          ]}
          onChange={(value) => {
            setScope(value)
            setLimit(48)
          }}
        />
      )}
      {data.memories.length > 0 && (
        <Select
          settingRow="value"
          ariaLabel={t('memoryType')}
          value={kind}
          onChange={(value) => {
            setKind(value)
            setLimit(48)
          }}
          options={[
            { value: 'all', label: t('memoryAll') },
            { value: 'auto', label: t('memoryAuto') },
            { value: 'manual', label: t('memoryManual') },
          ]}
        />
      )}
      {sensitive.length > 0 && (
        <Section>
          <Row
            label={t('memoryClear')}
            danger
            description={t('memoryBlocked', { count: sensitive.length })}
            onClick={() =>
              void clearSensitiveMemories().catch((error) => setIssue(assistantErrorKey(error)))
            }
          />
        </Section>
      )}
      {data.conflicts.map((remote) => {
        const local = data.memories.find((n) => n.id === remote.id)
        if (!local || containsCredential(remote.text) || containsCredential(local.text)) {
          return null
        }
        const resolve = (other: boolean) =>
          void resolveMemoryConflict(local, remote, other).catch((error) =>
            setIssue(assistantErrorKey(error))
          )
        return (
          <Section title={t('memoryConflict')} key={remote.revision}>
            <Row label={t('memoryLocal')} description={local.text} onClick={() => resolve(false)} />
            <Row label={t('memoryOther')} description={remote.text} onClick={() => resolve(true)} />
          </Section>
        )
      })}
      {issue && (
        <p role="alert" className={styles.error}>
          {t(issue)}
        </p>
      )}
      {visible.length ? (
        <>
          {pinned.length > 0 && (
            <Section title={t('assistantPinnedMemories')}>{pinned.map(record)}</Section>
          )}
          {relevant.length > 0 && (
            <Section title={t('assistantRelevantMemories')}>{relevant.map(record)}</Section>
          )}
          {subset.length < visible.length && (
            <Button variant="outlined" onClick={() => setLimit(limit + 48)}>
              {t('assistantMoreMemories')}
            </Button>
          )}
        </>
      ) : (
        <p className={styles.hint} role="status">
          {t(data.memories.length ? 'assistantNoMatches' : 'assistantMemoryEmpty')}
        </p>
      )}
      <LibraryBackup />
    </div>
  )
}

export type AgentDraft = Omit<AgentProfile, 'id' | 'revision'>
export const emptyAgent = (): AgentDraft => ({
  name: '',
  prompt: '',
  model: null,
  memory: 'shared',
  search: false,
  attachments: true,
})

export const AgentListPage = ({
  edit,
}: {
  edit: (value: AgentDraft, previous?: AgentProfile) => void
}) => {
  const t = useTranslate()
  const { ready, data } = useAssistantLibrary()
  if (!ready) {
    return <AssistantLibraryStatus />
  }
  return (
    <div className={styles.stack}>
      {data.agents.length > 0 && (
        <Section>
          {data.agents.map((agent) => (
            <Row
              key={agent.id}
              label={agent.name}
              target="agentEdit"
              description={
                agent.model ? providerModelLabel(agent.model.model) : t('assistantFollowModel')
              }
              onClick={() => edit(agent, agent)}
            />
          ))}
        </Section>
      )}
      <Section title={t('assistantAgentTemplates')}>
        <Row
          label={t('assistantResearchName')}
          description={t('assistantResearchPrompt')}
          target="research"
          onClick={() =>
            edit({
              ...emptyAgent(),
              name: t('assistantResearchName'),
              prompt: t('assistantResearchPrompt'),
              search: true,
            })
          }
        />
        <Row
          label={t('assistantWritingName')}
          description={t('assistantWritingPrompt')}
          target="writing"
          onClick={() =>
            edit({
              ...emptyAgent(),
              name: t('assistantWritingName'),
              prompt: t('assistantWritingPrompt'),
            })
          }
        />
      </Section>
      <Button onClick={() => edit(emptyAgent())}>{t('assistantCreateAgent')}</Button>
    </div>
  )
}

export const AgentEditor = ({
  initial,
  previous,
  done,
}: {
  initial: AgentDraft
  previous?: AgentProfile
  done: () => void
}) => {
  const t = useTranslate()
  const [draft, setDraft] = useState(initial)
  const leave = useSettingsLeave(JSON.stringify(draft) !== JSON.stringify(initial))
  const [busy, setBusy] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [error, setError] = useState<TranslationKey>()
  const locale = useSettings((state) => state.locale)
  const personas = usePersonas((state) => state.personas)
  const state = useProviders()
  const selection = draft.model ?? state.selection
  const configured = state.profiles.find(({ id }) => id === selection.providerId)
  const profile = draft.model && configured
  const options = profile ? modelsInProfile(profile) : [...OFFICIAL_MODELS]
  const modelMissing =
    draft.model &&
    ((draft.model.providerId !== 'deepseek' && !profile) || !options.includes(draft.model.model))
  const inputs = modelInputCapabilities(selection.model, configured)
  const memoryModes: { value: AgentMemory; label: string }[] = [
    { value: 'shared', label: t('assistantShared') },
    { value: 'private', label: t('assistantPrivate') },
    { value: 'off', label: t('assistantDisabled') },
  ]
  const update = (values: Partial<AgentDraft>) => setDraft((old) => ({ ...old, ...values }))
  const finish = async (remove = false) => {
    setError(undefined)
    setBusy(true)
    try {
      if (remove && previous) {
        await removeAgent(previous)
      } else {
        await saveAgent(draft, previous)
      }
      done()
    } catch (error) {
      setError(assistantErrorKey(error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className={styles.stack}>
      <Section>
        <label className={styles.field}>
          {t('assistantAgentName')}
          <input
            value={draft.name}
            maxLength={48}
            onChange={(event) => update({ name: event.target.value })}
          />
        </label>
        <label className={styles.field}>
          {t('assistantAgentPrompt')}
          <textarea
            className={styles.prompt}
            value={draft.prompt}
            maxLength={AGENT_PROMPT_LIMIT}
            onChange={(event) => update({ prompt: event.target.value })}
          />
        </label>
        {personas.some(({ prompt }) => prompt) && (
          <div className={styles.selector}>
            <Select
              settingRow="value"
              ariaLabel={t('assistantCopyPersona')}
              value=""
              options={personas
                .filter(({ prompt }) => prompt)
                .map((persona) => ({
                  value: persona.id,
                  label: localizePersona(persona, locale).name,
                }))}
              onChange={(id) => {
                const persona = personas.find((value) => value.id === id)
                if (persona) {
                  const { name, prompt } = localizePersona(persona, locale)
                  update({ name: draft.name || name, prompt: prompt.slice(0, AGENT_PROMPT_LIMIT) })
                }
              }}
            />
          </div>
        )}
      </Section>
      <Section>
        <div className={styles.selector}>
          <Select
            settingRow="value"
            ariaLabel={t('assistantAgentModel')}
            value={draft.model?.providerId ?? ''}
            options={[
              { value: '', label: t('assistantFollowModel') },
              { value: 'deepseek', label: 'DeepSeek' },
              ...state.profiles.map((item) => ({ value: item.id, label: item.name })),
            ]}
            onChange={(providerId) =>
              update({
                model: providerId
                  ? {
                      providerId,
                      model:
                        state.profiles.find((item) => item.id === providerId)?.model ??
                        OFFICIAL_MODELS[0],
                    }
                  : null,
              })
            }
          />
        </div>
        {draft.model && !modelMissing && (
          <div className={styles.selector}>
            <Select
              settingRow="value"
              ariaLabel={t('assistantAgentModelFixed')}
              value={draft.model.model}
              options={options.map((model) => ({
                value: model,
                label: providerModelLabel(model, profile || undefined),
              }))}
              onChange={(model) => {
                if (draft.model) {
                  update({ model: { providerId: draft.model.providerId, model } })
                }
              }}
            />
          </div>
        )}
        <Row
          label={providerModelLabel(selection.model, configured)}
          description={modelInputLabel(t, inputs)}
        />
        {modelMissing && (
          <p className={styles.error + ' ' + styles.toolbarNote} role="alert">
            {t('assistantAgentModelMissing')}
          </p>
        )}
      </Section>
      <Section title={t('assistantAgentTools')}>
        <SwitchRow
          label={t('assistantSearchPermission')}
          description={t('assistantSearchPermissionHelp')}
          checked={draft.search}
          change={(search) => update({ search })}
        />
        <SwitchRow
          label={t('assistantAttachmentPermission')}
          description={t('assistantAttachmentHelp')}
          checked={draft.attachments}
          change={(attachments) => update({ attachments })}
        />
      </Section>
      <Section>
        <div className={styles.selector}>
          <Select
            settingRow="value"
            ariaLabel={t('assistantAgentMemory')}
            value={draft.memory}
            options={memoryModes}
            onChange={(memory) => update({ memory })}
          />
        </div>
      </Section>
      <div className={styles.actions}>
        {previous && (
          <Button
            variant="dangerOutlined"
            disabled={busy}
            onClick={() => {
              setError(undefined)
              setConfirmDelete(true)
            }}
          >
            {t('delete')}
          </Button>
        )}
        <Button
          onClick={() => void finish()}
          disabled={busy || !draft.name.trim() || !draft.prompt.trim() || Boolean(modelMissing)}
        >
          {t('assistantSave')}
        </Button>
      </div>
      {!confirmDelete && error && (
        <p className={styles.error} role="alert">
          {t(error)}
        </p>
      )}
      {confirmDelete && (
        <Modal
          centered
          title={t('assistantDeleteAgent')}
          dismissible={!busy}
          onClose={() => setConfirmDelete(false)}
          footer={
            <div className={styles.actions}>
              <Button variant="outlined" disabled={busy} onClick={closeTopModal}>
                {t('cancel')}
              </Button>
              <Button variant="danger" disabled={busy} onClick={() => void finish(true)}>
                {t('delete')}
              </Button>
            </div>
          }
        >
          <p className={styles.hint}>{t('assistantAgentDeleteHint')}</p>
          {error && (
            <p className={styles.error} role="alert">
              {t(error)}
            </p>
          )}
        </Modal>
      )}
      {leave.dialog}
    </div>
  )
}
