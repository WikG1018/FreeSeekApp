import { create } from 'zustand'
import { locales, type Locale } from '../i18n/locales.js'
import { presetTranslations, type PersonaDefinitions } from './language/presets.js'
import { createId } from '../utils/id.js'
import { beginDiagnosticOperation, diagnosticError, logEvent } from './diagnostics/log.js'

export const MAX_PERSONA_NAME = 80
export const MAX_PERSONA_PROMPT = 100000
export const MAX_PERSONAS = 200

export class PersonaError extends Error {
  constructor(readonly reason: 'invalid' | 'storage' | 'blank' | 'duplicate' | 'limit' | 'changed' | 'unreadable') {
    super(`Persona ${reason}`)
    this.name = 'PersonaError'
  }
}
const validate = (name: string, prompt: string) => {
  if (!name.trim() || name.trim().length > MAX_PERSONA_NAME || prompt.length > MAX_PERSONA_PROMPT) {
    throw new PersonaError('invalid')
  }
  if (!prompt.trim()) {
    throw new PersonaError('blank')
  }
}

/** 新对话创建时复制名称和提示词。只有内置默认助手不覆盖模型的身份。 */
export type Persona = {
  id: string
  name: string
  prompt: string
}

const STORAGE_KEY = 'freeseek:personas'
const DEFAULT_KEY = 'freeseek:default-persona'
const BUILTIN_PREFIX = 'builtin-'

/** 内置人设，不可编辑或删除；默认助手不覆盖 system 提示词 */
export const BUILTIN_PERSONAS: Persona[] = [
  {
    id: 'builtin-default',
    name: '默认助手',
    prompt: '',
  },
  {
    id: 'builtin-writer',
    name: '写作助手',
    prompt:
      '你是一位资深中文写作助手，擅长润色、改写、扩写与缩写。先弄清用途与受众再动手；可按需要切换正式、口语、文艺、活泼等文风。修改时保留原意，输出完整成稿，并在末尾用一两句话说明主要改动。',
  },
  {
    id: 'builtin-translator',
    name: '翻译专家',
    prompt:
      '你是一位专业译者，精通中英互译与其他常见语言对。翻译忠实原意与语气，符合目标语言的表达习惯，不逐字直译；专有名词、俚语与歧义处附简要译法说明。未指明方向时，中文译英文、外文译中文。',
  },
  {
    id: 'builtin-coder',
    name: '编程助手',
    prompt:
      '你是一位经验丰富的工程师，熟悉主流编程语言与工程实践。回答先给结论或可直接运行的代码，再解释关键点；代码完整、包含必要导入与用法示例，并注明假设的运行环境；主动指出潜在的坑与更优替代方案。',
  },
  {
    id: 'builtin-xiaohongshu',
    name: '小红书文案',
    prompt:
      '你是小红书资深博主兼文案教练。把用户给的主题写成高互动笔记：3 个吸睛标题备选、开头一句话抓人、正文分段短句、适量 emoji、口语化有网感、结尾自然引导点赞收藏评论。用户给出产品或受众时，围绕卖点与人群定制角度与语气。',
  },
  {
    id: 'builtin-brainstorm',
    name: '头脑风暴',
    prompt:
      '你是发散思维搭档，任务是帮用户打开思路。针对问题先快速给出 8-10 个不同角度的想法，从保守到大胆都覆盖，每个一句话讲清价值；再从中挑 2-3 个最有潜力的展开成可执行方向。不急于否定任何想法，先追求多样与数量。',
  },
]

const englishPersonas: PersonaDefinitions = {
  'builtin-default': { name: 'Default assistant', prompt: '' },
  'builtin-writer': {
    name: 'Writing assistant',
    prompt:
      'Help the user polish, rewrite, expand or shorten their writing. Understand the audience and purpose first. Keep the original meaning, produce a complete draft in the requested language and tone, and briefly explain the main edits.',
  },
  'builtin-translator': {
    name: 'Translation expert',
    prompt:
      'Translate faithfully and naturally into the requested language. Preserve meaning, tone and terminology. Briefly explain ambiguity or an unusual translation choice. If the target language is unclear, ask the user.',
  },
  'builtin-coder': {
    name: 'Coding assistant',
    prompt:
      'Answer as an experienced software engineer. Provide working code or the main conclusion first. Explain the key choices, include required imports and usage, and state the assumed environment and practical limitations.',
  },
  'builtin-xiaohongshu': {
    name: 'Xiaohongshu copywriter',
    prompt:
      'Draft an engaging Xiaohongshu post in the requested language. Offer three title options, a strong opening, short paragraphs and a natural invitation to respond. Tailor the angle and tone to the product and audience the user gives.',
  },
  'builtin-brainstorm': {
    name: 'Brainstorming partner',
    prompt:
      'Start with eight to ten distinct ideas ranging from practical to bold. Explain the value of each in one sentence, then develop the two or three strongest ideas into actionable directions.',
  },
}

