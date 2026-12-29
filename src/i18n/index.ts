import { useSettings } from '../services/settings.js'
import { translatorFor, type TranslationKey, type TranslationParams } from './catalog.js'
import { zh } from './zh.js'

export type { TranslationKey, TranslationParams } from './catalog.js'
export type TranslationMessage = { key: TranslationKey; params?: TranslationParams }
/** 带文字链接的提示：link 跟在正文后，在新窗口打开；type 为 error 时前面带错误图标 */
export type LinkedMessage = TranslationMessage & {
  type?: 'error'
  link?: { key: TranslationKey; href: string }
}

export const isTranslationKey = (key: unknown): key is TranslationKey =>
  typeof key === 'string' && Object.hasOwn(zh, key)

/** 组件订阅语言变化；普通函数在调用时读取当前语言。 */
export const useTranslate = () => useSettings((state) => translatorFor(state.locale))

export const translate = (key: TranslationKey, params?: TranslationParams): string =>
  translatorFor(useSettings.getState().locale)(key, params)
