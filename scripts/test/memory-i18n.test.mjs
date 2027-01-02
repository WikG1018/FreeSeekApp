import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { build } from 'esbuild'

const require = createRequire(import.meta.url)

const loadMemoryModule = async () => {
  const result = await build({
    entryPoints: ['src/services/assistants/memory.ts'],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'node24',
    define: { __API_ORIGIN__: '"https://api.deepseek.com"' },
    loader: { '.bin': 'dataurl' },
    plugins: [
      {
        name: 'stub-browser-only',
        setup(build) {
          const stubs = {
            '../chat/branches.js': 'export const getVisibleMessages = () => []',
            '../chat/db.js': 'export const loadSession = async () => undefined',
            '../chat/contextCompression.js':
              'export const estimatedTokens = (text) => Math.ceil(String(text).length / 2)',
            '../api/client.js': 'export const API_ORIGIN = "https://api.deepseek.com"',
            '../api/types.js': 'export const supportsOfficialChatExtensions = () => false',
            '../diagnostics/log.js': 'export const logEvent = () => {}',
            '../providers.js': 'export const useProviders = { getState: () => ({ profiles: [] }) }',
            './wordIndex.js':
              'export const prepareWordIndex = async () => {}; export const semanticMatches = () => []',
            './library.js': `
              import { sensitiveMemory } from './automaticRules.js'
              export const MEMORY_TEXT_LIMIT = 400
              export const containsCredential = (text) => sensitiveMemory(text)
              export const allowMemory = async () => {}
              export const canSendMemory = () => false
              export const readAssistantLibrary = async () => undefined
              export const useAssistantLibrary = { subscribe: () => () => {}, getState: () => ({ ready: true, failed: false, data: { enabled: true, memories: [], conflicts: [], jobs: [], agents: [] } }) }
            `,
          }
          build.onResolve({ filter: /^\.\.?\// }, (args) =>
            args.importer.endsWith('memory.ts') && Object.hasOwn(stubs, args.path)
              ? { path: args.path, namespace: 'stub' }
              : null
          )
          build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({
            contents: stubs[args.path],
            resolveDir: 'src/services/assistants',
          }))
        },
      },
    ],
  })
  const mod = { exports: {} }
  const prevWindow = globalThis.window
  const prevLocalStorage = globalThis.localStorage
  const store = new Map()
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  }
  globalThis.window = globalThis
  try {
    new Function('exports', 'require', 'module', result.outputFiles[0].text)(
      mod.exports,
      require,
      mod
    )
  } finally {
    globalThis.window = prevWindow
    globalThis.localStorage = prevLocalStorage
  }
  return mod.exports
}

const { selectMemories, suggestMemoryNotes } = await loadMemoryModule()

const note = (id, text) => ({
  id,
  revision: 'r1',
  text,
  pinned: false,
  updatedAt: 1_700_000_000_000,
})

test('selectMemories recalls Japanese Katakana and Hiragana memories without particle false positives', () => {
  const notes = [
    note('ramen', '私はラーメンとコーヒーが好きです'),
    note('kyoto', '私は京都に住んでいます'),
    note('tea', '毎朝ほうじ茶を飲んでいます'),
  ]

  const ramenHits = selectMemories(notes, 'おすすめのラーメンはありますか？', undefined, 800)
  assert.deepEqual(
    ramenHits.map((n) => n.id),
    ['ramen']
  )

  const coffeeHits = selectMemories(notes, 'コーヒーのお店を探しています', undefined, 800)
  assert.deepEqual(
    coffeeHits.map((n) => n.id),
    ['ramen']
  )

  const teaHits = selectMemories(notes, 'ほうじ茶に合うお菓子を教えてください', undefined, 800)
  assert.deepEqual(
    teaHits.map((n) => n.id),
    ['tea']
  )

  // Sharing only polite endings (です / ます / ています / ください) must not trigger false recall.
  const unrelated = selectMemories(notes, '明日の天気予報を教えてください。傘は必要ですか？', undefined, 800)
  assert.deepEqual(
    unrelated.map((n) => n.id),
    []
  )
})

