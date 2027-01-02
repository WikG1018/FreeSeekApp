import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { buildSync } from 'esbuild'

const require = createRequire(import.meta.url)
const loadToolProtocols = () => {
  const result = buildSync({
    entryPoints: ['src/services/api/toolProtocols.ts'],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'node24',
  })
  const mod = { exports: {} }
  new Function('exports', 'require', 'module', result.outputFiles[0].text)(
    mod.exports,
    require,
    mod
  )
  return mod.exports
}

const { collectProviderSearchTurn, compactTaskResults } = loadToolProtocols()

test('compactTaskResults shortens older Gemini output and error responses without adding text keys', () => {
  const largeOutput = 'A'.repeat(1600) + 'OLD_OUTPUT_MIDDLE' + 'B'.repeat(1600)
  const largeError = 'E'.repeat(1600) + 'OLD_ERROR_MIDDLE' + 'F'.repeat(1600)
  const recentOutput = 'R'.repeat(1600) + 'RECENT_MIDDLE' + 'S'.repeat(1600)

  const firstTurn = collectProviderSearchTurn(
    { contents: [{ role: 'user', parts: [{ text: 'Start' }] }] },
    'gemini'
  )
  firstTurn.read({
    candidates: [
      {
        content: {
          parts: [
            { functionCall: { id: 'c1', name: 'read_web_page', args: { url: 'https://a.test' } } },
            { functionCall: { id: 'c2', name: 'read_web_page', args: { url: 'https://b.test' } } },
          ],
        },
        finishReason: 'STOP',
      },
    ],
  })
  const afterFirst = firstTurn.finish().continuation([
    { text: largeOutput },
    { text: largeError, isError: true },
  ])

  const secondTurn = collectProviderSearchTurn(afterFirst, 'gemini')
  secondTurn.read({
    candidates: [
      {
        content: {
          parts: [
            { functionCall: { id: 'c3', name: 'read_web_page', args: { url: 'https://c.test' } } },
          ],
        },
        finishReason: 'STOP',
      },
    ],
  })
  const afterSecond = secondTurn.finish().continuation([{ text: recentOutput }])
  const compacted = compactTaskResults(afterSecond, 'gemini', 2000)

  const oldParts = compacted.contents[2].parts
  const recentParts = compacted.contents[4].parts
  assert.equal(oldParts[0].functionResponse.response.output.includes('OLD_OUTPUT_MIDDLE'), false)
  assert.equal(
    oldParts[0].functionResponse.response.output.includes('[Earlier result shortened.'),
    true
  )
  assert.equal(Object.hasOwn(oldParts[0].functionResponse.response, 'text'), false)
  assert.equal(oldParts[1].functionResponse.response.error.includes('OLD_ERROR_MIDDLE'), false)
  assert.equal(
    oldParts[1].functionResponse.response.error.includes('[Earlier result shortened.'),
    true
  )
  assert.equal(Object.hasOwn(oldParts[1].functionResponse.response, 'text'), false)
  assert.equal(recentParts[0].functionResponse.response.output.includes('RECENT_MIDDLE'), true)
})

test('compactTaskResults strips old Anthropic images and shortens text blocks inside array tool results', () => {
  const largeText = 'T'.repeat(1600) + 'OLD_ANTHROPIC_MIDDLE' + 'U'.repeat(1600)
  const recentText = 'N'.repeat(1600) + 'RECENT_ANTHROPIC_MIDDLE' + 'M'.repeat(1600)

  const firstTurn = collectProviderSearchTurn(
    { messages: [{ role: 'user', content: [{ type: 'text', text: 'Inspect' }] }] },
    'anthropic'
  )
  firstTurn.read({
    type: 'message',
    content: [{ type: 'tool_use', id: 'tu1', name: 'inspect_visual', input: {} }],
  })
  const afterFirst = firstTurn.finish().continuation([
    { text: largeText, images: ['AAAA'], references: ['create_3d_model'] },
  ])

  const secondTurn = collectProviderSearchTurn(afterFirst, 'anthropic')
  secondTurn.read({
    type: 'message',
    content: [{ type: 'tool_use', id: 'tu2', name: 'inspect_visual', input: {} }],
  })
  const afterSecond = secondTurn.finish().continuation([
    { text: recentText, images: ['BBBB'] },
  ])
  const compacted = compactTaskResults(afterSecond, 'anthropic', 2000)

  const oldBlocks = compacted.messages[2].content[0].content
  const recentBlocks = compacted.messages[4].content[0].content
  assert.equal(oldBlocks.some((item) => item.type === 'image'), false)
  assert.equal(oldBlocks.some((item) => item.type === 'tool_reference'), true)
  assert.equal(oldBlocks[0].text.includes('OLD_ANTHROPIC_MIDDLE'), false)
  assert.equal(oldBlocks[0].text.includes('[Earlier result shortened.'), true)
  assert.equal(recentBlocks.some((item) => item.type === 'image'), true)
  assert.equal(recentBlocks[0].text.includes('RECENT_ANTHROPIC_MIDDLE'), true)
})
