import { memo, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { isAgentDesktop } from '../../services/tasks/agentPlatform.js'
import {
  isBuiltin, localizePersona, selectedPersona, setDefaultPersona, usablePersona, usePersonas,
} from '../../services/personas.js'
import { useAssistantLibrary } from '../../services/assistants/library.js'
import { personaBusy, setDraftPersona, setSessionAgent, setSessionPersona, useChatStore } from '../../services/chat/store.js'
import type { Session } from '../../services/chat/types.js'
import { useSettings } from '../../services/settings.js'
import { IconCheckOutline16, IconChevronDownOutline14, IconSearchOutline16, IconSettingsOutline16 } from '../base/icons.js'
import { useOptionPanel } from '../base/OptionPanel.js'
import panelStyles from '../base/OptionPanel.module.css'
import { openSettings } from '../settings/settingsDialogState.js'
import { matchesSnapshot, PersonaMark, personaMatches, personaSummary, personaFailure } from '../personas/PersonaIdentity.js'
import styles from './PersonaPicker.module.css'

type Scope = { session?: Session; onManage?: () => void }

export const PersonaPicker = memo(function PersonaPicker({ session, onManage }: Scope) {
  const t = useTranslate()
  const library = usePersonas(useShallow((s) => ({ personas: s.personas, defaultId: s.defaultId })))
  const { personas, defaultId } = library
  const profiles = useAssistantLibrary((s) => s.data.agents)
  const agent = useChatStore((s) => s.draftAgent)
  const draftId = useChatStore((s) => s.draftPersonaId)
  const busy = useChatStore((s) => session ? personaBusy(s, session.id) : s.importingHistory)
  const task = useChatStore((s) => !session && s.draftMode === 'agent' && !isAgentDesktop())
  const askMode = useSettings((s) => s.askChatMode)
  const locale = useSettings((s) => s.locale)
  const agents = !session && !isAgentDesktop() && (task || !askMode || agent) ? profiles : []
  const withAgents = task || agents.length > 0
  const profile = agents.find((p) => p.id === agent?.id)
  const active = session ? personas.find((p) => matchesSnapshot(p, session.persona)) : selectedPersona(library, draftId)
  const name = profile?.name ?? (task ? t('assistantDefaultTaskAgent')
    : active ? localizePersona(active, locale).name : session?.persona?.name ?? t('personaDefaultName'))
  const mark = task || profile ? 'agent' : session ? active?.id ?? '' : undefined
  const [search, setSearch] = useState('')
  // The next arrow key must target the current query, even after an empty result.
  const filter = search.trim().toLowerCase()
  const [error, setError] = useState<TranslationKey>()
  const [onlyOnce, setOnlyOnce] = useState<boolean>()
  const temporary = onlyOnce ?? (!!draftId && active?.id === draftId)
  const title = t(session ? 'personaInChat' : withAgents ? 'assistantPickTitle' : 'personaPickerTitle')
  const panel = useOptionPanel(title, {
    align: 'center', side: 'top', measureKey: filter,
    disabled: busy, onClose: () => {
      setSearch('')
      setError(undefined)
      setOnlyOnce(undefined)
    },
  })
  const pool = useMemo(() => task ? [] : personas.filter(usablePersona).map((p) => localizePersona(p, locale)),
    [personas, locale, task])
  const searchable = pool.length + agents.length > 8
  const choices = useMemo(
    () => panel.open ? pool.filter((p) => personaMatches(p, filter, t)) : [],
    [panel.open, pool, filter, t]
  )
  const agentsShown = agents.filter((p) => !filter || p.name.toLowerCase().includes(filter))
  const triggerLabel = session ? title : task ? t('assistantTaskMode')
    : withAgents ? t('assistantPick') : t('personaRowLabel')
  const choose = (action: () => boolean) => {
    try {
      if (action()) {
        panel.close(true)
      } else {
        setError('personaBusy')
      }
    } catch (reason) {
      setError(personaFailure(reason))
    }
  }
  const manage = (page: 'personas' | 'agents') => {
    panel.close()
    onManage?.()
    openSettings(page, { backToConversation: true })
  }
  return (
    <>
      <button ref={panel.anchorRef} className={session ? styles.current : styles.trigger}
        aria-label={triggerLabel + ' · ' + name} title={name} disabled={busy}
        type="button" data-persona-picker="" {...panel.trigger}
        onKeyDown={(event) => {
          if (!panel.open && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
            event.preventDefault()
            panel.show()
          }
        }}>
        {session && <span>{title}</span>}
        <span className={styles.value} key={name}>
          {mark !== undefined && <PersonaMark id={mark} name={name} />}
          <span>{name}</span>
        </span>
        <IconChevronDownOutline14 />
      </button>
      {busy && session && <p role="status" className={styles.busy}>{t('personaBusy')}</p>}
      {panel.render(
        <>
          {searchable && (
            <label className={panelStyles.filter}>
              <IconSearchOutline16 />
              <input type="search" aria-label={t('optionFilter')} placeholder={t(task ? 'optionFilter' : 'personaSearch')}
                autoComplete="off" value={search} onChange={(event) => setSearch(event.target.value)} />
            </label>
          )}
          {session && <div className={styles.caption}>{t('personaFromNext')}</div>}
          {!session && !task && (
            <div className={styles.scope} role="group" aria-label={t('personaScope')} data-once={temporary}>
              {[false, true].map((once) => (
                <button key={String(once)} type="button" aria-pressed={temporary === once}
                  onClick={() => {
                    setOnlyOnce(once)
                    setError(undefined)
                  }}>{t(once ? 'personaThisTime' : 'personaMakeDefault')}</button>
              ))}
            </div>
          )}
          <div className={panelStyles.list} role="listbox" aria-label={title} data-scroll-edge="">
            <div data-scroll-edge-content="">
              {([false, true] as const).map((builtin) => {
                const items = choices.filter((p) => isBuiltin(p) === builtin)
                return items.map((p) => {
                  const checked = !profile && active?.id === p.id
                  return (
                    <button key={p.id} type="button" role="option" aria-selected={checked}
                      className={panelStyles.option} data-panel-item=""
                      onClick={() => choose(() => {
                        if (session) {
                          return setSessionPersona(session.id, p.prompt ? { name: p.name, prompt: p.prompt } : null)
                        }
                        if (!temporary && defaultId !== p.id) {
                          setDefaultPersona(p.id)
                        }
                        return setDraftPersona(p.id)
                      })}>
                      <PersonaMark id={p.id} name={p.name} />
                      <span className={panelStyles.copy}>
                        <span className={styles.name}>{p.name}
                          {defaultId === p.id && p.id !== 'builtin-default' && !session &&
                            <small>{t('personaDefaultBadge')}</small>}
                        </span>
                        <small>{personaSummary(p, t)}</small>
                      </span>
                      {checked && <IconCheckOutline16 />}
                    </button>
                  )
                })
              })}
              {task && (!filter || t('assistantDefaultTaskAgent').toLowerCase().includes(filter)) && (
                <button type="button" role="option" className={panelStyles.option} data-panel-item=""
                  aria-selected={!profile} onClick={() => {
                    setSessionAgent(null, null)
                    panel.close(true)
                  }}>
                  <PersonaMark id="agent" name="" />
                  <span className={panelStyles.copy}>{t('assistantDefaultTaskAgent')}</span>
                  {!profile && <IconCheckOutline16 />}
                </button>
              )}
              {!task && agentsShown.length > 0 && (
                <div className={styles.caption} role="presentation">Agent · {t('personaThisTime')}</div>
              )}
              {agentsShown.map((item) => (
                <button key={'agent:' + item.id} type="button" role="option" data-panel-item=""
                  className={panelStyles.option} aria-selected={item.id === profile?.id}
                  onClick={() => {
                    setSessionAgent(null, { id: item.id, name: item.name })
                    panel.close(true)
                  }}>
                  <PersonaMark id="agent" name={item.name} />
                  <span className={panelStyles.copy}>
                    <span>{item.name}</span>
                    <small>{item.prompt.slice(0, 70)}</small>
                  </span>
                  {item.id === profile?.id && <IconCheckOutline16 />}
                </button>
              ))}
              {!choices.length && !agentsShown.length && (!task || !t('assistantDefaultTaskAgent').toLowerCase().includes(filter)) &&
                <p role="status" className={panelStyles.empty}>{t('optionNoResults')}</p>}
            </div>
          </div>
          {error && <div className={styles.caption} role="alert">{t(error)}</div>}
          <div className={styles.manage}>
            {!task && <button type="button" onClick={() => manage('personas')}>
              <IconSettingsOutline16 />{t('personaManage')}
            </button>}
            {withAgents && <button type="button" onClick={() => manage('agents')}>{t('assistantAgents')}</button>}
          </div>
        </>
      )}
    </>
  )
})
