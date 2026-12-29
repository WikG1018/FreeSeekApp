import type { translatorFor } from '../../i18n/catalog.js'
import {
  isNarratorRole, presetVoiceGender, voiceGenderFromDescription,
  type MiMoPresetVoice, type VoiceGender, type VoiceRole,
} from './roleMarkers.js'

export const GEMINI_SPEECH_URL = 'https://generativelanguage.googleapis.com/v1beta'
export const GEMINI_TTS_MODELS = [
  { value: 'gemini-3.8-flash-tts', label: 'Gemini 3.8 Flash TTS', shortLabel: '3.8 Flash' },
  { value: 'gemini-3.8-flash-lite-tts', label: 'Gemini 3.8 Flash-Lite TTS', shortLabel: '3.8 Flash-Lite' },
] as const

// Only built-in voices. A saved MiMo reference is never an input to Gemini.
const voices = [
  ['Kore', 'female'],
  ['Puck', 'male'],
  ['Zephyr', 'female'],
  ['Charon', 'male'],
  ['Leda', 'female'],
  ['Fenrir', 'male'],
  ['Aoede', 'female'],
  ['Orus', 'male'],
  ['Callirrhoe', 'female'],
  ['Autonoe', 'female'],
  ['Enceladus', 'male'],
  ['Iapetus', 'male'],
  ['Umbriel', 'male'],
  ['Algieba', 'male'],
  ['Despina', 'female'],
  ['Erinome', 'female'],
  ['Algenib', 'male'],
  ['Rasalgethi', 'male'],
  ['Laomedeia', 'female'],
  ['Achernar', 'female'],
  ['Alnilam', 'male'],
  ['Schedar', 'male'],
  ['Gacrux', 'female'],
  ['Pulcherrima', 'female'],
  ['Achird', 'male'],
  ['Zubenelgenubi', 'male'],
  ['Vindemiatrix', 'female'],
  ['Sadachbia', 'male'],
  ['Sadaltager', 'male'],
  ['Sulafat', 'female'],
] as const
export type GeminiVoice = (typeof voices)[number][0]
export const isGeminiVoice = (value: unknown): value is GeminiVoice =>
  voices.some(([name]) => name === value)

export const geminiVoiceOptions = (t: ReturnType<typeof translatorFor>, gender?: VoiceGender) =>
  voices.filter(([, kind]) => !gender || gender === kind)
    .map(([value, kind]) => ({
      value,
      shortLabel: value,
      label: [value, t(`geminiTone${value}`), t(`roleVoiceGender_${kind}`)].join(' · '),
    }))

export type GeminiSpeechSettings = {
  providerId: string | null
  apiKey: string
  model: (typeof GEMINI_TTS_MODELS)[number]['value']
  voice: GeminiVoice
  narrator: GeminiVoice
  extra: GeminiVoice
}
export const geminiSettings = (input?: Partial<GeminiSpeechSettings>): GeminiSpeechSettings => ({
  providerId: typeof input?.providerId === 'string' && input.providerId ? input.providerId : null,
  apiKey: typeof input?.apiKey === 'string' ? input.apiKey.trim() : '',
  model: GEMINI_TTS_MODELS.find(({ value }) => value === input?.model)?.value ?? GEMINI_TTS_MODELS[0].value,
  voice: isGeminiVoice(input?.voice) ? input.voice : 'Kore',
  narrator: isGeminiVoice(input?.narrator) ? input.narrator : 'Charon',
  extra: isGeminiVoice(input?.extra) ? input.extra : 'Puck',
})

export type GeminiVoices = Pick<GeminiSpeechSettings, 'voice' | 'narrator' | 'extra'>

const equivalents: Record<MiMoPresetVoice, GeminiVoice> = {
  冰糖: 'Leda', 茉莉: 'Kore', 苏打: 'Puck', 白桦: 'Orus',
  Mia: 'Zephyr', Chloe: 'Aoede', Milo: 'Fenrir', Dean: 'Schedar', mimo_default: 'Sulafat',
}
export const matchesGeminiGender = (voice: GeminiVoice, gender?: VoiceGender) =>
  !gender || voices.some(([id, kind]) => id === voice && kind === gender)

/** Keep a speaker stable across turns, including live playback and a later replay. */
export const geminiRoleVoice = (
  settings: GeminiVoices, role: VoiceRole | undefined, shareExtras: boolean
): GeminiVoice => {
  if (role?.geminiVoice && matchesGeminiGender(role.geminiVoice, role.voiceGender)) {
    return role.geminiVoice
  }
  if (!role || isNarratorRole(role)) {
    return settings.narrator
  }
  const gender = role.voiceGender ?? voiceGenderFromDescription(role.description ?? '') ??
    presetVoiceGender(role.preset)
  if (role.importance === 'extra' && role.source === 'model' && shareExtras) {
    return matchesGeminiGender(settings.extra, gender) ? settings.extra : gender === 'female' ? 'Leda' : 'Puck'
  }
  if (role.preset && matchesGeminiGender(equivalents[role.preset], gender)) {
    return equivalents[role.preset]
  }
  let hash = 0
  for (const letter of role.id) {
    hash = (Math.imul(hash, 31) + letter.charCodeAt(0)) >>> 0
  }
  const pool = voices.filter(([id, kind]) =>
    (!gender || gender === kind) && id !== settings.narrator && id !== settings.extra
  )
  return pool[hash % pool.length][0]
}

/** Use the same cast order for preview, live playback and replay. Explicit choices may repeat. */
export const geminiCast = (
  settings: GeminiVoices, roles: ReadonlyArray<VoiceRole>, shareExtras: boolean
) => {
  const assigned = new Map<string, GeminiVoice>()
  const reserved = new Set<GeminiVoice>([settings.narrator])
  for (const role of roles) {
    if (isNarratorRole(role) || (role.geminiVoice && matchesGeminiGender(role.geminiVoice, role.voiceGender))) {
      const voice = geminiRoleVoice(settings, role, shareExtras)
      assigned.set(role.id, voice)
      reserved.add(voice)
    }
  }
  // Allocate shared voices on their first appearance. A newly introduced
  // extra must never displace a voice already heard earlier in the story.
  const shared = new Map<GeminiVoice, GeminiVoice>()
  for (const role of roles) {
    if (assigned.has(role.id)) {
      continue
    }
    const preferred = geminiRoleVoice(settings, role, shareExtras)
    const extra = shareExtras && role.importance === 'extra' && role.source === 'model'
    const group = extra && shared.get(preferred)
    if (group) {
      assigned.set(role.id, group)
      continue
    }
    let pick = preferred
    if (reserved.has(pick)) {
      const gender = voices.find(([name]) => name === pick)?.[1]
      pick = voices.find(([name, kind]) => kind === gender && !reserved.has(name))?.[0] ?? pick
    }
    if (extra) {
      shared.set(preferred, pick)
    }
    reserved.add(pick)
    assigned.set(role.id, pick)
  }
  return assigned
}
