// The same article slugs and next links work across all editions. Use real app
// labels for menu paths; a renamed button should change its tutorial too.
import { en } from './en.mjs'
import zhTW from './locales/zh-TW.mjs'
import ja from './locales/ja.mjs'
import ko from './locales/ko.mjs'
import es from './locales/es.mjs'
import ru from './locales/ru.mjs'
import ptBR from './locales/pt-BR.mjs'
import fr from './locales/fr.mjs'
import de from './locales/de.mjs'
import id from './locales/id.mjs'
import vi from './locales/vi.mjs'
import ar from './locales/ar.mjs'

export const editions = [zhTW, ja, ko, es, ru, ptBR, fr, de, id, vi, ar]

// Reuse the canonical assets and provider URLs from the English edition.
// Address articles by slug so reordering them never changes their links.
const chapters = new Map(en.stories.map((story) => [story.slug, story]))
const examples = new Map(en.scenes.map(([, , , image, , slug]) => [slug, image]))
const [[, deepseekPrice]] = chapters.get('import-deepseek').links
const [[, mimoKeys], [, mimoPrice]] = chapters.get('mimo-tts').links
const [[, deepseekKeys], [, usage]] = chapters.get('deepseek-api-key').links

export function populate(edition, labels) {
  const crumbs = (...keys) =>
    [labels.settings, ...keys.map((k) => labels[k])].join(edition.lang === 'ar' ? ' ← ' : ' → ')
  const words = {
    ...labels,
    data: crumbs('settingsDataManage', 'historyImport'),
    voice: crumbs('settingsChatPreferences', 'settingsReadAloudMode'),
    api: crumbs('settingsApiService'),
    sync: crumbs('settingsDataManage', 'syncTitle'),
    agent: crumbs('assistantSettingsLabel'),
  }
  const text = (value) =>
    value.replace(/\{(\w+)\}/g, (_, key) => {
      if (!Object.hasOwn(words, key) || !words[key]) throw Error(edition.lang + ' missing ' + key)
      return words[key]
    })
  const names = edition.links
  const links = {
    'import-deepseek': [[names.deepseekPrice, deepseekPrice]],
    'mimo-tts': [
      [names.mimoKeys, mimoKeys],
      [names.mimoPrice, mimoPrice],
    ],
    'deepseek-api-key': [
      [names.deepseekKeys, deepseekKeys],
      [names.usage, usage],
      [names.deepseekPrice, deepseekPrice],
    ],
  }
  return {
    ...edition,
    pricing: mimoPrice,
    languageLabel: labels.languageSetting,
    scenes: Object.entries(edition.scenes).map(([slug, [label, title, copy, alt]]) => [
      label,
      title,
      copy,
      examples.get(slug),
      alt,
      slug,
    ]),
    stories: Object.entries(edition.stories).map(([slug, item]) => {
      const { exampleAt, shot, next } = chapters.get(slug)
      const lead = text(item.lead)
      return {
        ...item,
        slug,
        next,
        exampleAt,
        lead,
        description: lead,
        shot: slug === 'import-deepseek' ? 'android-import' : shot,
        steps: item.steps.map(([title, body]) => [text(title), text(body)]),
        note: text(item.note),
        links: links[slug] ?? [],
      }
    }),
  }
}
