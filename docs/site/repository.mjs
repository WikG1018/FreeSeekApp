// Build the localized Markdown from the same stories, menu labels and download
// URLs as the web pages. Run with --write after changing any of those sources.
import assert from 'node:assert/strict'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { editions, populate } from './editions.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const base = 'https://wikg1018.github.io/FreeSeekApp/'
const repo = 'https://github.com/WikG1018/FreeSeekApp'
const updating = process.argv.includes('--write')
const text = async (name) => (await readFile(resolve(root, name), 'utf8')).replaceAll('\r\n', '\n')
const cn = await text('README.md')
const en = await text('README.en.md')
const directory = await text('docs/README.md')
const download = (kind) => {
  const line = cn.split('\n').find((line) => line.startsWith('[' + kind + '-download]: '))
  assert(line && en.includes(line), 'Verify the Android and Windows download links')
  const target = line.split(' ')[1]
  assert(target.startsWith(repo + '/releases/download/v'), target)
  return target
}
const android = download('android')
const windows = download('windows')
const link = (title, url) => '[' + title + '](' + url + ')'
const group = (...items) => items.join(' · ')
const releases = repo + '/releases/latest'
const save = async (name, lines) => {
  const body = lines.join('\n\n').trim() + '\n'
  assert.doesNotMatch(body, /\{\w+\}|undefined|\uFFFD|\bnull\b/, name)
  const path = resolve(root, name)
  const scope = relative(root, path).replaceAll('\\', '/')
  assert.match(scope, /^docs\/(?:locales\/[\w-]+\/README|guides\/user-guide\.[\w-]+)\.md$/)
  if (updating) {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, body, 'utf8')
  } else {
    assert.equal(await text(name), body, 'Run node docs/site/repository.mjs --write for ' + name)
  }
}