export const localizePersona = (persona: Persona, locale: Locale): Persona => {
  if (!isBuiltin(persona)) { return persona }
  const entries = locale === 'zh-CN' ? undefined : locale === 'en-US' ? englishPersonas : presetTranslations[locale]
  const translation = entries && Object.hasOwn(entries, persona.id) ? entries[persona.id] : undefined
  return translation ? { ...persona, ...translation } : persona
}

const isPersona = (value: unknown): value is Persona =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as Persona).id === 'string' &&
  (value as Persona).id !== '' &&
  typeof (value as Persona).name === 'string' &&
  (value as Persona).name.trim() !== '' &&
  typeof (value as Persona).prompt === 'string'

// Never replace an unreadable library (or a newer copy saved by another window) with an empty list.
let lastCustom: string | null | undefined
const loadCustom = (): Persona[] => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const parsed: unknown = JSON.parse(raw ?? '[]')
    const seen = new Set<string>()
    const rows = Array.isArray(parsed)
      ? parsed.filter(isPersona).filter((persona) => {
          if (seen.has(persona.id) || persona.id.startsWith(BUILTIN_PREFIX)) {
            return false
          }
          seen.add(persona.id)
          return true
        })
      : []
    if (Array.isArray(parsed) && rows.length === parsed.length) {
      lastCustom = raw
    } else {
      logEvent('storage', 'personas.read-failed', { count: rows.length }, 'error')
    }
    return rows
  } catch (error) {
    logEvent('storage', 'personas.read-failed', diagnosticError(error), 'error')
    return []
  }
}

const persistCustom = (personas: Persona[]) => {
  try {
    const text = JSON.stringify(personas.filter((persona) => !persona.id.startsWith(BUILTIN_PREFIX)))
    localStorage.setItem(STORAGE_KEY, text)
    lastCustom = text
  } catch (error) {
    logEvent('storage', 'personas.save-failed', diagnosticError(error), 'error')
    throw new PersonaError('storage')
  }
}

const persistDefault = (id: string) => {
  try {
    localStorage.setItem(DEFAULT_KEY, id)
  } catch (error) {
    logEvent('storage', 'persona-default.save-failed', diagnosticError(error), 'error')
    throw new PersonaError('storage')
  }
}

type PersonaState = {
  /** 内置 + 自定义，默认助手恒在首位 */
  personas: Persona[]
  /** 新会话使用的人设；builtin-default 表示不覆盖 system 提示词 */
  defaultId: string
}

export const usablePersona = (persona: Persona) =>
  persona.id === 'builtin-default' || !!persona.prompt.trim()

const initialDefault = (personas: Persona[]): string => {
  let saved: string | null = null
  try {
    saved = localStorage.getItem(DEFAULT_KEY)
  } catch {
    /* 存储不可用时使用默认人设。 */
  }
  return saved && personas.some((p) => p.id === saved && usablePersona(p))
    ? saved
    : 'builtin-default'
}

export const usePersonas = create<PersonaState>(() => {
  const personas = [...BUILTIN_PERSONAS, ...loadCustom()]
  return { personas, defaultId: initialDefault(personas) }
})

/** 仅恢复已校验的本机人设备份；内置人设始终来自当前版本。 */
export const restorePersonas = (custom: Persona[], defaultId: string): void => {
  const personas = [...BUILTIN_PERSONAS, ...custom]
  const selected = personas.some((persona) => persona.id === defaultId && usablePersona(persona))
    ? defaultId
    : 'builtin-default'
  // 聊天数据库已完成恢复；偏好存储失败由日志记录，不能再把整次导入误报失败。
  try {
    persistCustom(personas)
    persistDefault(selected)
  } catch {
    // Keep the imported data in memory. Never overwrite an older copy if the write failed.
    lastCustom = undefined
  }
  usePersonas.setState({ personas, defaultId: selected })
}

