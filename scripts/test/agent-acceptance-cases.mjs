import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { strFromU8, strToU8, zipSync } from 'fflate'

const samplePdf = () => {
  const body = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 200] /Resources << >> /Contents 4 0 R >>',
    '<< /Length 16 >>\nstream\n2 2 5 5 re f\nq Q\nendstream',
  ]
  let file = '%PDF-1.4\n'
  const offsets = ['0000000000 65535 f \n']
  for (const [i, object] of body.entries()) {
    offsets.push(String(file.length).padStart(10, '0') + ' 00000 n \n')
    file += (i + 1) + ' 0 obj\n' + object + '\nendobj\n'
  }
  return file + 'xref\n0 5\n' + offsets.join('') +
    'trailer\n<< /Root 1 0 R /Size 5 >>\nstartxref\n' + file.length + '\n%%EOF\n'
}

export const runAgentAcceptanceCases = async (run, configure) => {
  await run('Agent acceptance checks required formats, names, quantities and alternatives', async page => {
    const examples = [
      ['请生成 Word 报告并导出 PDF', ['a.pdf'], false],
      ['请生成 Word 报告并导出 PDF', ['a.pdf', 'b.docx'], true],
      ['将已有 Word 转为 PDF', ['a.pdf'], true],
      ['请给我解释一下 PDF 和 Word 的区别', [], true],
      ['给我对比 PDF 和 Word 并保存为 Markdown', [], false],
      ['给我对比 PDF 和 Word 并保存为 Markdown', ['answer.md'], true],
      ['请给我解释 PDF 和 Word 的区别并另存为 Markdown', [], false],
      ['请把解释另存为 Word 文档', [], false],
      ['请生成一份 PDF 总结', [], false],
      ['给我阅读源文件 a.pdf 并总结', [], true],
      ['请生成 a.pdf 和 b.pdf', ['a.pdf', 'wrong.pdf'], false],
      ['请生成 a.pdf 和 b.pdf', ['a.pdf', 'b.pdf'], true],
      ['请生成 2 个 PDF 文件', ['a.pdf', 'a.pdf'], false],
      ['请生成两份 PDF 文件', ['a.pdf', 'b.pdf'], true],
      ['请生成 PDF 或 Word', ['b.docx'], true],
      ['做一个多联机外机的 3D 模型。\n设计可独立拆卸的外壳并导出 GLB', ['外机外壳.glb'], true],
      ['请生成 PDF 或 Word，并导出 PDF', ['a.pdf', 'b.docx'], true],
    ]
    const actual = await page.evaluate(async examples => {
      const a = window.__audit
      const results = []
      for (const [requestText, names] of examples) {
        const artifacts = names.map((name, index) => ({ name, id: String(index), size: 1 }))
        const run = { id: 'acceptance', mode: 'task', status: 'running' }
        const tool = a.createTaskTools({
          requestText, previous: { run, artifacts, steps: [], plan: [] }, files: [],
          sessionId: 'fixture', signal: new AbortController().signal,
          load: async () => new Blob(['a']), publish() {},
        })
        results.push(!await tool.followupAfterAnswer('已完成。'))
      }
      return results
    }, examples)
    for (let i = 0; i < examples.length; i++) { assert.equal(actual[i], examples[i][2], examples[i][0]) }
  })

  await run('Agent acceptance preserves JSON number literals and rejects reserved names before dispatch', async page => {
    const content = '{"orderId":123456789012345678,"list":[-123456789012345678,1.0000000000000000001,2.4e+38]}'
    const result = await page.evaluate(async content => {
      const a = window.__audit
      const archive = a.taskArtifacts.makeTaskFileBytes('json', { file_name: '订单', content })
      const messages = []
      for (const name of ['result.json', 'nested/result.json']) {
        try {
          await a.deviceRuntime.prepareRuntimeInput({ tool: 'run_project_script', args: { outputs: [name] } },
            [], [], async () => {}, new AbortController().signal)
        } catch (error) { messages.push(error.message) }
      }
      return { bytes: [...archive.bytes], messages }
    }, content)
    assert.equal(strFromU8(Uint8Array.from(result.bytes)).trim(), content)
    assert.equal(result.messages.length, 2)
    for (const message of result.messages) { assert.match(message, /Rename result\.json/) }
  })

  await run('Agent acceptance keeps script output bytes and separates legacy and current test counts', async page => {
    const content = '{"long":123456789012345678}'
    const testCounts = { passed: 1, failed: 0, skipped: 1, expectedFailures: 0, notRun: 0 }
    const archives = [undefined, testCounts].map(counts => {
      const files = { 'data.json': createHash('sha256').update(content).digest('hex') }
      const result = { exitCode: 0, output: 'OK (skipped=1)', assertions: 2, testCounts: counts, files }
      return 'data:application/zip;base64,' + Buffer.from(zipSync({
        'result.json': strToU8(JSON.stringify(result)), 'data.json': strToU8(content),
      })).toString('base64')
    })
    const results = await page.evaluate(async archives => {
      const api = window.__audit.deviceRuntime
      const results = []
      for (const archive of archives) {
        window.__result = archive
        const job = { id: 'local', tool: 'run_project_script', args: { tests: true, outputs: ['out/data.json'] }, submitted: true }
        const result = await api.executeRuntimeJob(job, null, new AbortController().signal, null)
        results.push([result.testCounts ?? null, result.assertions, await result.files[0].blob.text()])
      }
      return results
    }, archives)
    assert.deepEqual(results, [[null, 0, content], [testCounts, 1, content]])
  }, context => context.addInitScript(() => {
    window.CapacitorCustomPlatform = { name: 'android' }
    window.Capacitor = {
      convertFileSrc: path => path,
      PluginHeaders: [{ name: 'DeviceRuntime', methods: [{ name: 'job', rtype: 'promise' }] }],
      nativePromise: async () => ({ state: 'done', path: window.__result }),
    }
  }))

  await run('Agent acceptance requires an actual PDF render, including for script attachments', async page => {
    const source = samplePdf()
    const checked = await page.evaluate(async variants => {
      const results = []
      for (const text of variants) {
        const blob = new Blob([text], { type: 'application/pdf' })
        const criteria = ['生成可打开的 PDF 文件']
        let progress = {
          run: { id: 'pdf', mode: 'goal', status: 'running', criteria, met: [] },
          artifacts: [{ id: 'pdf', name: 'report.pdf', size: blob.size }], steps: [], plan: [],
        }
        const tool = window.__audit.createTaskTools({
          requestText: criteria[0], previous: progress, files: [], sessionId: 'pdf',
          signal: new AbortController().signal, load: async () => blob, publish: value => { progress = value },
        })
        await tool.execute('verify_goal_criteria', { checks: [{ criterion: 1, evidence: ['pdf'] }] }, 5000)
        results.push(progress.run.checks?.[0]?.outcome)
      }
      return results
    }, ['ordinary text', source.slice(0, -15), source])
    assert.deepEqual(checked, ['review', 'review', 'verified'])
  })

  await run('Agent acceptance budget preserves the last plan approval and install callback', async page => {
    await configure(page, 'budget-plan', 'plan')
    const records = await page.evaluate(async () => {
      const a = window.__audit
      const results = []
      for (const mode of ['plan', 'task']) {
        const id = 'budget-' + mode
        const run = {
          mode, id, revision: 1, totalRequests: 40, segmentRequests: 40, requestLimit: 40,
          budgetRequests: 40, budgetMinutes: 15, criteria: [], met: [], startedAt: Date.now(), elapsedMs: 5,
          status: mode === 'plan' ? 'awaiting-review' : 'paused',
          reason: mode === 'task' ? 'waiting-runtime' : undefined,
        }
        const task = {
          run, plan: [{ label: '核对', status: 'todo' }], steps: [], artifacts: [],
          pendingRuntime: mode === 'task' ? { id: 'job', args: { path: 'check.py' }, installRequested: true } : undefined,
        }
        await a.seed([a.fixtures.session({
          id, mode: 'agent', agentRunMode: mode,
          messages: [a.fixtures.user('q', '核对'), a.fixtures.assistant('r', '', { task })],
        })])
        const attempt = () => mode === 'plan' ? a.store.approveAgentPlan(id, 'r', 1) : a.store.resumeAgentRun(id, 'r')
        const first = attempt()
        const second = attempt()
        const saved = a.store.useChatStore.getState().sessionCache[id].messages.at(-1).task
        results.push([first, second, saved.run.status, saved.run.reason, saved.run.approvedRevision ?? null,
          saved.pendingRuntime?.id ?? null, saved.run.totalRequests, saved.run.requestLimit])
      }
      return results
    })
    assert.deepEqual(records, [
      [true, false, 'blocked', 'budget-requests', 1, null, 40, 40],
      [true, false, 'blocked', 'budget-requests', null, 'job', 40, 40],
    ])
    await page.getByRole('button', { name: '增加 40 次并继续', exact: true }).first().waitFor()
  })

  await run('Agent acceptance rebuilds an oversized native goal in the foreground', async page => {
    await configure(page, 'goal-limit', 'goal')
    const actual = await page.evaluate(async () => {
      const a = window.__audit
      let native = 0, requests = 0, context = ''
      window.freeseekAgentGoals = { start: async () => { native++; return { started: false, reason: 'busy' } } }
      const original = window.fetch
      window.fetch = async (url, init) => {
        if (!String(url).includes('/anthropic/v1/messages')) { return original(url, init) }
        context = JSON.stringify(JSON.parse(init.body).system)
        requests++
        return a.response('已完成')
      }
      const run = {
        id: 'goal-limit', mode: 'goal', status: 'partial', background: true, reason: 'context-limit',
        revision: 0, totalRequests: 1, segmentRequests: 1, requestLimit: 12, budgetRequests: 12,
        budgetMinutes: 5, startedAt: Date.now(), elapsedMs: 2, criteria: ['核实合成数据'], met: [1],
      }
      const steps = [{ kind: 'calculate', id: 'saved-calculation', status: 'done' }]
      const task = { run, steps, plan: [], artifacts: [] }
      await a.seed([a.fixtures.session({
        id: run.id, mode: 'agent', agentRunMode: 'goal',
        messages: [a.fixtures.user('q', '请继续核实'), a.fixtures.assistant('r', '', { task })],
      })])
      const started = a.store.resumeAgentRun(run.id, 'r')
      await a.waitIdle()
      const saved = (await a.db.loadSession(run.id)).messages.at(-1).task
      return [started, native, requests, saved.steps.length, saved.run.totalRequests,
        context.includes('核实合成数据'), context.includes('saved-calculation')]
    })
    assert.deepEqual(actual, [true, 0, 1, 1, 2, true, true])
  })

  await run('Agent acceptance uses typed phone details but ignores suggested labels and honors withdrawal', async page => {
    const results = await page.evaluate(async () => {
      const a = window.__audit
      a.settings.setAgentTool('phoneAssist', true)
      const output = []
      for (const [typed, answer] of [[false, '哔哩哔哩'], [true, '请在哔哩哔哩搜索 音乐'], [true, '不要使用哔哩哔哩']]) {
        const tool = a.createTaskTools({
          phoneRequest: '帮我在手机上搜索音乐', policy: { ...a.settings.useSettings.getState().agentTools, phoneAssist: true },
          previous: { run: { mode: 'task', status: 'running', answers: [{ typed, answer }] }, artifacts: [], steps: [], plan: [] },
          sessionId: 'phone', signal: new AbortController().signal, files: [], publish() {},
        })
        const result = await tool.execute('assist_phone', { action: 'search', app: '哔哩哔哩', query: '音乐' }, 5000)
        output.push(result.reason)
      }
      return [output, window.phoneCalls]
    })
    assert.deepEqual(results, [['phone-clarify', 'phone-cancelled', 'phone-clarify'], 1])
  }, context => context.addInitScript(() => {
    window.phoneCalls = 0
    window.CapacitorCustomPlatform = { name: 'android' }
    window.Capacitor = {
      PluginHeaders: [{ name: 'PhoneActions', methods: [
        { name: 'request', rtype: 'promise' }, { name: 'addListener', rtype: 'callback' },
        { name: 'removeListener', rtype: 'promise' },
      ] }],
      nativeCallback: () => 'fixture',
      nativePromise: async (plugin, method) => {
        if (plugin === 'PhoneActions' && method === 'request') { window.phoneCalls++; return { status: 'cancelled' } }
        return {}
      },
    }
  }))

  await run('Agent acceptance restores a foreground MCP approval only once across checkpoints', async page => {
    await configure(page, 'resumed-mcp', 'goal')
    const results = await page.evaluate(async () => {
      const a = window.__audit, ext = a.agentExtensions
      const endpoint = 'https://mcp.fixture.invalid/tools'
      const name = 'lookup'
      ext.saveAgentExtensions({ mcp: { endpoint, key: '', enabled: [name], tools: [{ name, description: '合成查询' }] } })
      const original = window.fetch
      const results = []
      for (const phase of ['before', 'refused', 'submitted', 'settled']) {
        const id = 'recovered-' + phase
        const foregroundTool = { id: 'handoff', name: 'call_mcp_tool' }
        const args = { day: 1 }
        let approvals = 0, calls = 0, reads = 0
        window.freeseekAgentGoals = {
          pendingTool: async () => { reads++; return { tool: { ...foregroundTool, args: { name, arguments: args } } } },
        }
        window.fetch = async (url, init) => {
          if (String(url) === endpoint) {
            const request = JSON.parse(init.body)
            if (request.method === 'notifications/initialized') { return new Response(null, { status: 202 }) }
            if (request.method === 'tools/call') { calls++ }
            const result = request.method === 'initialize'
              ? { protocolVersion: '2025-11-25', capabilities: { tools: {} } }
              : { content: [{ type: 'text', text: '合成结果' }] }
            return Response.json({ jsonrpc: '2.0', id: request.id, result })
          }
          if (String(url).includes('/anthropic/v1/messages')) { return a.response('已完成。') }
          return original(url, init)
        }
        const run = {
          id, mode: 'goal', status: 'paused', background: false, foregroundTool, revision: 0,
          reason: phase === 'submitted' ? 'tool-unconfirmed' : 'interrupted', totalRequests: 1,
          segmentRequests: 1, requestLimit: 12, budgetRequests: 12, budgetMinutes: 5,
          startedAt: Date.now(), elapsedMs: 2, criteria: ['查询'], met: [1],
        }
        const task = {
          run, steps: [], plan: [], artifacts: [],
          pendingMcp: phase === 'settled' ? undefined : {
            id: 'approval', tool: name, endpoint, args, submitted: phase === 'submitted',
            foregroundId: phase === 'before' ? undefined : 'handoff',
          },
          foregroundResult: phase === 'settled' ? { id: 'handoff', text: '已有结果' } : undefined,
        }
        await a.seed([a.fixtures.session({
          id, mode: 'agent', agentRunMode: 'goal',
          messages: [a.fixtures.user('q', '查询'), a.fixtures.assistant('r', '', { task })],
        })])
        const off = ext.useToolApprovals.subscribe(({ requests }) => {
          if (requests.length) {
            approvals++
            queueMicrotask(() => ext.chooseToolApproval(requests[0].id, phase !== 'refused'))
          }
        })
        const unconfirmed = phase === 'submitted' && a.store.resumeAgentRun(id, 'r')
        const started = a.store.resumeAgentRun(id, 'r', { retryUnconfirmed: phase === 'submitted' })
        await a.waitIdle()
        off()
        const saved = (await a.db.loadSession(id)).messages.at(-1).task
        results.push([phase, started, unconfirmed, approvals, calls, reads, !!saved.pendingMcp, saved.foregroundResult?.id])
      }
      return results
    })
    assert.deepEqual(results, [
      ['before', true, false, 1, 1, 0, false, 'handoff'],
      ['refused', true, false, 1, 0, 0, false, 'handoff'],
      ['submitted', true, false, 1, 1, 0, false, 'handoff'],
      ['settled', true, false, 0, 0, 0, false, 'handoff'],
    ])
  })
}
