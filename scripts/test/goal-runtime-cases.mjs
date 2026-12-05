import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'

const source = await readFile(new URL('../../dist/agent-kernel.js', import.meta.url), 'utf8')
const runtime = runInNewContext(source + '\nFreeSeekAgentKernel', {}, { timeout: 3000 })
const now = 1_795_300_000_000
let tests = 0
const check = (name, run) => {
  run()
  tests++
  console.log('PASS', name)
}

const tool = (name, args) => ({
  id: name,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
})
const create = (names, criteria, requestLimit = 12) =>
  runtime.create(
    JSON.stringify({
      run: {
        id: 'fixture',
        mode: 'goal',
        status: 'running',
        revision: 0,
        criteria,
        met: [],
        budgetMinutes: 5,
        budgetRequests: 12,
        requestLimit,
        segmentRequests: 0,
        totalRequests: 0,
        startedAt: now,
        elapsedMs: 0,
      },
      protocol: 'openai',
      body: { model: 'fixture', messages: [{ role: 'user', content: 'Run the fixture.' }] },
      definitions: names.map((name) => ({
        name,
        description: name,
        parameters: { type: 'object' },
      })),
      links: [],
      files: [],
    })
  )
const view = (state) =>
  JSON.parse(runtime.view(typeof state === 'string' ? state : JSON.stringify(state)))
const next = (state, elapsed = 1) =>
  JSON.parse(runtime.next(typeof state === 'string' ? state : JSON.stringify(state), now + elapsed))
const apply = (stage, content, calls = []) =>
  runtime.apply(
    JSON.stringify(stage.state),
    JSON.stringify({
      confirmed: true,
      content: JSON.stringify({
        choices: [
          {
            finish_reason: calls.length ? 'tool_calls' : 'stop',
            message: { role: 'assistant', content, ...(calls.length && { tool_calls: calls }) },
          },
        ],
        usage: {
          prompt_tokens: 20,
          completion_tokens: 5,
          prompt_tokens_details: { cached_tokens: 10 },
        },
      }),
    })
  )

check(
  'healthy rounds continue across 15, 30 and 60 minutes until the cumulative request budget',
  () => {
    let state = create(['calculate'], ['Collect results.'], 4)
    for (const minute of [1, 16, 31, 61]) {
      const stage = next(state, minute * 60_000)
      assert.equal(stage.effect?.kind, 'model')
      state = apply(stage, 'Progress at minute ' + minute, [
        tool('calculate', {
          calculations: [{ operation: 'add', values: [minute, 1] }],
        }),
      ])
    }
    const exhausted = next(state, 62 * 60_000)
    assert.equal(exhausted.state.run.reason, 'budget-requests')
    assert.equal(exhausted.effect, undefined)
    assert.equal(exhausted.state.run.totalRequests, 4)
    assert.equal(view(exhausted.state).usageEntries.length, 4)
    const resumed = runtime.resume(JSON.stringify(exhausted.state), now + 64 * 60_000)
    assert.equal(view(resumed).run.status, 'blocked')
    const allowed = runtime.resume(resumed, now + 64 * 60_000, JSON.stringify({ requestLimit: 16 }))
    assert.equal(next(allowed, 64 * 60_000 + 1).state.run.totalRequests, 5)
  }
)

check('background work preserves long plans and independent parallel steps', () => {
  const steps = Array.from({ length: 12 }, (_, index) => ({
    label: '后台步骤 ' + (index + 1),
    status: index < 6 ? 'done' : index === 6 || index === 8 ? 'working' : 'todo',
  }))
  const stage = next(create(['update_task_plan'], ['输出审阅报告']))
  const updated = next(apply(stage, '', [tool('update_task_plan', { steps })]))
  assert.deepEqual(view(updated.state).plan, steps)
})

