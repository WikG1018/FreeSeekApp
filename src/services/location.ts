import { type Locale } from '../i18n/locales.js'
import { cityNames, regionCodes, regionNameOverrides, provinceNames } from './locationData.js'
import { regionNamesFallback } from './locationRegionNames.js'

export { regionCodes } from './locationData.js'

export const provinces = Object.entries(provinceNames).map(([code, name]) => ({
  code,
  name,
  cities: Object.entries(cityNames)
    .filter(([city]) => city.startsWith(code.slice(0, 2)))
    .map(([code, name]) => ({ code, name })),
}))

export type UserLocation = {
  region: string
  province?: string
  city?: string
}

const regions = new Set(regionCodes)

const displayNames = new Map<Locale, Intl.DisplayNames | null>()
export const getRegionName = (code: string, locale: Locale): string => {
  if (!regions.has(code)) {
    return ''
  }
  if (locale === 'zh-CN' || locale === 'en-US') {
    return regionNameOverrides[locale][code] ?? regionNamesFallback[locale][code] ?? code
  }
  if (!displayNames.has(locale)) {
    try {
      displayNames.set(
        locale,
        new Intl.DisplayNames([locale], { type: 'region', fallback: 'none' })
      )
    } catch {
      displayNames.set(locale, null)
    }
  }
  try {
    const name = displayNames.get(locale)?.of(code)
    if (name) {
      return name
    }
  } catch {
    /* Use a stable fallback in older or partial WebViews. */
  }
  const base = locale === 'zh-TW' ? 'zh-CN' : 'en-US'
  return regionNameOverrides[base][code] ?? regionNamesFallback[base][code] ?? code
}

export const normalizeLocation = (value: unknown): UserLocation | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const location = value as Record<string, unknown>
  const { region, province, city } = location
  if (typeof region !== 'string' || !regions.has(region)) {
    return null
  }
  if (region !== 'CN') {
    return { region }
  }
  if (province === undefined) {
    return city === undefined ? { region } : null
  }
  const selectedProvince = provinces.find((item) => item.code === province)
  if (!selectedProvince) {
    return null
  }
  if (city === undefined) {
    return { region, province: selectedProvince.code }
  }
  const selectedCity = selectedProvince.cities.find((item) => item.code === city)
  return selectedCity ? { region, province: selectedProvince.code, city: selectedCity.code } : null
}
