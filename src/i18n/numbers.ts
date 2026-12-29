import { westernDigits } from '../services/language/commands.js'
import { useSettings } from '../services/settings.js'
import type { Locale } from './locales.js'

/** Display only. Values sent to providers, billing, local storage and exports stay numeric. */
export const displayLocale = () => useSettings.getState().locale

const digits = new Map<Locale, { decimal: string; numbers: string[] }>()
const symbols = (locale: Locale) => {
  let found = digits.get(locale)
  if (!found) {
    const formatter = new Intl.NumberFormat(locale, { useGrouping: false })
    const numbers = Array.from({ length: 10 }, (_, i) => formatter.format(i))
    const decimal = formatter.format(1.5).replace(numbers[1], '').replace(numbers[5], '') || '.'
    found = { decimal, numbers }
    digits.set(locale, found)
  }
  return found
}

export const localizedDecimalInput = (locale = displayLocale()) =>
  symbols(locale).decimal !== '.' || locale === 'ar'

// Preserve every significant digit, including zero and the user-visible trailing zeroes of an estimate.
export function decimalText(value: number, fractionDigits?: number, locale = displayLocale()) {
  const text = fractionDigits === undefined ? String(value) : value.toFixed(fractionDigits)
  const { decimal, numbers } = symbols(locale)
  return text.replace('.', decimal).replace(/[0-9]/g, (digit) => numbers[Number(digit)])
}

export const parsePrice = (input: string, locale = displayLocale()): number => {
  let text = westernDigits(input.normalize('NFKC').trim())
  if (localizedDecimalInput(locale)) {
    text = text.replace(/[,٫]/g, '.')
  }
  // Never silently remove internal separators or interpret mixed decimal/grouping conventions.
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) {
    return NaN
  }
  return Number(text)
}
