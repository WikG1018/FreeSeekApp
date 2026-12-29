// Published by the Pages job only. The native apps keep their unmodified entry point.
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zh } from './zh.mjs'
import { en } from './en.mjs'
import { editions, populate } from './editions.mjs'
import { renderExamples } from './examples.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const base = 'https://wikg1018.github.io/FreeSeekApp/'
const repo = 'https://github.com/WikG1018/FreeSeekApp'
const release = repo + '/releases/latest'
const names = { 'zh-CN': '简体中文', en: 'English' }
const languageName = (edition) => edition.name ?? names[edition.lang]
const languageCode = (edition) =>
  ({ 'zh-CN': '简中', 'zh-TW': '繁中', 'pt-BR': 'PT', ar: 'عربي' })[edition.lang] ??
  edition.lang.toUpperCase()
const langs = [zh, en, ...editions]
const route = (edition, slug) =>
  (edition === zh ? '' : edition.lang.toLowerCase() + '/') +
  (slug ? 'guides/' + slug + '/' : edition === zh ? 'about/' : '')
const locale = (l) =>
  ({
    en: 'en_US',
    ja: 'ja_JP',
    ko: 'ko_KR',
    es: 'es_ES',
    ru: 'ru_RU',
    fr: 'fr_FR',
    de: 'de_DE',
    id: 'id_ID',
    vi: 'vi_VN',
    ar: 'ar_AR',
  })[l.lang] ?? l.lang.replace('-', '_')
const esc = (s) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
const file = (name) => resolve(root, name)
const save = async (name, content) => {
  const path = file(name)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content.trim() + '\n')
}
const read = (name) => readFile(file(name), 'utf8')
const assets = 'product/'
const link = (href, text, attr = '') => `<a href="${esc(href)}"${attr}>${esc(text)}</a>`
const arrow =
  '<svg class="arrow" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 12h17m-7-7 7 7-7 7"/></svg>'
const paths = {
  android:
    '<path d="M6.7 7.4 4.9 4.2m12.4 3.2 1.8-3.2M2 17a10 10 0 0 1 20 0z"/><path d="M7.4 12.9h.2m8.8 0h.2" stroke-width="2.8"/>',
  windows:
    '<path fill="currentColor" stroke="none" d="M2 4.8 10.2 3.7v7.4H2zm10-1.4L22 2v9.1H12zM2 12.8h8.2v7.5L2 19.2zm10 0h10V22l-10-1.5z"/>',
  web: '<circle cx="12" cy="12" r="9.5"/><ellipse cx="12" cy="12" rx="4.2" ry="9.5"/><path d="M3 12h18"/>',
}
const icon = (name) =>
  `<svg width="20" height="20" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8">${paths[name]}</svg>`
const languageMenu = (page, prefix, slug) => {
  const label = page.languageLabel ?? (page === zh ? '切换语言' : 'Language')
  return `<details class="languages"><summary aria-label="${esc(label)}" title="${esc(label)}">${icon('web')}<bdi>${languageCode(page)}</bdi></summary>
    <div>${langs.map((l) => link(prefix + route(l, slug), languageName(l), ` hreflang="${l.lang}" lang="${l.lang}" dir="auto"${l.lang === page.lang ? ' aria-current="page"' : ''}`)).join('')}</div></details>`
}
const textTitle = (l, g) => (g ? g.title + ' | FreeSeek' : l.title)
function meta(l, path, heading, description, g, app = false) {
  const canonical = base + path
  const image = base + assets + 'cover-' + l.lang + '.png'
  return `<title>${esc(heading)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${canonical}">
${
  app
    ? langs
        .map((t) => `<link rel="help" hreflang="${t.lang}" href="${base + route(t)}">`)
        .join('\n')
    : [...langs.map((t) => [t.lang, t]), ['x-default', zh]]
        .map(
          ([lang, t]) =>
            `<link rel="alternate" hreflang="${lang}" href="${base + route(t, g?.slug)}">`
        )
        .join('\n')
}
<meta property="og:type" content="${g ? 'article' : 'website'}">
<meta property="og:site_name" content="FreeSeek">
<meta property="og:locale" content="${locale(l)}">
${
  app
    ? ''
    : langs
        .filter((t) => t.lang !== l.lang)
        .map((t) => `<meta property="og:locale:alternate" content="${locale(t)}">`)
        .join('\n')
}
<meta property="og:title" content="${esc(heading)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${canonical}">
<meta property="og:image" content="${image}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(l.title)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="${image}">
<meta name="twitter:title" content="${esc(heading)}">
<meta name="twitter:description" content="${esc(description)}">`
}