test('suggestMemoryNotes extracts durable preferences across all supported languages', () => {
  const samples = [
    ['记住：我平时写代码优先用 TypeScript', '我平时写代码优先用 TypeScript'],
    ['Please remember: I prefer concise bullet points.', 'I prefer concise bullet points.'],
    ['請記住我喜歡喝無糖美式', '我喜歡喝無糖美式'],
    ['これから簡潔に答えてください。', '簡潔に答えてください'],
    ['앞으로는 짧게 답변해 주세요.', '짧게 답변해 주세요.'],
    ['Retiens que je préfère les réponses courtes.', 'je préfère les réponses courtes.'],
    ['Merke dir, dass ich kurze Antworten bevorzuge.', 'ich kurze Antworten bevorzuge.'],
    ['Recuerda que prefiero respuestas breves.', 'prefiero respuestas breves.'],
    ['Lembre-se que prefiro respostas curtas.', 'prefiro respostas curtas.'],
    ['Запомни, что я предпочитаю краткие ответы.', 'я предпочитаю краткие ответы.'],
    ['Ingat bahwa saya suka jawaban singkat.', 'saya suka jawaban singkat.'],
    ['Hãy ghi nhớ tôi thích câu trả lời ngắn gọn.', 'tôi thích câu trả lời ngắn gọn.'],
    ['تذكر أنني أفضل الإجابات المختصرة', 'أفضل الإجابات المختصرة'],
  ]

  for (const [input, expected] of samples) {
    const suggestions = suggestMemoryNotes(input)
    assert.equal(suggestions.length, 1, `Expected suggestion for: ${input}`)
    assert.equal(suggestions[0], expected)
  }
})

test('suggestMemoryNotes ignores secrets, questions, and third-party statements in foreign languages', () => {
  assert.deepEqual(suggestMemoryNotes('私のパスワードは secret12345 です'), [])
  assert.deepEqual(suggestMemoryNotes('友達はコーヒーが好きです'), [])
  assert.deepEqual(suggestMemoryNotes('Retiens-tu mon mot de passe ?'), [])
  assert.deepEqual(suggestMemoryNotes('Mon ami préfère le thé vert.'), [])
})

test('memory suggestions keep statements without turning questions or quotations into preferences', () => {
  for (const text of [
    '我更喜欢绿茶吗？',
    'I prefer coffee? Is that right?',
    '私はコーヒーが好きですか？',
    '저는 커피를 좋아하나요？',
    'Ich mag Kaffee? Und danach?',
    'أنا أحب القهوة؟',
    'Wie geht es dir? „Ich mag Kaffee.“',
    'Je préfère « le thé » ? Et toi ?',
    '「私はコーヒーが好き。これから短く答えて。」',
    '~~~text\nI prefer lemon tea\n~~~',
  ]) {
    assert.deepEqual(suggestMemoryNotes(text), [], text)
  }
  assert.deepEqual(suggestMemoryNotes('我更喜欢绿茶吗？我平时喝咖啡。'), ['我平时喝咖啡'])
  assert.deepEqual(suggestMemoryNotes('أنا أحب القهوة؟ أنا أحب الشاي.'), ['أنا أحب الشاي.'])
})

test('Japanese recall distinguishes a short subject from a shared sentence ending', () => {
  const notes = [
    note('trip', '来年は大阪に行きたいです'),
    note('bread', '私は毎朝パンを食べます'),
    note('panda', 'パンダの写真を集めます'),
  ]
  assert.deepEqual(selectMemories(notes, '東京に行きたいです', undefined, 800), [])
  assert.deepEqual(selectMemories(notes, 'パンのおすすめは？', undefined, 800).map(n => n.id), ['bread'])
})