check('a runtime question survives restart, waits without requests and accepts exactly one answer', () => {
  const started = next(create(['ask_task_question'], ['Compare amounts']))
  const question = next(apply(started, '', [tool('ask_task_question', {
    question: '需要比较哪些金额？', choices: ['含税金额', '未税金额'], multiple: true,
  })]))
  assert.equal(question.state.run.status, 'awaiting-input')
  assert.equal(question.state.run.pendingQuestion.multiple, true)
  assert.equal(question.effect,undefined)
  const saved = JSON.stringify(question.state)
  const id = question.state.run.pendingQuestion.id
  assert.equal(next(saved,900000).state.run.totalRequests,1)
  assert.equal(runtime.resume(saved,now+10,JSON.stringify({answer:{id:'old',answer:'含税金额'}})), saved)
  const action = JSON.stringify({answer:{id,answer:'按含税金额'}})
  const resumed = runtime.resume(saved,now+10,action)
  assert.equal(view(resumed).run.answers.length,1)
  assert.equal(runtime.resume(resumed,now+20,action),resumed)
  const nextRequest = next(resumed)
  assert.match(JSON.stringify(nextRequest.effect.body),/按含税金额/)
})

check('a workbook by itself cannot verify totals or a compound spreadsheet requirement', () => {
  const criteria=['核对两份清单含税合计','生成 XLSX 并确保各表总额一致','生成 XLSX 和 PDF']
  const started = next(create(['verify_goal_criteria'], criteria))
  started.state.artifacts=[{id:'xlsx',name:'清单.xlsx',mimeType:'application/octet-stream',size:20}]
  const after=next(apply(started,'',[tool('verify_goal_criteria',{
    checks:criteria.map((_,i)=>({criterion:i+1,evidence:['xlsx']}))
  })]))
  assert.deepEqual(after.state.run.met,[])
})

check('office amount criteria require the cited totals and exact supported comparisons', () => {
  const expected = [
    ['清单 A 含税总额应为 120 元', 'mismatch'],
    ['清单 A 含税总额应为：100.00 元', 'verified'],
    ['清单 B 含税金额为 1,280.25 元，清单 A 总额为 100 元', 'verified'],
    ['清单 B 合计为 1,280.25 元，清单 A 合计为 120 元', 'mismatch'],
    ['两份清单差额为 1,180.25 元', 'verified'],
    ['A 表减 B 表差额为 -1,180.25 元', 'verified'],
    ['合计应为 120 元', 'review'],
    ['清单 A 与 B 合计为 100 元', 'review'],
    ['清单 C 和清单 B 的差额为 1,180.25 元', 'review'],
    ['120 是清单 A 的含税金额', 'review'],
    ['清单 A 含税金额不得超过 120 元', 'review'],
    ['清单 A 税额为 100', 'review'],
    ['清单 A 未税金额为 100 元', 'review'],
    ['List B gross total equals CNY 1,280.25', 'verified'],
    ['核对两份清单的含税合计', 'verified'],
  ]
  const outputs = { xlsx: '1'.repeat(64), docx: '2'.repeat(64), pdf: '3'.repeat(64), pptx: '4'.repeat(64) }
  const receipt = {
    version: 1,
    currency: 'CNY',
    basis: 'gross',
    unresolved: 0,
    differenceCents: 118025,
    sources: [10000, 128025].map((cents, index) => ({
      fileId: 'source-' + index,
      name: ['清单 A.xlsx', '清单 B.xlsx'][index],
      sha256: 'a'.repeat(64),
      sheet: '设备表',
      cell: 'F18',
      rows: 2,
      cents,
    })),
    outputs,
  }
  const artifacts = Object.entries(outputs).map(([kind, sha256]) => ({
    id: kind, name: '报告.' + kind, sha256, officeReceipt: receipt,
  }))
  for (const [criterion, outcome] of expected) {
    const started = next(create(['verify_goal_criteria'], [criterion]))
    started.state.artifacts = artifacts
    started.state.run.met = [1]
    const after = next(apply(started, '', [tool('verify_goal_criteria', {
      checks: [{ criterion: 1, evidence: ['xlsx'] }],
    })]))
    assert.equal(after.state.run.checks[0]?.outcome, outcome, criterion)
    assert.deepEqual(after.state.run.met, outcome === 'verified' ? [1] : [], criterion)
  }
})

