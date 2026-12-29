const languages = require('./languages.json')

const supportedLanguage = (value) => typeof value === 'string' && Object.hasOwn(languages, value)

const systemLanguage = (tag) => {
  const [base, ...parts] = String(tag).toLowerCase().replaceAll('_', '-').split('-')
  if (base === 'zh') {
    return !parts.includes('hans') && parts.some((p) => ['hant', 'tw', 'hk', 'mo'].includes(p))
      ? 'zh-TW'
      : 'zh-CN'
  }
  if (base === 'in') return 'id-ID'
  return Object.keys(languages).find((key) => key.split('-')[0] === base) ?? 'en-US'
}

const labelsFor = (locale) =>
  languages[supportedLanguage(locale) ? locale : locale === true ? 'zh-CN' : 'en-US']

module.exports = { supportedLanguage, systemLanguage, labelsFor }
