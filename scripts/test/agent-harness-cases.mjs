import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

export const runDeliveryCases = async (run, configure) => {
  await run('Agent missing-file recovery opens the disabled output setting without billing another request', async page => {
    const id = 'output-setting-recovery'
    await configure(page, id, 'task')
    await page.evaluate(async id => {
      const a = window.__audit
      a.settings.setAgentTool('output', false)
      window.recoveryCalls = 0
      const original = window.fetch
      window.fetch = (url, init) => {
        if (!String(url).includes('/anthropic/v1/messages')) return original(url, init)
        window.recoveryCalls++
        if (window.recoveryCalls === 2) return window.__workflowTools([['create_markdown', {
          file_name: '骑行.md', content: '# 骑行装备',
        }]], 'restored')
        return a.response(window.recoveryCalls === 1 ? '文件工具已关闭。' : '清单已附上。')
      }
      a.drafts.setDraftText(id, '请生成一个 Markdown 文件。')
      a.store.sendMessage(id)
      await a.waitIdle()
    }, id)
    const recovery = page.getByTestId('agent-run-recovery')
    await recovery.getByText(/生成成果文件.*已关闭/).waitFor()
    assert.equal(await page.evaluate(id => {
      const a = window.__audit
      const reply = a.store.useChatStore.getState().sessionCache[id].messages.at(-1)
      return a.store.resumeAgentRun(id, reply.id)
    }, id), false)
    await page.evaluate(id => {
      const a = window.__audit
      a.drafts.setDraftText(id, '继续')
      a.store.sendMessage(id)
    }, id)
    await page.getByRole('heading', {name:'工具设置',exact:true}).waitFor()
    assert.equal(await page.evaluate(() => window.recoveryCalls), 1)
    await page.keyboard.press('Escape')
    await page.getByRole('heading', {name:'工具设置',exact:true}).waitFor({state:'hidden'})
    assert.equal(await page.getByTestId('chat-composer').locator('textarea').inputValue(), '')
    await recovery.getByRole('button', {name:'工具设置', exact:true}).click()
    const toggle = page.getByRole('switch', {name:/生成成果文件/})
    assert.equal(await toggle.getAttribute('aria-checked'), 'false')
    await toggle.click()
    await page.keyboard.press('Escape')
    const resume = recovery.getByRole('button', {name:'继续任务', exact:true})
    await resume.waitFor()
    assert.equal(await page.evaluate(() => window.recoveryCalls), 1)
    await resume.click()
    const result = await page.evaluate(async id => {
      const a = window.__audit
      await a.waitIdle()
      const task = (await a.db.loadSession(id)).messages.at(-1).task
      return [task.run.status,task.artifacts[0]?.name,window.recoveryCalls]
    }, id)
    assert.deepEqual(result, ['completed','骑行.md',3])
  })
  for (const protocol of ['deepseek', 'openai', 'anthropic', 'responses', 'gemini']) {
    await run(
      'Harness checks the saved file before accepting completion over ' + protocol,
      async (page) => {
        const id = 'deliver-' + protocol
        await configure(page, id, 'task')
        const result = await page.evaluate(
          async ({ id, protocol }) => {
            const a = window.__audit
            if (protocol !== 'deepseek') {
              a.providers.saveProvider(
                {
                  ...a.providers.emptyProfile(),
                  protocol,
                  name: '验收连接',
                  url: 'https://harness.example.test/v1',
                  apiKey: 'fixture',
                  model: 'fixture',
                  models: ['fixture'],
                  modelSettings: { fixture: { toolCalling: true } },
                },
                true
              )
            }
            const realFetch = window.fetch
            const answer = '验收文件已经交付。'
            let calls = 0
            window.fetch = async (url, init) => {
              if (
                !String(url).includes('harness.example.test') &&
                !String(url).includes('/anthropic/v1/messages')
              )
                return realFetch(url, init)
              const body = JSON.parse(init.body)
              if (!body.tools?.length) return a.response('验收')
              calls++
              if (protocol === 'deepseek' || protocol === 'anthropic') return a.response(answer)
              const events =
                protocol === 'openai'
                  ? [{ choices: [{ delta: { content: answer }, finish_reason: 'stop' }] }]
                  : protocol === 'responses'
                    ? [
                        { type: 'response.output_text.delta', delta: answer },
                        { type: 'response.completed', response: { status: 'completed' } },
                      ]
                    : [
                        {
                          candidates: [
                            { content: { parts: [{ text: answer }] }, finishReason: 'STOP' },
                          ],
                        },
                      ]
              return new Response(
                events.map((x) => 'data: ' + JSON.stringify(x) + '\n\n').join('') +
                  (protocol === 'openai' ? 'data: [DONE]\n\n' : ''),
                { headers: { 'content-type': 'text/event-stream' } }
              )
            }
            a.drafts.setDraftText(id, '交付一个 HTML 文件。')
            a.store.sendMessage(id)
            await a.waitIdle()
            const reply = (await a.db.loadSession(id)).messages.at(-1)
            return {
              calls,
              reason: reply.task?.run?.reason,
              status: reply.task?.run?.status,
              files: reply.task?.artifacts.length,
              confirmedText: reply.blocks
                .filter((b) => b.type === 'text' && !b.deliveryUnverified)
                .map((b) => b.text),
            }
          },
          { id, protocol }
        )
        assert.deepEqual(result, {
          calls: 2,
          reason: 'deliverable-missing',
          status: 'partial',
          files: 0,
          confirmedText: [],
        })
      }
    )
  }

  const source = await readFile(new URL('./fixtures/cycling-pelican.html', import.meta.url), 'utf8')
  for (const kind of ['working', 'static', 'label-only']) {
    await run('Harness checks actual page motion and controls for ' + kind, async (page) => {
      const id = 'animation-' + kind
      await configure(page, id, 'goal')
      const html =
        kind === 'working'
          ? source
          : kind === 'static'
            ? '<html><body><p>静态内容</p></body></html>'
            : source.replace('moving = !moving; toggle();', "this.textContent = '继续播放';")
      const result = await page.evaluate(
        async ({ id, html }) => {
          const a = window.__audit
          const original = window.fetch
          let calls = 0
          window.fetch = (url, init) => {
            if (!String(url).includes('/anthropic/v1/messages')) return original(url, init)
            calls++
            if (calls === 1)
              return window.__workflowTools(
                [['export_project', { format: 'html', file_name: '骑行.html', content: html }]],
                calls
              )
            const task = a.store.useChatStore.getState().sessionCache[id].messages.at(-1).task
            if (calls === 2)
              return window.__workflowTools(
                [
                  [
                    'verify_goal_criteria',
                    {
                      checks: [1, 2].map((criterion) => ({
                        criterion,
                        evidence: [task.artifacts[0].id],
                      })),
                    },
                  ],
                ],
                calls
              )
            return a.response('网页已完成。')
          }
          a.drafts.setDraftText(id, '交付一个 HTML 文件。点击按钮后动画会暂停，可以继续播放。')
          a.store.sendMessage(id, {
            criteria: [
              '交付一个 HTML 文件',
              '生成一个 HTML 文件，点击按钮后动画会暂停，可以继续播放',
            ],
            minutes: 5,
          })
          await a.waitIdle()
          const { task } = (await a.db.loadSession(id)).messages.at(-1)
          return {
            calls,
            status: task.run.status,
            reason: task.run.reason,
            met: task.run.met,
            receipt: task.artifacts[0]?.htmlReceipt,
          }
        },
        { id, html }
      )
      assert.equal(result.receipt?.opened, true, JSON.stringify(result))
      assert.deepEqual(
        [result.receipt.motion, result.receipt.paused, result.receipt.resumed],
        [kind !== 'static', kind === 'working', kind === 'working'],
        JSON.stringify(result)
      )
      assert.deepEqual(result.met, kind === 'working' ? [1, 2] : [1], JSON.stringify(result))
      assert.equal(result.status, kind === 'working' ? 'completed' : 'partial')
      assert.equal(result.reason, kind === 'working' ? undefined : 'page-unverified')
      assert.equal(result.calls, kind === 'working' ? 3 : 4)
    })
  }
  await run('Harness retries once and accepts a newly saved requested format', async (page) => {
    const id = 'real-delivery'
    await configure(page, id, 'task')
    const result = await page.evaluate(async (id) => {
      const a = window.__audit,
        real = window.fetch
      let calls = 0
      window.fetch = (url, init) => {
        if (!String(url).includes('/anthropic/v1/messages')) return real(url, init)
        calls++
        if (calls === 2)
          return window.__workflowTools(
            [['create_markdown', { file_name: '清单.md', content: '# 已保存' }]],
            calls
          )
        return a.response(calls === 1 ? '空口声称已交付。' : '已附上清单。')
      }
      a.drafts.setDraftText(id, '请生成一份 Markdown 文件。')
      a.store.sendMessage(id)
      await a.waitIdle()
      const reply = (await a.db.loadSession(id)).messages.at(-1)
      return {
        calls,
        status: reply.task.run.status,
        files: reply.task.artifacts.map((f) => f.name),
        final: reply.blocks
          .filter((b) => b.type === 'text' && !b.deliveryUnverified)
          .map((b) => b.text)
          .join(''),
      }
    }, id)
    assert.deepEqual(result, {
      calls: 3,
      status: 'completed',
      files: ['清单.md'],
      final: '已附上清单。',
    })
  })
  await run(
    'Harness reads only the active project conventions at their proper scope',
    async (page) => {
      const id = 'scoped-rules'
      await configure(page, id, 'task')
      const result = await page.evaluate(async (id) => {
        const a = window.__audit
        const files = [
          ['AGENTS.md', 'root-old'],
          ['AGENTS.override.md', 'root-selected'],
          ['src/AGENTS.md', 'nested-only'],
          ['other/AGENTS.md', 'sibling-only'],
          ['src/main.js', '// demo'],
        ].map(([path, text]) => ({ path, text }))
        const project = await a.workspaces.createWorkspace('样例工程', files)
        await a.seed([
          a.fixtures.session({
            id,
            mode: 'agent',
            agentRunMode: 'task',
            workspaceId: project.id,
            title: '工程约定',
          }),
        ])
        const real = window.fetch,
          requests = []
        window.fetch = (url, init) => {
          if (!String(url).includes('/anthropic/v1/messages')) return real(url, init)
          requests.push(JSON.parse(init.body))
          if (requests.length === 1)
            return window.__workflowTools([['inspect_project', { path: 'src/main.js' }]], 1)
          return a.response('已检查。')
        }
        a.drafts.setDraftText(id, '查看 src/main.js 并解释。')
        a.store.sendMessage(id)
        await a.waitIdle()
        return requests.map((r) => ({
          system: JSON.stringify(r.system),
          messages: JSON.stringify(r.messages),
        }))
      }, id)
      assert.match(result[0].system, /root-selected/)
      assert.doesNotMatch(result[0].system, /root-old|sibling-only|nested-only/)
      assert.match(result[1].messages, /nested-only/)
      assert.doesNotMatch(result[1].messages, /root-old|sibling-only/)
    }
  )
  for (const action of ['typed', 'button', 'unconfirmed']) {
    await run('Harness resumes the actual failed step from ' + action, async (page) => {
      const id = 'recover-' + action
      await configure(page, id, 'task')
      const state = await page.evaluate(
        async ({ id, action }) => {
          const a = window.__audit
          const later = Array.from({ length: 24 }, (_, i) => ({
            id: 's' + i,
            kind: 'calculate',
            status: 'done',
          }))
          const error = {
            id: 'source-check',
            kind: 'script',
            status: 'failed',
            language: 'node',
            file: 'check.js',
            exitCode: 7,
            output: 'fixture: missing animation timeline',
          }
          const run = {
            id: 'r',
            mode: 'task',
            status: 'partial',
            reason: action === 'unconfirmed' ? 'request-unconfirmed' : 'execution-failed',
            // An imported checkpoint can retain the reason independently of the transport flag.
            requestInFlight: false,
            revision: 0,
            criteria: [],
            met: [],
            budgetMinutes: 5,
            budgetRequests: 12,
            totalRequests: 1,
            segmentRequests: 1,
            startedAt: Date.now() - 1000,
            elapsedMs: 1000,
          }
          await a.seed([
            a.fixtures.session({
              id,
              mode: 'agent',
              agentRunMode: 'task',
              title: '恢复测试',
              messages: [
                a.fixtures.user('q', '核对动画脚本。'),
                a.fixtures.assistant('r', '正在核对。', {
                  status: 'stopped',
                  task: { plan: [], steps: [error, ...later], artifacts: [], run },
                }),
              ],
            }),
          ])
          const original = window.fetch
          const sent = []
          window.fetch = (url, init) => {
            if (!String(url).includes('/anthropic/v1/messages')) return original(url, init)
            sent.push(JSON.parse(init.body))
            return a.response('还有一处待修。')
          }
          if (action === 'button') a.store.resumeAgentRun(id, 'r')
          else {
            a.drafts.setDraftText(id, '继续')
            a.store.sendMessage(id)
          }
          await a.waitIdle()
          const session = await a.db.loadSession(id)
          return {
            requests: sent.length,
            system: JSON.stringify(sent[0]?.system ?? ''),
            messages: session.messages.map((m) => m.id),
          }
        },
        { id, action }
      )
      assert.deepEqual(state.messages, ['q', 'r'])
      assert.equal(state.requests, action === 'unconfirmed' ? 0 : 1)
      if (state.requests) {
        assert.match(state.system, /fixture: missing animation timeline/)
        assert.match(state.system, /exitCode.*?7/)
      }
    })
  }
  for (const mode of ['plan', 'disabled', 'stl', 'read']) {
    await run(
      'Harness builds the prompt from available tools and user intent for ' + mode,
      async (page) => {
        const id = 'intent-' + mode
        await configure(page, id, mode === 'plan' ? 'plan' : 'task')
        const state = await page.evaluate(
          async ({ id, mode }) => {
            const a = window.__audit
            if (mode === 'disabled') a.settings.setAgentTool('output', false)
            const original = window.fetch,
              calls = []
            window.fetch = (url, init) => {
              if (!String(url).includes('/anthropic/v1/messages')) return original(url, init)
              calls.push(JSON.parse(init.body))
              return a.response('这是本轮答复。')
            }
            a.drafts.setDraftText(
              id,
              mode === 'read'
                ? '给我总结这份 PDF 的内容。'
                : mode === 'stl'
                  ? '交付一个 STL 文件。'
                  : '交付一个 HTML 文件。'
            )
            a.store.sendMessage(id)
            await a.waitIdle()
            const task = (await a.db.loadSession(id)).messages.at(-1).task
            return {
              system: JSON.stringify(calls[0]?.system),
              tools: calls[0]?.tools,
              calls: calls.length,
              run: task.run,
            }
          },
          { id, mode }
        )
        const exports = state.tools.find((t) => t.name === 'export_project')
        if (mode === 'plan' || mode === 'disabled') {
          assert.equal(exports, undefined)
          assert.doesNotMatch(state.system, /export_project|create_3d_model/)
          assert.equal(state.calls, 1)
        }
        if (mode === 'plan') assert.match(state.system, /explicit plan approval/)
        if (mode === 'disabled') assert.equal(state.run.reason, 'deliverable-missing')
        if (mode === 'stl') {
          assert.match(state.tools.find((t) => t.name === 'create_3d_model').description, /STL/)
          assert.doesNotMatch(state.system, /always.*GLB|must.*GLB/i)
          assert.equal(state.calls, 2)
        }
        if (mode === 'read') {
          assert.equal(state.calls, 1)
          assert.equal(state.run.status, 'completed')
        }
      }
    )
  }
}
