// Canonical identifiers are persisted and used across native bridges. Locale
// matching never trusts an arbitrary saved value as a module or file name.
export const languageNames = {
  'zh-CN': '简体中文',
  'zh-TW': '繁體中文',
  'en-US': 'English',
  'ja-JP': '日本語',
  'ko-KR': '한국어',
  'es-ES': 'Español',
  'ru-RU': 'Русский',
  'pt-BR': 'Português (Brasil)',
  'fr-FR': 'Français',
  'de-DE': 'Deutsch',
  'id-ID': 'Bahasa Indonesia',
  'vi-VN': 'Tiếng Việt',
  ar: 'العربية',
} as const
export type Locale = keyof typeof languageNames
export type LanguagePreference = Locale | 'system'
export const locales = Object.keys(languageNames) as Locale[]
export const isLocale = (value: unknown): value is Locale =>
  typeof value === 'string' && Object.hasOwn(languageNames, value)
export const isChinese = (locale: string) => locale === 'zh-CN' || locale === 'zh-TW'
export const readingDirection = (locale: Locale) => (locale === 'ar' ? 'rtl' : 'ltr')

export function languageMatch(tag: string): Locale | undefined {
  const [language, ...parts] = tag.trim().replaceAll('_', '-').toLowerCase().split('-')
  if (language === 'zh') {
    if (parts.includes('hans')) {
      return 'zh-CN'
    }
    return parts.some((p) => ['hant', 'tw', 'hk', 'mo'].includes(p)) ? 'zh-TW' : 'zh-CN'
  }
  if (language === 'in') {
    return 'id-ID'
  }
  return locales.find((k) => k.split('-')[0] === language)
}

export function systemLanguage(): Locale {
  if (typeof navigator === 'undefined') {
    return 'zh-CN'
  }
  for (const tag of [navigator.language, ...(navigator.languages ?? [])]) {
    const language = tag && languageMatch(tag)
    if (language) {
      return language
    }
  }
  return 'en-US'
}

export const effectiveLanguage = (choice: LanguagePreference) =>
  choice === 'system' ? systemLanguage() : choice

// Labels for the language picker stay readable even if a user chose an unfamiliar
// language or the WebView doesn't include display name data.
export function languageLabel(locale: Locale, inLanguage: Locale): string {
  if (locale === inLanguage) {
    return languageNames[locale]
  }
  try {
    return (
      new Intl.DisplayNames([inLanguage], { type: 'language', fallback: 'none' }).of(
        locale === 'zh-CN'
          ? 'zh-Hans'
          : locale === 'zh-TW'
            ? 'zh-Hant'
            : locale === 'pt-BR'
              ? locale
              : locale.split('-')[0]
      ) ?? languageNames[locale]
    )
  } catch {
    return languageNames[locale]
  }
}
