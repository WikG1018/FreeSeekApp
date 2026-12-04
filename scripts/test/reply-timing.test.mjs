import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createReplyOutputMeter, readReplyTiming } from '../../src/services/chat/replyTiming.ts'

const start = { type: 'message_start', message: {} }
const text = { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '答' } }
const usage = (tokens) => ({ type: 'message_usage', usage: { output_tokens: tokens } })
const stop = { type: 'message_stop' }
const sideTool = (type) => ({ type: 'content_block_start', index: 1, content_block: { type } })

test('reply speed uses matching counts and excludes waits before, between and after output', () => {
  const meter = createReplyOutputMeter()
  for (const [event, time] of [
    [start, 0],
    [text, 150],
    [text, 200],
    [sideTool('server_tool_use'), 225],
    [sideTool('web_search_tool_result'), 1250],
    [text, 1270],
    [text, 1380],
    [usage(40), 1460],
    [stop, 1500],
    [start, 2600],
    [text, 2700],
    [text, 2830],
    [usage(60), 3000],
    [stop, 3050],
  ])
    meter.observe(event, time)
  assert.deepEqual(meter.finish(), { elapsedMs: 290, tokens: 100 })
})

test('a buffered answer or a request without reported output provides no speed', () => {
  const meter = createReplyOutputMeter()
  meter.observe(start, 0)
  meter.observe(text, 150)
  meter.observe(text, 150)
  meter.observe(usage(120), 150)
  meter.observe(stop, 150)
  meter.observe(start, 200)
  meter.observe(text, 240)
  meter.observe(text, 340)
  assert.equal(meter.finish(), undefined)
})

test('missing or damaged timing does not obscure saved reply data', () => {
  assert.equal(readReplyTiming(undefined), undefined)
  assert.equal(readReplyTiming({ elapsedMs: -1 }), undefined)
  assert.deepEqual(
    readReplyTiming({ elapsedMs: 78_000, generation: { elapsedMs: 0, tokens: 10 } }),
    {
      elapsedMs: 78_000,
      generation: undefined,
    }
  )
  const valid = { elapsedMs: 78_000, generation: { elapsedMs: 44_000, tokens: 2_101 } }
  assert.deepEqual(readReplyTiming(valid), valid)
})