const render = async (entry) => {
  const { lang, locale, manual: copy } = entry
  assert.match(locale, /^[a-z]{2}(?:-[A-Z]{2})?$/)
  // These dictionaries have type-only imports, so no browser bundle is needed.
  const { messages } = await import('../../src/i18n/translations/' + locale + '.ts')
  const edition = populate(entry, messages)
  const path = (...labels) => labels.map((k) => messages[k]).join(lang === 'ar' ? ' ← ' : ' → ')
  const references = {
    languagePath: path('settings', 'settingsAppearanceLanguage', 'languageSetting'),
    memoryPath: path('settings', 'assistantSettingsLabel'),
    desktopMemoryPath: path('settings', 'assistantMemory'),
    customPath: path('settings', 'settingsApiService', 'providerAdvanced'),
    exportPath: path('settings', 'settingsDataManage', 'exportAllLabel'),
    importPath: path('settings', 'settingsDataManage', 'historyImport'),
    diagnosis: path('settings', 'settingsAboutApp', 'diagnosticsSaveFile'),
  }
  const fill = (paragraph) =>
    paragraph.replace(/\{(\w+)\}/g, (_, k) => {
      const value = Object.hasOwn(references, k) ? references[k] : messages[k]
      assert(value && !value.includes('undefined'), 'Missing menu label ' + locale + ' ' + k)
      return '**' + value + '**'
    })
  const home = base + lang.toLowerCase() + '/'
  const article = (slug) => home + 'guides/' + slug + '/'
  const cover = 'docs/locales/' + lang + '/README.md'
  const guide = 'docs/guides/user-guide.' + lang + '.md'
  const readmeLink = 'locales/' + lang + '/README.md'
  const handbook = 'guides/user-guide.' + lang + '.md'
  for (const path of [readmeLink, handbook, home, home + '#guides']) {
    assert(directory.includes('](' + path + ')'), 'Missing docs index target ' + path)
  }
  assert(cn.includes('](' + cover + ')') && en.includes('](' + cover + ')'), cover)
  const open = link(edition.open, base)
  const install =
    '**' + group(open, link(edition.android, android), link(edition.windows, windows)) + '**'
  const picture = (shot) => base + 'product/' + lang + '-' + shot + '.png'
  const scenes = edition.scenes
    .map(([name, , body, , , slug]) => '- **' + link(name, article(slug)) + '** ' + body)
    .join('\n')
  const pictures = edition.scenes
    .map(([, , , shot, alt]) => {
      const src = picture(shot)
      const caption = alt.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')
      return '<a href="' + src + '"><img src="' + src + '" width="30%" alt="' + caption + '"></a>'
    })
    .join('\n')
  const tasks = edition.stories
    .map((s, i) => i + 1 + '. ' + link(s.title, article(s.slug)))
    .join('\n')
  const disclaimer =
    edition.disclaimer +
    ' ' +
    group(
      link('DeepSeek chat-demo', 'https://github.com/deepseek-ai/chat-demo'),
      link('MIT', repo + '/blob/master/LICENSE')
    )
  await save(cover, [
    '# ' + edition.title,
    group(
      link(edition.home, home),
      link(edition.handbook, '../../' + handbook),
      link(copy.all, '../../README.md#languages')
    ),
    edition.intro,
    install,
    edition.price,
    '> ' + edition.availability,
    '## ' + edition.demoTitle,
    scenes,
    pictures,
    '## ' + edition.guideHeading,
    tasks,
    '## ' + edition.scopeTitle,
    edition.scope,
    '## ' + edition.billTitle,
    edition.bill + ' ' + link(edition.offer, edition.pricing),
    group(
      link(edition.handbook, '../../' + handbook),
      link(edition.release, releases),
      link('GitHub Issues', repo + '/issues')
    ),
    disclaimer,
  ])

  const sections = []
  for (const key of [
    'deepseek-api-key',
    'import-deepseek',
    'mimo-tts',
    'sync-android-windows',
    'mobile-agent',
  ]) {
    const story = edition.stories.find((s) => s.slug === key)
    const steps = story.steps
      .map(
        ([heading, detail], i) =>
          i +
          1 +
          '. **' +
          heading +
          '** ' +
          detail +
          (story.example && story.exampleAt === i ? '\n\n   > ' + story.example : '')
      )
      .join('\n')
    sections.push('## ' + story.title, story.lead, steps, story.note)
    const links = story.links.map(([name, href]) => link(name, href))
    sections.push(group(link(edition.instructions, article(key)), ...links))
    if (key === 'deepseek-api-key') sections.push(fill(copy.custom))
    if (key === 'import-deepseek') {
      sections.push(
        '## ' + copy.use,
        fill(copy.search),
        fill(copy.compress),
        fill(copy.memory),
        fill(copy.computer)
      )
    }
    if (key === 'sync-android-windows') {
      sections.push('## ' + copy.backupTitle, fill(copy.backup), copy.web)
    }
  }
  await save(guide, [
    '# FreeSeek · ' + edition.handbook,
    group(
      link('FreeSeek', '../' + readmeLink),
      open,
      link(edition.guides, home + '#guides'),
      link(copy.all, '../README.md#languages')
    ),
    '## ' + edition.downloads,
    edition.install + ' ' + link(edition.release, releases),
    copy.iphone,
    '> ' + edition.availability,
    '## ' + messages.languageSetting,
    fill(copy.language),
    ...sections,
    '## ' + edition.scopeTitle,
    edition.scope,
    '## ' + messages.usageTitle,
    edition.bill + ' ' + link(edition.offer, edition.pricing),
    '## ' + copy.photoTitle,
    fill(copy.photo),
    fill(copy.report) + ' ' + link('GitHub Issues', repo + '/issues'),
    disclaimer,
  ])
}
for (const entry of editions) await render(entry)
console.log(
  (updating ? 'Wrote' : 'Verified') +
    ' localized READMEs and user guides for ' +
    editions.length +
    ' languages'
)
