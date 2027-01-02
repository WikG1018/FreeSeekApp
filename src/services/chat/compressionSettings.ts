export type CompressionStyleId = 'balanced' | 'technical' | 'story' | 'concise'
export type CompressionDensity = 'brief' | 'balanced' | 'detailed'
export type CompressionThreshold = 0.7 | 0.8 | 0.9

export type CompressionTemplate = {
  id: string
  name: string
  instruction: string
  style: CompressionStyleId
  density: CompressionDensity
}

export type CompressionModelPref =
  | { mode: 'follow' }
  | { mode: 'fixed'; providerId: string; model: string }

export type CompressionPreferences = {
  threshold: CompressionThreshold
  keepRecentRounds: number
  style: CompressionStyleId
  density: CompressionDensity
  customInstruction: string
  activeTemplateId: string | null
  model: CompressionModelPref
  templates: CompressionTemplate[]
}

export type CustomCompressionRunOptions = {
  style?: CompressionStyleId
  density?: CompressionDensity
  customInstruction?: string
  keepRecentRounds?: number
  model?: CompressionModelPref
  /** Re-summarize already covered rounds from the original local transcript with the new rules. */
  recompressCovered?: boolean
}

export const COMPRESSION_INSTRUCTION_LIMIT = 300
export const COMPRESSION_TEMPLATE_NAME_LIMIT = 32
export const COMPRESSION_TEMPLATE_LIMIT = 8
export const COMPRESSION_KEEP_MIN = 1
export const COMPRESSION_KEEP_MAX = 20

export const COMPRESSION_THRESHOLDS: readonly CompressionThreshold[] = [0.7, 0.8, 0.9]
export const COMPRESSION_STYLES: readonly CompressionStyleId[] = [
  'balanced',
  'technical',
  'story',
  'concise',
]
export const COMPRESSION_DENSITIES: readonly CompressionDensity[] = [
  'brief',
  'balanced',
  'detailed',
]

export const DEFAULT_COMPRESSION_PREFERENCES: CompressionPreferences = {
  threshold: 0.8,
  keepRecentRounds: 4,
  style: 'balanced',
  density: 'balanced',
  customInstruction: '',
  activeTemplateId: null,
  model: { mode: 'follow' },
  templates: [],
}

const isStyle = (value: unknown): value is CompressionStyleId =>
  typeof value === 'string' && (COMPRESSION_STYLES as readonly string[]).includes(value)

const isDensity = (value: unknown): value is CompressionDensity =>
  typeof value === 'string' && (COMPRESSION_DENSITIES as readonly string[]).includes(value)

const isThreshold = (value: unknown): value is CompressionThreshold =>
  value === 0.7 || value === 0.8 || value === 0.9

export const clampKeepRecentRounds = (value: unknown): number => {
  const n = Number(value)
  if (!Number.isFinite(n)) {
    return DEFAULT_COMPRESSION_PREFERENCES.keepRecentRounds
  }
  return Math.min(COMPRESSION_KEEP_MAX, Math.max(COMPRESSION_KEEP_MIN, Math.round(n)))
}

const stripControlChars = (input: string, preserveNewline: boolean) => {
  let out = ''
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i)
    if (code === 13) {
      out += preserveNewline ? '\n' : ' '
      if (input.charCodeAt(i + 1) === 10) {
        i += 1
      }
      continue
    }
    if (code === 10 || code === 9) {
      out += preserveNewline ? input[i] : ' '
      continue
    }
    if (code < 32 || code === 127) {
      if (!preserveNewline) {
        out += ' '
      }
      continue
    }
    out += input[i]
  }
  return out
}

export const sanitizeCompressionInstruction = (value: unknown): string => {
  if (typeof value !== 'string') {
    return ''
  }
  return stripControlChars(value, true).trim().slice(0, COMPRESSION_INSTRUCTION_LIMIT)
}

export const sanitizeTemplateName = (value: unknown): string => {
  if (typeof value !== 'string') {
    return ''
  }
  return stripControlChars(value, false).replace(/\s+/g, ' ').trim().slice(0, COMPRESSION_TEMPLATE_NAME_LIMIT)
}

