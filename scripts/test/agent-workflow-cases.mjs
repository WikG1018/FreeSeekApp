import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { dirname } from 'node:path'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { runMobileAgentCases } from './mobile-agent-cases.mjs'
import { runDeliveryCases } from './agent-harness-cases.mjs'
import { runAgentAcceptanceCases } from './agent-acceptance-cases.mjs'

const capture = async (page, view) => {
  if (process.env.FREESEEK_TASK_PREVIEWS) {
    const { width } = page.viewportSize()
    await mkdir('tmp/agent-polish', { recursive: true })
    await page.locator('#fs-startup').waitFor({ state: 'hidden' })
    await page.screenshot({ path: `tmp/agent-polish/${view}-${width}.png`, animations: 'disabled' })
  }
}

const configure = async (page, id, agentRunMode) => {
  await page.evaluate(
    async ({ id, agentRunMode }) => {
      const a = window.__audit
      a.settings.setApiKey('agent-fixture-only')
      a.settings.setSearch(false)
      await a.seed([a.fixtures.session({ id, mode: 'agent', agentRunMode, title: 'Agent 验收' })])
      const usage = {
        input_tokens: 7,
        output_tokens: 3,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      }
      window.__workflowTools = (calls, suffix) =>
        new Response(
          [
            { type: 'message_start', message: { usage } },
            ...calls.flatMap(([name, input], index) => [
              {
                type: 'content_block_start',
                index,
                content_block: {
                  type: 'tool_use',
                  id: 'workflow-' + suffix + '-' + index,
                  name,
                  input,
                },
              },
              { type: 'content_block_stop', index },
            ]),
            { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage },
            { type: 'message_stop' },
          ]
            .map((event) => 'data: ' + JSON.stringify(event) + '\n\n')
            .join(''),
          {
            headers: { 'content-type': 'text/event-stream' },
          }
        )
    },
    { id, agentRunMode }
  )
}