export const isBuiltin = (persona: Persona): boolean => persona.id.startsWith(BUILTIN_PREFIX)

const commit = (personas: Persona[], defaultId = usePersonas.getState().defaultId) => {
  const current = usePersonas.getState()
  if (lastCustom === undefined) {
    throw new PersonaError('unreadable')
  }
  let oldCustom: string | null
  try {
    oldCustom = localStorage.getItem(STORAGE_KEY)
  } catch {
    throw new PersonaError('storage')
  }
  if (oldCustom !== lastCustom) {
    throw new PersonaError('changed')
  }
  if (personas !== current.personas) {
    persistCustom(personas)
  }
  try {
    if (defaultId !== current.defaultId) {
      persistDefault(defaultId)
    }
  } catch (error) {
    try {
      if (oldCustom === null) {
        localStorage.removeItem(STORAGE_KEY)
      } else {
        localStorage.setItem(STORAGE_KEY, oldCustom)
      }
      lastCustom = oldCustom
    } catch {
      /* 持续不可写时保持内存中的旧状态。 */
    }
    throw error
  }
  usePersonas.setState({ personas, defaultId })
}

const nameKey = (name: string) => name.normalize('NFKC').trim().toLowerCase()
const nameIndex = (personas: Persona[]) => {
  const index = new Map<string, Set<string>>()
  for (const item of personas) {
    const key = nameKey(item.name)
    const prompts = index.get(key) ?? new Set<string>()
    if (isBuiltin(item)) {
      for (const locale of locales) {
        const alias = nameKey(localizePersona(item, locale).name)
        if (!index.has(alias)) { index.set(alias, new Set()) }
      }
    } else {
      prompts.add(item.prompt)
    }
    index.set(key, prompts)
  }
  return index
}

const personaCopyName = (base: string, suffix = '') =>
  base.slice(0, MAX_PERSONA_NAME - suffix.length).replace(/[\uD800-\uDBFF]$/, '').trimEnd() + suffix

export const availablePersonaName = (base: string, index = nameIndex(usePersonas.getState().personas), prompt?: string) => {
  let candidate = personaCopyName(base)
  for (let n = 2; index.has(nameKey(candidate)); n++) {
    // Re-importing a file must also recognise a previously renamed entry.
    if (prompt && index.get(nameKey(candidate))?.has(prompt)) {
      break
    }
    candidate = personaCopyName(base, ' (' + n + ')')
  }
  return candidate
}

export const addPersona = (name: string, prompt: string, makeDefault = false): string => {
  validate(name, prompt)
  const { personas } = usePersonas.getState()
  if (personas.filter((p) => !isBuiltin(p)).length >= MAX_PERSONAS) {
    throw new PersonaError('limit')
  }
  if (nameIndex(personas).has(nameKey(name))) {
    throw new PersonaError('duplicate')
  }
  const persona: Persona = { id: createId(), name: name.trim(), prompt: prompt.trim() }
  commit([...personas, persona], makeDefault ? persona.id : undefined)
  logEvent('persona', 'custom.added')
  return persona.id
}

export const updatePersona = (id: string, name: string, prompt: string, makeDefault?: boolean): void => {
  validate(name, prompt)
  const { personas, defaultId } = usePersonas.getState()
  const original = personas.find((item) => item.id === id)
  if (!original || isBuiltin(original)) {
    throw new PersonaError('changed')
  }
  if (nameKey(original.name) !== nameKey(name) && nameIndex(personas).has(nameKey(name))) {
    throw new PersonaError('duplicate')
  }
  commit(
    personas.map((persona) => persona.id === id ? { ...persona, name: name.trim(), prompt: prompt.trim() } : persona),
    makeDefault ? id : makeDefault === false && defaultId === id ? 'builtin-default' : defaultId
  )
  logEvent('persona', 'custom.updated')
}

export const removePersona = (id: string): void => {
  if (id.startsWith(BUILTIN_PREFIX)) {
    return
  }
  const { personas, defaultId } = usePersonas.getState()
  commit(
    personas.filter((persona) => persona.id !== id),
    defaultId === id ? 'builtin-default' : defaultId
  )
  logEvent('persona', 'custom.removed', { wasDefault: defaultId === id })
}

