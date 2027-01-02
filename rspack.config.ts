import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from '@rspack/cli'
import {
  browserLicensePatterns,
  bundledBrowserLicenses,
} from './scripts/browser-license-patterns.mjs'
import { rspack, type Compiler, type Configuration } from '@rspack/core'

// 以 CLI 子命令判断模式（serve 为开发、build 为生产），避免依赖 shell 设置 NODE_ENV
const dev = !process.argv.includes('build')
const targets = ['chrome >= 60', 'edge >= 105', 'safari >= 16', 'firefox >= 110']
const root = path.dirname(fileURLToPath(import.meta.url))
const resolveDependencies = createRequire(import.meta.url)
const resolveMarkdownDependencies = createRequire(resolveDependencies.resolve('mdast-util-from-markdown'))
const { version } = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8')
) as { version: string }

// Bundle only this version's changelog so About works without network access.
const notesForCurrentVersion = (file: string) =>
  readFileSync(path.join(root, file), 'utf8')
    .replace(/\r\n?/g, '\n')
    .split(/^## /m)
    .find((section) => section.split(/\s+/)[0] === 'v' + version)
    ?.split('\n')
    .slice(1)
    .join('\n')
    .trim() ?? ''
const currentNotes = notesForCurrentVersion('CHANGELOG.md')
const currentNotesEn = notesForCurrentVersion('CHANGELOG.en.md')

const cssLoader = {
  loader: 'builtin:lightningcss-loader',
  options: { targets },
}

type ConfigOptions = {
  /** 公开 API 的地址，注入为 __API_ORIGIN__ */
  apiOrigin?: string
  /** 开发服务器配置，支持本地接口代理 */
  devServer?: Configuration['devServer']
}

/** 创建构建配置，支持自定义 API 地址和开发服务器选项 */
export const createConfig = ({
  apiOrigin = 'https://api.deepseek.com',
  devServer,
}: ConfigOptions = {}): Configuration => ({
  mode: dev ? 'development' : 'production',
  entry: './src/bootstrap.ts',
  target: ['web', 'es2017'],
  output: {
    path: path.resolve(root, 'dist'),
    // 运行时按当前脚本地址推导资源路径，file:// 下异步 chunk、字体都按相对位置加载
    publicPath: 'auto',
    filename: 'static/js/[name].[contenthash:8].js',
    chunkFilename: 'static/js/async/[name].[contenthash:8].js',
    cssFilename: 'static/css/[name].[contenthash:8].css',
    cssChunkFilename: 'static/css/async/[name].[contenthash:8].css',
    assetModuleFilename: 'static/media/[name].[contenthash:8][ext]',
    clean: true,
  },
  devtool: dev ? 'cheap-module-source-map' : false,
  // 开发模式预编译异步模块，保持首次加载代码高亮和公式时的页面状态
  lazyCompilation: false,
  resolve: {
    extensions: ['.tsx', '.ts', '.js'],
    alias: {
      // The browser export uses a DOM element to decode entities, which a Markdown worker cannot access.
      'decode-named-character-reference$': resolveMarkdownDependencies.resolve('decode-named-character-reference'),
    },
    // 将 .js 导入路径解析到同名 .ts、.tsx 或 .js 文件
    extensionAlias: { '.js': ['.ts', '.tsx', '.js'] },
  },
  module: {
    // CSS Modules 使用默认导出：`import styles from './x.module.css'`
    parser: { 'css/module': { namedExports: false } },
    generator: { 'css/module': { localIdentName: '[local]-[hash:6]' } },
    rules: [
      { test: /\.module\.css$/, type: 'css/module', use: [cssLoader] },
      { test: /\.css$/, exclude: /\.module\.css$/, type: 'css', use: [cssLoader] },
      {
        test: /[\\/]@jitl[\\/]quickjs-wasmfile-release-sync[\\/]dist[\\/]emscripten-module\.browser\.mjs$/,
        enforce: 'pre',
        loader: path.resolve(root, 'scripts/quickjs-browser-base.cjs'),
      },
      {
        test: /\.[cm]?[jt]sx?$/,
        // 依赖包也可能含可选链等新语法；仅排除本身按 ES5 发布的 core-js。
        exclude: /[\\/]core-js[\\/]/,
        resourceQuery: { not: [/agent-guest/] },
        loader: 'builtin:swc-loader',
        options: {
          jsc: {
            parser: { syntax: 'typescript', tsx: true },
            transform: { react: { runtime: 'automatic', development: dev } },
            externalHelpers: true,
          },
          env: { targets },
        },
        type: 'javascript/auto',
      },
      { resourceQuery: /agent-guest/, type: 'asset/source' },
      { test: /\.memory\.bin$/, type: 'asset/inline' },
      { test: /\.wasm$/, type: 'asset/resource' },
      { test: /\.(woff2?|ttf)$/, type: 'asset/resource' },
      { test: /\.(png|jpe?g|svg|webp)$/, type: 'asset/resource' },
    ],
  },
  plugins: [
    // PptxGenJS loads these branches only in Node. All presentation media is supplied as bytes.
    new rspack.IgnorePlugin({ resourceRegExp: /^node:(fs|https)$/, contextRegExp: /pptxgenjs/ }),
    // 经典 defer 脚本支持 file:// 页面的资源加载
    new rspack.HtmlRspackPlugin({
      minify: false,
      template:
        !dev && process.env.FREESEEK_PAGES === '1' ? './tmp/pages-entry.html' : './src/index.html',
      scriptLoading: 'defer',
      meta: { 'application-version': version },
    }),
    {
      apply(compiler: Compiler) {
        compiler.hooks.thisCompilation.tap('FreeSeekWebVersion', (compilation) => {
          compilation.hooks.processAssets.tap(
            {
              name: 'FreeSeekWebVersion',
              stage: rspack.Compilation.PROCESS_ASSETS_STAGE_REPORT,
            },
            () => {
              const template = compilation.getAsset('index.html')
              if (template) {
                const translations = JSON.stringify(JSON.parse(readFileSync(
                  path.resolve(root, 'src/i18n/startup.json'), 'utf8'
                ))).replaceAll('<', '\\u003c')
                const source = template.source.source().toString()
                const content = source.replace('/* FreeSeek startup translations */ {}', () => translations)
                if (source === content) { throw new Error('Missing startup translations in the page template') }
                compilation.updateAsset('index.html', new rspack.sources.RawSource(content))
              }
              const htmlAsset = !dev && compilation.getAsset('index.html')
              if (!dev && !htmlAsset) {throw new Error('Cannot protect the missing entry page')}
              if (htmlAsset) {
                const html = htmlAsset.source.source().toString().replace(/\r\n?/g, '\n')
                // The HTML plugin normalizes self-closing tags. Match the emitted markup, not the template.
                const charset = /<meta\s+charset=["']utf-8["']\s*\/?>/i.exec(html)
                if (!charset || charset.index > html.search(/<script\b/i) || /Content-Security-Policy/i.test(html)) {
                  throw new Error('Missing or ambiguous CSP insertion point in index.html')
                }
                const runtimeHashes = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)]
                  .filter(([, attrs]) => !/\bsrc\s*=/i.test(attrs))
                  .map(([, , script]) => "'sha256-" + createHash('sha256').update(script).digest('base64') + "'")
                const policy = [
                  "default-src 'self'",
                  "base-uri 'none'",
                  "object-src 'none'",
                  "form-action 'none'",
                  ["script-src 'self' 'wasm-unsafe-eval'", ...runtimeHashes].join(' '),
                  "script-src-attr 'none'",
                  "style-src 'self' 'unsafe-inline'",
                  "img-src 'self' https: http: data: blob:",
                  "media-src 'self' https: http: data: blob:",
                  "font-src 'self' data: blob:",
                  "worker-src 'self' blob:",
                  "frame-src 'self' blob:",
                  // User-defined APIs, local inference services and document workers.
                  "connect-src 'self' https: http: blob: data:",
                ].join('; ')
                const offset = charset.index + charset[0].length
                const tag = '<meta http-equiv="Content-Security-Policy" content="' + policy + '" />'
                compilation.updateAsset('index.html', new rspack.sources.RawSource(
                  html.slice(0, offset) + '\n    ' + tag + html.slice(offset)
                ))
              }
              const entry = compilation.entrypoints.get('main')?.getFiles() ?? []
              // Offline startup needs the optional compatibility group and its split dependencies.
              const app = compilation.namedChunkGroups.get('app')?.getFiles() ?? []
              const compatibility = compilation.namedChunkGroups.get('polyfills')?.getFiles() ?? []
              const files = [...new Set([...entry, ...app, ...compatibility])].filter((name) =>
                /\.(?:js|css)$/.test(name)
              )
              const worker = !dev && compilation.getAsset('sw.js')
              if (worker) {
                const source = readFileSync(path.resolve(root, 'src/pwa/sw.js'), 'utf8')
                // Keep dialogs usable offline without executing them on the initial render.
                // Include their shared chunks and styles, but not optional languages.
                const dialogs = new Set<string>()
                for (const [name, group] of compilation.namedChunkGroups) {
                  if (name.startsWith('dialog-')) {
                    for (const file of group.getFiles()) {
                      if (/\.(?:js|css)$/.test(file) && !files.includes(file)) {dialogs.add(file)}
                    }
                  }
                }
                const dialogFiles = [...dialogs].sort()
                const languageFiles = Object.fromEntries(
                  [...compilation.namedChunkGroups]
                    .filter(([name]) => name.startsWith('locale-'))
                    .map(([name, group]) => [
                      name.slice('locale-'.length),
                      group.getFiles().filter((name) => /\.(?:js|css)$/.test(name)),
                    ])
                )
                const build = createHash('sha256')
                  .update(JSON.stringify({ version, files, source, languageFiles, dialogFiles }))
                  .update(compilation.getAsset('index.html')?.source.source().toString() ?? '')
                  .digest('hex')
                  .slice(0, 16)
                compilation.updateAsset(
                  'sw.js',
                  new rspack.sources.RawSource(
                    source
                      .replace("'__FREESEEK_WEB_BUILD__'", JSON.stringify(build))
                      .replace('/* FreeSeek startup assets */ []', JSON.stringify(files))
                      .replace('/* FreeSeek dialog assets */ []', JSON.stringify(dialogFiles))
                      .replace('/* FreeSeek language packs */ {}', JSON.stringify(languageFiles))
                  )
                )
              }
              compilation.emitAsset(
                'web-version.json',
                new rspack.sources.RawSource(
                  JSON.stringify({ version, notes: currentNotes, files })
                )
              )
              if (!dev) {
                const { chunks = [] } = compilation.getStats().toJson({
                  preset: 'verbose',
                  source: false,
                  reasons: false,
                  modules: false,
                  chunkModules: true,
                  nestedModules: true,
                  chunkModulesSpace: Infinity,
                  nestedModulesSpace: Infinity,
                })
                for (const [name, content] of bundledBrowserLicenses(chunks, root)) {
                  if (!compilation.getAsset(name)) {
                    compilation.emitAsset(name, new rspack.sources.RawSource(content))
                  }
                }
              }
            }
          )
        })
      },
    },
    new rspack.DefinePlugin({
      __API_ORIGIN__: JSON.stringify(apiOrigin),
      __CURRENT_RELEASE_NOTES__: JSON.stringify(currentNotes),
      __CURRENT_RELEASE_NOTES_EN__: JSON.stringify(currentNotesEn),
    }),
    new rspack.CopyRspackPlugin({
      patterns: [
        { from: path.resolve(root, 'LICENSE'), to: 'LICENSE', toType: 'file' },
        ...browserLicensePatterns(),
        { from: path.resolve(root,'src/services/assistants/NOTICE.txt'), to: 'static/third-party/memory-search.txt', toType: 'file' },
        ...[
          'cmaps',
          'iccs',
          'standard_fonts',
          'wasm',
          'legacy/build/pdf.min.mjs',
          'legacy/build/pdf.worker.min.mjs',
          'legacy/build/pdf.renderer.min.mjs',
        ].map((name) => ({
          from: path.resolve(root, 'node_modules/pdfjs-dist', name),
          to: 'static/pdfjs/' + path.basename(name),
          toType: name.endsWith('.mjs') ? ('file' as const) : ('dir' as const),
          // XFA rendering is disabled (enableXfa: false), so quickjs-eval (~478 KB) is unused.
          ...(name === 'wasm' && {
            globOptions: { ignore: ['**/quickjs-eval.*', '**/LICENSE_*QUICKJS'] },
          }),
        })),
        {
          from: path.resolve(root, 'src/services/tasks/pdfRuntime.mjs'),
          to: 'static/pdfjs/runtime.mjs',
          toType: 'file',
        },
        { from: path.resolve(root, 'src/assets/logo.png'), to: 'startup-mark.png', toType: 'file' },
        { from: path.resolve(root, 'src/assets/logo-classic.png'), to: 'startup-classic.png', toType: 'file' },
        // 网页 App（PWA）外壳：manifest、Service Worker 与图标按原样放到站点根目录
        { from: path.resolve(root, 'src/pwa'), to: '.', toType: 'dir' },
      ],
    }),
  ],
  performance: { hints: false },
  devServer: { port: 8090, ...devServer },
})

// eslint-disable-next-line import/no-default-export
export default defineConfig(createConfig())