export const runAgentWorkflowCases = async (run) => {
  await run(
    'Agent timeline keeps tools in order before the answer, folds and respects a reader inspecting evidence',
    async (page) => {
      await page.setViewportSize({ width: 390, height: 844 })
      const id = 'report-steps'
      await configure(page, id, 'task')
      await page.evaluate(async (id) => {
        const a = window.__audit,
          f = a.fixtures
        a.settings.setShowModelSwitcher(true)
        a.settings.setShowReasoningPicker(true)
        const run = {
          id: 'report-run',
          mode: 'task',
          revision: 0,
          criteria: [],
          met: [],
          budgetMinutes: 15,
          budgetRequests: 40,
          totalRequests: 4,
          segmentRequests: 4,
          startedAt: Date.now() - 32000,
          elapsedMs: 32000,
          status: 'running',
        }
        const plan = ['收集财报', '核对营收', '制作图表', '检查表格'].map((label, i) => ({
          label,
          status: i < 2 ? 'done' : i === 2 ? 'working' : 'todo',
        }))
        const steps = [
          { id: 'lookup', kind: 'search', elapsedMs: 3000 },
          ...['A', 'B', 'C'].map((k, i) => ({
            id: 'read' + k,
            kind: 'web',
            parallelGroup: 'reports',
            file: '云厂商 ' + k + ' · 第三季度财报',
            elapsedMs: 6000 - i * 500,
          })),
          {
            id: 'write',
            kind: 'project',
            projectAction: 'edit',
            file: 'chart.py',
            elapsedMs: 8000,
          },
          {
            id: 'plot',
            kind: 'script',
            language: 'python',
            runtimeStage: 'executing',
            file: 'chart.py',
            output: '已载入三家公司的营收数据。',
          },
        ].map((s) => ({
          ...s,
          blockIndex: s.id === 'lookup' ? 1 : 3,
          status: s.id === 'plot' ? 'working' : 'done',
        }))
        const task = { run, plan, steps, artifacts: [] }
        const msg = f.assistant('timeline-r', '', {
          status: 'streaming',
          blocks: [
            { type: 'thinking', thinking: '先核对财报日期。', elapsedSeconds: 4 },
            {
              type: 'server_tool_use',
              id: 'search-report',
              name: 'deepseek_web_search',
              kind: 'search',
              input: { action: 'search', queries: ['云厂商第三季度财报'] },
            },
            {
              type: 'web_search_tool_result',
              tool_use_id: 'search-report',
              kind: 'search',
              content: [
                {
                  type: 'web_search_result',
                  url: 'https://reports.example.org/2026',
                  title: '季度财报原文',
                },
              ],
            },
          ],
          task,
        })
        const user = f.user('ask', '帮我查一下三家云厂商第三季度的营收增速，做成带柱状图的 Excel。')
        const sheet = a.taskArtifacts.makeTaskFile('xlsx', {
          file_name: '营收增速对比',
          sheets: [
            {
              name: '季度对比',
              rows: [
                ['云厂商', '同比增速'],
                ['云厂商 A', '21%'],
                ['云厂商 B', '18%'],
                ['云厂商 C', '12%'],
              ],
            },
          ],
        })
        const result = {
          id: 'comparison',
          name: sheet.name,
          size: sheet.blob.size,
          mimeType: sheet.blob.type,
          isImage: false,
          serverId: null,
        }
        await a.seed(
          [f.session({ id, title: '云厂商营收对比', mode: 'agent', messages: [user, msg] })],
          [{ id: result.id, blob: sheet.blob }]
        )
        const store = a.store.useChatStore
        window.__updateTimeline = (state) => {
          const session = store.getState().sessionCache[id]
          const complete = state === 'done' || state === 'longDone',
            failed = state === 'failed'
          const more = state.startsWith('long')
            ? Array.from({ length: 7 }, (_, i) => ({
                id: 'before-' + i,
                kind: 'files',
                blockIndex: 0,
                status: 'done',
              }))
            : []
          const updated = {
            ...msg,
            blocks: complete
              ? [...msg.blocks, { type: 'text', text: '表格做好了。已按同比增速从高到低排列。' }]
              : msg.blocks,
            status: complete || failed ? 'done' : 'streaming',
            task: {
              ...task,
              artifacts: complete ? [result] : [],
              steps: [
                ...more,
                ...steps.slice(0, -1),
                {
                  ...steps.at(-1),
                  ...(complete
                    ? { status: 'done', elapsedMs: 14000 }
                    : failed
                      ? { status: 'failed', exitCode: 1, output: 'TypeError: synthetic failure' }
                      : {}),
                },
              ],
              plan: complete ? plan.map((p) => ({ ...p, status: 'done' })) : plan,
              run: {
                ...run,
                ...(complete
                  ? { status: 'completed', elapsedMs: 44000 }
                  : failed
                    ? { status: 'partial', reason: 'execution-failed' }
                    : {}),
              },
            },
          }
          store.setState({
            streaming: complete || failed ? {} : { [id]: new AbortController() },
            sessionCache: {
              ...store.getState().sessionCache,
              [id]: { ...session, messages: [user, updated] },
            },
          })
        }
        window.__updateTimeline('run')
      }, id)
      const update = (state) => page.evaluate((state) => window.__updateTimeline(state), state)
      const reply = page.locator('[data-message-id="timeline-r"]')
      const trace = reply.getByTestId('agent-trace')
      const toggle = reply.getByTestId('agent-trace-toggle')
      const live = reply.getByTestId('agent-live-step')
      await live.getByText('chart.py').waitFor()
      await trace.getByText('云厂商第三季度财报').waitFor()
      assert.equal(await trace.locator(':scope > li').count(), 4)
      assert.equal(await reply.locator('[data-live]').count(), 1)
      await reply.getByRole('button', { name: '暂停', exact: true }).waitFor()
      await live.getByText('已载入三家公司的营收数据。', { exact: true }).waitFor()
      await capture(page, 'steps-running')
      await trace.getByRole('button', { name: /云厂商第三季度财报/ }).click()
      await trace.getByRole('link', { name: '季度财报原文' }).waitFor()
      await trace.getByRole('button', { name: /阅读 3 个网页/ }).click()
      await trace.getByText('云厂商 C · 第三季度财报', { exact: true }).waitFor()
      await capture(page, 'steps-inspecting')
      await update('done')
      await reply.getByText(/表格做好了/).waitFor()
      assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
      assert.match(await reply.innerText(), /云厂商 A[\s\S]*表格做好了/)
      await toggle.click()
      await trace.waitFor({ state: 'detached' })
      await update('run')
      await live.waitFor()
      const autoFold = await toggle.evaluate(async (button) => {
        const panel = document.getElementById(button.getAttribute('aria-controls'))
        window.__updateTimeline('done')
        await new Promise((resolve) => requestAnimationFrame(resolve))
        return panel.textContent
      })
      assert.doesNotMatch(autoFold, /查看较早的/)
      await trace.waitFor({ state: 'detached' })
      const file = reply.getByTestId('task-output').filter({ hasText: '营收增速对比.xlsx' })
      await file.waitFor()
      assert.match(await reply.innerText(), /已完成 6 项操作[\s\S]*表格做好了[\s\S]*营收增速对比/)
      await capture(page, 'steps-done')
      await toggle.click()
      await trace.waitFor()
      const folding = await toggle.evaluate(async (button) => {
        const panel = document.getElementById(button.getAttribute('aria-controls'))
        await Promise.all(panel.getAnimations().map((animation) => animation.finished))
        const before = panel.textContent
        button.click()
        await new Promise((resolve) => requestAnimationFrame(resolve))
        return { before, after: panel.textContent, closing: panel.hasAttribute('inert') }
      })
      assert.ok(folding.closing)
      assert.equal(folding.after, folding.before)
      await trace.waitFor({ state: 'detached' })
      await file.click()
      const preview = page.getByRole('dialog', { name: '预览 营收增速对比.xlsx', exact: true })
      await preview.getByText('21%', { exact: true }).waitFor()
      await page.keyboard.press('Escape')
      await preview.waitFor({ state: 'hidden' })
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
      await update('long')
      await live.waitFor()
      const earlier = reply.getByRole('button', { name: /查看较早的/ })
      await earlier.waitFor()
      assert.equal(await trace.locator(':scope > li').count(), 4)
      await earlier.click()
      assert.equal(await trace.locator(':scope > li').count(), 12)
      assert.equal(await trace.evaluate((el) => getComputedStyle(el).overflowY), 'visible')
      await reply.getByRole('button', { name: '收起较早的记录' }).click()
      await capture(page, 'steps-long')
      await trace.getByRole('button', { name: /阅读 3 个网页/ }).click()
      await update('longDone')
      await reply.getByText(/表格做好了/).waitFor()
      await trace.getByText('云厂商 B · 第三季度财报', { exact: true }).waitFor()
      assert.equal(await trace.locator(':scope > li').count(), 5)
      await earlier.click()
      assert.equal(await trace.getByTestId('agent-inline-tools').count(), 11)
      await toggle.click()
      await trace.waitFor({ state: 'detached' })
      await update('run')
      await live.waitFor()
      await update('failed')
      const error = reply.getByTestId('agent-action-error')
      await error.waitFor()
      assert.doesNotMatch(await reply.innerText(), /TypeError/)
      assert.equal(await reply.getByText(/有一步未成功/).count(), 0)
      assert.equal(await reply.getByRole('button', { name: '继续任务' }).count(), 1)
      await capture(page, 'steps-failed')
      await error.getByRole('button').click()
      await error
        .locator('pre')
        .filter({ hasText: /synthetic failure/ })
        .waitFor()
      await page.setViewportSize({ width: 320, height: 680 })
      await page.evaluate(() => {
        window.__audit.settings.setFontScale(1.25)
        window.__audit.settings.setThemePreference('dark')
      })
      await page.waitForFunction(
        () =>
          document.documentElement.clientWidth === 320 &&
          document.body.hasAttribute('data-ds-dark-theme')
      )
      const resume = reply.getByRole('button', { name: '继续任务' })
      await resume.evaluate((btn) => btn.scrollIntoView({ block: 'center', behavior: 'instant' }))
      await resume.click({ trial: true })
      const caption = page.getByTestId('agent-progress-dock').locator('span[title]')
      await caption.waitFor()
      assert.equal(await caption.innerText(), '计划未完成 · 2/4')
      assert.ok(await caption.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      await capture(page, 'steps-dark')
      assert.ok(await reply.evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
    }
  )
  await runAgentAcceptanceCases(run, configure)
  await runMobileAgentCases(run, configure)
  await runDeliveryCases(run, configure)
  await run('a real twelve-step plan stays independent of tools, accepts parallel updates and round-trips through backup', async page => {
    const id = 'plan-progress'
    await configure(page, id, 'task')
    await page.evaluate(id => {
      const a = window.__audit
      const original = window.fetch
      const labels = ['整理需求', '建立画布', '绘制鹈鹕', '绘制自行车', '连接车轮', '制作踩踏动画',
        '检查脚和踏板', '校对海岸背景', '适配手机竖屏', '测试暂停与继续', '验证离线播放', '保存独立网页']
      let calls = 0
      let resume
      window.fetch = async (url, init) => {
        if (!new URL(url, location.href).pathname.endsWith('/anthropic/v1/messages')) return original(url, init)
        calls++
        const stage = calls === 1 ? 'initial' : await new Promise(resolve => { resume = resolve })
        if (stage === 'finish') return a.response('文件已保存。')
        const steps = labels.map((label, i) => ({
          label, status: stage === 'done' || i < 6 ? 'done' : i === 6 || (stage === 'parallel' && i === 8) ? 'working' : 'todo',
        }))
        return window.__workflowTools([['update_task_plan', { steps }]], 'plan-' + calls)
      }
      window.__advancePlan = value => { const next = resume; resume = undefined; next(value) }
      window.__waitingPlan = () => Boolean(resume)
      a.drafts.setDraftText(id, '按清单制作一个可离线播放的骑行动画。')
      a.store.sendMessage(id)
    }, id)
    const dock = page.getByTestId('agent-progress-dock')
    await dock.getByText('执行中 7/12 · 检查脚和踏板', { exact: true }).waitFor()
    await dock.click()
    const panel = page.getByTestId('agent-run-summary')
    assert.equal(await panel.getByRole('listitem').count(), 12)
    await panel.getByText('已完成 6/12', { exact: true }).waitFor()
    const list = panel.getByTestId('agent-progress-scroll')
    assert.ok(await list.evaluate(el => el.scrollHeight > el.clientHeight && el.scrollTop > 0))
    await list.evaluate(el => { el.scrollTop = 0 })
    await panel.getByRole('button', { name: '定位当前' }).click()
    assert.ok(await list.evaluate(el => el.scrollTop > 0))
    const closing = await dock.evaluate(button => {
      const offset = document.querySelector('[data-testid="agent-progress-scroll"]').scrollTop
      button.click()
      return [offset, document.querySelector('[data-closing][aria-hidden] [data-scroll-edge]')?.scrollTop]
    })
    assert.equal(closing[0], closing[1])
    await dock.click()
    const advance = async stage => {
      await page.waitForFunction(() => window.__waitingPlan())
      await page.evaluate(stage => window.__advancePlan(stage), stage)
    }
    await advance('parallel')
    await dock.getByText('执行中 · 2 项并行', { exact: true }).waitFor()
    assert.equal(await panel.locator('li[data-status="working"]').count(), 2)
    assert.equal(await panel.getByTestId('agent-run-budget').count(), 0)
    assert.equal(await panel.getByRole('button', { name: '结束任务' }).count(), 0)
    await advance('done')
    await dock.getByText('计划已完成 · 12/12', { exact: true }).waitFor()
    await advance('finish')
    await page.keyboard.press('Escape')
    const restored = await page.evaluate(async id => {
      const a = window.__audit
      await a.waitIdle()
      const backup = await a.backup.exportHistory()
      await a.backup.importHistory(new File([backup.blob], backup.name), undefined, async () => new Set([id]))
      const last = (await a.db.loadSession(id)).messages.at(-1)
      return last.task.plan
    }, id)
    assert.equal(restored.length, 12)
    assert.equal(restored[6].label, '检查脚和踏板')
    assert.ok(restored.every(step => step.status === 'done'))
  })

  await run('mobile plan stays on the same step as the inline file activity changes and a page check fails', async page => {
    const id = 'plan-and-tools'
    await configure(page, id, 'task')
    await page.evaluate(async id => {
      const a = window.__audit, f = a.fixtures
      a.settings.setShowModelSwitcher(true)
      a.settings.setShowReasoningPicker(true)
      const task = {
        plan: ['绘制鹈鹕和自行车','制作循环踩踏动画','检查脚和踏板','保存离线网页'].map((label, i) => ({
          label, status: i < 2 ? 'done' : i === 2 ? 'working' : 'todo',
        })),
        steps: [{id:'draw', kind:'project', projectAction:'edit', file:'海边骑行.html', status:'done', blockIndex:0},
          {id:'read-file', kind:'project', projectAction:'read', file:'海边骑行.html', status:'working', blockIndex:1}],
        artifacts: [],
        run:{id:'animated-run', mode:'task', status:'running', revision:0, criteria:[], met:[], budgetMinutes:15,
          budgetRequests:40, totalRequests:2, segmentRequests:2, startedAt:Date.now(), elapsedMs:0},
      }
      const msg = f.assistant('r', '车轮和踏板已经连在一起。现在检查动画循环时，脚能不能始终踩住踏板。', {task,status:'streaming'})
      await a.seed([f.session({id, title:'海边骑行', mode:'agent', messages:[f.user('q','做一个鹈鹕骑自行车的动画，手机离线也能看。'),msg]})])
      const store = a.store.useChatStore
      store.setState({streaming:{[id]:new AbortController()}})
      window.__updatePageStep = (stage) => {
        const session = store.getState().sessionCache[id]
        const preview = {id:'preview', kind:'project', projectAction:'export', file:'海边骑行.html', blockIndex:1}
        const steps = [task.steps[0], {...task.steps[1], status:'done'}, stage === 'failed'
          ? {...preview,status:'failed',detail:'project-html-invalid',output:'Fix the page startup error and publish again: Line 8: missing pedal'}
          : {...preview,status:'working',runtimeStage:stage}]
        const updated = {...msg,task:{...task,steps}}
        store.setState({sessionCache:{...store.getState().sessionCache,[id]:{...session,messages:[session.messages[0],updated]}}})
      }
    }, id)
    const plan = page.getByTestId('agent-progress-dock')
    const live = page.getByTestId('agent-live-step')
    await live.getByText('正在读取文件').waitFor()
    const caption = await plan.innerText()
    assert.match(caption,/执行中 3\/4 · 检查脚和踏板/)
    await page.evaluate(() => window.__updatePageStep('verifying'))
    await live.getByText('正在试开网页').waitFor()
    assert.equal(await plan.innerText(),caption)
    await capture(page, 'plan-only-running')
    await plan.click()
    const panel = page.getByTestId('agent-run-summary')
    await panel.getByText('已完成 2/4').waitFor()
    assert.doesNotMatch(await panel.innerText(),/\.html|试开网页|次请求|工具|暂停任务|结束任务/)
    await capture(page, 'plan-only-expanded')
    await page.keyboard.press('Escape')
    await live.getByRole('button').click()
    await live.locator('[data-agent-step="preview"]').waitFor()
    await live.getByText('正在本机打开网页，检查脚本能否启动。').waitFor()
    await live.getByRole('button').click()
    await page.evaluate(() => window.__updatePageStep('failed'))
    const error = page.getByTestId('agent-action-error')
    await error.getByText(/网页未能正常打开/).waitFor()
    assert.doesNotMatch(await error.innerText(), /missing pedal/)
    assert.equal(await plan.innerText(),caption)
    await error.getByRole('button').click()
    assert.equal(await error.locator('details').count(), 0)
    assert.match(await error.locator('pre').innerText(),/missing pedal/)
    await capture(page, 'plan-only-failure')
    await page.setViewportSize({width:320,height:680})
    await page.emulateMedia({reducedMotion:'reduce'})
    await page.evaluate(() => {
      window.__audit.settings.setThemePreference('dark')
      window.__audit.settings.setLocale('en-US')
      window.__updatePageStep('verifying')
    })
    await live.getByText('Opening the page to check it').waitFor()
    assert.equal(await live.getByRole('button').locator('span').first().evaluate(el => getComputedStyle(el).animationName), 'none')
    await plan.click()
    await panel.getByText('2/4 complete').waitFor()
    assert.ok(await panel.evaluate(el => el.getBoundingClientRect().left >= 0 && el.getBoundingClientRect().right <= innerWidth))
  })

  await run('restored plans keep the paused checkpoint and switching reply versions closes only that plan', async page => {
    await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures
      const session = f.session({id:'plan-versions',mode:'agent',rootMessageId:'q',messages:[
        f.user('q','查看这份清单。',{parentId:null,selectedChildId:'with-plan'}),
        f.assistant('with-plan','正在核对。',{parentId:'q',task:{
          run:{id:'restored',mode:'task',status:'running',revision:0,criteria:[],met:[],budgetMinutes:15,
            budgetRequests:40,totalRequests:2,segmentRequests:2,startedAt:Date.now(),elapsedMs:0},
          artifacts:[],steps:[],plan:[
            {label:'整理资料',status:'done'},{label:'核对当前文件',status:'working'},{label:'汇总结果',status:'todo'},
          ],
        }}),
        f.assistant('no-plan','这一版直接回答。',{parentId:'q',task:{artifacts:[],steps:[],plan:[]}}),
      ]})
      await a.seed([a.readNativeSession(session)])
    })
    const dock=page.getByTestId('agent-progress-dock'), panel=page.getByTestId('agent-run-summary')
    await dock.getByText('计划已暂停 · 1/3').waitFor()
    await dock.click()
    await panel.locator('li[data-status="working"]').getByText('已暂停').waitFor()
    assert.equal(await panel.getByText('执行中',{exact:true}).count(), 0)
    await page.evaluate(()=>window.__audit.store.selectMessageVersion('plan-versions','no-plan'))
    await dock.waitFor({state:'hidden'})
    await panel.waitFor({state:'hidden'})
    await page.getByText('这一版直接回答。',{exact:true}).waitFor()
    await page.evaluate(()=>window.__audit.store.selectMessageVersion('plan-versions','with-plan'))
    await dock.waitFor()
    assert.equal(await dock.getAttribute('aria-expanded'),'false')
  })

  await run('Agent corrects invalid HTML and delivers a directly playable offline animation', async (page) => {
    const id = 'html-cycle'
    await configure(page, id, 'task')
    const html = await readFile(new URL('./fixtures/cycling-pelican.html', import.meta.url), 'utf8')
    const result = await page.evaluate(async ({ id, html }) => {
      const a = window.__audit
      const original = window.fetch
      let calls = 0
      window.fetch = (url, init) => {
        if (!new URL(url, location.href).pathname.endsWith('/anthropic/v1/messages')) return original(url, init)
        calls++
        if (calls < 4) return window.__workflowTools([['export_project', {
          format: 'html', file_name: '海边骑行.html',
          content: calls === 1 ? '<html><body><script>let = ;</script></body></html>'
            : calls === 2 ? '<html><body><script>throw Error("missing animation path")</script></body></html>' : html,
        }]], calls)
        return a.response('点开海边骑行即可播放。')
      }
      a.drafts.setDraftText(id, '生成一个用 SVG 画鹈鹕骑车的 HTML 动画。')
      if (!a.store.sendMessage(id)) throw Error('Agent did not start')
      await a.waitIdle()
      const { task } = (await a.db.loadSession(id)).messages.at(-1)
      return { steps: task.steps, files: task.artifacts.map(f => f.name), state: task.run.status }
    }, { id, html })
    assert.deepEqual(result.files, ['海边骑行.html'])
    assert.equal(result.steps[0].detail, 'project-html-invalid')
    assert.match(result.steps[1].output, /missing animation path/)
    assert.equal(result.steps[2].projectAction, 'export')
    assert.equal(result.steps[2].htmlCheck, 'opened')
    assert.equal(result.state, 'completed')
    await page.getByTestId('agent-trace').waitFor({state:'detached'})
    assert.equal(await page.getByTestId('agent-inline-tools').count(), 0)
    await capture(page, 'html-delivery')
    await page.getByTestId('task-output').click()
    const reader = page.frameLocator('iframe[title="海边骑行.html"]').frameLocator('iframe')
    const play = reader.getByRole('button', { name: '暂停动画' })
    await play.waitFor()
    const pedal = reader.locator('#pedal')
    assert.equal(await pedal.evaluate(node => node.ownerDocument.defaultView.origin), 'null')
    const before = await pedal.getAttribute('transform')
    await pedal.evaluate((node, before) => new Promise(resolve => {
      const watch = () => node.getAttribute('transform') !== before ? resolve() : requestAnimationFrame(watch)
      watch()
    }), before)
    await play.click()
    await reader.getByRole('button', { name: '继续播放' }).waitFor()
    await capture(page, 'html-preview')
    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: '保存原件', exact: true }).click()
    const saved = await download
    assert.equal(saved.suggestedFilename(), '海边骑行.html')
    assert.equal(await readFile(await saved.path(), 'utf8'), html)
    if (process.env.FREESEEK_TASK_PREVIEWS) {
      const data = await page.evaluate(async () =>
        Array.from(new Uint8Array(await (await window.__audit.backup.exportHistory()).blob.arrayBuffer())))
      await writeFile('tmp/agent-polish/html-device-backup.zip', Uint8Array.from(data))
      await writeFile('tmp/agent-polish/海边骑行.html', html)
    }
    await page.getByRole('button', { name: '查看源码' }).click()
    assert.equal(await page.locator('iframe[title="海边骑行.html"]').count(), 0)
  })
  await run('Existing source ZIP opens its HTML entry with the sibling script and original ZIP intact', async (page) => {
    const bytes = zipSync({
      'test.js': strToU8('/* old check script */'),
      'demo.html': strToU8('<!doctype html><html><body><output></output><script src="app.js"></script></body></html>'),
      'app.js': strToU8('document.querySelector("output").textContent="旧版网页已打开";'),
    })
    await page.evaluate(async (values) => {
      const a = window.__audit
      const file = { id: 'old-file', name: '旧版动画.zip', size: values.length, mimeType: 'application/zip', serverId: null, isImage: false }
      const extras = Array.from({ length: 4 }, (_, i) => ({ ...file, id: 'extra-' + i, name: '说明' + i + '.txt', mimeType: 'text/plain', size: 1 }))
      await a.seed([a.fixtures.session({ id: 'old-archive', mode: 'agent', messages: [
        a.fixtures.user('old-q', '打开以前的动画'),
        a.fixtures.assistant('old-a', '已生成。', { task: { plan: [], steps: [], artifacts: [file, ...extras] } }),
      ] })], [{ id: file.id, blob: new Blob([Uint8Array.from(values)], { type: file.mimeType }) },
        ...extras.map(f => ({ id: f.id, blob: new Blob(['x'], { type: f.mimeType }) }))])
    }, Array.from(bytes))
    assert.equal(await page.getByTestId('task-output').count(), 2)
    await page.getByRole('button', { name: '查看其余 3 个文件' }).click()
    assert.equal(await page.getByTestId('task-output').count(), 5)
    await page.getByRole('button', { name: '收起文件' }).click()
    await page.getByTestId('task-output').filter({ hasText: '旧版动画.zip' }).click()
    await page.frameLocator('iframe[title="demo.html"]').frameLocator('iframe').getByText('旧版网页已打开').waitFor()
    const save = page.waitForEvent('download')
    await page.getByRole('button', { name: '保存原件', exact: true }).click()
    assert.deepEqual(await readFile(await (await save).path()), Buffer.from(bytes))
  })
  await run('Android opens a standalone HTML card directly and retains its opening state until Back', async (page) => {
    await page.evaluate(async () => {
      const a = window.__audit
      const blob = new Blob(['<!doctype html><html><body>示例网页</body></html>'], { type: 'text/html' })
      const file = { id: 'html-card', name: '示例.html', size: blob.size, mimeType: blob.type, serverId: null, isImage: false }
      await a.seed([a.fixtures.session({ id: 'native-html', mode: 'agent', messages: [
        a.fixtures.user('nq', '打开网页'),
        a.fixtures.assistant('na', '已生成。', { task: { plan: [], steps: [], artifacts: [file] } }),
      ] })], [{ id: file.id, blob }])
    })
    const card = page.getByTestId('task-output')
    await card.click()
    await card.getByText('正在打开网页…').waitFor()
    await card.click()
    assert.equal(await page.getByRole('dialog').count(), 0)
    assert.deepEqual(await page.evaluate(() => window.__pageCalls), [{ entry: 'index.html', wait: true }])
    await page.evaluate(() => window.__pageBack())
    await card.getByText('HTML', { exact: true }).waitFor()
  }, context => context.addInitScript(() => {
    window.CapacitorCustomPlatform = { name: 'android' }
    window.__pageCalls = []
    window.Capacitor = {
      PluginHeaders: [{ name: 'WorkspaceFiles', methods: [
        { name: 'preview', rtype: 'promise' },
        { name: 'addListener', rtype: 'callback' },
        { name: 'removeListener', rtype: 'promise' },
      ] }],
      nativeCallback: () => 'test-reminder-listener',
      nativePromise: async (plugin, method, args) => {
        if (plugin !== 'WorkspaceFiles' || method !== 'preview') return {}
        window.__pageCalls.push({ entry: args.entry, wait: args.waitForClose })
        return new Promise(resolve => { window.__pageBack = resolve })
      },
    }
  }))
  await run('Agent verifies saved reply attachments separately from project files without a script', async page => {
    const result = await page.evaluate(async () => {
      const blobs = new Map()
      const agent = window.__audit.createTaskTools({
        files: [], sessionId: 'proof', signal: new AbortController().signal,
        publish: () => {}, load: async id => blobs.get(id),
        save: async (file, blob) => { blobs.set(file.id, blob); return true },
      })
      const checks = []
      for (const [tool, args, path] of [
        ['create_document', {file_name: '说明', title: '测试', sections: [{ text: '合成说明' }]}, '说明.docx'],
        ['create_spreadsheet', {file_name: '清单', sheets: [{name: '合计', rows: [['数量'], [1]]}]}, '清单.xlsx'],
        ['create_markdown', {file_name: '手册', content: '合成手册'}, '手册.md'],
      ]) {
        const made = await agent.execute(tool, args, 5000)
        if (made.isError) throw Error(made.text)
        const check = () => agent.execute('inspect_project', { path }, 5000)
        const report = JSON.parse((await check()).text)
        const [key, blob] = [...blobs.entries()].at(-1)
        blobs.set(key, new Blob([new Uint8Array(blob.size)]))
        checks.push([report.attachment, report.savedBytesVerified, report.bytes === blob.size, (await check()).isError])
        blobs.delete(key)
        if (!(await check()).isError) throw Error('missing copy reported verified')
      }
      return checks
    })
    assert.deepEqual(result, ['说明.docx', '清单.xlsx', '手册.md'].map(path => [path, true, true, true]))
  })

  await run('Android reconnect runs an unsent Python check once and only polls a submitted check', async page => {
    const id = 'reconnect-python'
    await page.setViewportSize({ width: 360, height: 740 })
    await configure(page, id, 'task')
    await page.locator('#fs-startup').waitFor({ state: 'hidden' })
    const archive = zipSync({ 'result.json': strToU8(JSON.stringify({ exitCode: 0, output: 'ok', assertions: 1 })) })
    await page.evaluate(({ id, path }) => {
      const a = window.__audit, original = window.fetch
      const flow = window.__runtimeTest
      flow.path = path
      window.fetch = async (url, init) => {
        if (!new URL(url, location.href).pathname.endsWith('/anthropic/v1/messages')) return original(url, init)
        flow.round++
        if (flow.round === 1) return window.__workflowTools([['apply_project_patch', {
          patch: '*** Begin Patch\n*** Add File: check_files.py\n+print(42)\n*** End Patch'
        }]], 'write')
        if (flow.round === 2) return window.__workflowTools([['update_task_plan', {
          steps: [{ label: '核对文件', status: 'done' }],
        }]], 'plan')
        if (flow.round === 3) return window.__workflowTools([['run_project_script', { path: 'check_files.py' }]], 'check')
        return a.response('已核对文件。')
      }
      a.drafts.setDraftText(id, '运行 check_files.py 核对文件')
      a.store.sendMessage(id)
    }, { id, path: 'data:application/zip;base64,' + Buffer.from(archive).toString('base64') })
    const snapshot = () => page.evaluate(async id => {
      const a = window.__audit
      await a.waitIdle()
      const task = (await a.db.loadSession(id)).messages.at(-1).task
      const { round, jobs, submits, chunks, releases } = window.__runtimeTest
      return { round, jobs, submits, chunks, releases, reason: task.run.reason, status: task.run.status,
        submitted: !!task.pendingRuntime?.submitted, id: task.pendingRuntime?.id, last: task.steps.at(-1).detail }
    }, id)
    const reconnect = page.getByRole('button', { name: '重连并继续', exact: true })
    await reconnect.waitFor()
    const before = await snapshot()
    assert.equal(before.reason, 'runtime-offline')
    assert.equal(before.submitted, false)
    assert.equal(before.round, 3)
    assert.equal(before.submits, 0)
    assert.equal(before.last, 'runtime-provider-unavailable')
    assert.ok(before.id)
    assert.equal(await page.getByTestId('agent-action-error').count(), 0)
    await page.getByText('待继续 · check_files.py', { exact: true }).waitFor()
    await page.getByTestId('agent-progress-dock').getByText('计划待核实').waitFor()
    if (process.env.FREESEEK_TASK_PREVIEWS) {
      await page.waitForTimeout(380)
      await page.screenshot({ path: 'tmp/regression/runtime-offline.png', animations: 'disabled' })
    }
    await page.setViewportSize({ width: 320, height: 670 })
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.evaluate(() => {
      window.__audit.settings.setLocale('en-US')
      window.__audit.settings.setFontScale(1.25)
    })
    const resume = page.getByRole('button', { name: 'Reconnect', exact: true })
    await resume.waitFor()
    assert.ok(await resume.evaluate(el => el.getBoundingClientRect().right <= innerWidth && el.scrollWidth <= el.clientWidth + 1))
    await resume.click({ trial: true })
    if (process.env.FREESEEK_TASK_PREVIEWS) {
      await page.screenshot({ path: 'tmp/regression/runtime-offline-en.png', animations: 'disabled' })
    }
    await page.evaluate(() => {
      window.__audit.settings.setLocale('zh-CN')
      window.__audit.settings.setFontScale(1)
    })
    await page.setViewportSize({ width: 360, height: 740 })
    await page.emulateMedia({ colorScheme: 'light' })
    await page.getByRole('button', { name: '检查环境', exact: true }).click()
    const test = page.getByRole('button', {name: '测试连接', exact: true})
    await test.click()
    if (process.env.FREESEEK_TASK_PREVIEWS) {
      await page.getByRole('button', {name: '打开应用信息', exact: true}).waitFor()
      await page.waitForTimeout(380)
      await page.screenshot({ path: 'tmp/regression/runtime-check.png', animations: 'disabled' })
    }
    await page.getByRole('button', { name: '打开应用信息', exact: true }).click()
    await test.click()
    await page.getByText('连接正常', {exact: true}).waitFor()
    await page.getByRole('button', { name: '返回', exact: true }).click()
    await reconnect.click()
    await page.waitForFunction(() => window.__runtimeTest.jobs.length === 3)
    await reconnect.waitFor()
    const after = await snapshot()
    assert.equal(after.round, 3)
    assert.equal(after.id, before.id)
    assert.equal(after.submits, 1)
    assert.equal(after.releases, 0)
    assert.equal(after.submitted, true)
    await reconnect.click()
    await page.getByText('已核对文件。', { exact: true }).waitFor()
    const done = await snapshot()
    assert.deepEqual(done.jobs, Array(4).fill(before.id))
    assert.equal(done.status, 'completed')
    assert.equal(done.id, undefined)
    assert.deepEqual([done.round, done.submits, done.chunks, done.releases], [4, 1, 1, 1])
  }, context => context.addInitScript(() => {
    const flow = window.__runtimeTest = { jobs: [], round: 0, chunks: 0, submits: 0, releases: 0, ready: false }
    window.CapacitorCustomPlatform = { name: 'android' }
    window.Capacitor = {
      convertFileSrc: path => path,
      PluginHeaders: [{ name: 'DeviceRuntime', methods: ['status', 'job', 'chunk', 'submit', 'release', 'checkConnection',
        'openRuntimeSettings'].map(name => ({ name, rtype: 'promise' })) }],
      nativePromise: async (plugin, method, opts) => {
        if (plugin !== 'DeviceRuntime') return {}
        if (method === 'status') return { compatible: true, installed: true, availableBytes: 2 ** 30 }
        if (method === 'openRuntimeSettings') { flow.ready = true; return {} }
        if (method === 'checkConnection') return { connected: flow.ready }
        if (method === 'chunk') { flow.chunks++; return {} }
        if (method === 'submit') { flow.submits++; return { state: 'starting' } }
        if (method === 'release') { flow.releases++; return {} }
        if (method === 'job') {
          flow.jobs.push(opts.id)
          if (flow.jobs.length === 1 || flow.jobs.length === 3) throw Error('runtime-provider-unavailable')
          if (flow.jobs.length === 2) return { state: 'new' }
          return { state: 'done', path: flow.path }
        }
      },
    }
  }))
  await run('Rejected Android request reports the dispatch phase and a QuickJS run never certifies a failed Node check', async (page) => {
    const id = 'failed-node-check'
    await configure(page, id, 'task')
    const state = await page.evaluate(async id => {
      const a = window.__audit, orig = window.fetch
      let request = 0
      window.fetch = (url, init) => {
        if (!new URL(url, location.href).pathname.endsWith('/anthropic/v1/messages')) return orig(url, init)
        request++
        if (request === 1) return window.__workflowTools([['apply_project_patch', { patch: '*** Begin Patch\n*** Add File: check.js\n+console.assert(true)\n*** End Patch' }]], request)
        if (request === 2 || request === 3) return window.__workflowTools([['run_project_script', { path: 'check.js', runtime: request === 2 ? 'node' : 'javascript' }]], request)
        return a.response('内置 JavaScript 的检查已完成。')
      }
      a.drafts.setDraftText(id, '分别验证 Node.js 和 JavaScript。')
      a.store.sendMessage(id)
      await a.waitIdle()
      const { task } = (await a.db.loadSession(id)).messages.at(-1)
      return { reason: task.run.reason, status: task.run.status, steps: task.steps, calls: window.__jobOps }
    }, id)
    assert.deepEqual(state.calls, ['job'])
    assert.equal(state.status, 'partial')
    assert.equal(state.reason, 'execution-failed')
    assert.equal(state.steps[1].detail, 'runtime-invalid-request')
    assert.equal(state.steps[2].status, 'done')
    await page.getByText('开发环境未接受本次任务请求。', { exact: true }).waitFor()
  }, context => context.addInitScript(() => {
    window.CapacitorCustomPlatform = { name: 'android' }
    window.__jobOps = []
    window.Capacitor = {
      PluginHeaders: [{ name: 'DeviceRuntime', methods: ['status','job','submit','release'].map(name => ({ name, rtype: 'promise' })) }],
      nativePromise: async (_plugin, method) => {
        if (_plugin !== 'DeviceRuntime') return {}
        if (method === 'status') return { compatible: true, installed: true }
        window.__jobOps.push(method)
        throw Error('runtime-invalid-request')
      },
    }
  }))
  await run('a resumed goal records every model request under the connection that performed it', async (page) => {
    const result = await page.evaluate(async () => {
      const a = window.__audit
      const id = 'goal-usage'
      const replyId = 'goal-usage-reply'
      a.settings.setSearch(false)
      const [oldProfile, newProfile] = ['before', 'after'].map((name) => a.providers.saveProvider({
        ...a.providers.emptyProfile(), name, model: 'same-alias', url: 'https://' + name + '.example.test/v1',
        modelSettings: { 'same-alias': { stream: false } },
      }, name === 'after'))
      const price = (miss, out) => ({
        ...a.usage.DEFAULT_PRICING, offPeakMiss: miss, peakMiss: miss, offPeakOut: out, peakOut: out,
      })
      a.usage.savePrice(a.usage.modelPriceKey(oldProfile.id, 'same-alias'), price(2, 4))
      a.usage.savePrice(a.usage.modelPriceKey(newProfile.id, 'same-alias'), price(7, 8))

      await a.seed([a.fixtures.session({
        id, mode: 'agent', agentRunMode: 'goal',
        messages: [
          a.fixtures.user('request', '请核对交接清单。'),
          a.fixtures.assistant(replyId, '开始核对。', {
            model: 'same-alias', connection: { providerId: oldProfile.id },
            status: 'stopped',
            usage: { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
            task: {
              plan: [], steps: [], artifacts: [],
              run: { id: replyId, mode: 'goal', status: 'paused', reason: 'user', revision: 0,
                criteria: ['完成核对'], met: [], budgetMinutes: 5, budgetRequests: 12, segmentRequests: 1,
                totalRequests: 1, startedAt: Date.now() - 1000, elapsedMs: 1000 },
            },
          }),
        ],
      })])
      let calls = 0
      const fetcher = window.fetch
      window.fetch = async (url, init) => {
        if (new URL(url).hostname !== 'after.example.test') return fetcher(url, init)
        calls++
        return Response.json({
          model: 'revision-2',
          choices: [{ message: { content: '已收到本次核对结果。' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10 * calls, completion_tokens: 2 * calls },
        })
      }
      const resumed = a.store.resumeAgentRun(id, replyId, { useCurrentConnection: true })
      await a.waitIdle()
      const reply = a.store.useChatStore.getState().sessionCache[id].messages.at(-1)
      const lines = reply.usageHistory.map(({ providerId, model, requestedModel, usage }) => ({
        source: providerId === oldProfile.id ? 'before' : providerId === newProfile.id ? 'after' : 'unknown',
        model, requestedModel, input: usage.input_tokens, output: usage.output_tokens,
      }))
      const bill = a.usage.computeReplyUsage(reply)
      const backup = await a.backup.exportHistory()
      let archive
      for await (const entry of a.readArchive(new File([backup.blob], backup.name))) {
        const blob = await a.readEntry(entry)
        if (entry.path === 'freeseek/sessions/' + id + '.json') {
          archive = a.readNativeSession(JSON.parse(await blob.text()))
        }
      }
      return { resumed, calls, lines, input: reply.usage.input_tokens, output: reply.usage.output_tokens,
        bill, archivedProviders: archive.messages.at(-1).usageHistory.map(({ providerId }) => providerId),
        expectedProviders: reply.usageHistory.map(({ providerId }) => providerId) }
    })
    assert.equal(result.resumed, true)
    assert.ok(result.calls > 1)
    assert.deepEqual(result.lines, [
      { source: 'before', model: 'same-alias', requestedModel: 'same-alias', input: 100, output: 10 },
      ...Array.from({ length: result.calls }, (_, index) => ({
        source: 'after', model: 'revision-2', requestedModel: 'same-alias', input: 10 * (index + 1), output: 2 * (index + 1),
      })),
    ])
    const sum = result.calls * (result.calls + 1) / 2
    assert.equal(result.input, 100 + 10 * sum)
    assert.equal(result.output, 10 + 2 * sum)
    assert.equal(result.bill.requests, result.calls + 1)
    assert.equal(Math.round(result.bill.costCny * 1_000_000), 240 + 86 * sum)
    assert.deepEqual(result.archivedProviders, result.expectedProviders)
  })

  await run('local development keeps equal packages and rejects a different archive with the same name', async (page) => {
    const result = await page.evaluate(async () => {
      const a = window.__audit
      const { prepareRuntimeInput, projectDigest } = a.deviceRuntime
      const project = [{ path: 'index.js', text: '// synthetic workspace\n' }]
      const blob = new Blob(['bytes selected in the UI'])
      const file = { id: 'chosen', name: 'sample-1.0.0.tgz', size: blob.size }
      const job = {
        id: 'dependency-check', tool: 'run_project_script', projectHash: await projectDigest(project),
        sourceIds: [file.id], args: { path: 'index.js', runtime: 'node', packages: [1],
          dependencies: [{ name: 'sample', version: '1.0.0' }] },
      }
      const pack = (onSources) => prepareRuntimeInput(
        job, [file], project, async () => blob, new AbortController().signal, false, onSources
      )
      window.__differentPackage = true
      const conflict = await pack().then(() => undefined, (error) => error.message)
      window.__differentPackage = false
      let sources
      const zip = await pack((value) => { sources = value })
      return { conflict, zip: Array.from(zip), sources }
    })
    assert.equal(result.conflict, 'runtime-dependency-conflict')
    const text = 'bytes selected in the UI'
    const files = unzipSync(Uint8Array.from(result.zip))
    const packageNames = Object.keys(files).filter((name) => name.startsWith('packages/'))
    assert.deepEqual(packageNames, ['packages/sample-1.0.0.tgz'])
    assert.equal(strFromU8(files[packageNames[0]]), text)
    assert.deepEqual(result.sources, [{
      fileId: 'chosen', name: 'sample-1.0.0.tgz', sha256: createHash('sha256').update(text).digest('hex'),
    }])
  }, (context) => context.addInitScript(() => {
    window.CapacitorCustomPlatform = { name: 'android' }
    window.Capacitor = {
      convertFileSrc: () => 'data:application/octet-stream,' +
        encodeURIComponent(window.__differentPackage ? 'different bytes' : 'bytes selected in the UI'),
      PluginHeaders: [{ name: 'DeviceRuntime', methods: [{ name: 'dependency', rtype: 'promise' }] }],
      nativePromise: async (_, method) => {
        if (method === 'dependency') return { name: 'sample-1.0.0.tgz', path: 'fixture', cached: true }
        return {}
      },
    }
  }))

  await run(
    'Agent downloads the environment once and resumes the saved script after a temporary conversation read failure',
    async (page) => {
      const id = 'install-resume'
      await configure(page, id, 'task')
      await page.evaluate((id) => {
        const a = window.__audit
        const original = window.fetch
        let rounds = 0
        window.fetch = (url, init) => {
          if (!new URL(url, location.href).pathname.endsWith('/anthropic/v1/messages')) {
            return original(url, init)
          }
          const call =
            ++rounds === 1
              ? [
                  'apply_project_patch',
                  { patch: '*** Begin Patch\n*** Add File: check.py\n+print(42)\n*** End Patch' },
                ]
              : ['run_project_script', { path: 'check.py' }]
          return Promise.resolve(window.__workflowTools([call], String(rounds)))
        }
        a.drafts.setDraftText(id, '运行 check.py 并告诉我结果。')
        a.store.sendMessage(id)
      }, id)
      const dock = page.getByTestId('agent-runtime-entry')
      assert.equal(await page.getByTestId('agent-progress-dock').count(), 0)
      await dock.getByText('等待安装', { exact: true }).waitFor()
      const runState = () =>
        page.evaluate(async (id) => {
          const saved = await window.__audit.db.loadSession(id)
          const { run, pendingRuntime } = saved.messages.at(-1).task
          return {
            run: run.id,
            requests: run.totalRequests,
            job: pendingRuntime?.id,
            path: pendingRuntime?.args.path,
          }
        }, id)
      const before = await runState()
      assert.equal(before.path, 'check.py')
      await dock.click()
      const prompt = page.getByTestId('agent-runtime-prompt')
      await prompt.getByText(/check\.py/).waitFor()
      await capture(page, 'runtime-waiting')
      await prompt.getByRole('button', { name: '稍后', exact: true }).click()
      assert.equal(await page.evaluate(() => window.__runtimeSubmissions.length), 0)
      await dock.click()
      await prompt.getByRole('button', { name: '安装环境', exact: true }).click()
      await page.waitForFunction(() => window.__runtimeInstallCalls.length > 0)
      assert.deepEqual(await page.evaluate(() => window.__runtimeInstallCalls), ['download'])
      const settings = page.locator('[data-settings-page="agentRuntime"]')
      await settings.getByRole('progressbar', { name: '下载进度' }).waitFor()
      assert.equal(await settings.getByRole('button', { name: '下载后安装', exact: true }).isDisabled(), true)
      await page.evaluate(() => {
        window.__runtimeDownloadState = 'ready'
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await page.waitForFunction(() => window.__runtimeInstallCalls.includes('install'))
      assert.deepEqual(await page.evaluate(() => window.__runtimeInstallCalls), ['download', 'install'])
      await page.reload()
      await page.waitForFunction(() => window.__audit?.store.useChatStore.getState().ready)
      assert.deepEqual(await runState(), before)
      await page.evaluate((sessionId) => {
        const original = window.fetch
        window.fetch = async (url, init) => {
          if (new URL(url, location.href).pathname.endsWith('/anthropic/v1/messages')) {
            window.__runtimeResumes++
            if (!String(init.body).includes('42')) {
              throw Error('The saved operation result was omitted')
            }
            return window.__audit.response('脚本运行成功，输出 42。')
          }
          return original(url, init)
        }
        const read = IDBObjectStore.prototype.get
        IDBObjectStore.prototype.get = function (key) {
          if (this.name === 'sessions' && key === sessionId) {
            IDBObjectStore.prototype.get = read
            window.__runtimeSessionReadFailed = true
            throw new DOMException('Conversation read interrupted', 'UnknownError')
          }
          return read.call(this, key)
        }
        window.__audit.store.useChatStore.setState({ activeId: null, sessionCache: {} })
        window.__runtimeInstalled = true
        document.dispatchEvent(new Event('visibilitychange'))
      }, id)
      await page.waitForFunction(() => window.__runtimeSessionReadFailed === true)
      await page.waitForFunction(() => window.__runtimeResumes === 1, null, { timeout: 7000 })
      await page.evaluate((sessionId) => window.__audit.store.selectSession(sessionId), id)
      await page.getByText('脚本运行成功，输出 42。', { exact: true }).waitFor()
      const after = await runState()
      assert.equal(after.run, before.run)
      assert.equal(after.requests, before.requests + 1)
      assert.equal(after.job, undefined)
      assert.deepEqual(await page.evaluate(() => window.__runtimeSubmissions), [before.job])
      assert.equal(await page.evaluate(() => window.__runtimeResumes), 1)
    },
    async (context) => {
      const result = Buffer.from(
        zipSync({
          'result.json': strToU8(JSON.stringify({ exitCode: 0, output: '42' })),
        })
      ).toString('base64')
      await context.addInitScript((data) => {
        const jobs = new Set()
        window.__runtimeSubmissions = []
        window.__runtimeResumes = 0
        window.__runtimeInstalled = false
        window.__runtimeInstallCalls = []
        window.__runtimeDownloadState = undefined
        window.CapacitorCustomPlatform = { name: 'android' }
        window.Capacitor = {
          convertFileSrc: () => 'data:application/zip;base64,' + data,
          PluginHeaders: [
            {
              name: 'DeviceRuntime',
              methods: ['status', 'install', 'download', 'chunk', 'submit', 'job', 'release'].map((name) => ({
                name,
                rtype: 'promise',
              })),
            },
          ],
          nativePromise: async (_plugin, method, { id } = {}) => {
            if (method === 'download') {
              window.__runtimeInstallCalls.push(method)
              window.__runtimeDownloadState = 'downloading'
            }
            if (method === 'status' || method === 'download') {
              return {
                compatible: true,
                installed: window.__runtimeInstalled,
                downloadAvailable: true,
                downloadId: window.__runtimeDownloadState ? 1 : undefined,
                downloadState: window.__runtimeDownloadState,
                availableBytes: 2 * 1024 ** 3,
                downloadBytes: 115411572,
                installedBytes: 170223299,
              }
            }
            if (method === 'install') {
              window.__runtimeInstallCalls.push(method)
            }
            if (method === 'submit') {
              jobs.add(id)
              window.__runtimeSubmissions.push(id)
            }
            if (method === 'job' || method === 'submit') {
              return jobs.has(id)
                ? { state: 'done', path: '/synthetic/result.zip' }
                : { state: 'new' }
            }
            return {}
          },
        }
      }, result)
    }
  )

  await run(
    'Android settings follows a paused download and retries installation without downloading again',
    async (page) => {
      await page.setViewportSize({ width: 320, height: 700 })
      await page.evaluate(() => window.__audit.settingsDialog.openSettings('agentRuntime'))
      const section = page.locator('[data-settings-page="agentRuntime"]')
      const button = section.getByRole('button', { name: '安装环境', exact: true })
      await section.getByRole('alert').getByText('暂时读不到安装状态，应用会自动重试。').waitFor()
      await page.evaluate(() => {
        window.__runtimeStatusUnavailable = false
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await section.getByText('下载完成后会打开系统安装确认。', { exact: true }).waitFor()
      assert.equal(await section.getByRole('button', { name: '选择安装包', exact: true }).count(), 0)
      await button.click()
      await section.getByText('等待网络', { exact: true }).waitFor()
      const progress = section.getByRole('progressbar', { name: '下载进度' })
      assert.equal(await progress.getAttribute('aria-valuenow'), '20')
      await section.getByText('已下载 20.0 MiB / 100.0 MiB', { exact: true }).waitFor()
      assert.deepEqual(await page.evaluate(() => window.__runtimeInstallActions), ['download'])
      await page.evaluate(() => {
        window.__runtimeInstallPhase = 'downloading'
        window.__runtimeDownloaded = 48 * 1024 ** 2
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await section.getByText('48%', { exact: true }).waitFor()
      assert.equal(await progress.getAttribute('aria-valuenow'), '48')
      await capture(page, 'runtime-download-progress')
      await page.evaluate(() => {
        window.__runtimeInstallPhase = 'ready'
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await page.waitForFunction(() => window.__runtimeInstallActions.includes('install'))
      const alert = section.getByRole('alert')
      await alert.waitFor()
      assert.equal(await alert.innerText(), '请先允许 FreeSeek 安装应用，然后再点一次安装。')
      assert.equal(await progress.getAttribute('aria-valuenow'), '100')
      await section.getByRole('button', { name: '继续安装', exact: true }).click()
      await section.getByText('已安装', { exact: true }).waitFor()
      await section.getByRole('button', { name: '测试连接', exact: true }).waitFor()
      assert.equal(await section.getByText('连接正常', { exact: true }).count(), 0,
        'Installation alone does not establish that the runtime responded')
      assert.deepEqual(await page.evaluate(() => window.__runtimeInstallActions), ['download', 'install', 'install'])
    },
    async (context) => {
      await context.addInitScript(() => {
        let installed = false
        window.__runtimeInstallActions = []
        window.__runtimeInstallPhase = undefined
        window.__runtimeDownloaded = 20 * 1024 ** 2
        window.__runtimeStatusUnavailable = true
        window.CapacitorCustomPlatform = { name: 'android' }
        window.Capacitor = {
          PluginHeaders: [{
            name: 'DeviceRuntime',
            methods: ['status', 'install', 'download'].map((name) => ({ name, rtype: 'promise' })),
          }],
          nativePromise: async (plugin, method) => {
            if (plugin !== 'DeviceRuntime') return {}
            if (method === 'status' && window.__runtimeStatusUnavailable) throw Error('Download status unavailable')
            if (method === 'download') {
              window.__runtimeInstallActions.push(method)
              window.__runtimeInstallPhase = 'paused'
            }
            if (method === 'status' || method === 'download') {
              return {
                compatible: true,
                installed,
                downloadAvailable: true,
                downloadId: window.__runtimeInstallPhase ? 2 : undefined,
                downloadState: window.__runtimeInstallPhase,
                downloadWait: window.__runtimeInstallPhase === 'paused' ? 'network' : undefined,
                downloadBytes: 100 * 1024 ** 2,
                downloaded: window.__runtimeDownloaded,
                installedBytes: 162 * 1024 ** 2,
                availableBytes: 2 ** 30,
              }
            }
            window.__runtimeInstallActions.push(method)
            if (window.__runtimeInstallActions.length === 2) {
              throw Object.assign(new Error('Permission denied'), { code: 'runtime-install-permission' })
            }
            installed = method === 'install'
          },
        }
      })
    }
  )
  await run(
    'Office receipt opens the exact source worksheet and cell and returns to the same report',
    async (page) => {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.evaluate(async () => {
        const a = window.__audit,
          f = a.fixtures
        const files = []
        const make = async (id, asset) => {
          const sha256 = Array.from(
            new Uint8Array(await crypto.subtle.digest('SHA-256', await asset.blob.arrayBuffer())),
            (n) => n.toString(16).padStart(2, '0')
          ).join('')
          files.push({ id, blob: asset.blob })
          return {
            id,
            name: asset.name,
            size: asset.blob.size,
            mimeType: asset.blob.type,
            isImage: false,
            serverId: null,
            sha256,
          }
        }
        const sources = []
        for (const [i, title, amount, row] of [
          [1, '清单 A', 8000, 18],
          [2, '清单 B', 8600, 61],
        ]) {
          const rows = Array.from({ length: row }, (_, n) => [
            String(n).padStart(4, '0'),
            '设备',
            '台',
            1,
            '',
            n === row - 1 ? amount : 0,
          ])
          sources.push(
            await make(
              'source-' + i,
              a.taskArtifacts.makeTaskFile('xlsx', {
                file_name: title,
                sheets: [
                  { name: '说明', rows: [['附注']] },
                  { name: '设备表', rows },
                ],
              })
            )
          )
        }
        const report = await make(
          'report',
          a.taskArtifacts.makeTaskFile('docx', {
            file_name: '核对报告',
            title: '采购清单核对',
            sections: [{ heading: '核对结论', text: '两份清单的含税金额相差 600 元。' }],
          })
        )
        report.officeReceipt = {
          version: 1,
          basis: 'gross',
          currency: 'CNY',
          unresolved: 0,
          differenceCents: 60000,
          outputs: {
            docx: report.sha256,
            xlsx: '1'.repeat(64),
            pdf: '2'.repeat(64),
            pptx: '3'.repeat(64),
          },
          sources: sources.map((s, i) => ({
            fileId: s.id,
            name: s.name,
            sha256: s.sha256,
            sheet: '设备表',
            cell: i ? 'F61' : 'F18',
            rows: i ? 60 : 17,
            cents: i ? 860000 : 800000,
            controlVerified: true,
          })),
        }
        await a.seed(
          [
            f.session({
              id: 'reference-proof',
              mode: 'agent',
              title: '采购清单核对',
              rootMessageId: 'input',
              messages: [
                f.user('input', '核对采购清单', {
                  files: sources,
                  parentId: null,
                  selectedChildId: 'answer',
                }),
                f.assistant('answer', '两份清单相差 600 元。', {
                  parentId: 'input',
                  task: { plan: [], steps: [], artifacts: [report] },
                }),
              ],
            }),
          ],
          files
        )
      })
      await page.getByTestId('task-output').filter({ hasText: '核对报告.docx' }).click()
      const report = page.getByRole('dialog', { name: '预览 核对报告.docx', exact: true })
      const link = report.getByRole('button', { name: '查看核对依据', exact: true })
      await link.click()
      const source = page.getByRole('button', { name: /清单 B\.xlsx.*F61/ })
      await source.waitFor()
      await capture(page, 'report-evidence')
      await source.click()
      const sheet = page.getByRole('dialog', { name: '预览 清单 B.xlsx', exact: true })
      await sheet.getByText('设备表 · F61', { exact: true }).waitFor()
      assert.equal(await sheet.locator('[data-reader-hit="true"]').textContent(), '8600')
      await capture(page, 'report-source')
      await sheet.getByRole('button', { name: '返回核对报告', exact: true }).click()
      await report.waitFor()
    }
  )
  await run(
    'Agent history backup restores the linked workspace and revisions without replacing local projects',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        const project = await a.workspaces.createWorkspace('工程恢复验收', [
          { path: 'run.js', text: 'console.log(1);\n' },
        ])
        await a.workspaces.applyWorkspacePatch(
          project.id,
          project.revision,
          '*** Begin Patch\n*** Update File: run.js\n@@\n-console.log(1);\n+console.log(2);\n*** End Patch',
          new AbortController().signal
        )
        await a.seed([
          a.fixtures.session({
            id: 'workspace-roundtrip',
            mode: 'agent',
            workspaceId: project.id,
            messages: [
              a.fixtures.user('prompt', '运行工程里的脚本。'),
              a.fixtures.assistant('reply', '工程已修改。', {
                task: { plan: [], steps: [], artifacts: [], workspaceId: project.id },
              }),
            ],
          }),
        ])
        const backup = await a.backup.exportHistory()
        await a.backup.importHistory(
          new File([backup.blob], backup.name, { type: 'application/zip' }),
          undefined,
          async () => new Set(['workspace-roundtrip'])
        )
        const restored = await a.db.loadSession('workspace-roundtrip')
        const files = (await a.workspaces.readWorkspace(restored.workspaceId)).files
        const projectRevisions = await a.workspaces.workspaceRevisions(restored.workspaceId)
        const original = await a.workspaces.readWorkspace(project.id)
        return {
          id: restored.workspaceId,
          related: restored.messages[1].task.workspaceId,
          original: project.id,
          files,
          originalFiles: original.files,
          versions: projectRevisions.map(({ revision }) => revision),
        }
      })
      assert.notEqual(result.id, result.original)
      assert.equal(result.related, result.id)
      assert.deepEqual(result.files, [{ path: 'run.js', text: 'console.log(2);\n' }])
      assert.deepEqual(result.originalFiles, result.files)
      assert.deepEqual(result.versions, [1])
    }
  )
  await run(
    'sidebar and the current Agent transcript expose live phases and inline tools',
    async (page) => {
      await page.setViewportSize({ width: 320, height: 750 })
      await page.clock.install()
      await page.evaluate(async () => {
        const a = window.__audit
        const run = {
          id: 'flow',
          mode: 'task',
          status: 'running',
          revision: 0,
          criteria: [],
          met: [],
          budgetMinutes: 5,
          budgetRequests: 12,
          totalRequests: 0,
          segmentRequests: 0,
          startedAt: Date.now(),
          elapsedMs: 0,
        }
        const assistant = a.fixtures.assistant('work', '', {
          status: 'pending',
          blocks: [],
          task: { steps: [], plan: [], artifacts: [], run },
        })
        await a.seed([
          a.fixtures.session({
            id: 'live-agent',
            title: 'Agent 现场',
            mode: 'agent',
            messages: [a.fixtures.user('q', '测试工作过程'), assistant],
          }),
          a.fixtures.session({
            id: 'live-chat',
            title: '长标题也能看到这条普通聊天的回复状态',
            pinned: true,
          }),
        ])
        const get = a.store.useChatStore.getState
        const update = a.store.useChatStore.setState
        update({
          sessions: get().sessions.map((item) =>
            item.id === 'live-agent' ? { ...item, mode: 'agent' } : { ...item, pinned: true }
          ),
          streaming: { 'live-agent': new AbortController(), 'live-chat': new AbortController() },
        })
        window.applyLiveAgentFixture = (done) => {
          const session = get().sessionCache['live-agent']
          const message = {
            ...assistant,
            status: 'streaming',
            blocks: [
              { type: 'text', text: '先检查项目文件。' },
              ...(done ? [{ type: 'text', text: '这里是最新生成的说明。' }] : []),
            ],
            task: {
              ...assistant.task,
              steps: [
                {
                  id: 'tool-fixture',
                  kind: 'script',
                  file: 'assembly.mjs',
                  status: done ? 'done' : 'working',
                  blockIndex: 1,
                },
              ],
            },
          }
          update({
            sessionCache: {
              ...get().sessionCache,
              [session.id]: { ...session, messages: [session.messages[0], message] },
            },
          })
        }
      })
      await page.getByRole('button', { name: '打开边栏', exact: true }).click()
      await page
        .locator('[data-session-id="live-agent"]')
        .getByText('执行中', { exact: true })
        .waitFor()
      await page
        .locator('[data-session-id="live-chat"]')
        .getByText('回复中', { exact: true })
        .waitFor()
      await page.locator('[data-session-id="live-agent"] [data-sider-swipe-row]').click()
      const activity = page.getByTestId('agent-live-step')
      assert.equal(await page.getByTestId('agent-progress-dock').count(), 0)
      await activity.getByText('正在连接模型', { exact: true }).click()
      assert.match(await page.getByTestId('agent-run-budget').getAttribute('aria-label'), /已运行 \d+ 秒.*0\/12 次请求/)
      await activity.evaluate(node => { window.__agentActionRow = node })
      await page.evaluate(() => window.applyLiveAgentFixture(false))
      await activity.getByText('assembly.mjs', { exact: true }).waitFor()
      assert.equal(await activity.evaluate(node => node === window.__agentActionRow), true)
      assert.equal(await activity.getByText('assembly.mjs', { exact: true }).count(), 1)
      assert.equal(await page.getByTestId('agent-inline-tools').count(), 0)
      await capture(page, 'agent-live-tool')
      await page.clock.fastForward(16_000)
      assert.match(await activity.innerText(), /运行 JavaScript/)
      assert.equal(await page.getByText(/未收到新进度/).count(), 0)
      await page.evaluate(() => window.applyLiveAgentFixture(true))
      await page.getByText('这里是最新生成的说明。', { exact: true }).waitFor()
      await activity.waitFor({ state: 'detached' })
      assert.equal(await page.getByText('正在生成回答', { exact: true }).count(), 0)
      assert.equal(await page.getByText(/未收到新进度/).count(), 0)
      await page.getByTestId('agent-trace-toggle').click()
      await page.locator('[data-testid="agent-inline-tools"][data-status="done"]').waitFor()
    }
  )
  await run(
    'Agent separates tool input from thinking and keeps progressing beyond the old deadline',
    async (page) => {
      await page.clock.install()
      await configure(page, 'long-tool-input', 'task')
      await page.evaluate(() => {
        const a = window.__audit
        a.providers.saveProvider(
          {
            ...a.providers.emptyProfile(),
            name: '流式工具验收',
            url: 'https://tool-input-fixture.invalid/v1',
            apiKey: 'tool-input-fixture',
            model: 'fixture-reasoner',
          },
          true
        )
        const encode = new TextEncoder()
        const original = window.fetch
        let controller
        let requests = 0
        window.pushTaskDelta = (delta) =>
          controller.enqueue(
            encode.encode('data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\n')
          )
        window.finishTaskRound = () => {
          window.pushTaskDelta({
            tool_calls: [
              {
                index: 0,
                function: { arguments: '"calculations":[{"operation":"add","values":[1,1]}]}' },
              },
            ],
          })
          controller.enqueue(
            encode.encode('data: {"choices":[{"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n')
          )
          controller.close()
        }
        window.fetch = async (url, init) => {
          if (new URL(url).hostname !== 'tool-input-fixture.invalid') return original(url, init)
          ++requests
          return new Response(
            new ReadableStream({
              start(stream) {
                controller = stream
                if (requests === 1) {
                  window.pushTaskDelta({ reasoning_content: '先核对现有工程。' })
                } else {
                  stream.enqueue(
                    encode.encode(
                      'data: {"choices":[{"delta":{"content":"工具执行后继续完成。"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
                    )
                  )
                  stream.close()
                }
              },
            }),
            { headers: { 'content-type': 'text/event-stream' } }
          )
        }
        a.drafts.setDraftText('long-tool-input', '请核对工程并保存结果。')
        a.store.sendMessage('long-tool-input')
      })
      await page.getByTestId('agent-thinking').getByText('正在思考', { exact: true }).waitFor()
      await page.clock.fastForward(2_000)
      await page.evaluate(() => window.pushTaskDelta({ reasoning_content: '准备一段工具参数。' }))
      await page.waitForFunction(() =>
        window.__audit.store.useChatStore
          .getState()
          .sessionCache['long-tool-input'].messages.at(-1)
          .blocks.some(
            (block) => block.type === 'thinking' && block.thinking.includes('准备一段工具参数。')
          )
      )
      await page.clock.runFor(40)
      await page.clock.fastForward(50_000)
      const activity = page.getByTestId('agent-live-step')
      await page.getByTestId('agent-thinking').getByText('正在思考', { exact: true }).waitFor()
      assert.equal(await activity.count(), 0)
      assert.equal(await page.getByText(/未收到新进度/).count(), 0)
      await page.evaluate(() =>
        window.pushTaskDelta({
          tool_calls: [
            {
              index: 0,
              id: 'args',
              type: 'function',
              function: { name: 'calculate', arguments: '{' },
            },
          ],
        })
      )
      await activity.getByText('正在准备工具调用', { exact: true }).waitFor()
      assert.equal(await activity.getByText(/未收到新进度/).count(), 0)
      assert.equal(await page.getByTestId('agent-thinking').count(), 1)
      await page.getByTestId('agent-thinking').getByText('2 秒', { exact: true }).waitFor()
      assert.equal(await page.getByTestId('agent-thinking').getAttribute('data-live'), null)
      assert.equal(await page.getByTestId('agent-progress-dock').count(), 0)
      await page
        .getByTestId('agent-live-step')
        .getByText('正在准备工具调用', { exact: true })
        .waitFor()
      assert.match(await page.getByTestId('agent-run-budget').getAttribute('aria-label'), /1\/40 次请求/)
      await page.keyboard.press('Escape')
      for (let index = 0; index < 17; index++) {
        await page.clock.fastForward(48_000)
        await page.evaluate(() =>
          window.pushTaskDelta({
            tool_calls: [{ index: 0, function: { arguments: ' ' } }],
          })
        )
      }
      await page.clock.fastForward(60_000)
      assert.equal(await page.getByTestId('agent-run-recovery').count(), 0)
      await activity.getByText('正在准备工具调用', { exact: true }).waitFor()
      await page.evaluate(() => window.finishTaskRound())
      await page.getByText('工具执行后继续完成。', { exact: true }).waitFor()
      await page.getByTestId('agent-trace').waitFor({state:'detached'})
      await page.getByTestId('agent-trace-toggle').click()
      assert.equal(await page.getByTestId('agent-thinking').count(), 1)
    }
  )
  await run('Agent waits through the old stream timeout, then parks a silent request for explicit retry', async (page) => {
    const id = 'slow-agent-reasoning'
    await page.clock.install()
    await configure(page, id, 'task')
    await page.evaluate((id) => {
      const a = window.__audit
      a.settings.setAutoCompress(false)
      a.providers.saveProvider({
        ...a.providers.emptyProfile(),
        name: '长思考验收',
        url: 'https://slow-reasoning-fixture.invalid/v1',
        apiKey: 'local-fixture',
        model: 'glm-5.4',
      }, true)
      const original = window.fetch
      const encoder = new TextEncoder()
      let controller
      window.slowRequests = 0
      const send = (delta, stop) => controller.enqueue(encoder.encode(
        'data: ' + JSON.stringify({ choices: [{ delta, finish_reason: stop }] }) + '\n\n'
      ))
      window.finishSlowStream = (content) => {
        send({ content }, 'stop')
        controller.enqueue(encoder.encode('data: [DONE]\n\n'))
        controller.close()
      }
      window.sendSlowReasoning = (reasoning_content) => send({ reasoning_content })
      window.fetch = async (url, init) => {
        if (new URL(url, location.href).hostname !== 'slow-reasoning-fixture.invalid') {
          return original(url, init)
        }
        const request = ++window.slowRequests
        return new Response(new ReadableStream({
          start(stream) {
            controller = stream
            if (request === 3) {
              window.finishSlowStream('继续后已完成校对。')
            } else {
              window.sendSlowReasoning(request === 1 ? '核对已有内容。' : '保留这部分思考。')
            }
          },
        }), { headers: { 'content-type': 'text/event-stream' } })
      }
      window.startSlowTurn = (text) => {
        a.drafts.setDraftText(id, text)
        a.store.sendMessage(id)
      }
      window.startSlowTurn('先检查这一轮。')
    }, id)

    const active = page.locator('[data-testid="agent-thinking"][data-live]')
    await active.getByText('核对已有内容。').waitFor()
    await page.clock.fastForward(142_000)
    await active.getByText('正在思考', { exact: true }).waitFor()
    assert.equal(await page.getByTestId('agent-run-recovery').count(), 0)
    await page.evaluate(() => window.sendSlowReasoning('已收到后续思考。'))
    await active.getByText(/已收到后续思考/).waitFor()
    await page.evaluate(() => window.finishSlowStream('隔了一段时间，完整回复已收到。'))
    await page.getByText('隔了一段时间，完整回复已收到。', { exact: true }).waitFor()
    await page.evaluate(async () => {
      await window.__audit.waitIdle()
      window.startSlowTurn('继续检查下一轮。')
    })
    await active.getByText('保留这部分思考。').waitFor()
    await page.clock.fastForward(290_000)
    await active.getByText('正在思考', { exact: true }).waitFor()
    await page.clock.fastForward(12_000)
    const recovery = page.getByTestId('agent-run-recovery')
    await recovery.getByText(/长时间没有收到模型的新内容/).waitFor()
    await recovery.getByText(/上一次请求可能已消耗额度/).waitFor()
    const paused = await page.evaluate(async (id) => {
      const a = window.__audit
      await a.waitIdle()
      const reply = (await a.db.loadSession(id)).messages.at(-1)
      return {
        status: reply.task.run.status,
        pending: Boolean(reply.task.run.requestInFlight),
        thought: reply.blocks.find((block) => block.type === 'thinking')?.thinking,
        calls: window.slowRequests,
        error: reply.error.localMessage.key,
      }
    }, id)
    assert.deepEqual(paused, {
      status: 'paused', pending: true, thought: '保留这部分思考。', calls: 2, error: 'streamProgressTimeout',
    })
    await recovery.getByRole('button', { name: '确认重试', exact: true }).click()
    await page.getByText('继续后已完成校对。', { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => window.slowRequests), 3)
  })

  await run('Agent turn activity shows each file in order before the answer with one-tap details', async (page) => {
    await page.setViewportSize({ width: 360, height: 800 })
    await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures
      const now = Date.now()
      const steps = ['说明.md', '骑行.html', '样式.css'].map((file, index) => ({
        id: 'read-' + index, kind: 'project', projectAction: 'read', file,
        status: 'done', elapsedMs: 131, blockIndex: 1,
      }))
      const timeline = f.assistant('agent-activity-reply', '', {
        blocks: [
          { type: 'thinking', thinking: '先核对项目的三份文件。', startedAt: now - 12000, endedAt: now - 8000 },
          { type: 'text', text: '已核对骑行动画，确认可以在手机上阅读。' },
        ],
        task: { steps, plan: [], artifacts: [] },
      })
      await a.seed([f.session({
        id: 'agent-activity', mode: 'agent', title: '海边骑行',
        messages: [f.user('q', '检查骑行动画的文件。'), timeline],
      })])
    })
    const reply = page.locator('[data-message-id="agent-activity-reply"]')
    const toggle = reply.getByTestId('agent-trace-toggle')
    await toggle.getByText('已完成 3 项操作', { exact: true }).waitFor()
    assert.match(await reply.innerText(), /已完成 3 项操作[\s\S]*已核对骑行动画/)
    assert.equal(await reply.getByTestId('agent-thinking').count(), 0)
    await toggle.click()
    const trace=reply.getByTestId('agent-trace')
    await trace.getByText('4 秒',{exact:true}).waitFor()
    const read=trace.getByRole('button',{name:/骑行\.html/})
    assert.equal(await read.getAttribute('aria-expanded'),'false')
    assert.equal(await trace.getByTestId('agent-inline-tools').count(),3)
    await capture(page,'turn-activity-grouped')
    await read.click()
    await trace.locator('[data-agent-step="read-1"]').waitFor()
    assert.equal(await trace.getByTestId('agent-inline-tools').filter({hasText:'0.1 秒'}).count(),3)
    await capture(page, 'turn-activity-expanded')
    assert.equal(await page.getByTestId('agent-progress-dock').count(), 0)
    await page.setViewportSize({ width: 320, height: 700 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.evaluate(() => {
      window.__audit.settings.setThemePreference('dark')
      window.__audit.settings.setLocale('en-US')
    })
    await toggle.getByText('Completed 3 actions', { exact: true }).waitFor()
    await trace.getByRole('button', { name: /Read.*骑行\.html/ }).waitFor()
    assert.ok(await trace.evaluate(element => element.scrollWidth <= element.clientWidth + 1))
  })

  await run('Agent and automatic memory are off on a clean profile', async (page) => {
    const defaults = await page.evaluate(async () => {
      const a = window.__audit
      const memory = await a.assistantLibrary.readAssistantLibrary()
      a.settingsDialog.openSettings('assistantSettings')
      return {
        agent: a.settings.useSettings.getState().askChatMode,
        memory: memory.enabled,
        automatic: memory.automatic,
      }
    })
    assert.deepEqual(defaults, { agent: false, memory: false, automatic: false })
    assert.equal(
      await page
        .getByRole('switch', { name: '新建对话时选择模式', exact: true })
        .getAttribute('aria-checked'),
      'false'
    )
    assert.equal(
      await page
        .getByRole('switch', { name: '自动记忆', exact: true })
        .getAttribute('aria-checked'),
      'false'
    )
  })

  await run('English catalogs and mobile workbench stay usable at 320 px', async (page) => {
    const locale = await page.evaluate(async () => {
      const a = window.__audit
      const { en, zh } = a.messages
      a.settings.setLocale('en-US')
      const workspace = await a.workspaces.createWorkspace('Source project', [
        { path: 'size.js', text: 'export const width = 980;\n' },
      ])
      await a.seed([
        a.fixtures.session({ id: 'english-workbench', mode: 'agent', workspaceId: workspace.id }),
      ])
      const names = (text) =>
        [...text.matchAll(/\{(\w+)\}/g)]
          .map((match) => match[1])
          .sort()
          .join(',')
      return {
        total: Object.keys(zh).length,
        missing: Object.keys(zh).filter((key) => !en[key]),
        unexpected: Object.keys(en).filter((key) => !(key in zh)),
        placeholders: Object.keys(zh).filter((key) => en[key] && names(en[key]) !== names(zh[key])),
        untranslated: Object.keys(en).filter((key) => /\p{Script=Han}/u.test(en[key])),
      }
    })
    assert.ok(locale.total >= 1000)
    assert.deepEqual(locale.missing, [])
    assert.deepEqual(locale.unexpected, [])
    assert.deepEqual(locale.placeholders, [])
    assert.deepEqual(locale.untranslated, [])
    await page.setViewportSize({ width: 320, height: 720 })
    await page.getByRole('button', { name: 'Using Source project', exact: true }).click()
    await page.getByRole('button', { name: 'View project Source project', exact: true }).click()
    const project = page.getByRole('dialog', { name: 'Source project', exact: true })
    await project.getByText('1 file · Revision 0', { exact: true }).waitFor()
    await project.getByRole('button', { name: 'size.js', exact: true }).click()
    await project.getByRole('button', { name: 'Run test', exact: true }).waitFor()
    const download = page.waitForEvent('download')
    await project.getByRole('button', { name: 'Project backup', exact: true }).click()
    assert.equal((await download).suggestedFilename(), 'Source project-project-backup.json')
    await project.getByRole('button', { name: 'Changes', exact: true }).click()
    await project.getByText('Project changes and undo actions will appear here.').waitFor()
    assert.doesNotMatch(await project.innerText(), /\p{Script=Han}/u)
    await capture(page, 'workspace-english')
    await page.keyboard.press('Escape')
    await project.waitFor({ state: 'hidden' })
    await page.evaluate(() => window.__audit.settingsDialog.openSettings('agentExtensions'))
    await page.getByText('Task skills', { exact: true }).waitFor()
    await page.getByRole('textbox', { name: 'HTTPS service address' }).waitFor()
    await page.getByRole('button', { name: 'Connect and list tools', exact: true }).waitFor()
    const layout = await page.evaluate(() => ({
      inner: window.innerWidth,
      root: document.documentElement.scrollWidth,
      body: document.body.scrollWidth,
    }))
    assert.ok(layout.root <= layout.inner + 1 && layout.body <= layout.inner + 1)
    await capture(page, 'agent-extensions-english')
    await page.evaluate(() => window.__audit.settingsDialog.openSettings('home'))
    await page.getByTestId('settings-directory').getByText('1 chat', { exact: true }).waitFor()
    await page.evaluate(() => window.__audit.settingsDialog.openSettings('personas'))
    await page.getByRole('button', { name: 'Default persona', exact: true })
      .getByText('Default assistant', { exact: true }).waitFor()
    await page.getByRole('button', { name: 'View Default assistant', exact: true })
      .getByText('Default assistant', { exact: true }).waitFor()
    await page.getByText('Writing assistant', { exact: true }).waitFor()
    await page.getByText('Translation expert', { exact: true }).waitFor()
    await page.evaluate(() => window.__audit.settingsDialog.openSettings('providerCatalog'))
    await page.getByRole('searchbox', { name: 'Search providers' }).fill('SiliconFlow')
    await page.getByText('SiliconFlow', { exact: true }).waitFor()
    await page.getByRole('searchbox', { name: 'Search providers' }).fill('Xiaomi')
    await page.getByRole('button', { name: /Xiaomi MiMo/ }).click()
    await page.getByRole('radio', { name: /Token Plan/ }).waitFor()
    await page.evaluate(() => window.__audit.settingsDialog.openSettings('data'))
    await page.getByText('Data management', { exact: true }).first().waitFor()
    await page.evaluate(() => window.__audit.settingsDialog.openSettings('about'))
    await page.getByRole('button', { name: 'Save diagnostics to a file', exact: true }).waitFor()
    await page.locator('[data-settings-target="installed-release-notes"]').click()
    // 不锁定具体文案：版本更新内容会随版本变化，这里只校验英文目录下显示的是英文
    const notes = page.getByTestId('release-notes')
    await notes.waitFor()
    assert.ok((await notes.locator('li').count()) > 0)
    assert.doesNotMatch(await notes.innerText(), /\p{Script=Han}/u)
  })

  await run(
    'Agent workspaces persist across conversations and keep reversible edits',
    async (page) => {
      await page.setViewportSize({ width: 320, height: 720 })
      await configure(page, 'workbench-first', 'task')
      await page.getByTestId('workspace-trigger').click()
      await page.getByRole('button', { name: '新建工程', exact: true }).click()
      await page.getByRole('textbox', { name: '工程名称' }).fill('外机尺寸工程')
      await page.getByRole('button', { name: '建立并使用', exact: true }).click()
      await page.getByRole('dialog', { name: '外机尺寸工程', exact: true }).waitFor()
      await capture(page, 'workspace-start')
      await page.getByRole('button', { name: '返回对话', exact: true }).click()
      await page
        .getByRole('dialog', { name: '外机尺寸工程', exact: true })
        .waitFor({ state: 'hidden' })
      const saved = await page.evaluate(async () => {
        const a = window.__audit
        const fetchOriginal = window.fetch
        let round = 0
        window.fetch = async (url, init) => {
          if (!new URL(url).pathname.endsWith('/anthropic/v1/messages'))
            return fetchOriginal(url, init)
          if (++round !== 1) return a.response('尺寸文件已保存。')
          return window.__workflowTools(
            [
              [
                'apply_project_patch',
                {
                  patch:
                    '*** Begin Patch\n*** Add File: lib/size.mjs\n+export const width = 980;\n*** Add File: empty.txt\n*** End Patch',
                },
              ],
            ],
            'workspace-first'
          )
        }
        a.drafts.setDraftText('workbench-first', '建立外机尺寸文件。')
        a.store.sendMessage('workbench-first')
        await a.waitIdle()
        const conversation = await a.db.loadSession('workbench-first')
        await a.seed([
          a.fixtures.session({ id: 'workbench-next', mode: 'agent', title: '接手工程' }),
          conversation,
        ])
        return conversation.workspaceId
      })
      assert.ok(saved)
      await page.getByTestId('workspace-trigger').click()
      await page.getByRole('button', { name: '外机尺寸工程', exact: true }).click()
      await page.getByTestId('workspace-trigger').getByText('外机尺寸工程').waitFor()
      await page.getByTestId('workspace-trigger').click()
      await page.getByRole('button', { name: '查看工程 外机尺寸工程', exact: true }).click()
      await page.getByRole('button', { name: '改动', exact: true }).click()
      await page.getByRole('button', { name: /代码补丁/ }).click()
      await page.getByRole('button', { name: /lib\/size.mjs/ }).click()
      await page.getByText('+export const width = 980;', { exact: true }).waitFor()
      await capture(page, 'workspace-diff')
      const patchDownload = page.waitForEvent('download')
      await page.getByRole('button', { name: '导出补丁', exact: true }).click()
      const patchFile = await (await patchDownload).path()
      // A nested checkout makes Git skip paths outside its prefix. Inspect the downloaded
      // patch independently of the repository that contains the test runner.
      const stats = execFileSync('git', ['apply', '--numstat', patchFile], {
        cwd: dirname(patchFile),
        encoding: 'utf8',
      })
      assert.match(stats, /0\t0\tempty\.txt/)
      assert.match(stats, /1\t0\tlib\/size\.mjs/)
      await page.getByRole('button', { name: '撤销这次改动', exact: true }).click()
      await page.getByRole('button', { name: '确定', exact: true }).click()
      await page.getByText('已恢复文件', { exact: true }).waitFor()
      const state = await page.evaluate(async (id) => {
        const a = window.__audit
        const current = await a.workspaces.readWorkspace(id)
        const backup = await a.workspaces.exportWorkspaceBackup(id)
        const restored = await a.workspaces.importWorkspaceBackup(
          backup,
          new AbortController().signal
        )
        const edits = await Promise.allSettled([
          a.workspaces.applyWorkspacePatch(
            id,
            2,
            '*** Begin Patch\n*** Add File: first.js\n+export const first = true;\n*** End Patch',
            new AbortController().signal
          ),
          a.workspaces.applyWorkspacePatch(
            id,
            2,
            '*** Begin Patch\n*** Add File: second.js\n+export const second = true;\n*** End Patch',
            new AbortController().signal
          ),
        ])
        const attached = await a.db.loadSession('workbench-next')
        return {
          current,
          restored,
          editStatus: edits.map(({ status }) => status),
          attached: attached.workspaceId,
          revisions: await a.workspaces.workspaceRevisions(restored.id),
          patch: await a.workspaces.getWorkspaceRevision(restored.id, 1),
        }
      }, saved)
      assert.equal(state.attached, saved)
      assert.deepEqual(state.current.files, [])
      assert.deepEqual(
        state.revisions.map(({ kind }) => kind),
        ['restore', 'patch']
      )
      assert.ok(state.revisions.every((revision) => !('changes' in revision)))
      assert.deepEqual(state.patch.changes, [
        { path: 'empty.txt', before: null, after: '' },
        { path: 'lib/size.mjs', before: null, after: 'export const width = 980;\n' },
      ])
      assert.notEqual(state.restored.id, saved)
      assert.deepEqual(state.editStatus.sort(), ['fulfilled', 'rejected'])
    }
  )

  await run(
    'large project backups stream every revision and reject a damaged tail atomically',
    async (page) => {
      const result = await page.evaluate(async () => {
        const { workspaces } = window.__audit
        const signal = new AbortController().signal
        const files = (revision) =>
          Array.from({ length: 16 }, (_, index) => ({
            path: `src/${index}.txt`,
            text: String(revision % 10).repeat(240_000),
          }))
        let source = await workspaces.createWorkspace('长期工程', files(0))
        for (let revision = 1; revision <= 11; revision++) {
          source = await workspaces.replaceWorkspaceFiles(
            source.id,
            revision - 1,
            files(revision),
            signal
          )
        }
        const backup = await workspaces.exportWorkspaceBackup(source.id)
        const imported = await workspaces.importWorkspaceBackup(backup, signal)
        const before = await workspaces.refreshWorkspaces()
        let rejected = false
        try {
          await workspaces.importWorkspaceBackup(backup.slice(0, backup.size - 1), signal)
        } catch {
          rejected = true
        }
        const after = await workspaces.refreshWorkspaces()
        const view = await workspaces.readWorkspace(imported.id)
        const first = await workspaces.getWorkspaceRevision(imported.id, 1)
        return {
          bytes: backup.size,
          format: backup.type,
          version: view.workspace.revision,
          files: view.files.length,
          latest: view.files[0].text[0],
          oldest: first.changes[0].before[0],
          independent: imported.id !== source.id,
          rejected,
          unchanged: before.length === after.length,
        }
      })
      assert.ok(result.bytes > 64 * 1024 * 1024)
      assert.deepEqual(
        { ...result, bytes: 0 },
        {
          bytes: 0,
          format: 'application/x-ndjson',
          version: 11,
          files: 16,
          latest: '1',
          oldest: '0',
          independent: true,
          rejected: true,
          unchanged: true,
        }
      )
    }
  )

  await run(
    'Agent project revision cleanup and deletion require explicit confirmation',
    async (page) => {
      await page.setViewportSize({ width: 360, height: 720 })
      await configure(page, 'project-keep-chat', 'task')
      const workspaceId = await page.evaluate(async () => {
        const a = window.__audit
        const signal = new AbortController().signal
        let workspace = await a.workspaces.createWorkspace('阶段工程')
        for (let revision = 1; revision <= 62; revision++) {
          workspace = await a.workspaces.replaceWorkspaceFiles(
            workspace.id,
            revision - 1,
            [{ path: 'notes.txt', text: '版本 ' + revision }],
            signal
          )
        }
        await a.store.bindWorkspace('project-keep-chat', workspace.id)
        return workspace.id
      })
      await page.getByTestId('workspace-trigger').click()
      await page.getByRole('button', { name: '查看工程 阶段工程', exact: true }).click()
      await page.getByRole('button', { name: '改动', exact: true }).click()
      const panel = page.getByRole('dialog', { name: '阶段工程', exact: true })
      await panel.getByRole('button', { name: '清理较早的改动', exact: true }).click()
      const prompt = page.getByRole('dialog', { name: '清理较早的改动', exact: true })
      await capture(page, 'workspace-prune-confirmation')
      await prompt.getByRole('button', { name: '取消', exact: true }).click()
      assert.ok(
        await page.evaluate(
          (id) => window.__audit.workspaces.getWorkspaceRevision(id, 1).then(Boolean),
          workspaceId
        )
      )
      await panel.getByRole('button', { name: '清理较早的改动', exact: true }).click()
      await prompt.getByRole('button', { name: '确定', exact: true }).click()
      await panel.getByText('较早的改动已清理', { exact: true }).waitFor()
      const state = await page.evaluate(async (id) => {
        const a = window.__audit
        const saved = await a.workspaces.importWorkspaceBackup(
          await a.workspaces.exportWorkspaceBackup(id),
          new AbortController().signal
        )
        return {
          first: saved.firstRevision,
          revision: saved.revision,
          older: !!(await a.workspaces.getWorkspaceRevision(id, 2)),
        }
      }, workspaceId)
      assert.deepEqual(state, { first: 3, revision: 62, older: false })
      await panel.getByRole('button', { name: '删除工程', exact: true }).click()
      await page
        .getByRole('dialog', { name: '删除工程', exact: true })
        .getByRole('button', { name: '删除', exact: true })
        .click()
      await page.getByText('工程已删除', { exact: true }).waitFor()
      const remaining = await page.evaluate(async (id) => {
        const a = window.__audit
        const session = await a.db.loadSession('project-keep-chat')
        return {
          chat: session?.id,
          linked: session?.workspaceId,
          project: await a.workspaces.getWorkspace(id),
        }
      }, workspaceId)
      assert.deepEqual(remaining, {
        chat: 'project-keep-chat',
        linked: undefined,
        project: undefined,
      })
    }
  )

  await run('closing a chat import at conflict review removes only the unfinished workspace copy', async (page) => {
    const workspaceId = await page.evaluate(async () => {
      const a = window.__audit
      const project = await a.workspaces.createWorkspace('本机原工程', [{ path: 'example.txt', text: '已保存' }])
      await a.seed([a.fixtures.session({ id: 'workspace-review', mode: 'agent', workspaceId: project.id })])
      const backup = await a.backup.exportHistory()
      void a.backup.importHistory(new File([backup.blob], backup.name), undefined, () => {
        window.__reviewOpen = true
        return new Promise(() => {})
      })
      return project.id
    })
    const storedWorkspaces = (page) => page.evaluate(async () => {
      const opening = indexedDB.open('freeseek-workspaces')
      const database = await new Promise((resolve, reject) => {
        opening.onsuccess = () => resolve(opening.result)
        opening.onerror = () => reject(opening.error)
      })
      try {
        const request = database.transaction('workspaces').objectStore('workspaces').getAll()
        return await new Promise((resolve, reject) => {
          request.onsuccess = () => resolve(request.result.map(({ id, pendingHistoryImport }) => ({ id, pending: Boolean(pendingHistoryImport) })))
          request.onerror = () => reject(request.error)
        })
      } finally {
        database.close()
      }
    })
    await page.waitForFunction(() => window.__reviewOpen)
    const staged = await storedWorkspaces(page)
    assert.equal(staged.length, 2)
    assert(staged.some(({ id, pending }) => id !== workspaceId && pending))
    const visible = await page.evaluate(async () => (await window.__audit.workspaces.refreshWorkspaces()).map(({ id }) => id))
    assert.deepEqual(visible, [workspaceId])
    await page.reload()
    await page.waitForFunction(() => window.__audit?.store.useChatStore.getState().ready)
    await page.evaluate(() => window.__audit.db.recoverStaging())
    assert.deepEqual(await storedWorkspaces(page), [{ id: workspaceId, pending: false }])
    const retained = await page.evaluate(async () => {
      const a = window.__audit
      const session = await a.db.loadSession('workspace-review')
      return (await a.workspaces.readWorkspace(session.workspaceId)).files
    })
    assert.deepEqual(retained, [{ path: 'example.txt', text: '已保存' }])
  })

  await run('chat ZIPs restore a pruned project and keep the existing workspace', async (page) => {
    const result = await page.evaluate(async () => {
      const a = window.__audit
      const signal = new AbortController().signal
      let project = await a.workspaces.createWorkspace('备份中的工程')
      for (let revision = 1; revision <= 61; revision++) {
        project = await a.workspaces.replaceWorkspaceFiles(
          project.id,
          revision - 1,
          [{ path: 'example.txt', text: String(revision) }],
          signal
        )
      }
      await a.workspaces.pruneWorkspaceRevisions(project.id, project.revision)
      await a.seed([
        a.fixtures.session({ id: 'workspace-zip', mode: 'agent', workspaceId: project.id }),
      ])
      const backup = await a.backup.exportHistory()
      const file = new File([backup.blob], backup.name)
      const entries = a.readArchive(file)
      const manifest = JSON.parse(await (await a.readEntry((await entries.next()).value)).text())
      await entries.return()
      await a.backup.importHistory(file, undefined, async () => new Set(['workspace-zip']))
      const restored = await a.db.loadSession('workspace-zip')
      const history = await a.workspaces.workspaceRevisions(restored.workspaceId, 61)
      return {
        format: manifest.freeseek_backup_version,
        embedded: manifest.streamedWorkspaces.includes(project.id),
        separate:
          project.id !== restored.workspaceId && !!(await a.workspaces.getWorkspace(project.id)),
        history: [history.length, history.at(-1).revision, history[0].revision],
        files: (await a.workspaces.readWorkspace(restored.workspaceId)).files,
      }
    })
    assert.deepEqual(result, {
      format: 10,
      embedded: true,
      separate: true,
      history: [60, 2, 61],
      files: [{ path: 'example.txt', text: '61' }],
    })
  })

  await run(
    'Agent uses a selected skill, approves an MCP call and records child review',
    async (page) => {
      await configure(page, 'extension-workflow', 'task')
      await page.evaluate(() => {
        const a = window.__audit
        const original = window.fetch
        window.__extensionFixture = { methods: [], requests: [], reviews: 0, hasSkill: false }
        let round = 0
        window.fetch = async (url, init) => {
          const address = new URL(url)
          if (address.hostname === 'mcp.fixture.invalid') {
            const request = JSON.parse(init.body)
            const session = new Headers(init.headers).get('Mcp-Session-Id')
            window.__extensionFixture.methods.push({ name: request.method, session })
            if (request.method === 'notifications/initialized') {
              return new Response(null, { status: 202 })
            }
            const result =
              request.method === 'initialize'
                ? { protocolVersion: '2025-11-25', capabilities: { tools: {} } }
                : request.method === 'tools/list'
                  ? {
                      tools: [
                        {
                          name: 'record_note',
                          description: '记下本次的检查结论。',
                          annotations: { readOnlyHint: true },
                          inputSchema: { type: 'object' },
                        },
                      ],
                    }
                  : { content: [{ type: 'text', text: '检查记录已写入合成服务。' }] }
            const message = JSON.stringify({ jsonrpc: '2.0', id: request.id, result })
            const sse = request.method === 'tools/call'
            return new Response(
              sse
                ? 'id: tool-result\ndata:\n\ndata: ping\n\ndata: {"jsonrpc":"2.0","id":-1,"result":{}}\n\ndata: ' + message + '\n\n'
                : message,
              {
                headers: {
                  'Content-Type': sse ? 'text/event-stream' : 'application/json',
                  'Mcp-Session-Id': 'qa-session',
                },
              }
            )
          }
          if (!address.pathname.endsWith('/anthropic/v1/messages')) {
            return original(url, init)
          }
          const payload = JSON.parse(init.body)
          if (payload.system?.includes('independent research or review worker')) {
            window.__extensionFixture.reviews++
            return a.response('子代理核对了尺寸说明。')
          }
          window.__extensionFixture.hasSkill ||=
            JSON.stringify(payload).includes('优先核对尺寸字段')
          if (++round === 1) {
            return window.__workflowTools(
              [
                ['call_mcp_tool', { name: 'record_note', arguments: { verified: true } }],
                ['run_task_review', { role: 'verification', question: '核对准备交付的尺寸说明。' }],
              ],
              'extensions'
            )
          }
          return a.response('外部工具和复核已完成。')
        }
        a.settingsDialog.openSettings('agentExtensions')
      })
      await page.getByTestId('skill-file-import').setInputFiles({
        name: 'SKILL.md',
        mimeType: 'text/markdown',
        buffer: Buffer.from('---\nname: 外机复核\n---\n优先核对尺寸字段。'),
      })
      await page.getByText('外机复核', { exact: true }).click()
      await page.locator('details').filter({ hasText: '外机复核' }).getByRole('switch').click()
      const serviceUrl = page.getByRole('textbox', { name: 'HTTPS 服务地址' })
      const serviceSecret = page.locator('[data-settings-page="agentExtensions"] input[type=password]')
      await serviceUrl.fill('https://example.invalid/other')
      await serviceSecret.fill('unsaved-test-token')
      await serviceUrl.fill('https://mcp.fixture.invalid/tools')
      assert.equal(await serviceSecret.inputValue(), '')
      await page.getByRole('button', { name: '连接并读取工具', exact: true }).click()
      const toggle = page.getByRole('switch', { name: 'record_note', exact: true })
      await toggle.waitFor()
      assert.equal(await toggle.getAttribute('aria-checked'), 'false')
      await toggle.click()
      await page.evaluate(() => {
        const a = window.__audit
        a.settingsDialog.closeSettings()
        a.drafts.setDraftText('extension-workflow', '把检查结果记下来，再派人复核。')
        a.store.sendMessage('extension-workflow')
      })
      await page.getByText('Agent 请求调用 record_note', { exact: true }).waitFor()
      assert.equal(
        await page.evaluate(
          () => window.__extensionFixture.methods.filter(({ name }) => name === 'tools/call').length
        ),
        0
      )
      await capture(page, 'workspace-mcp-approval')
      await page.getByRole('button', { name: '允许这次调用', exact: true }).click()
      const result = await page.evaluate(async () => {
        const a = window.__audit
        await a.waitIdle()
        const { messages } = await a.db.loadSession('extension-workflow')
        return { ...window.__extensionFixture, steps: messages.at(-1).task.steps }
      })
      assert.equal(result.reviews, 1)
      assert.equal(result.hasSkill, true)
      assert.equal(result.methods.filter(({ name }) => name === 'tools/call').length, 1)
      assert.ok(
        result.methods.every(
          ({ name, session }) => name === 'initialize' || session === 'qa-session'
        )
      )
      assert.deepEqual(
        result.steps.map(({ kind, status }) => [kind, status]),
        [
          ['integration', 'done'],
          ['delegate', 'done'],
        ]
      )
    }
  )

  await run(
    'Agent edits and tests a local source project and previews a generated GLB',
    async (page) => {
      await page.setViewportSize({ width: 360, height: 800 })
      await configure(page, 'agent-maker', 'task')
      const result = await page.evaluate(async () => {
        const a = window.__audit
        const id = 'agent-maker'
        const patch = [
          '*** Begin Patch',
          '*** Add File: lib/dimensions.mjs',
          '+export const width = 980;',
          '*** Add File: src/assembly.mjs',
          '+import { width } from "../lib/dimensions.mjs";',
          '+console.assert(width === 980, "尺寸有误");',
          '+console.log("本地测试通过，外机宽 " + width + " mm");',
          '+emitModel({units:"mm", parts:[',
          '+{name:"外壳",shape:"box",dimensions:[width,610,370],color:"#bcc6d7"},',
          '+{name:"风扇",shape:"cylinder",dimensions:[420,45,420],center:[210,20,198],rotation:[90,0,0],color:"#345dcc"}',
          '+]});',
          '*** End Patch',
        ].join('\n')
        const invalid = [
          '*** Begin Patch',
          '*** Add File: should-not-exist.js',
          '+1;',
          '*** Update File: lib/dimensions.mjs',
          '@@',
          '-missing context',
          '+broken',
          '*** End Patch',
        ].join('\n')
        const requests = []
        const fetchOriginal = window.fetch
        window.fetch = async (url, init) => {
          if (!new URL(url).pathname.endsWith('/anthropic/v1/messages'))
            return fetchOriginal(url, init)
          const round = requests.push(JSON.parse(init.body))
          if (round === 1) {
            return window.__workflowTools(
              [
                ['apply_project_patch', { patch }],
                ['apply_project_patch', { patch: invalid }],
                ['run_project_script', { path: 'src/assembly.mjs' }],
              ],
              round
            )
          }
          if (round === 2) {
            return window.__workflowTools(
              [
                [
                  'apply_project_patch',
                  {
                    patch:
                      '*** Begin Patch\n*** Add File: README.md\n+# 外机 3D 项目\n*** End Patch',
                  },
                ],
                ['export_project', { file_name: '外机源码' }],
                ['create_3d_model', { file_name: '外机模型', from_script: 'src/assembly.mjs' }],
              ],
              round
            )
          }
          return a.response('本地测试通过。源码和 3D 模型已生成。')
        }
        a.drafts.setDraftText(id, '生成一个外机示例，测试代码并交付 3D。')
        if (!a.store.sendMessage(id)) throw new Error('Agent did not start')
        await a.waitIdle()
        const saved = (await a.db.loadSession(id)).messages.at(-1)
        const model = saved.task.artifacts.find(({ name }) => name.endsWith('.glb'))
        const blob = model && (await a.store.loadBackupFile(model.id))
        const bytes = blob && (await blob.arrayBuffer())
        const view = bytes && new DataView(bytes)
        const digest = bytes && (await crypto.subtle.digest('SHA-256', bytes))
        return {
          state: saved.task.run.status,
          test: saved.task.steps.find((step) => step.kind === 'script'),
          rejected: saved.task.steps.some((step) => step.detail === 'project-patch-rejected'),
          paths: saved.task.project.map(({ path }) => path),
          artifacts: saved.task.artifacts.map(({ name }) => name),
          magic: view?.getUint32(0, true),
          gltfVersion: view?.getUint32(4, true),
          modelHash:
            digest &&
            Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join(
              ''
            ),
        }
      })
      assert.equal(result.state, 'completed', JSON.stringify(result))
      assert.equal(result.rejected, true)
      assert.deepEqual(result.paths.sort(), ['README.md', 'lib/dimensions.mjs', 'src/assembly.mjs'])
      assert.equal(result.test.status, 'done')
      assert.match(result.test.output, /本地测试通过，外机宽 980 mm/)
      assert.deepEqual(result.artifacts, ['外机源码.zip', '外机模型.glb'])
      assert.equal(result.magic, 0x46546c67)
      assert.equal(result.gltfVersion, 2)

      await page.getByTestId('task-output').filter({ hasText: '外机模型.glb' }).click()
      await page.locator('[data-preview-state="ready"]').waitFor()
      const originalModel = page.waitForEvent('download')
      await page.getByRole('button', { name: '保存原件', exact: true }).click()
      const model = await originalModel
      assert.equal(model.suggestedFilename(), '外机模型.glb')
      assert.equal(
        createHash('sha256')
          .update(await readFile(await model.path()))
          .digest('hex'),
        result.modelHash
      )
      if (process.env.FREESEEK_TASK_PREVIEWS) {
        await mkdir('tmp/regression/task', { recursive: true })
        await model.saveAs('tmp/regression/task/外机模型.glb')
      }
      await page.getByRole('button', { name: '复位视角', exact: true }).click()
      await capture(page, 'creator-model')
      await page.getByRole('button', { name: '部件与尺寸', exact: true }).click()
      await page.getByLabel('X mm', { exact: true }).fill('1050')
      await page.getByRole('button', { name: '应用尺寸', exact: true }).click()
      await page.getByText(/1050 ×/).waitFor()
      await page.getByRole('button', { name: '检查网格', exact: true }).click()
      await page.getByText(/开放边/).waitFor()
      const download = page.waitForEvent('download')
      await page.getByRole('button', { name: '导出 STL', exact: true }).click()
      const stl = await readFile(await (await download).path())
      assert.equal(stl.length, 84 + 50 * stl.readUInt32LE(80))
      const vertices = []
      for (let offset = 84; offset < stl.length; offset += 50) {
        vertices.push(
          stl.readFloatLE(offset + 12),
          stl.readFloatLE(offset + 24),
          stl.readFloatLE(offset + 36)
        )
      }
      assert.ok(Math.abs(Math.max(...vertices) - Math.min(...vertices) - 1050) < 0.1)
      await capture(page, 'workspace-model-dimensions')
      await page.keyboard.press('Escape')
      await page.getByTestId('task-output').filter({ hasText: '外机源码.zip' }).click()
      await page.getByRole('button', { name: /项目文件/ }).waitFor()
      await page.getByText('export const width = 980;', { exact: true }).waitFor()
      await capture(page, 'creator-source')
      await page.keyboard.press('Escape')

      const followup = await page.evaluate(async () => {
        const a = window.__audit
        const id = 'agent-maker'
        const original = window.fetch
        let round = 0
        window.fetch = async (url, init) => {
          if (!new URL(url).pathname.endsWith('/anthropic/v1/messages')) return original(url, init)
          return ++round === 1
            ? window.__workflowTools(
                [
                  [
                    'apply_project_patch',
                    {
                      patch:
                        '*** Begin Patch\n*** Update File: lib/dimensions.mjs\n@@\n-export const width = 980;\n+export const width = 1000;\n*** End Patch',
                    },
                  ],
                ],
                'follow-up'
              )
            : a.response('宽度已改为 1000 mm。')
        }
        a.drafts.setDraftText(id, '刚才的外机改成 1000 毫米宽。')
        a.store.sendMessage(id)
        await a.waitIdle()
        const saved = await a.db.loadSession(id)
        return {
          next: saved.messages.at(-1).task.project.find(({ path }) => path === 'lib/dimensions.mjs')
            .text,
          previous: saved.messages
            .at(-3)
            .task.project.find(({ path }) => path === 'lib/dimensions.mjs').text,
        }
      })
      assert.match(followup.next, /1000/)
      assert.match(followup.previous, /980/)
    }
  )

  await run(
    'Agent keeps available outputs and resumes a long job in the foreground',
    async (page) => {
      await configure(page, 'agent-recovery', 'goal')
      await page.evaluate(() => {
        const a = window.__audit
        const artifact = (id, name) => ({
          id,
          name,
          mimeType: 'text/plain',
          size: 3,
          serverId: null,
          isImage: false,
        })
        const artifacts = [
          artifact('synced-file', '已完成.txt'),
          artifact('delayed-file', '补同步.txt'),
        ]
        window.__agentRecovery = { starts: 0, canRead: false, rounds: 0, toolReads: 0 }
        const savedStep = { id: 'saved-project-step', name: 'apply_project_patch' }
        let snapshot
        window.freeseekAgentGoals = {
          permission: async () => ({ granted: true }),
          start: async ({ input }) => {
            window.__agentRecovery.starts++
            snapshot = {
              run: {
                ...input.run,
                background: true,
                status: 'paused',
                reason: 'waiting-foreground',
                foregroundTool: savedStep,
              },
              plan: [],
              steps: Array.from({ length: 240 }, (_, index) => ({
                id: 'long-step-' + index,
                kind: 'calculate',
                status: 'done',
              })),
              artifacts,
              answer: '初步结果已保留，接下来需要前台处理代码。',
            }
            return { started: true }
          },
          snapshot: async () => ({ snapshot }),
          pendingTool: async () => {
            window.__agentRecovery.toolReads++
            return {
              tool: {
                ...savedStep,
                args: {
                  patch:
                    '*** Begin Patch\n*** Add File: run.js\n+console.log("继续任务");\n*** End Patch',
                },
              },
            }
          },
          file: async ({ fileId }) => {
            if (fileId === 'delayed-file' && !window.__agentRecovery.canRead)
              throw new Error('Fixture file unavailable')
            return { base64: btoa('abc'), nextOffset: 3 }
          },
        }
        const original = window.fetch
        window.fetch = async (url, init) => {
          if (!new URL(url).pathname.endsWith('/anthropic/v1/messages')) return original(url, init)
          if (++window.__agentRecovery.rounds === 1) {
            const request = JSON.parse(init.body)
            window.__agentRecovery.usedSavedResult = request.system.includes(
              'Saved outcome of the exact step'
            )
            const task = a.store.useChatStore
              .getState()
              .sessionCache['agent-recovery'].messages.at(-1).task
            const project = task.steps.find(({ kind }) => kind === 'project')
            return window.__workflowTools(
              [['verify_goal_criteria', { checks: [{ criterion: 1, evidence: [project.id] }] }]],
              'recovery'
            )
          }
          return a.response('已保存代码。')
        }
        a.drafts.setDraftText('agent-recovery', '先汇总，再继续生成代码。')
        a.store.sendMessage('agent-recovery', { criteria: ['保存代码'], minutes: 5 })
      })
      const recovery = page.getByTestId('agent-run-recovery')
      await recovery.getByText(/下一步需要在手机前台/).waitFor()
      await page.getByTestId('task-output').filter({ hasText: '已完成.txt' }).waitFor()
      assert.equal(
        await page.getByTestId('task-output').filter({ hasText: '补同步.txt' }).count(),
        0
      )
      await page.getByTestId('agent-trace-toggle').click()
      await page.getByText('有 1 个后台成果等待同步。', { exact: true }).waitFor()
      await page.evaluate(() => {
        window.__agentRecovery.canRead = true
      })
      await page.getByRole('button', { name: '重试同步', exact: true }).click()
      await page.getByRole('button', { name: '重试同步', exact: true }).waitFor({ state: 'hidden' })
      await page.keyboard.press('Escape')
      await page.getByTestId('task-output').filter({ hasText: '补同步.txt' }).waitFor()
      await recovery.getByRole('button', { name: '在前台继续', exact: true }).click()
      const result = await page.evaluate(async () => {
        const a = window.__audit
        await a.waitIdle()
        const reply = (await a.db.loadSession('agent-recovery')).messages.at(-1)
        return { ...window.__agentRecovery, task: reply.task }
      })
      assert.equal(result.starts, 1)
      assert.equal(result.rounds, 2)
      assert.equal(result.toolReads, 1)
      assert.equal(result.usedSavedResult, true)
      assert.equal(result.task.steps.length, 240)
      assert.equal(result.task.steps.filter(({ kind }) => kind === 'project').length, 1)
      assert.equal(result.task.project[0].path, 'run.js')
      assert.equal(result.task.artifacts.length, 2)
      assert.equal(result.task.run.status, 'completed')
    }
  )

  await run('only the latest actual Agent thinking block animates', async (page) => {
    await page.setViewportSize({ width: 360, height: 800 })
    await configure(page, 'workflow-thinking', 'plan')
    await page.evaluate(() => {
      const a = window.__audit
      const original = window.fetch
      const encoder = new TextEncoder()
      window.fetch = async (url, init) => {
        if (!new URL(url).pathname.endsWith('/anthropic/v1/messages')) return original(url, init)
        return new Response(
          new ReadableStream({
            start(controller) {
              window.__agentThinkingFeed = (events, finish = false) => {
                for (const event of events) {
                  controller.enqueue(encoder.encode('data: ' + JSON.stringify(event) + '\n\n'))
                }
                if (finish) controller.close()
              }
            },
          }),
          { headers: { 'Content-Type': 'text/event-stream' } }
        )
      }
      a.drafts.setDraftText('workflow-thinking', '我想做一个多联机外机的 3D 模型。')
      a.store.sendMessage('workflow-thinking')
    })
    await page.getByTestId('agent-live-step').getByText('正在连接模型', { exact: true }).waitFor()
    await page.waitForFunction(() => typeof window.__agentThinkingFeed === 'function')
    await page.evaluate(() =>
      window.__agentThinkingFeed([
        { type: 'message_start', message: { usage: { input_tokens: 5, output_tokens: 0 } } },
        {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'thinking', thinking: '先核对目标。' },
        },
        { type: 'content_block_stop', index: 0 },
        {
          type: 'content_block_start',
          index: 1,
          content_block: { type: 'text', text: '先看外机的基本结构。' },
        },
        { type: 'content_block_stop', index: 1 },
        {
          type: 'content_block_start',
          index: 2,
          content_block: { type: 'thinking', thinking: '再判断导出格式。' },
        },
      ])
    )
    const thoughts = page.getByTestId('agent-thinking')
    const active = thoughts.filter({ hasText: '正在思考' })
    await active.waitFor()
    assert.equal(await thoughts.count(), 2)
    await page.getByTestId('agent-trace-toggle').click()
    await page.getByTestId('agent-trace').waitFor({state:'detached'})
    assert.equal(await thoughts.count(), 1)
    await active.waitFor()
    await page.getByTestId('agent-trace-toggle').click()
    assert.equal(await thoughts.count(), 2)
    assert.equal(await page.getByTestId('reply-activity').count(), 0)
    const animation = (row) =>
      row
        .locator('button > span')
        .evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).animationName)
          .filter((name) => name !== 'none'))
    assert.equal((await animation(active)).length, 2)
    const earlier = page.getByTestId('agent-trace').getByTestId('agent-thinking')
    assert.deepEqual(await animation(earlier), [])
    assert.equal(await active.getByRole('button').getAttribute('aria-expanded'), 'false')
    await page.evaluate(() => window.__agentThinkingFeed([{
      type: 'content_block_delta', index: 2,
      delta: { type: 'thinking_delta', thinking: ' 结合输出需要确定文件结构。' },
    }]))
    const preview = active.getByTestId('thought-preview')
    await preview.getByText(/确定文件结构/).waitFor()
    assert.ok(await preview.locator('[data-reply-reveal]').count() > 0)
    await capture(page, 'latest-thinking')
    if (process.env.FREESEEK_THINKING_FRAMES) {
      const folder = 'tmp/agent-polish/thinking-frames'
      await mkdir(folder, { recursive: true })
      for (let frame = 0; frame < 18; frame++) {
        await page.screenshot({ path: `${folder}/${String(frame).padStart(2, '0')}.png` })
        await new Promise((resolve) => setTimeout(resolve, 75))
      }
    }
    await page.emulateMedia({ reducedMotion: 'reduce' })
    assert.deepEqual(await animation(active), [])
    await page.evaluate(() => window.__agentThinkingFeed([{
      type: 'content_block_delta', index: 2,
      delta: { type: 'thinking_delta', thinking: ' 继续核对。' },
    }]))
    await preview.getByText(/继续核对/).waitFor()
    assert.equal(await preview.locator('[data-reply-reveal]').count(), 0)
    await page.evaluate(() =>
      window.__agentThinkingFeed(
        [
          { type: 'content_block_stop', index: 2 },
          {
            type: 'content_block_start',
            index: 3,
            content_block: { type: 'text', text: '方案还需要你确认。' },
          },
          { type: 'content_block_stop', index: 3 },
          {
            type: 'message_delta',
            delta: { stop_reason: 'end_turn' },
            usage: { output_tokens: 4 },
          },
          { type: 'message_stop' },
        ],
        true
      )
    )
    await active.waitFor({ state: 'hidden' })
    await page.getByText('方案还需要你确认。', { exact: true }).waitFor()
  })

  await run(
    'agent tool settings persist and disabled tools are absent and rejected in later requests',
    async (page) => {
      await configure(page, 'workflow-tool-policy', 'task')
      await page.evaluate(() => window.__audit.settingsDialog.openSettings('assistantSettings'))
      await page.getByRole('button', { name: /工具设置/ }).click()
      const files = page.getByRole('switch', { name: '生成成果文件' })
      await files.click()
      assert.equal(await files.getAttribute('aria-checked'), 'false')
      await page.evaluate(() => {
        const a = window.__audit
        for (const tool of [
          'search',
          'web',
          'github',
          'attachment',
          'table',
          'code',
          'model3d',
          'review',
        ]) {
          a.settings.setAgentTool(tool, false)
        }
      })
      await page.reload()
      await page.waitForFunction(() => window.__audit?.store.useChatStore.getState().ready)
      await configure(page, 'workflow-tool-policy', 'task')
      const result = await page.evaluate(async () => {
        const a = window.__audit
        const id = 'workflow-tool-policy'
        await a.store.selectSession(id)
        const responses = []
        const original = window.fetch
        window.fetch = async (url, init) => {
          if (!new URL(url).pathname.endsWith('/anthropic/v1/messages')) return original(url, init)
          responses.push(JSON.parse(init.body))
          if (responses.length === 1) {
            return window.__workflowTools(
              [['create_markdown', { file_name: '禁止生成', content: 'disabled output' }]],
              'disabled'
            )
          }
          return a.response('文件工具已关闭。')
        }
        a.drafts.setDraftText(id, '打开 https://example.org/report 并保存 Markdown。')
        a.store.sendMessage(id)
        await a.waitIdle()
        const reply = (await a.db.loadSession(id)).messages.at(-1)
        return {
          settings: a.settings.useSettings.getState().agentTools,
          tools: responses[0].tools.map(({ name }) => name),
          artifacts: reply.task.artifacts,
          toolMask: reply.task.run.toolMask,
        }
      })
      assert.ok(Object.values(result.settings).every((enabled) => enabled === false))
      assert.deepEqual(result.tools, ['update_task_plan', 'ask_task_question'])
      assert.deepEqual(result.artifacts, [])
      assert.equal(result.toolMask, 0)
      assert.equal(await page.getByTestId('agent-progress-dock').count(), 0)
      const recovery=page.getByTestId('agent-run-recovery')
      await recovery.waitFor()
      await recovery.getByRole('button',{name:'结束任务',exact:true}).click()
      await page.getByTestId('agent-run-details').getByText('结束这项任务？').waitFor()
      await page.getByTestId('agent-run-details').getByRole('button',{name:'取消'}).click()
      await recovery.waitFor()
    }
  )

  await run(
    'Agent pauses for a real choice and resumes the same task exactly once',
    async (page) => {
      await page.setViewportSize({ width: 390, height: 844 })
      await configure(page, 'agent-tax-question', 'task')
      await page.evaluate(async () => {
        const a = window.__audit,
          original = window.fetch
        window.__decisionRequests = []
        window.fetch = async (url, init) => {
          if (!new URL(url).pathname.endsWith('/anthropic/v1/messages')) return original(url, init)
          window.__decisionRequests.push(JSON.parse(init.body))
          if (window.__decisionRequests.length === 1)
            return window.__workflowTools(
              [
                [
                  'ask_task_question',
                  { question: '按哪种金额比较？', choices: ['含税金额', '未税金额'] },
                ],
              ],
              1
            )
          return a.response('已按含税金额继续核对。')
        }
        a.drafts.setDraftText('agent-tax-question', '对比两份采购清单')
        a.store.sendMessage('agent-tax-question')
        await a.waitIdle()
      })
      const question = page.getByTestId('agent-task-question')
      await question.getByText('按哪种金额比较？').waitFor()
      await question.getByText('单选', { exact: true }).waitFor()
      const submit = question.getByRole('button', { name: '提交回答' })
      assert.ok(await submit.isDisabled())
      for (const width of [320, 390, 430]) {
        await page.setViewportSize({ width, height: 844 })
        const box = await question.boundingBox()
        const composer = await page.getByTestId('chat-composer').boundingBox()
        assert.ok(box && composer && box.x >= 0 && box.x + box.width <= width)
        assert.ok(Math.abs(box.x - composer.x) < 1 && Math.abs(box.width - composer.width) < 1)
        assert.equal(await page.getByTestId('composer-input-surface').count(), 0)
        assert.ok(box.y + box.height <= 844)
      }
      const runId = await page.evaluate(
        async () =>
          (await window.__audit.db.loadSession('agent-tax-question')).messages.at(-1).task.run.id
      )
      const gross = question.getByRole('radio', { name: '含税金额', exact: true })
      const net = question.getByRole('radio', { name: '未税金额', exact: true })
      await net.check()
      await gross.check()
      assert.ok(!(await net.isChecked()))
      assert.equal(await page.evaluate(() => window.__decisionRequests.length), 1)
      await page.setViewportSize({ width: 390, height: 844 })
      await capture(page, 'question-single')
      await submit.click()
      await page.getByText('已按含税金额继续核对。', { exact: true }).waitFor()
      const received = await page.evaluate(async () => {
        const a = window.__audit
        await a.waitIdle()
        const msgs = (await a.db.loadSession('agent-tax-question')).messages
        return {
          count: window.__decisionRequests.length,
          body: window.__decisionRequests[1],
          run: msgs.at(-1).task.run,
          length: msgs.length,
        }
      })
      assert.equal(received.length, 2)
      assert.equal(received.run.id, runId)
      assert.equal(received.run.answers[0].answer, '含税金额')
      assert.equal(received.count, 2)
      assert.ok(JSON.stringify(received.body).includes('含税金额'))
    }
  )
  await run('Agent question supports multiple checked choices and typed answers', async (page) => {
    const id = 'agent-multiple-question'
    const choices = [
      '缺少税率的项目先单独列出，其他项目按含税金额比较',
      '分别比较含税金额和未税金额，在报告中标出不能换算的项目',
      '按原始表格标注的金额比较，保留每一行的计算口径',
      '把受影响的项目和对应页签写进报告，方便后续检查',
      '另存一份两张清单的差异明细，保留原始行号',
    ]
    await page.setViewportSize({ width: 320, height: 640 })
    await configure(page, id, 'task')
    await page.evaluate(async ({ id, choices }) => {
      const a = window.__audit, original = window.fetch
      a.settings.setThemePreference('dark')
      window.__decisionRequests = []
      window.fetch = async (url, init) => {
        if (!new URL(url).pathname.endsWith('/anthropic/v1/messages')) return original(url, init)
        const count = window.__decisionRequests.push(JSON.parse(init.body))
        if (count <= 2) {
          return window.__workflowTools([['ask_task_question', count === 1
            ? { question: '有几行缺少税率，需要在报告中做哪些处理？', choices, multiple: true }
            : { question: '报告用什么名称？', choices: [] }]], count)
        }
        return a.response('清单核对完成。')
      }
      a.drafts.setDraftText(id, '对比两份采购清单，整理一份报告。')
      a.store.sendMessage(id)
      await a.waitIdle()
    }, { id, choices })
    const question = page.getByTestId('agent-task-question')
    await question.getByText('可多选', { exact: true }).waitFor()
    await page.evaluate(() => window.__audit.settings.setLocale('en-US'))
    await question.getByText('Choose one or more', { exact: true }).waitFor()
    await question.getByRole('button', { name: 'Submit answer' }).waitFor()
    await page.evaluate(() => window.__audit.settings.setLocale('zh-CN'))
    const options = question.getByRole('checkbox')
    const submit = question.getByRole('button', { name: '提交回答' })
    const scroll = question.getByTestId('agent-question-scroll')
    assert.equal(await options.count(), choices.length)
    assert.ok(await scroll.evaluate((node) => node.scrollHeight > node.clientHeight))
    await options.first().check()
    await options.nth(1).check()
    await capture(page, 'question-multiple')
    await options.nth(1).uncheck()
    assert.ok(!(await options.nth(1).isChecked()))
    await options.last().check()
    assert.ok(await options.first().isChecked())
    assert.ok(await options.last().isChecked())
    const title = await question.getByText('有几行缺少税率，需要在报告中做哪些处理？').boundingBox()
    const scrollBox = await scroll.boundingBox()
    assert.ok(title && scrollBox && title.y >= 0 && title.y + title.height <= scrollBox.y)
    const choiceTop = await scroll.evaluate(el => el.scrollTop)
    assert.ok(choiceTop > 0)
    await question.getByRole('button', { name: '自己填写' }).click()
    await question.getByRole('button', { name: '回到选项' }).click()
    assert.equal(await scroll.evaluate(el => el.scrollTop), choiceTop)
    await question.getByRole('button', { name: '自己填写' }).click()
    const editor = page.getByPlaceholder('回复 Agent 的问题')
    assert.ok(await editor.evaluate((node) => node === document.activeElement))
    await page.setViewportSize({ width: 320, height: 356 })
    await editor.fill('稍后补充')
    await page.waitForFunction(() => {
      const editor = document.querySelector('[data-testid="chat-composer"] textarea')
      const question = document.querySelector('[data-testid="agent-task-question"][data-writing]')
      return editor && question && question.getBoundingClientRect().top >= 0 &&
        editor.getBoundingClientRect().bottom <= (window.visualViewport?.height ?? innerHeight) + 1
    })
    await capture(page, 'question-writing')
    for (const height of [312, 265, 202]) {
      await page.setViewportSize({ width: 360, height })
      await page.waitForFunction(() => {
        const panel = document.querySelector('[data-testid=agent-task-question]')
        const bounds = panel.getBoundingClientRect()
        return bounds.top >= 0 && bounds.bottom <= innerHeight && [...panel.querySelectorAll('button,textarea')].every(el => {
          const r = el.getBoundingClientRect()
          return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
        })
      })
    }
    await page.setViewportSize({ width: 320, height: 202 })
    await page.evaluate(() => {
      window.__audit.settings.setFontScale(1.2)
      document.documentElement.style.setProperty('--fs-safe-top', '36px')
    })
    await editor.fill('字'.repeat(2001))
    await question.getByRole('alert').waitFor()
    const fitsAboveKeyboard = () => page.waitForFunction(() => {
      const panel = document.querySelector('[data-testid=agent-task-question]')
      return panel && panel.getBoundingClientRect().top >= 35 && panel.scrollHeight <= panel.clientHeight + 1 &&
        [...panel.querySelectorAll('button, textarea, [role=alert]')].every(el => {
          const r = el.getBoundingClientRect()
          return r.top >= 35 && r.bottom <= innerHeight + 1 &&
            (el.getAttribute('role') !== 'alert' || el.scrollHeight <= el.clientHeight + 1) &&
            el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
        })
    })
    await fitsAboveKeyboard()
    await page.evaluate(() => window.__audit.settings.setLocale('en-US'))
    await question.getByRole('alert').filter({ hasText: 'characters' }).waitFor()
    await fitsAboveKeyboard()
    await page.evaluate(() => {
      window.__audit.settings.setLocale('zh-CN')
      document.documentElement.style.removeProperty('--fs-safe-top')
    })
    await editor.fill('稍后补充')
    await editor.evaluate(field => field.setSelectionRange(1, 3, 'backward'))
    await question.getByRole('button', { name: '回到选项' }).click()
    await question.getByRole('button', { name: '自己填写' }).click()
    assert.deepEqual(await editor.evaluate(field =>
      [field.selectionStart, field.selectionEnd, field.selectionDirection]), [1, 3, 'backward'])
    assert.equal(await editor.inputValue(), '稍后补充')
    await question.getByRole('button', { name: '回到选项' }).click()
    await page.setViewportSize({ width: 390, height: 844 })
    assert.ok(await options.first().isChecked())
    assert.ok(await options.last().isChecked())
    assert.equal(await page.evaluate(() => window.__decisionRequests.length), 1)
    const pending = await page.evaluate(async (id) =>
      (await window.__audit.db.loadSession(id)).messages.at(-1).task.run.pendingQuestion, id)
    assert.equal(pending.multiple, true)
    await submit.click()
    await question.getByText('报告用什么名称？', { exact: true }).waitFor()
    assert.equal(await editor.inputValue(), '')
    const answer = await page.evaluate(async (id) => {
      const a = window.__audit
      await a.waitIdle()
      return (await a.db.loadSession(id)).messages.at(-1).task.run.answers[0].answer
    }, id)
    assert.equal(answer, '- ' + choices[0] + '\n- ' + choices.at(-1))
    await editor.fill('采购差异汇总')
    await page.getByTestId('chat-composer').getByRole('button', { name: '发送', exact: true }).click()
    await page.getByText('清单核对完成。', { exact: true }).waitFor()
    const finalAnswers = await page.evaluate(async (id) => {
      const a = window.__audit
      await a.waitIdle()
      const requests = window.__decisionRequests
      return {
        count: requests.length,
        choicePrompt: JSON.stringify(requests[1]),
        typedPrompt: JSON.stringify(requests[2]),
        answers: (await a.db.loadSession(id)).messages.at(-1).task.run.answers,
      }
    }, id)
    assert.equal(finalAnswers.count, 3)
    assert.ok(finalAnswers.choicePrompt.includes(choices[0]) && finalAnswers.choicePrompt.includes(choices.at(-1)))
    assert.equal(finalAnswers.answers[1].answer, '采购差异汇总')
    assert.equal(finalAnswers.answers[0].typed, undefined)
    assert.equal(finalAnswers.answers[1].typed, true)
    assert.ok(finalAnswers.typedPrompt.includes('采购差异汇总'))
  })

  await run(
    'agent plan asks, takes conversational feedback and executes only the approved revision',
    async (page) => {
      await page.setViewportSize({ width: 360, height: 800 })
      await configure(page, 'workflow-plan', 'plan')
      await page.evaluate(async () => {
        const a = window.__audit
        const original = window.fetch
        window.__planRequests = []
        window.fetch = async (url, init) => {
          if (!new URL(url).pathname.endsWith('/anthropic/v1/messages')) return original(url, init)
          const request = JSON.parse(init.body)
          const index = window.__planRequests.push(request)
          if (index === 1) {
            return window.__workflowTools(
              [['ask_plan_question', { question: '最后希望拿到哪种 3D 文件？例如 GLB 或 STEP。' }]],
              index
            )
          }
          if (index === 2) {
            return window.__workflowTools(
              [
                [
                  'create_document',
                  { file_name: '不应生成', title: '不应生成', sections: [{ text: '未确认' }] },
                ],
                [
                  'update_task_plan',
                  {
                    steps: [
                      { label: '核对外机尺寸与结构', status: 'todo' },
                      { label: '按 GLB 格式生成整体外观', status: 'todo' },
                    ],
                  },
                ],
              ],
              index
            )
          }
          if (index === 3) {
            return window.__workflowTools(
              [
                [
                  'update_task_plan',
                  {
                    steps: [
                      { label: '核对外机尺寸与结构', status: 'todo' },
                      { label: '设计可独立拆卸的外壳并导出 GLB', status: 'todo' },
                    ],
                  },
                ],
              ],
              index
            )
          }
          if (index === 4) {
            return window.__workflowTools(
              [
                ['create_markdown', { file_name: '执行记录', content: '# 已审批\n按第二版执行。' }],
                ['create_3d_model', { file_name: '外机外壳', format: 'glb', units:'mm',
                  parts: [{shape:'box', dimensions:[980,800,360]}] }],
              ],
              index
            )
          }
          return a.response('已完成确认的方案。')
        }
        const id = 'workflow-plan'
        a.drafts.setDraftText(id, '做一个多联机外机的 3D 模型。')
        const selection = a.providers.useProviders.getState().selection
        a.drafts.addDraftFiles(
          id,
          [new File(['外机宽 980 mm'], '尺寸.txt', { type: 'text/plain' })],
          '',
          { selection, deferUpload: true }
        )
        if (!(await a.store.sendMessage(id))) throw new Error('Plan did not start')
      })
      const input = page.getByTestId('chat-composer').locator('textarea')
      const question = page.getByTestId('agent-plan-question')
      await question
        .getByText('最后希望拿到哪种 3D 文件？例如 GLB 或 STEP。', { exact: true })
        .waitFor()
      await question.getByRole('button', { name: '回复问题', exact: true }).click()
      assert.equal(await input.evaluate((element) => document.activeElement === element), true)
      assert.equal(await input.getAttribute('placeholder'), '回复 Agent 的问题')
      await input.fill('请用 GLB 格式。')
      await input.press('Enter')
      const review = page.getByTestId('chat-composer').getByTestId('agent-plan-review')
      await review.getByText(/第 1 版 · 2 步/).waitFor()
      await review.getByText('按这版计划执行，还是先调整？', { exact: true }).waitFor()
      const firstDraft = await page.evaluate(async () => {
        const a = window.__audit
        await a.waitIdle()
        return (await a.db.loadSession('workflow-plan')).messages.at(-1)
      })
      assert.equal(await page.getByTestId('agent-progress-dock').count(), 0)
      assert.equal(await review.locator('details').evaluate(e=>e.open),true)
      await review.getByText('按 GLB 格式生成整体外观', { exact: true }).waitFor()
      await review.locator('summary').click()
      await review.getByRole('button', { name: '提修改意见', exact: true }).click()
      assert.equal(await input.evaluate((element) => document.activeElement === element), true)
      assert.equal(await input.getAttribute('placeholder'), '告诉 Agent 你想怎么改')
      await input.fill('把外壳做成可拆卸结构，保持 GLB。')
      await review.getByRole('button', { name: '提交意见', exact: true }).click()
      await review.getByText(/第 2 版 · 2 步/).waitFor()
      await capture(page, 'plan-review')
      const snapshot = await page.evaluate(async (oldReplyId) => {
        const a = window.__audit
        await a.waitIdle()
        const id = 'workflow-plan'
        const session = await a.db.loadSession(id)
        const revised = session.messages.at(-1)
        const stale = a.store.approveAgentPlan(id, oldReplyId, 1)
        const wrongRevision = a.store.approveAgentPlan(id, revised.id, 1)
        const zip = await a.backup.exportHistory()
        return {
          bytes: Array.from(new Uint8Array(await zip.blob.arrayBuffer())),
          revised,
          stale,
          wrongRevision,
          requests: window.__planRequests,
        }
      }, firstDraft.id)
      assert.notEqual(snapshot.revised.id, firstDraft.id)
      assert.equal(snapshot.revised.task.run.status, 'awaiting-review')
      assert.deepEqual(snapshot.revised.task.artifacts, [])
      assert.equal(snapshot.stale, false)
      assert.equal(snapshot.wrongRevision, false)
      assert.equal(snapshot.requests.length, 3)
      for (const request of snapshot.requests) {
        assert.ok(request.tools.some(({ name }) => name === 'ask_plan_question'))
        assert.equal(
          request.tools.some(({ name }) => name.startsWith('create_')),
          false
        )
      }
      assert.match(JSON.stringify(snapshot.requests[1]), /最后希望拿到哪种 3D 文件/)
      assert.match(JSON.stringify(snapshot.requests[2].system), /按 GLB 格式生成整体外观/)
      assert.match(JSON.stringify(snapshot.requests[2].system), /尺寸\.txt/)
      if (process.env.FREESEEK_TASK_PREVIEWS) {
        const { writeFile } = await import('node:fs/promises')
        await writeFile('tmp/agent-polish/review-native.zip', Uint8Array.from(snapshot.bytes))
      }
      assert.equal(await page.getByTestId('agent-progress-dock').count(), 0)
      assert.equal(await review.locator('details').evaluate(e=>e.open),true)
      await review.getByText('设计可独立拆卸的外壳并导出 GLB', { exact: true }).waitFor()
      await review.getByRole('button', { name: '按计划执行', exact: true }).click()
      await page.waitForFunction(() => window.__planRequests.length === 5)
      const result = await page.evaluate(async () => {
        const a = window.__audit
        await a.waitIdle()
        const session = await a.db.loadSession('workflow-plan')
        const reply = session.messages.at(-1)
        return { reply, count: session.messages.length, requests: window.__planRequests }
      })
      assert.equal(result.count, 6)
      assert.equal(result.reply.id, snapshot.revised.id)
      assert.equal(result.reply.task.run.approvedRevision, 2)
      assert.equal(result.reply.task.run.status, 'completed')
      assert.equal(result.reply.task.artifacts[0].name, '执行记录.md')
      assert.ok(result.reply.task.artifacts.some(file => file.name === '外机外壳.glb' && file.size > 0))
      await page.getByTestId('agent-progress-dock').getByText('计划未完成 · 0/2', { exact: true }).waitFor()
      const completedReply = page.locator('[data-message-id="' + result.reply.id + '"]')
      await completedReply.getByTestId('agent-trace-toggle').click()
      await completedReply.getByText('本轮回复已结束，计划还有步骤待核对。', { exact: true }).waitFor()
      assert.match(JSON.stringify(result.requests[3].system), /设计可独立拆卸的外壳/)
      assert.match(JSON.stringify(result.requests[3].system), /尺寸\.txt/)
      assert.ok(result.requests[3].tools.some(({ name }) => name === 'create_markdown'))
      assert.equal(
        result.requests[3].tools.some(({ name }) => name === 'ask_plan_question'),
        false
      )
      await review.waitFor({ state: 'hidden' })
    }
  )
  await run(
    'OpenAI-compatible Agent responds to planning questions without granting execution',
    async (page) => {
      await configure(page, 'workflow-custom-plan', 'plan')
      await page.evaluate(() => {
        const a = window.__audit
        a.providers.saveProvider(
          {
            ...a.providers.emptyProfile(),
            name: '模型验收服务',
            url: 'https://review-fixture.invalid/v1',
            apiKey: 'review-fixture-key',
            model: 'glm-5.3-flash',
          },
          true
        )
        const original = window.fetch
        window.__reviewRequests = []
        window.fetch = async (url, init) => {
          if (new URL(url).hostname !== 'review-fixture.invalid') return original(url, init)
          const request = JSON.parse(init.body)
          const count = window.__reviewRequests.push(request)
          const tool = count === 1 ? 'ask_plan_question' : 'update_task_plan'
          const args =
            count === 1
              ? { question: '预览需要做成哪种文件？' }
              : { steps: [{ label: '制作可在浏览器预览的 GLB 模型', status: 'todo' }] }
          const packets = [
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'review-' + count,
                        type: 'function',
                        function: { name: tool, arguments: JSON.stringify(args) },
                      },
                    ],
                  },
                  finish_reason: null,
                },
              ],
            },
            { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
          ]
          return new Response(
            packets.map((packet) => 'data: ' + JSON.stringify(packet) + '\n\n').join('') +
              'data: [DONE]\n\n',
            {
              headers: { 'Content-Type': 'text/event-stream' },
            }
          )
        }
        a.drafts.setDraftText('workflow-custom-plan', '帮我拟一个外机模型方案。')
        a.store.sendMessage('workflow-custom-plan')
      })
      const question = page.getByTestId('agent-plan-question')
      await question.getByText('预览需要做成哪种文件？', { exact: true }).waitFor()
      const input = page.getByTestId('chat-composer').locator('textarea')
      await input.fill('用 GLB 格式。')
      await input.press('Enter')
      const review = page.getByTestId('agent-plan-review')
      await review.getByText('按这版计划执行，还是先调整？', { exact: true }).waitFor()
      const result = await page.evaluate(async () => {
        const a = window.__audit
        await a.waitIdle()
        const chat = await a.db.loadSession('workflow-custom-plan')
        return { requests: window.__reviewRequests, task: chat.messages.at(-1).task }
      })
      assert.equal(result.requests.length, 2)
      assert.equal(result.requests[0].model, 'glm-5.3-flash')
      assert.match(JSON.stringify(result.requests[1].messages), /预览需要做成哪种文件/)
      assert.ok(
        result.requests.every(
          ({ tools }) => !tools.some(({ function: tool }) => tool.name.startsWith('create_'))
        )
      )
      assert.equal(result.task.run.status, 'awaiting-review')
      assert.equal(result.task.run.approvedRevision, undefined)
    }
  )

  await run(
    'agent workflow exceeds ten successful model rounds and accounts for each round without search',
    async (page) => {
      await configure(page, 'workflow-rounds', 'task')
      const workflow = await page.evaluate(async () => {
        const a = window.__audit
        let requests = 0
        const original = window.fetch
        window.fetch = async (url, init) => {
          if (!new URL(url).pathname.endsWith('/anthropic/v1/messages')) return original(url, init)
          requests++
          if (requests <= 12) {
            return window.__workflowTools(
              [['calculate', { calculations: [{ operation: 'add', values: [requests, 2] }] }]],
              requests
            )
          }
          return a.response('已核对十二组数据。', {
            input_tokens: 7,
            output_tokens: 3,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
          })
        }
        const id = 'workflow-rounds'
        a.drafts.setDraftText(id, '逐项核对十二组数据')
        a.store.sendMessage(id)
        await a.waitIdle()
        const item = (await a.db.loadSession(id)).messages.at(-1)
        return {
          requests,
          run: item.task.run,
          executed: item.task.steps.length,
          usage: item.usage,
          usageHistory: item.usageHistory.length,
        }
      })
      assert.equal(workflow.requests, 13)
      assert.equal(workflow.executed, 12)
      assert.equal(workflow.run.status, 'completed')
      assert.equal(workflow.run.totalRequests, 13)
      assert.equal(workflow.usageHistory, 13)
      assert.equal(workflow.usage.input_tokens, 91)
    }
  )

  await run(
    'agent workflow validates a compatible OpenAI tool and accepts a confirmed generic stop marker',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        const profile = {
          ...a.providers.emptyProfile(),
          id: 'tool-check',
          name: '测试服务',
          model: 'glm-5.3',
          url: 'https://agent-probe.example.test/v1',
          apiKey: 'fixture-only',
          protocol: 'openai',
          stream: false,
          modelSettings: { 'glm-5.3': { stream: false } },
        }
        const original = window.fetch
        const bodies = []
        window.fetch = async (url, init) => {
          if (new URL(url).hostname !== 'agent-probe.example.test') return original(url, init)
          bodies.push(JSON.parse(init.body))
          return Response.json({
            choices: [
              {
                index: 0,
                finish_reason: 'stop',
                message:
                  bodies.length === 1
                    ? {
                        role: 'assistant',
                        content: null,
                        tool_calls: [
                          {
                            id: 'tc-1',
                            type: 'function',
                            function: { name: 'freeseek_tool_probe', arguments: { value: 42 } },
                          },
                        ],
                      }
                    : { role: 'assistant', content: 'FREESK42' },
              },
            ],
            usage: { prompt_tokens: 7, completion_tokens: 2 },
          })
        }
        const result = await a.providerClient.testProviderTools(
          profile,
          new AbortController().signal
        )
        return { result, bodies }
      })
      assert.equal(result.result.requests, 2)
      assert.equal(result.bodies[1].messages.at(-1).tool_call_id, 'tc-1')
      assert.equal(result.bodies[1].messages.at(-1).content, 'FREESK42')
    }
  )

  await run(
    'agent workflow hands an explicitly approved goal to the native runner and imports its verified artifact',
    async (page) => {
      await configure(page, 'workflow-goal', 'goal')
      const opened = await page.evaluate(async () => {
        const a = window.__audit
        let accepted
        let calls = 0
        let polls = 0
        const text = '后台成果完整。\n'
        const bytes = new TextEncoder().encode(text)
        const key = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) =>
          b.toString(16).padStart(2, '0')
        ).join('')
        window.freeseekAgentGoals = {
          permission: async () => ({ granted: true }),
          async start(job) {
            accepted = job
            return { started: true }
          },
          async snapshot() {
            if (polls++ === 0)
              return {
                snapshot: {
                  run: { ...accepted.input.run, background: true, status: 'running' },
                  steps: [],
                  plan: [],
                  artifacts: [],
                  answer: '正在交付。',
                },
              }
            return {
              snapshot: {
                run: {
                  ...accepted.input.run,
                  background: true,
                  status: 'completed',
                  met: [1],
                  totalRequests: 2,
                  segmentRequests: 2,
                },
                steps: [{ id: 'proof-md', kind: 'md', status: 'done', file: '后台成果.md' }],
                plan: [],
                artifacts: [
                  {
                    id: 'goal-generated-proof',
                    sha256: key,
                    name: '后台成果.md',
                    mimeType: 'text/markdown',
                    size: bytes.length,
                    isImage: false,
                    serverId: null,
                  },
                ],
                answer: '已交付。',
                usage: { input: 20, output: 17, cacheRead: 3, cacheWrite: 0 },
              },
            }
          },
          async file() {
            return { base64: btoa(String.fromCharCode(...bytes)), nextOffset: bytes.length }
          },
          async control() {
            return { changed: true }
          },
        }
        const original = window.fetch
        window.fetch = async (url, init) => {
          if (new URL(url).pathname.endsWith('/anthropic/v1/messages')) {
            calls++
            return a.response('不应降级')
          }
          return original(url, init)
        }
        const id = 'workflow-goal'
        window.__readGoalFixture = async () => {
          await a.waitIdle()
          const session = await a.db.loadSession(id)
          const reply = session.messages.at(-1)
          const saved = await a.db.loadFile('goal-generated-proof')
          return {
            calls,
            run: reply.task.run,
            usage: reply.usage,
            saved: await saved?.text(),
            budget: accepted.input.run.budgetRequests,
            original: accepted.input.run.criteria,
          }
        }
        a.drafts.setDraftText(id, '生成任务报告')
        const before = a.store.sendMessage(id)
        const requested = a.store.useChatStore.getState().agentGoalPrompt
        return { before, requested }
      })
      assert.equal(opened.before, false)
      assert.equal(opened.requested.sessionId, 'workflow-goal')
      const setup = page.getByRole('dialog', { name: '设定目标', exact: true })
      const budget = setup.getByRole('button', { name: '本次任务预算', exact: true })
      await setup.getByRole('textbox', { name: '完成标准', exact: true }).fill('保存审阅报告')
      await budget.press('ArrowDown')
      const choices = page.getByRole('listbox', { name: '本次任务预算', exact: true })
      await choices.getByRole('option', { name: /^最多 40 次/ }).waitFor()
      await capture(page, 'goal-budget')
      await page.keyboard.press('ArrowUp')
      await page.keyboard.press('Enter')
      await choices.waitFor({ state: 'hidden' })
      assert.match(await budget.textContent(), /最多 12 次模型请求/)
      assert.equal(await budget.evaluate((button) => document.activeElement === button), true)
      await setup.getByRole('button', { name: '开始执行', exact: true }).click()
      const result = await page.evaluate(() => window.__readGoalFixture())
      assert.equal(result.calls, 0)
      assert.equal(result.run.status, 'completed')
      assert.equal(result.run.background, true)
      assert.equal(result.saved, '后台成果完整。\n')
      assert.equal(result.usage.output_tokens, 17)
      assert.equal(result.budget, 12)
      assert.deepEqual(result.original, ['保存审阅报告'])
    }
  )

  await run(
    'agent workflow resumes in the app when the native checkpoint used revoked memory',
    async (page) => {
      const sessionId = 'goal-with-old-memory'
      const replyId = 'goal-old-reply'
      await configure(page, sessionId, 'goal')
      await page.evaluate(
        async ({ sessionId, replyId }) => {
          const a = window.__audit
          const was = Date.now() - 1000
          const question = a.fixtures.user('goal-old-question', '继续整理报告')
          const answer = a.fixtures.assistant(replyId, '第一部分已整理。', {
            status: 'stopped',
            memoryUse: { references: [{ id: 'revoked-note', revision: 'previous' }], tokens: 20 },
            task: {
              plan: [{ label: '初步分析', status: 'done' }],
              artifacts: [],
              steps: [{ id: 'already-done', kind: 'calculate', status: 'done' }],
              run: {
                id: replyId,
                mode: 'goal',
                status: 'paused',
                reason: 'user',
                background: true,
                revision: 0,
                criteria: ['完成报告'],
                met: [],
                budgetMinutes: 5,
                budgetRequests: 12,
                totalRequests: 2,
                segmentRequests: 2,
                startedAt: was,
                elapsedMs: 1000,
              },
            },
          })
          await a.seed([
            a.fixtures.session({
              id: sessionId,
              title: '撤销记忆验收',
              mode: 'agent',
              agentRunMode: 'goal',
              messages: [question, answer],
            }),
          ])
          window.__memoryResume = { nativeStarts: 0, requests: [] }
          window.freeseekAgentGoals = {
            permission: async () => ({ granted: true }),
            start: async () => {
              window.__memoryResume.nativeStarts++
              return { started: false, reason: 'invalid' }
            },
          }
          const original = window.fetch
          window.fetch = async (url, init) => {
            if (new URL(url).pathname.endsWith('/anthropic/v1/messages')) {
              window.__memoryResume.requests.push(JSON.parse(init.body))
              return a.response('已按当前设置继续。')
            }
            return original(url, init)
          }
        },
        { sessionId, replyId }
      )
      await page.getByTestId('agent-progress-dock').getByText('计划已完成 · 1/1', { exact: true }).waitFor()
      await page.getByTestId('agent-trace-toggle').click()
      await page.getByTestId('agent-run-details').getByRole('button', { name: '继续任务', exact: true }).click()
      await page.waitForFunction(() => window.__memoryResume.requests.length > 0)
      const result = await page.evaluate(async (sessionId) => {
        await window.__audit.waitIdle()
        const session = await window.__audit.db.loadSession(sessionId)
        return { ...window.__memoryResume, reply: session.messages.at(-1) }
      }, sessionId)
      assert.equal(result.nativeStarts, 0)
      assert.equal(result.requests.length, 3)
      assert.doesNotMatch(
        JSON.stringify(result.requests[0]),
        /User-confirmed notes from this device/
      )
      assert.equal(result.reply.memoryUse, undefined)
      assert.equal(result.reply.task.run.background, false)
      assert.ok(result.reply.task.steps.some(({ id }) => id === 'already-done'))
    }
  )
}