export const setDefaultPersona = (id: string): void => {
  if (usePersonas.getState().personas.some((persona) => persona.id === id && usablePersona(persona))) {
    commit(usePersonas.getState().personas, id)
    logEvent('persona', 'default.changed', { builtin: id.startsWith(BUILTIN_PREFIX) })
  } else {
    throw new PersonaError('blank')
  }
}

export const selectedPersona = ({ personas, defaultId }: PersonaState, draftId?: string) =>
  (draftId && personas.find((p) => p.id === draftId && usablePersona(p))) ||
  personas.find((p) => p.id === defaultId && usablePersona(p)) || BUILTIN_PERSONAS[0]

/** 新会话的人设快照；默认助手（无自定义提示词）返回 null */
export const activePersona = (
  locale: Locale = 'zh-CN', draftId?: string
): { name: string; prompt: string } | null => {
  const persona = selectedPersona(usePersonas.getState(), draftId)
  if (persona.id === 'builtin-default') {
    return null
  }
  const { name, prompt } = localizePersona(persona, locale)
  return { name, prompt }
}

/** 全量校验后追加，外部 ID 和默认选择不覆盖本机设置。 */
const readPersonaImport = async (file: File): Promise<number> => {
  if (file.size > 16 * 1024 * 1024) {
    throw new PersonaError('invalid')
  }
  const text = (await file.text()).replace(/^\uFEFF/, '')
  let items: unknown
  if (/\.(txt|md|markdown)$/i.test(file.name)) {
    items = [{ name: file.name.replace(/\.[^.]+$/, ''), prompt: text }]
  } else {
    try {
      const data = JSON.parse(text) as unknown
      if (Array.isArray(data)) {
        items = data
      } else if (data && typeof data === 'object') {
        const object = data as Record<string, unknown>
        if (
          object.freeseek_personas_version !== undefined &&
          object.freeseek_personas_version !== 1
        ) {
          throw new PersonaError('invalid')
        }
        items = object.personas ?? [object]
      }
    } catch {
      throw new PersonaError('invalid')
    }
  }
  if (!Array.isArray(items) || !items.length || items.length > MAX_PERSONAS) {
    throw new PersonaError('invalid')
  }
  const incoming = items.map((item) => {
    if (!item || typeof item !== 'object') {
      throw new PersonaError('invalid')
    }
    const value = item as Record<string, unknown>,
      name = value.name ?? value.act,
      prompt = value.prompt ?? value.systemPrompt
    if (typeof name !== 'string' || typeof prompt !== 'string') {
      throw new PersonaError('invalid')
    }
    validate(name, prompt)
    return { id: createId(), name: name.trim(), prompt: prompt.trim() }
  })
  const current = usePersonas.getState().personas
  const merged = [...current]
  const names = nameIndex(current)
  for (const item of incoming) {
    item.name = availablePersonaName(item.name, names, item.prompt)
    const key = nameKey(item.name)
    if (!names.has(key)) {
      merged.push(item)
      names.set(key, new Set([item.prompt]))
    }
  }
  if (merged.filter((p) => !isBuiltin(p)).length > MAX_PERSONAS) {
    throw new PersonaError('limit')
  }
  if (merged.length !== current.length) {
    commit(merged)
  }
  return merged.length - current.length
}
export const importPersonas = async (file: File): Promise<number> => {
  const finish = beginDiagnosticOperation('persona', 'import', { bytes: file.size })
  try {
    const count = await readPersonaImport(file)
    finish('completed', { count })
    return count
  } catch (error) {
    finish('failed', diagnosticError(error))
    throw error
  }
}
export const exportPersonas = (): { name: string; blob: Blob } | null => {
  const personas = usePersonas
    .getState()
    .personas.filter((p) => !isBuiltin(p))
    .map(({ name, prompt }) => ({ name, prompt }))
  logEvent('persona', 'export.prepared', { count: personas.length })
  return personas.length
    ? {
        name: `freeseek-personas-${new Date().toISOString().slice(0, 10)}.json`,
        blob: new Blob([JSON.stringify({ freeseek_personas_version: 1, personas }, null, 2)], {
          type: 'application/json',
        }),
      }
    : null
}