const normalizeModelPref = (raw: unknown): CompressionModelPref => {
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>
    if (
      obj.mode === 'fixed' &&
      typeof obj.providerId === 'string' &&
      obj.providerId.trim() &&
      typeof obj.model === 'string' &&
      obj.model.trim()
    ) {
      return {
        mode: 'fixed',
        providerId: obj.providerId.trim(),
        model: obj.model.trim(),
      }
    }
  }
  return { mode: 'follow' }
}

const normalizeTemplates = (raw: unknown): CompressionTemplate[] => {
  if (!Array.isArray(raw)) {
    return []
  }
  const seen = new Set<string>()
  const result: CompressionTemplate[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') {
      continue
    }
    const obj = item as Record<string, unknown>
    const id = typeof obj.id === 'string' ? obj.id.trim() : ''
    const name = sanitizeTemplateName(obj.name)
    const instruction = sanitizeCompressionInstruction(obj.instruction)
    if (!id || !name || !instruction || seen.has(id)) {
      continue
    }
    seen.add(id)
    result.push({
      id,
      name,
      instruction,
      style: isStyle(obj.style) ? obj.style : 'balanced',
      density: isDensity(obj.density) ? obj.density : 'balanced',
    })
    if (result.length >= COMPRESSION_TEMPLATE_LIMIT) {
      break
    }
  }
  return result
}

export const normalizeCompressionPreferences = (raw: unknown): CompressionPreferences => {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_COMPRESSION_PREFERENCES, templates: [] }
  }
  const obj = raw as Record<string, unknown>
  const templates = normalizeTemplates(obj.templates)
  const activeId =
    typeof obj.activeTemplateId === 'string' && templates.some((t) => t.id === obj.activeTemplateId)
      ? obj.activeTemplateId
      : null
  return {
    threshold: isThreshold(obj.threshold) ? obj.threshold : DEFAULT_COMPRESSION_PREFERENCES.threshold,
    keepRecentRounds: clampKeepRecentRounds(obj.keepRecentRounds),
    style: isStyle(obj.style) ? obj.style : DEFAULT_COMPRESSION_PREFERENCES.style,
    density: isDensity(obj.density) ? obj.density : DEFAULT_COMPRESSION_PREFERENCES.density,
    customInstruction: sanitizeCompressionInstruction(obj.customInstruction),
    activeTemplateId: activeId,
    model: normalizeModelPref(obj.model),
    templates,
  }
}

export const compressionDensityRatios = (density: CompressionDensity = 'balanced') => {
  if (density === 'brief') {
    return { leaf: 16, merge: 7, estimate: 0.065 } as const
  }
  if (density === 'detailed') {
    return { leaf: 6, merge: 3.5, estimate: 0.17 } as const
  }
  return { leaf: 10, merge: 5, estimate: 0.1 } as const
}

export const compressionStyleDirective = (style: CompressionStyleId = 'balanced'): string => {
  if (style === 'technical') {
    return (
      'Focus especially on technical accuracy: preserve file paths, symbol/API/schema names, ' +
      'exact error messages, commands, configuration values, and confirmed engineering conclusions; ' +
      'omit superseded trial-and-error chatter.'
    )
  }
  if (style === 'story') {
    return (
      'Focus especially on narrative continuity: preserve character names, relationships, traits, ' +
      'worldbuilding rules, chronological events, foreshadowing, and unresolved plot threads; ' +
      'condense atmospheric or repetitive descriptions.'
    )
  }
  if (style === 'concise') {
    return (
      'Be maximally concise: retain only core conclusions, confirmed decisions, active constraints, ' +
      'and open tasks; drop secondary examples and lengthy explanation.'
    )
  }
  return ''
}

export const isLightweightCompressionModel = (model: string): boolean =>
  /(?:^|[-_/.])(?:chat|flash|mini|haiku|nano|lite|fast|turbo|small|8b|7b|3b)(?:$|[-_/.0-9])/i.test(
    model
  ) && !/reasoner|thinking|opus|pro|max|ultra|r1/i.test(model)