if (process.argv.includes('--entry')) {
  const template = await read('src/index.html')
  const mark = '<section id="fs-startup" role="status" aria-live="polite">'
  const help = `<noscript><h1>FreeSeek 畅聊</h1><p>${zh.noScript}</p><p lang="en">${en.noScript}</p><p><a href="./about/">产品介绍与教程</a> · <a href="./en/" lang="en">About FreeSeek</a></p></noscript>`
  if (!template.includes(mark) || !template.includes('<title>FreeSeek</title>')) {
    throw Error('Check the app entry template')
  }
  // Supply the final HTML to Rspack before it computes the normal offline shell digest.
  await save(
    'tmp/pages-entry.html',
    template
      .replace('<title>FreeSeek</title>', meta(zh, '', zh.appTitle, zh.appDescription, null, true))
      .replace(mark, mark + '\n      ' + help)
  )
} else {
  await build()
}

async function build() {
  const readme = await read('README.md')
  const urls = { web: base }
  for (const platform of ['android', 'windows']) {
    const match = readme.match(new RegExp('^\\[' + platform + '-download\\]: (https://\\S+)$', 'm'))
    if (!match || !match[1].startsWith(repo + '/releases/download/v')) {
      throw Error('Missing release URL: ' + platform)
    }
    urls[platform] = match[1]
  }
  const sitemap = [base]
  await mkdir(file('dist/' + assets), { recursive: true })
  // Keep Google Search Console verification at the Pages project root across deployments.
  const verification = 'googleb763f869b4e34fc8.html'
  await copyFile(file('docs/site/' + verification), file('dist/' + verification))
  for (const [source, dest] of [
    ['src/assets/share-whales.webp', 'whales.webp'],
    ['src/assets/logo.png', 'logo.png'],
    ['docs/site/site.css', 'site.css'],
  ]) {
    await copyFile(file(source), file('dist/' + assets + dest))
  }
  const labels = await renderExamples(root, file('dist/' + assets), editions)
  for (const l of [zh, en, ...editions.map((item) => populate(item, labels[item.lang]))]) {
    const lang = l.lang
    const entry = route(l)
    if (l === zh || l === en) {
      const folder = 'docs/screenshots/current/' + (l === en ? 'en-US/' : '')
      await copyFile(
        file('docs/site/cover-' + lang + '.png'),
        file('dist/' + assets + 'cover-' + lang + '.png')
      )
      const shots = new Set([...l.scenes.map((s) => s[3]), ...l.stories.map((s) => s.shot)])
      for (const shot of shots) {
        await copyFile(
          file(folder + shot + '.png'),
          file('dist/' + assets + lang + '-' + shot + '.png')
        )
      }
    }
    const guide =
      repo + '/blob/master/docs/guides/user-guide' + (l === zh ? '' : '.' + lang) + '.md'
    for (const g of [undefined, ...l.stories]) {
      const path = route(l, g?.slug),
        prefix = '../'.repeat(path.split('/').length - 1)
      const url = (slug) => prefix + route(l, slug)
      const home = prefix + entry,
        picture = (name) => prefix + assets + name
      const img = (shot, alt, lazy = false) =>
        `<a class="shot" href="${picture(lang + '-' + shot + '.png')}"><img ${lazy ? 'loading="lazy" ' : ''}width="${l.locale ? 780 : 1080}" height="${l.locale ? 1690 : 2340}" src="${picture(lang + '-' + shot + '.png')}" alt="${esc(alt)}"></a>`
      const downloads = `<div class="buttons">${['android', 'windows', 'web'].map((k) => `<a href="${k === 'web' ? prefix : urls[k]}">${icon(k)}${k === 'web' ? l.open : l[k]}</a>`).join('')}</div>`
      const header = `<a class="skip" href="#main">${l.skip}</a><header><nav aria-label="${l.home}">
       <a class="brand" dir="ltr" href="${home}"><img src="${picture('logo.png')}" width="45" height="45" alt="">FreeSeek</a>
       ${link(home + '#demo', l.demo, ' class="demo-link"')}${link(home + '#guides', l.guides)}
       <a class="github" dir="ltr" href="${repo}">GitHub${arrow}</a>
       ${languageMenu(l, prefix, g?.slug)}
     </nav></header>`
      const footer = `<footer><div class="footer-links">${link(home, l.home)}${link(guide, l.handbook)}${link(release, l.release)}${link(repo, 'GitHub')}${link(repo + '/blob/master/LICENSE', 'MIT')}</div><p>${l.disclaimer}</p></footer>`
      const find = (id) => l.stories.find((s) => s.slug === id)
      const heading = textTitle(l, g)
      const schema = g
        ? {
            '@context': 'https://schema.org',
            '@type': 'Article',
            headline: g.title,
            inLanguage: lang,
            url: base + path,
            description: g.description,
            image: base + assets + lang + '-' + g.shot + '.png',
          }
        : {
            '@context': 'https://schema.org',
            '@type': 'SoftwareApplication',
            name: l.app,
            url: base + entry,
            inLanguage: lang,
            description: l.description,
            operatingSystem: 'Android, Windows, Web',
            applicationCategory: 'CommunicationApplication',
            image: base + assets + 'cover-' + lang + '.png',
            license: repo + '/blob/master/LICENSE',
            isAccessibleForFree: true,
          }
      const main = g
        ? `<main id="main" class="guide">
       <a class="back" href="${home}#guides">${arrow}${l.guides}</a>
       <article>
       <div class="copy">
       <h1>${esc(g.title)}</h1><p class="lead">${esc(g.lead)}</p>
       <ol class="steps">${g.steps.map(([h, p], i) => `<li><h2>${esc(h)}</h2><p>${esc(p)}</p>${g.example && i === g.exampleAt ? `<blockquote><strong>${l.sample}</strong>${esc(g.example)}</blockquote>` : ''}</li>`).join('')}</ol>
       <h2>${l.fee}</h2><p>${esc(g.note)}</p>
       ${g.links.length ? `<div class="links">${g.links.map(([txt, href]) => link(href, txt)).join('')}</div>` : ''}
       </div>
       <figure>${img(g.shot, g.alt)}<figcaption>${esc(g.alt)}</figcaption></figure>
       </article>
       <section class="get"><h2>${l.downloads}</h2>${downloads}<p>${esc(l.install)} <span data-platform-languages>${esc(l.availability)}</span></p></section>
       <aside>${l.next} <a href="${url(g.next)}">${esc(find(g.next).title)}${arrow}</a></aside>
       </main>`
        : `<main id="main">
       <section class="hero">
         <div><h1>${l.headline[0]}<br><span>${l.headline[1]}</span></h1>
         <p class="lead">${l.intro}</p>${downloads}<p class="price">${l.price} <span data-platform-languages>${esc(l.availability)}</span></p></div>
         <img class="art" src="${picture('whales.webp')}" width="1024" height="1536" fetchpriority="high" alt="">
       </section>
       <section id="demo" class="demo"><h2>${l.demoTitle}</h2>
       <fieldset><legend>${l.label}</legend>
       ${l.scenes
         .map(
           (
             [label, h, p, shot, alt, slug],
             i
           ) => `<input type="radio" name="demo" id="scene-${i}" ${i === 0 ? 'checked' : ''}>
       <label for="scene-${i}">${label}</label>
       <div class="scene"><div><h3>${h}</h3><p>${p}</p><a class="more" href="${url(slug)}">${l.instructions}${arrow}</a></div><figure>${img(shot, alt, true)}<figcaption>${l.zoom}</figcaption></figure></div>`
         )
         .join('')}
       </fieldset></section>
       <section class="guides" id="guides"><h2>${l.guideHeading}</h2><ul>${l.stories.map((s) => `<li><a href="${url(s.slug)}">${esc(s.title)}${arrow}</a></li>`).join('')}</ul></section>
       <section class="questions"><div><h2>${l.scopeTitle}</h2><p>${l.scope}</p></div><div><h2>${l.billTitle}</h2><p>${l.bill}</p>${link(l.pricing, l.offer)}</div></section>
       </main>`
      await save(
        'dist/' + path + 'index.html',
        `<!doctype html>
<html lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
${meta(l, path, heading, g?.description ?? l.description, g)}
<link rel="icon" href="${picture('logo.png')}">
<link rel="stylesheet" href="${picture('site.css')}">
<script type="application/ld+json">${JSON.stringify(schema).replaceAll('<', '\\u003c')}</script>
</head><body>${header}${main}${footer}</body></html>`
      )
      sitemap.push(base + path)
    }
  }
  await save(
    'dist/sitemap.xml',
    '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
      sitemap.map((url) => '  <url><loc>' + url + '</loc></url>').join('\n') +
      '\n</urlset>'
  )
}