check('an interrupted and unconfirmed model request requires a distinct retry decision', () => {
  const started = next(create([], ['Run the task.']))
  const stopped = runtime.stop(JSON.stringify(started.state), 'interrupted', now + 2)
  assert.equal(view(stopped).run.reason, 'request-unconfirmed')
  const blocked = runtime.resume(stopped, now + 4)
  assert.equal(view(blocked).run.status, 'blocked')
  assert.equal(next(blocked).effect, undefined)
  const resumed = runtime.resume(blocked, now + 5, JSON.stringify({ retryUnconfirmed: true }))
  assert.deepEqual(next(resumed, 6).effect.body, started.effect.body)
})

check('the exact foreground 3D step stays in the checkpoint instead of running twice', () => {
  const started = next(create(['create_3d_model'], ['Export GLB.']))
  const finished = next(
    apply(started, 'Build the model.', [
      tool('create_3d_model', {
        file_name: 'test',
        format: 'glb',
        parts: [{ shape: 'box', dimensions: [1, 2, 3] }],
      }),
    ])
  )
  assert.equal(finished.effect, undefined)
  assert.equal(finished.state.run.reason, 'waiting-foreground')
  assert.equal(finished.state.run.foregroundTool.name, 'create_3d_model')
  assert.deepEqual(finished.state.pending.args.parts[0].dimensions, [1, 2, 3])
  assert.equal(view(runtime.resume(JSON.stringify(finished.state), now + 3)).run.status, 'paused')
})

check(
  'a saved note cannot verify a program test and unmet goals continue only while there is progress',
  () => {
    const started = next(
      create(
        ['create_markdown', 'verify_goal_criteria'],
        ['Write a Markdown note.', 'Run project tests and verify they pass.']
      )
    )
    const save = next(
      apply(started, 'Writing a note.', [
        tool('create_markdown', { file_name: 'note', content: 'A note.' }),
      ])
    )
    const artifact = { id: 'note', name: 'note.md', mimeType: 'text/markdown', size: 7 }
    const verify = next(runtime.apply(JSON.stringify(save.state), JSON.stringify({ artifact })))
    const last = next(
      apply(verify, 'Check the criteria.', [
        tool('verify_goal_criteria', {
          checks: [
            { criterion: 1, evidence: ['note'] },
            { criterion: 2, evidence: ['note'] },
          ],
        }),
      ])
    )
    let current = apply(last, 'The note was created.')
    assert.deepEqual(view(current).run.met, [1])
    for (let i = 0; i < 3; i++) {
      const attempt = next(current)
      assert.equal(attempt.effect.kind, 'model')
      current = apply(attempt, 'The tests were not run.')
    }
    assert.equal(view(current).run.reason, 'no-progress')
    assert.equal(view(current).artifacts[0].id, artifact.id)
  }
)

check('HTTP 429 carries a retry time and does not authorize duplicate model calls', () => {
  const started = next(create([], ['Complete work.']))
  const blocked = runtime.apply(
    JSON.stringify(started.state),
    JSON.stringify({
      status: 429,
      error: 'provider-http',
      confirmed: true,
      retryAt: now + 60_000,
    })
  )
  assert.equal(view(blocked).run.reason, 'provider-rate-limit')
  assert.equal(view(runtime.resume(blocked, now + 2)).run.status, 'blocked')
  assert.equal(view(runtime.resume(blocked, now + 60_001)).run.status, 'running')
})

