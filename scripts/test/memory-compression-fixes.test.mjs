import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { build } from 'esbuild'

const require = createRequire(import.meta.url)

const bundleModule = async (entryPoint, stubs = {}) => {
  const result = await build({
    entryPoints: [entryPoint],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'node24',
    define: { __API_ORIGIN__: '"https://api.deepseek.com"' },
    plugins: [
      {
        name: 'stub-deps',
        setup(buildApi) {
          buildApi.onResolve({ filter: /^\.\.?\// }, (args) =>
            Object.hasOwn(stubs, args.path) ? { path: args.path, namespace: 'stub' } : null
          )
          buildApi.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({
            contents: stubs[args.path],
            resolveDir: 'src/services/chat',
          }))
        },
      },
    ],
  })
  const mod = { exports: {} }
  new Function('exports', 'require', 'module', result.outputFiles[0].text)(
    mod.exports,
    require,
    mod
  )
  return mod.exports
}

const rules = await bundleModule('src/services/assistants/automaticRules.ts')
const compressionSettings = await bundleModule('src/services/chat/compressionSettings.ts')
const compressionBudget = await bundleModule('src/services/chat/compressionBudget.ts', {
  '../providers.js': `
    export const OFFICIAL_CONTEXT_WINDOW = 1048576
    export const OFFICIAL_OUTPUT_LIMIT = 65536
    export const modelSettingsFor = () => undefined
    export const providerModelContextLimits = () => ({ totalWindow: 128000 })
    export const providerModelOutputLimit = () => 8192
    export const providerOutputBudget = () => 8192
  `,
  '../providerCatalogLimits.js': `
    export const acceptedModelInput = () => undefined
    export const cachedProviderLimits = () => undefined
  `,
})

test('sensitiveMemory blocks Chinese ID ending in X and bare 11-digit mobile numbers without breaking ordinary numbers', () => {
  assert.equal(rules.sensitiveMemory('11010119900307123X'), true)
  assert.equal(rules.sensitiveMemory('证件号 31010519920512004x'), true)
  assert.equal(rules.sensitiveMemory('联系我 13812345678 即可'), true)
  assert.equal(rules.sensitiveMemory('手机号是 18600001111'), true)
  assert.equal(rules.sensitiveMemory('我平时写 TypeScript 和 PostgreSQL，接口 P99 要求 29ms'), false)
  assert.equal(rules.sensitiveMemory('项目预算大约 120000 元，工期 30 天'), false)
})

test('supportedConclusion accepts mild natural phrasing while blocking hallucinations and polarity flips', () => {
  assert.equal(
    rules.supportedConclusion(
      '偏好使用 Python 编程',
      ['我平时写 Python', '写脚本我都用 Python'],
      ['我平时写 Python', '写脚本我都用 Python']
    ),
    true
  )
  assert.equal(
    rules.supportedConclusion(
      '核对图纸时偏好先看总表',
      ['先看总表', '先看总表'],
      ['核对图纸时，我喜欢先看总表。', '审核工程图纸时我更想先看总表。']
    ),
    true
  )
  assert.equal(
    rules.supportedConclusion(
      '喜欢喝咖啡',
      ['先看总表', '先看总表'],
      ['核对图纸时，我喜欢先看总表。', '审核工程图纸时我更想先看总表。']
    ),
    false
  )
  assert.equal(
    rules.supportedConclusion(
      '不喜欢 Python',
      ['Python', 'Python'],
      ['我平时写 Python', '写脚本我都用 Python']
    ),
    false
  )
})

test('normalizeCompressionPreferences validates bounds, strips control characters and caps templates', () => {
  const templates = Array.from({ length: 12 }, (_, i) => ({
    id: `t-${i}`,
    name: ` 模板\u0007 ${i} `,
    instruction: `保留字段 ${i}\u0000\r\n第二行`,
    style: i % 2 === 0 ? 'technical' : 'invalid-style',
    density: i % 2 === 0 ? 'detailed' : 'weird',
  }))
  const normalized = compressionSettings.normalizeCompressionPreferences({
    threshold: 0.5,
    keepRecentRounds: 99,
    style: 'story',
    density: 'brief',
    customInstruction: 'a'.repeat(400),
    activeTemplateId: 't-2',
    model: { mode: 'fixed', providerId: 'deepseek', model: 'deepseek-chat' },
    templates,
  })
  assert.equal(normalized.threshold, 0.8)
  assert.equal(normalized.keepRecentRounds, 20)
  assert.equal(normalized.style, 'story')
  assert.equal(normalized.density, 'brief')
  assert.equal(normalized.customInstruction.length, 300)
  assert.equal(normalized.activeTemplateId, 't-2')
  assert.deepEqual(normalized.model, { mode: 'fixed', providerId: 'deepseek', model: 'deepseek-chat' })
  assert.equal(normalized.templates.length, 8)
  assert.equal(normalized.templates[0].name, '模板 0')
  assert.equal(normalized.templates[0].instruction, '保留字段 0\n第二行')
  assert.equal(normalized.templates[1].style, 'balanced')
  assert.equal(normalized.templates[1].density, 'balanced')
})

test('compressionWritingTarget scales smoothly with brief / balanced / detailed density', () => {
  const brief = compressionBudget.compressionWritingTarget('leaf', 20000, 'brief')
  const balanced = compressionBudget.compressionWritingTarget('leaf', 20000, 'balanced')
  const detailed = compressionBudget.compressionWritingTarget('leaf', 20000, 'detailed')
  assert.equal(balanced, 2000)
  assert.ok(brief < balanced, `Expected brief (${brief}) < balanced (${balanced})`)
  assert.ok(detailed > balanced, `Expected detailed (${detailed}) > balanced (${balanced})`)
})

test('isLightweightCompressionModel distinguishes economy models from heavyweight reasoning models', () => {
  assert.equal(compressionSettings.isLightweightCompressionModel('deepseek-chat'), true)
  assert.equal(compressionSettings.isLightweightCompressionModel('deepseek-flash'), true)
  assert.equal(compressionSettings.isLightweightCompressionModel('gpt-4o-mini'), true)
  assert.equal(compressionSettings.isLightweightCompressionModel('claude-3-5-haiku'), true)
  assert.equal(compressionSettings.isLightweightCompressionModel('deepseek-reasoner'), false)
  assert.equal(compressionSettings.isLightweightCompressionModel('deepseek-v4-pro'), false)
  assert.equal(compressionSettings.isLightweightCompressionModel('claude-opus-4'), false)
})
