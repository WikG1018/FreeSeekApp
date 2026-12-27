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
  ['Kore', 'female', '坚定', 'Firm'],
  ['Puck', 'male', '轻快', 'Upbeat'],
  ['Zephyr', 'female', '明亮', 'Bright'],
  ['Charon', 'male', '沉稳讲解', 'Informative'],
  ['Leda', 'female', '年轻', 'Youthful'],
  ['Fenrir', 'male', '热情', 'Excitable'],
  ['Aoede', 'female', '轻盈', 'Breezy'],
  ['Orus', 'male', '坚定', 'Firm'],
  ['Callirrhoe', 'female', '随和', 'Easy-going'],
  ['Autonoe', 'female', '明快', 'Bright'],
  ['Enceladus', 'male', '气声', 'Breathy'],
  ['Iapetus', 'male', '清晰', 'Clear'],
  ['Umbriel', 'male', '随和', 'Easy-going'],
  ['Algieba', 'male', '圆润', 'Smooth'],
  ['Despina', 'female', '圆润', 'Smooth'],
  ['Erinome', 'female', '清晰', 'Clear'],
  ['Algenib', 'male', '沙哑', 'Gravelly'],
  ['Rasalgethi', 'male', '娓娓道来', 'Informative'],
  ['Laomedeia', 'female', '欢快', 'Upbeat'],
  ['Achernar', 'female', '柔和', 'Soft'],
  ['Alnilam', 'male', '坚实', 'Firm'],
  ['Schedar', 'male', '平稳', 'Even'],
  ['Gacrux', 'female', '成熟', 'Mature'],
  ['Pulcherrima', 'female', '直接', 'Direct'],
  ['Achird', 'male', '亲切', 'Friendly'],
  ['Zubenelgenubi', 'male', '随性', 'Casual'],
  ['Vindemiatrix', 'female', '温柔', 'Gentle'],
  ['Sadachbia', 'male', '活泼', 'Lively'],
  ['Sadaltager', 'male', '博学', 'Knowledgeable'],
  ['Sulafat', 'female', '温暖', 'Warm'],
] as const
export type GeminiVoice = (typeof voices)[number][0]
export const isGeminiVoice = (value: unknown): value is GeminiVoice =>
  voices.some(([name]) => name === value)

export const geminiVoiceOptions = (english: boolean, gender?: VoiceGender) =>
  voices.filter(([, kind]) => !gender || gender === kind)
    .map(([value, kind, zh, en]) => ({
      value,
      shortLabel: value,
      label: english
        ? `${value} · ${en} · ${kind}`
        : `${value} · ${zh}${kind === 'female' ? '女声' : '男声'}`,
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