const collect = (protocol, entries) => {
  runtime.startModelStream(protocol)
  for (const entry of entries) runtime.readModelEvent(JSON.stringify(entry))
  return JSON.parse(runtime.finishModelStream('provider-timeout'))
}

check('background SSE preserves OpenAI text, tool arguments and per-request usage', () => {
  const result = collect('openai', [
    { choices: [{ delta: { content: '说明' } }] },
    {
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: 't',
                type: 'function',
                function: { name: 'calculate', arguments: '{' },
              },
            ],
          },
        },
      ],
    },
    {
      choices: [
        {
          delta: { tool_calls: [{ index: 0, function: { arguments: '"value":2}' } }] },
          finish_reason: 'tool_calls',
        },
      ],
    },
    { usage: { prompt_tokens: 20 } },
  ])
  const data = JSON.parse(result.content)
  assert.equal(result.confirmed, true)
  assert.equal(data.choices[0].message.content, '说明')
  assert.equal(data.choices[0].message.tool_calls[0].function.arguments, '{"value":2}')
  assert.equal(data.usage.prompt_tokens, 20)
})

check(
  'Anthropic signed thinking, Responses terminal output and Gemini usage survive native SSE',
  () => {
    const anthropic = collect('anthropic', [
      { type: 'message_start', message: { usage: { input_tokens: 10 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'thinking_delta', thinking: 'Consider it.' },
      },
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'signature_delta', signature: 'signed-sample' },
      },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } },
      { type: 'message_stop' },
    ])
    assert.equal(JSON.parse(anthropic.content).content[0].signature, 'signed-sample')
    assert.deepEqual(JSON.parse(anthropic.content).usage, { input_tokens: 10, output_tokens: 5 })
    const responses = collect('responses', [
      {
        type: 'response.completed',
        response: {
          output: [{ type: 'message', content: [{ type: 'output_text', text: '完成' }] }],
        },
      },
    ])
    assert.equal(JSON.parse(responses.content).output[0].content[0].text, '完成')
    const gemini = collect('gemini', [
      {
        candidates: [{ content: { parts: [{ text: '完成' }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 30 },
      },
    ])
    assert.equal(JSON.parse(gemini.content).usageMetadata.promptTokenCount, 30)
  }
)

check('a native goal with legacy completion flags still requires an actual requested file', () => {
  const state = JSON.parse(create(['create_document','verify_goal_criteria'], ['交付一个 Word 文件']))
  state.delivery = { formats:[['docx']], html:{opened:false,motion:false,paused:false,resumed:false,manual:false} }
  state.run.met=[1]
  const retry=apply(next(state),'文件已经生成。')
  assert.equal(view(retry).run.status,'running')
  assert.deepEqual(view(retry).run.met,[])
  const stopped=apply(next(retry),'已经完成。')
  assert.equal(view(stopped).run.reason,'deliverable-missing')
  assert.equal(view(stopped).answer,'')
})

check('newer exports with the same name supersede earlier motion checks', () => {
  const state = JSON.parse(create([], ['交付 HTML，点击按钮后动画会暂停']))
  state.delivery = { formats:[['html']], html:{ opened:false, motion:true, paused:true, resumed:false, manual:false } }
  const artifact = (id, createdAt, plays) => ({
    id, name:'demo.html', sha256:id, createdAt,
    htmlReceipt:{sha256:id, opened:true, motion:plays, paused:plays, resumed:plays},
  })
  state.artifacts = [artifact('first', 1, true), artifact('second', 2, false)]
  state.run.met=[1]
  state.run.checks=[{criterion:1, outcome:'verified', evidence:['first']}]
  const stopped = view(apply(next(state),'网页已保存，暂未验证动画暂停。'))
  assert.equal(stopped.run.reason,'page-unverified')
  assert.deepEqual(stopped.run.met,[])
  assert.equal(stopped.artifacts.length,2)
  assert.match(stopped.answer,/暂未验证/)
})

console.log(`${tests}/${tests} passed`)
