import { zh } from './zh.js'
import { en } from './en.js'
import type { Locale } from './locales.js'

export type TranslationKey = keyof typeof zh
export type TranslationParams = Record<string, string | number>
export type Strings = Record<TranslationKey, string>
type ExtraLocale = Exclude<Locale, 'zh-CN' | 'en-US'>
type Loader = () => Promise<{ messages: Strings }>

const packs: Record<ExtraLocale, Loader> = {
  'zh-TW': () => import(/* webpackChunkName: 'locale-zh-TW' */ './translations/zh-TW.js'),
  'ja-JP': () => import(/* webpackChunkName: 'locale-ja-JP' */ './translations/ja-JP.js'),
  'ko-KR': () => import(/* webpackChunkName: 'locale-ko-KR' */ './translations/ko-KR.js'),
  'es-ES': () => import(/* webpackChunkName: 'locale-es-ES' */ './translations/es-ES.js'),
  'ru-RU': () => import(/* webpackChunkName: 'locale-ru-RU' */ './translations/ru-RU.js'),
  'pt-BR': () => import(/* webpackChunkName: 'locale-pt-BR' */ './translations/pt-BR.js'),
  'fr-FR': () => import(/* webpackChunkName: 'locale-fr-FR' */ './translations/fr-FR.js'),
  'de-DE': () => import(/* webpackChunkName: 'locale-de-DE' */ './translations/de-DE.js'),
  'id-ID': () => import(/* webpackChunkName: 'locale-id-ID' */ './translations/id-ID.js'),
  'vi-VN': () => import(/* webpackChunkName: 'locale-vi-VN' */ './translations/vi-VN.js'),
  ar: () => import(/* webpackChunkName: 'locale-ar' */ './translations/ar.js'),
}

const createTranslate =
  (messages: Strings) =>
  (key: TranslationKey, params?: TranslationParams): string =>
    (messages[key] ?? en[key] ?? zh[key] ?? key).replace(
      /\{(\w+)\}/g,
      (placeholder, name: string) => {
        const value = params?.[name]
        return typeof value === 'string' || typeof value === 'number' ? String(value) : placeholder
      }
    )
const fallback = createTranslate(en)
const translators = new Map<Locale, ReturnType<typeof createTranslate>>([
  ['zh-CN', createTranslate(zh)],
  ['en-US', fallback],
])
const pending = new Map<Locale, Promise<void>>()
export const isReady = (locale: Locale) => translators.has(locale)
export const translatorFor = (locale: Locale) => translators.get(locale) ?? fallback

export function loadLanguage(locale: Locale): Promise<void> {
  if (locale === 'zh-CN' || locale === 'en-US' || translators.has(locale)) {
    return Promise.resolve()
  }
  const running = pending.get(locale)
  if (running) {
    return running
  }
  const task = packs[locale]()
    .then(({ messages }) => {
      translators.set(locale, createTranslate(messages))
    })
    .finally(() => pending.delete(locale))
  pending.set(locale, task)
  return task
}
