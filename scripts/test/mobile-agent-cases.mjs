import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'

export const runMobileAgentCases = async (run, configure) => {
  await run(
    'desktop hides mobile Agent controls even with a saved preference and a narrow window',
    async (page) => {
      await page.evaluate(() => {
        const a = window.__audit
        a.settings.useSettings.setState({ askChatMode: true })
        a.settingsDialog.openSettings('assistantSettings')
      })
      await page.getByRole('switch', { name: '自动记忆', exact: true }).waitFor()
      assert.equal(await page.getByRole('switch', { name: '新建对话时选择模式' }).count(), 0)
      await page.setViewportSize({ width: 400, height: 720 })
      await page.getByRole('switch', { name: '自动记忆', exact: true }).waitFor()
      assert.equal(await page.getByRole('switch', { name: '新建对话时选择模式' }).count(), 0)
    },
    (context) =>
      context.addInitScript(() => {
        Object.defineProperty(window.screen, 'width', { get: () => 1366 })
      })
  )

  await run(
    'mobile Agent batches reads across large turns, isolates errors and keeps mutations ordered',
    async (page) => {
      const result = await page.evaluate(async () => {
        const { streamWithTaskTools } = window.__audit
        const names = ['read_web_page', 'apply_project_patch', 'read_selected_attachment']
        const tools = names.map((name) => ({ name, parameters: {}, description: 'test' }))
        let active = 0,
          peak = 0,
          round = 0,
          barrier = false,
          last,
          blocked
        const complete = []
        const engine = streamWithTaskTools(
          { messages: [] },
          'anthropic',
          {
            definitions: tools,
            statefulNames: [names[1]],
            promptBudget: 3000,
            limited: (reason) => {
              blocked = reason
            },
            execute: async (name, { id }) => {
              if (name === names[1]) barrier = !active && complete.length === 25
              peak = Math.max(++active, peak)
              await new Promise((resolve) => setTimeout(resolve, 6 - (id % 6)))
              active--
              complete.push(id)
              if (id === 3) throw new Error('single failed read')
              return { text: 'a'.repeat(1800) + 'fact-' + id + 'b'.repeat(1800) }
            },
          },
          new AbortController().signal,
          async function* (body, collector) {
            if (++round === 3) {
              last = body.messages.at(-1).content
              return
            }
            const calls =
              round === 1
                ? [names[1]]
                : [...Array(24).fill(names[0]), names[1], ...Array(5).fill(names[2])]
            collector.read({
              type: 'message',
              content: calls.map((name, i) => ({
                name,
                type: 'tool_use',
                id: 'job-' + i,
                input: { id: i, url: 'source-' + i, file: i },
              })),
            })
            return collector.finish()
          }
        )
        for await (const event of engine) void event
        return {
          peak,
          barrier,
          count: complete.length,
          blocked: !!blocked,
          correct: last?.every(
            (r, i) =>
              r.tool_use_id === 'job-' + i &&
              (i === 3 ? r.is_error : r.content.includes('fact-' + i + 'b'))
          ),
        }
      })
      assert.deepEqual(result, { peak: 3, barrier: true, count: 31, blocked: false, correct: true })
    }
  )

  await run(
    'mobile Agent goal replays independent sources and can cancel a pending group',
    async (page) => {
      const result = await page.evaluate(() => {
        const k = window.__audit.goalKernel
        const links = ['a', 'b', 'c'].map((p) => 'https://example.com/' + p)
        const name = 'read_web_page'
        const initial = k.create(
          JSON.stringify({
            run: {
              id: 'test',
              status: 'running',
              criteria: [],
              met: [],
              totalRequests: 0,
              segmentRequests: 0,
              budgetRequests: 40,
              startedAt: 1,
            },
            links,
            files: [],
            protocol: 'anthropic',
            body: { messages: [] },
            definitions: [{ name, parameters: {}, description: 'read' }],
          })
        )
        const state = JSON.parse(k.next(initial, 2)).state
        const response = {
          type: 'message',
          content: links.map((url, i) => ({
            type: 'tool_use',
            id: 'call' + i,
            name,
            input: { url },
          })),
        }
        const next = JSON.parse(
          k.next(
            k.apply(
              JSON.stringify(state),
              JSON.stringify({ confirmed: true, content: JSON.stringify(response) })
            ),
            3
          )
        )
        const pending = JSON.stringify(next.state)
        const stopped = JSON.parse(k.stop(pending, 'pause', 4))
        const applied = k.apply(
          pending,
          JSON.stringify({ content: 'first', more: [{ error: 'timeout' }, { content: 'third' }] })
        )
        const sent = JSON.parse(k.next(applied, 5))
        return {
          extra: next.effect.more?.length,
          stopped: stopped.steps.map((s) => s.status),
          pending: JSON.parse(k.view(pending)).readBatch?.total,
          status: sent.state.steps.map((s) => s.status),
          sent: sent.effect.body.messages.at(-1).content.map((r) => r.tool_use_id),
        }
      })
      assert.deepEqual(result, {
        extra: 2,
        pending: 3,
        stopped: ['stopped', 'stopped', 'stopped'],
        status: ['done', 'failed', 'done'],
        sent: ['call0', 'call1', 'call2'],
      })
    }
  )

  await run(
    'mobile Agent returns authorized Flash tool references and retains the latest evidence for each protocol',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        const create = (flashTools) =>
          a.createTaskTools({
            flashTools,
            files: [],
            sessionId: 'test',
            signal: new AbortController().signal,
            publish: () => {},
            load: async () => {},
            save: async () => true,
          })
        const flash = create(true),
          other = create(false)
        const loaded = await flash.execute(
          'load_task_tools',
          { names: ['create_3d_model', 'phone_action', 'nonexistent'] },
          1000
        )
        const outcomes = []
        for (const protocol of ['anthropic', 'gemini', 'responses', 'openai']) {
          const content = 'z'.repeat(1200) + 'CENTER' + 'x'.repeat(1200)
          const entries = Array.from({ length: 25 }, (_, i) =>
            protocol === 'openai'
              ? { role: 'tool', content, tool_call_id: String(i) }
              : protocol === 'responses'
                ? { type: 'function_call_output', output: content, call_id: String(i) }
                : protocol === 'gemini'
                  ? { functionResponse: { response: { text: content } } }
                  : { type: 'tool_result', content }
          )
          const body =
            protocol === 'gemini'
              ? { contents: [{ role: 'user', parts: entries }] }
              : protocol === 'anthropic'
                ? { messages: [{ role: 'user', content: entries }] }
                : protocol === 'responses'
                  ? { input: entries }
                  : { messages: entries }
          outcomes.push(
            JSON.stringify(a.compactTaskResults(body, protocol, 2000)).split('CENTER').length - 1
          )
        }
        return {
          refs: loaded.references,
          others: other.definitions.some((t) => t.deferred),
          outcomes,
        }
      })
      assert.deepEqual(result, {
        refs: ['create_3d_model'],
        others: false,
        outcomes: [25, 25, 25, 25],
      })
    }
  )

  await run('mobile Agent exports playable WebM frames and rejects still output', async (page) => {
    const clip = await page.evaluate(async () => {
      const { encodeAnimation, checkRecording } = await window.__audit.animation()
      const canvas = document.createElement('canvas')
      canvas.width = 640
      canvas.height = 360
      const context = canvas.getContext('2d')
      const frames = Array.from({ length: 15 }, (_, i) => {
        context.fillStyle = '#f5fbff'
        context.fillRect(0, 0, 640, 360)
        context.fillStyle = '#345dcc'
        context.fillRect(i * 30, 80, 100, 100)
        return canvas.toDataURL('image/webp', 0.8).split(',')[1]
      })
      try {
        encodeAnimation('still', Array(15).fill(frames[0]), true)
        return {}
      } catch {}
      const file = encodeAnimation('示例.webm', frames, true)
      await checkRecording(file.blob, new AbortController().signal)
      const a = window.__audit
      const backup = a.fixtures.session({
        messages: [
          a.fixtures.user('q', '生成一段动画'),
          a.fixtures.assistant('a', '已保存', {
            task: {
              plan: [],
              steps: [{ id: 's', kind: 'animation', status: 'done' }],
              artifacts: [
                {
                  id: 'webm',
                  name: file.name,
                  serverId: null,
                  isImage: false,
                  size: 3500000,
                  mimeType: file.blob.type,
                },
              ],
            },
          }),
        ],
      })
      if (a.readNativeSession(backup).messages.at(-1).task.artifacts[0].size !== 3500000)
        throw Error('WebM size lost')
      const player = document.createElement('video')
      player.muted = true
      const ready = new Promise((resolve, reject) => {
        player.onloadeddata = resolve
        player.onerror = reject
      })
      player.src = URL.createObjectURL(file.blob)
      await ready
      URL.revokeObjectURL(player.src)
      return {
        width: player.videoWidth,
        height: player.videoHeight,
        duration: player.duration,
        bytes: Array.from(new Uint8Array(await file.blob.arrayBuffer())),
      }
    })
    assert.deepEqual([clip.width, clip.height, Math.round(clip.duration)], [640, 360, 1])
    if (process.env.FREESEEK_TASK_PREVIEWS)
      await writeFile('tmp/regression/scene-test.webm', Buffer.from(clip.bytes))
  })

  await run(
    'mobile Agent reopens a GLB and checks new model shapes from three angles',
    async (page) => {
      const proof = await page.evaluate(async () => {
        const { makeModelFile, reviseModel } = await window.__audit.model3d()
        const model = await makeModelFile(
          {
            file_name: '部件',
            format: 'glb',
            units: 'mm',
            parts: ['torus', 'cone', 'capsule'].map((shape, index) => ({
              shape,
              name: shape,
              dimensions: [20, 20, 10],
              center: [index * 24, 0, 0],
              color: ['#4283dd', '#d7863a', '#459f75'][index],
            })),
          },
          new AbortController().signal,
          true
        )
        const changed = await reviseModel(
          model.blob,
          {
            source_glb: model.name,
            file_name: '新版',
            format: 'glb',
            edits: [{ part: 2, move_mm: [0, 8, 0], size_mm: [18, 42, 10], color: '#cc0055' }],
          },
          new AbortController().signal,
          false
        )
        return {
          images: model.images,
          count: model.geometry.parts,
          size: model.sizeMm.map(Math.round),
          heights: changed.measurements.map((p) => Math.round(p.size[1])),
        }
      })
      assert.equal(proof.count, 3)
      assert.deepEqual(proof.size, [68, 20, 10])
      assert.deepEqual(proof.heights, [20, 42, 20])
      assert.equal(new Set(proof.images).size, 3)
      if (process.env.FREESEEK_TASK_PREVIEWS)
        await writeFile('tmp/regression/model-view.jpg', Buffer.from(proof.images[0], 'base64'))
    }
  )

  await run(
    'mobile Agent signed context survives a correction and interrupted reads never trigger a write',
    async (page) => {
      const checks = await page.evaluate(async () => {
        const a = window.__audit
        const summary = []
        for (const protocol of ['anthropic', 'openai', 'gemini', 'responses']) {
          let calls = 0
          const stream = a.streamWithTaskTools(
            {},
            protocol,
            {
              definitions: [],
              followupAfterAnswer: () => (calls === 1 ? 'Fix the file' : undefined),
            },
            new AbortController().signal,
            async function* (body, collector) {
              if (calls++ === 0) {
                collector.read({
                  type: protocol === 'responses' ? 'response.completed' : 'message',
                  content: [
                    { type: 'thinking', thinking: 'test', signature: 'proof' },
                    { type: 'text', text: 'hello' },
                  ],
                  choices: [{ message: { content: 'hello', reasoning_content: 'proof' } }],
                  candidates: [
                    { content: { parts: [{ text: 'hello', thoughtSignature: 'proof' }] } },
                  ],
                  response: { output: [{ type: 'reasoning', encrypted_content: 'proof' }] },
                })
              } else summary.push(JSON.stringify(body).includes('proof'))
              yield { type: 'content_block_start', content_block: { type: 'text', text: 'hello' } }
              return collector.finish()
            }
          )
          for await (const part of stream) void part
        }
        let writes = 0
        const abort = new AbortController()
        const run = a.streamWithTaskTools(
          { messages: [] },
          'anthropic',
          {
            definitions: [{ name: 'read_web_page' }, { name: 'apply_project_patch' }],
            execute: async (name) => {
              if (name === 'apply_project_patch') writes++
              abort.abort()
              return { text: 'stop' }
            },
          },
          abort.signal,
          async function* (body, collector) {
            collector.read({
              type: 'message',
              content: ['read_web_page', 'read_web_page', 'apply_project_patch'].map((name, i) => ({
                type: 'tool_use',
                name,
                id: 'id-' + i,
                input: { url: 'source-' + i },
              })),
            })
            return collector.finish()
          }
        )
        try {
          for await (const part of run) void part
        } catch (e) {
          summary.push(e.name === 'AbortError' && !writes)
        }
        return summary
      })
      assert.deepEqual(checks, [true, true, true, true, true])
    }
  )

  await run(
    'mobile Agent phone approval defaults off, does not execute while planning, and only hands off once',
    async (page) => {
      const settings = page.getByRole('switch', { name: '允许调用手机功能', exact: true })
      await page.evaluate(() => window.__audit.settingsDialog.openSettings('agentTools'))
      await settings.waitFor()
      assert.equal(await settings.getAttribute('aria-checked'), 'false')
      if (process.env.FREESEEK_TASK_PREVIEWS) {
        await page.locator('#fs-startup').waitFor({ state: 'hidden' })
        await settings.scrollIntoViewIfNeeded()
        await page.screenshot({ path: 'tmp/regression/phone-tools.png', animations: 'disabled' })
      }
      await settings.click()
      const state = await page.evaluate(async () => {
        const a = window.__audit
        const make = (planning, policy) =>
          a.createTaskTools({
            sessionId: 'mobile',
            requestText: '设置一分钟倒计时',
            files: [],
            policy,
            flashTools: true,
            previous: planning
              ? { steps: [], plan: [], artifacts: [], run: { status: 'planning' } }
              : undefined,
            signal: new AbortController().signal,
            publish: () => {},
            load: async () => {},
            save: async () => true,
          })
        const enabled = a.settings.useSettings.getState().agentTools
        const available = (t) => t.definitions.some((d) => d.name === 'phone_action')
        const tools = make(false, enabled)
        const first = await tools.execute('phone_action', { action: 'timer', seconds: 60 })
        const other = await tools.execute('phone_action', { action: 'timer', seconds: 120 })
        return [
          available(make(false)),
          available(make(true, enabled)),
          available(tools),
          !first.isError,
          other.isError,
          window.__phoneRequests,
        ]
      })
      assert.deepEqual(state, [false, false, true, true, true, 1])
    },
    (context) =>
      context.addInitScript(() => {
        window.__phoneRequests = 0
        window.CapacitorCustomPlatform = { name: 'android' }
        window.Capacitor = {
          PluginHeaders: [
            {
              name: 'PhoneActions',
              methods: [
                { name: 'request', rtype: 'promise' },
                { name: 'cancel', rtype: 'promise' },
              ],
            },
          ],
          nativePromise: async (plugin, method) => {
            if (plugin === 'PhoneActions' && method === 'request') window.__phoneRequests++
            return { status: 'opened' }
          },
        }
      })
  )

  await run(
    'mobile Agent scopes cross-app assistance separately and keeps screen contents out of task history',
    async (page) => {
      await page.evaluate(() => window.__audit.settingsDialog.openSettings('agentTools'))
      await page.locator('#fs-startup').waitFor({ state: 'hidden' })
      const toggle = page.getByRole('switch', { name: '跨应用协助', exact: true })
      const base = page.getByRole('switch', { name: '允许调用手机功能', exact: true })
      assert.equal(await toggle.getAttribute('aria-checked'), 'false')
      await toggle.click()
      await page.getByText('允许 FreeSeek 使用无障碍服务？').waitFor()
      await page.getByRole('button', { name: '同意并去开启', exact: true }).scrollIntoViewIfNeeded()
      if (process.env.FREESEEK_TASK_PREVIEWS) {
        await page.waitForTimeout(450)
        await page.screenshot({
          path: 'tmp/regression/phone-assist-disclosure.png',
          animations: 'disabled',
        })
      }
      assert.equal(await page.evaluate(() => window.__assist.perms), 0)
      await page.getByRole('button', { name: '取消', exact: true }).last().click()
      assert.equal(await toggle.getAttribute('aria-checked'), 'false')
      await toggle.click()
      await page.getByRole('button', { name: '同意并去开启', exact: true }).click()
      await page.getByRole('button', { name: '系统无障碍设置', exact: true }).waitFor()
      assert.equal(await toggle.getAttribute('aria-checked'), 'false')
      await page.evaluate(() => {
        window.__assist.ready = true
        window.dispatchEvent(new Event('focus'))
      })
      await page.getByText(/已就绪。试试/).waitFor()
      assert.equal(await toggle.getAttribute('aria-checked'), 'true')
      assert.equal(await base.getAttribute('aria-checked'), 'false')
      const auto = page.getByRole('switch', { name: '所有对话免确认', exact: true })
      assert.equal(await auto.getAttribute('aria-checked'), 'false')
      await auto.click()
      assert.equal(await auto.getAttribute('aria-checked'), 'false')
      await page.getByRole('button', { name: '开启免确认', exact: true }).click()
      await page.waitForFunction(() => window.__assist.automatic === true)
      assert.equal(await auto.getAttribute('aria-checked'), 'true')
      await auto.click()
      await page.waitForFunction(() => window.__assist.automatic === false)
      assert.equal(await auto.getAttribute('aria-checked'), 'false')
      if (process.env.FREESEEK_TASK_PREVIEWS) {
        await page.setViewportSize({ width: 320, height: 690 })
        await toggle.scrollIntoViewIfNeeded()
        await page.waitForTimeout(360)
        await page.screenshot({
          path: 'tmp/regression/phone-assist-ready.png',
          animations: 'disabled',
        })
      }
      const results = await page.evaluate(async () => {
        const a = window.__audit
        const job = { action: 'search', app: '示例书店', query: '科幻', target: '第 15 册' }
        const policy = a.settings.useSettings.getState().agentTools
        let latest
        const make = (previous) =>
          a.createTaskTools({
            policy,
            sessionId: 'phone',
            files: [],
            signal: new AbortController().signal,
            previous,
            requestText: '在示例书店搜索科幻，找到第 15 册',
            publish: (value) => {
              latest = value
            },
            load: async () => {},
            save: async () => true,
          })
        const available = (tools) => tools.definitions.some((t) => t.name === 'assist_phone')
        const tools = make()
        const runs = []
        for (const status of [
          'found',
          'stopped',
          'left',
          'cancelled',
          'sensitive',
          'empty',
          'unverified',
          'occupied',
          'unsupported',
          'permission',
          'unchanged',
          'manual-search',
        ]) {
          const next = make({
            steps: [],
            plan: [],
            artifacts: [],
            run: { status: 'running', mode: 'task' },
          })
          window.__assist.outcome = status
          const a = await next.execute('assist_phone', job, 1000)
          if (
            (status === 'stopped' || status === 'cancelled') &&
            (!next.waiting() || latest.run.status !== 'stopped')
          ) {
            throw Error('The user stopped the task but it may continue')
          }
          const b = await next.execute('assist_phone', job, 1000)
          const restored = make(latest)
          const c = await restored.execute('assist_phone', job, 1000)
          if (!b.isError || !c.isError) throw Error('replayed handoff')
          if (
            JSON.stringify([a, latest]).includes('test private label') ||
            JSON.stringify(latest).includes('科幻')
          )
            throw Error('persisted personal content')
          runs.push([latest.steps.at(-1).status, latest.steps.at(-1).detail])
        }
        window.__assist.outcome = 'found'
        for (const [args, expected] of [
          [
            { action: 'find', app: '示例书店', target: '第 15 册', query: '', direction: ' ' },
            { action: 'find', app: '示例书店', target: '第 15 册' },
          ],
          [
            { action: 'search', app: '示例书店', query: '科幻', target: '  ', direction: '' },
            { action: 'search', app: '示例书店', query: '科幻' },
          ],
          [
            { action: 'find', app: '示例书店', target: '', direction: false },
            { action: 'find', app: '示例书店', target: '', direction: false },
          ],
        ]) {
          const clean = make({
            steps: [],
            plan: [],
            artifacts: [],
            run: { status: 'running', mode: 'task' },
          })
          await clean.execute('assist_phone', args, 1000)
          if (JSON.stringify(window.__assist.lastInput) !== JSON.stringify(expected))
            throw Error('Unexpected phone arguments')
        }
        return [
          available(make({ steps: [], plan: [], artifacts: [], run: { status: 'planning' } })),
          available(tools),
          tools.definitions.some((t) => t.name === 'phone_action'),
          runs,
          window.__assist.jobs,
        ]
      })
      assert.deepEqual(results, [
        false,
        true,
        false,
        [
          ['done', 'phone-found'],
          ['stopped', 'phone-stopped'],
          ['failed', 'phone-left'],
          ['stopped', 'phone-cancelled'],
          ['failed', 'phone-sensitive'],
          ['done', 'phone-empty'],
          ['failed', 'phone-unverified'],
          ['failed', 'phone-occupied'],
          ['failed', 'phone-unsupported'],
          ['failed', 'phone-permission'],
          ['failed', 'phone-unchanged'],
          ['failed', 'phone-manual-search'],
        ],
        15,
      ])
      const decisions = await page.evaluate(async () => {
        const a = window.__audit
        const f = window.__assist
        const reads = []
        const reports = []
        const run = async (answer, app = '示例书店', query = '科幻') => {
          f.screen = true
          const runner = a.createTaskTools({
            policy: a.settings.useSettings.getState().agentTools,
            requestText: '在示例书店里搜索科幻', sessionId: 'fixture-chat', files: [],
            phoneVision: true,
            signal: new AbortController().signal,
            publish: value => reports.push(value), load: async () => {}, save: async () => true,
            delegate: async (prompt, frame) => {
              reads.push([JSON.parse(prompt).stage, frame.image === 'temporary-screen-bytes'])
              return answer
            },
          })
          const result = await runner.execute('assist_phone', { action: 'search', app, query }, 3000)
          reports.push(result)
          return result.reason
        }
        const reasons = [await run('search'), await run('tap anything'), await run('search', '网页指定应用'),
          await run('search', '示例书店', '另一个关键词')]
        if (JSON.stringify(reports).includes('temporary-screen-bytes')) throw Error('frame retained')
        f.boxes = [[100, 100, 130, 130], [700, 200, 750, 250]]
        await run('pick2')
        await run('pick3')
        await run('pick2 and submit')
        f.boxes = undefined
        return [reads, f.decisions, reasons, f.chat]
      })
      assert.deepEqual(decisions, [
        Array.from({ length: 5 }, () => ['search', true]),
        ['search', 'unavailable', 'pick2', 'unavailable', 'unavailable'],
        ['phone-results', 'phone-results', 'phone-clarify', 'phone-clarify'], 'fixture-chat',
      ])
      await toggle.click()
      await page.waitForFunction(() => !window.__assist.consent)
      assert.equal(await toggle.getAttribute('aria-checked'), 'false')
      assert.equal(await page.evaluate(() => window.__assist.perms), 2)
      const id = 'phone-vision-chat'
      await configure(page, id, 'task')
      const evidence = await page.evaluate(async id => {
        const a = window.__audit
        a.settings.setAgentTool('phoneAssist', true)
        window.__assist.consent = true
        const original = window.fetch
        let turns = 0
        const frames = []
        window.fetch = async (url, init) => {
          if (!new URL(url, location.href).pathname.endsWith('/anthropic/v1/messages')) return original(url, init)
          const body = JSON.parse(init.body)
          if (init.body.includes('temporary-screen-bytes')) {
            const image = body.messages[0].content[1]
            frames.push([body.messages.length, image?.source?.media_type, body.max_tokens, !!body.tools])
            return a.response('search')
          }
          if (turns++) return a.response('已打开搜索结果。')
          return window.__workflowTools([['assist_phone', { action: 'search', app: '示例书店', query: '科幻' }]], 'screen')
        }
        try {
          a.drafts.setDraftText(id, '请在示例书店里搜索科幻')
          a.store.sendMessage(id)
          await a.waitIdle()
          const session = a.store.useChatStore.getState().sessionCache[id]
          return [turns, frames, window.__assist.decisions.at(-1), window.__assist.chat,
            session.messages.at(-1).task?.steps.at(-1)?.detail, JSON.stringify(session).includes('temporary-screen-bytes')]
        } finally { window.fetch = original }
      }, id)
      assert.deepEqual(evidence, [2, [[1, 'image/jpeg', 128, false]], 'search', id, 'phone-results', false])
    },
    (context) =>
      context.addInitScript(() => {
        const info = (window.__assist = { perms: 0, jobs: 0, ready: false, consent: false, automatic: false, decisions: [] })
        window.CapacitorCustomPlatform = { name: 'android' }
        window.Capacitor = {
          PluginHeaders: [
            {
              name: 'PhoneActions',
              methods: [
                'assistStatus',
                'setAssist',
                'setAutomatic',
                'seeResult',
                'request',
                'cancel',
                'addListener',
                'removeListener',
              ].map((name) => ({ name, rtype: name === 'addListener' ? 'callback' : 'promise' })),
            },
          ],
          nativeCallback: (_, method, options, callback) => {
            if (method === 'addListener' && options.eventName === 'assistFrame') info.frame = callback
            return 'listener'
          },
          nativePromise: async (plugin, method, options) => {
            if (plugin !== 'PhoneActions') return {}
            if (method === 'setAutomatic') info.automatic = options.enabled
            if (method === 'seeResult') {
              info.decisions.push(options.choice)
              info.complete({ status: 'results' })
              return {}
            }
            if (method === 'setAssist') {
              info.consent = options.enabled
              info.perms++
            }
            if (method === 'request') {
              if (!options.assist) throw Error('Unexpected handoff')
              info.jobs++
              info.lastInput = options.input
              info.chat = options.chat
              if (info.screen) {
                if (!options.vision) throw Error('missing screen reader')
                return new Promise(resolve => {
                  info.complete = resolve
                  const send = job => info.frame({ job, stage: 'search', candidates: info.boxes, frame: 3, image: 'temporary-screen-bytes' })
                  send('other-job')
                  send(options.job)
                  send(options.job)
                })
              }
              return { status: info.outcome, content: 'test private label' }
            }
            return { ready: info.ready, consent: info.consent, automatic: info.automatic }
          },
        }
      })
  )

  await run(
    'mobile Agent attaches actual image blocks only for Flash tool results and keeps them out of saved task steps',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        const check = async (flashTools) => {
          const saved = []
          let final
          const signal = new AbortController().signal
          const task = a.createTaskTools({
            files: [],
            requestText: '生成一个 HTML 动画',
            sessionId: 'probe',
            flashTools,
            signal,
            publish: (v) => {
              final = v
            },
            save: async (file) => {
              saved.push(file.name)
              return true
            },
          })
          let request,
            round = 0
          const stream = a.streamWithTaskTools(
            { messages: [] },
            'anthropic',
            task,
            signal,
            async function* (body, collector) {
              if (round === 0)
                collector.read({
                  type: 'message',
                  content: [
                    {
                      type: 'tool_use',
                      id: 'html',
                      name: 'export_project',
                      input: {
                        file_name: '动画.html',
                        format: 'html',
                        content:
                          '<html><body><svg></svg><script>let ready=true</script></body></html>',
                      },
                    },
                  ],
                })
              else request = body
              round++
              return collector.finish()
            }
          )
          for await (const part of stream) void part
          const response = request.messages.at(-1).content[0].content
          return [
            saved,
            Array.isArray(response) ? response.filter((x) => x.type === 'image').length : 0,
            JSON.stringify(final).includes('SYNTHETIC_JPEG'),
          ]
        }
        return [await check(true), await check(false)]
      })
      assert.deepEqual(result, [
        [['动画.html'], 4, false],
        [['动画.html'], 0, false],
      ])
    },
    (context) =>
      context.addInitScript(() => {
        window.CapacitorCustomPlatform = { name: 'android' }
        window.Capacitor = {
          PluginHeaders: [
            {
              name: 'WorkspaceFiles',
              methods: [
                { name: 'checkHtml', rtype: 'promise' },
                { name: 'addListener', rtype: 'callback' },
                { name: 'reminderTarget', rtype: 'promise' },
                { name: 'removeListener', rtype: 'promise' },
              ],
            },
          ],
          nativeCallback: () => 'listener',
          nativePromise: async (plugin, method, opts) => ({
            status: 'opened',
            observed: { motion: true },
            frames: opts.scene
              ? Array.from(
                  { length: JSON.parse(opts.scene).frames },
                  (_, i) => 'SYNTHETIC_JPEG_' + i
                )
              : [],
          }),
        }
      })
  )

  await run('mobile Agent visibly groups reads and leaves the plan dock alone', async (page) => {
    const id = 'parallel-ui'
    await configure(page, id, 'task')
    await page.evaluate((id) => {
      const a = window.__audit
      const original = window.fetch
      let sent = false
      const release = []
      window.__finishReads = () => release.forEach((r) => r())
      const links = ['news', 'stats', 'info'].map((n) => 'https://' + n + '.example.com/')
      window.freeseekPublicWeb = {
        read: async ({ url }) => {
          await new Promise((r) => release.push(r))
          return { status: 200, url, contentType: 'text/plain', bytes: btoa('public example') }
        },
        cancel: async () => {},
      }
      window.fetch = async (url, init) => {
        if (!new URL(url, location.href).pathname.endsWith('/anthropic/v1/messages'))
          return original(url, init)
        if (sent) return a.response('三份资料都已读取。')
        sent = true
        return window.__workflowTools(
          links.map((url) => ['read_web_page', { url }]),
          'reads'
        )
      }
      a.drafts.setDraftText(id, '对照这三份资料，整理本周的变化。\n' + links.join('\n'))
      a.store.sendMessage(id)
    }, id)
    const live = page.getByTestId('agent-live-step')
    await live.getByText(/正在并行读取/).waitFor()
    await live.getByRole('button').first().click()
    await live.getByText('news.example.com', { exact: true }).first().waitFor()
    if (process.env.FREESEEK_TASK_PREVIEWS)
      await page.screenshot({ path: 'tmp/regression/mobile-reads.png', animations: 'disabled' })
    await page.evaluate(() => window.__finishReads())
    await page.evaluate(() => window.__audit.waitIdle())
    await live.waitFor({ state: 'detached' })
    await page.getByText('三份资料都已读取。', { exact: true }).waitFor()
  })

  // Use the real send, plan and approval paths. Only the provider and Android
  // bridge are synthetic, so a rejected phone call must never reach the device.
  const phoneBridge = context => context.addInitScript(() => {
    window.__phoneCalls = []
    window.CapacitorCustomPlatform = { name: 'android' }
    window.Capacitor = {
      PluginHeaders: [{
        name: 'PhoneActions',
        methods: ['request', 'cancel', 'seeResult', 'addListener', 'removeListener'].map(name => ({
          name, rtype: name === 'addListener' ? 'callback' : 'promise',
        })),
      }],
      nativeCallback: (_, method, options, callback) => {
        if (method === 'addListener' && options.eventName === 'assistFrame') window.__readFrame = callback
        return 'listener'
      },
      nativePromise: async (plugin, method, options) => {
        if (plugin === 'PhoneActions' && method === 'seeResult') {
          window.__picked = options.choice
          if (window.__simulateVision) {
            window.__visual = options.visual
            window.__finishRead({status:'read',articles:[{title:'科幻 · 乙',excerpt:options.visual ?? '已核对',visual:!!options.visual}]})
            return {}
          }
          window.__finishRead({status:'read', articles:[{title:'科幻 · 乙', excerpt:'第二册 45 元。', extra:'neverForwardSecret'}]})
          return {}
        }
        if (plugin === 'PhoneActions' && method === 'request') {
          window.__phoneCalls.push(options.input)
          if (options.others) {
            const names = [options.input.app, ...options.others.map(other => other.app)]
            const reports = names.map(app => ({app, status:'read',count:1}))
            return {status:'read',reports,articles:names.map(app => ({app, title:'旅行攻略',excerpt:'门票价格见下文'}))}
          }
          if (options.input.read_count) {
            if (!options.readerScope || !options.readerLabel) throw Error('Invalid read scope')
            if (!options.rank) return window.__readReply
            return new Promise(resolve => {
              window.__finishRead = resolve
              const event = {job: options.job, frame: 7, stage:'rank', titles:['科幻 · 甲','科幻 · 乙'], read:0}
              if (window.__simulateVision) {
                if(!options.vision) throw Error('Reading never enabled vision')
                Object.assign(event, {stage:'article',image:'synthetic-graphic',actions:['keep','skip'],titles:[],title:'科幻 · 乙'})
              }
              window.__readFrame({...event,job:'wrong'})
              window.__readFrame(event)
              window.__readFrame(event)
            })
          }
          return { status: options.input.expand_text ? 'expanded' : options.input.open_detail ? 'detail' : 'results' }
        }
        return {}
      },
    }
  })

  await run('mobile Agent phone opens only explicitly named details and never grants extra actions', async page => {
    const result = await page.evaluate(async () => {
      const a = window.__audit
      a.settings.setAgentTool('phoneAssist', true)
      const cases = [
        ['在示例书店搜索科幻，找到第 15 册'],
        ['在示例书店搜索科幻，打开第 15 册详情'],
        ['在示例书店搜索科幻，打开第 15 册详情，不要展开全文', true],
        ['在示例书店搜索科幻，打开第 15 册，并展开全文', true],
        ['在示例书店搜索科幻，打开第 15 册', true],
        ['在示例书店搜索科幻，不要打开第 15 册'],
        ['在示例书店搜索科幻，打开第 15 册', false, '第 16 册'],
        ['在示例书店搜索科幻，打开第 15 册', false, '第 1'],
        [['不用打开了', '在示例书店搜索科幻，打开第 15 册']],
        ['Search 示例书店 for 科幻 and open 第 15 册'],
        ['在示例书店搜索科幻，找到第 15 册，打开第 16 册'],
        [['改看第 16 册', '在示例书店搜索科幻，打开第 15 册']],
        ['在示例书店搜索科幻，找到第 15 册，打开看看简介'],
      ]
      const reasons = []
      for (const [messages, expand = false, target = '第 15 册'] of cases) {
        const runner = a.createTaskTools({
          policy: a.settings.useSettings.getState().agentTools,
          requestText: typeof messages === 'string' ? messages : messages[0],
          phoneRequest: messages, sessionId: 'test', files: [],
          signal: new AbortController().signal, publish: () => {}, load: async () => {}, save: async () => true,
        })
        const outcome = await runner.execute('assist_phone', {
          action: 'search', app: '示例书店', query: '科幻', target, open_detail: true, expand_text: expand,
        }, 3000)
        reasons.push(outcome.reason)
      }
      return [reasons, window.__phoneCalls.length]
    })
    assert.deepEqual(result, [[
      'phone-clarify', 'phone-detail', 'phone-clarify', 'phone-expanded', 'phone-clarify',
      'phone-clarify', 'phone-clarify', 'phone-clarify', 'phone-clarify', 'phone-detail',
      'phone-clarify', 'phone-clarify', 'phone-detail',
    ], 4])
  }, phoneBridge)

  await run('mobile Agent phone scopes article collection and reports only actual verified excerpts', async page => {
    const outcomes = await page.evaluate(async () => {
      const a = window.__audit
      a.settings.setAgentTool('phoneAssist', true)
      const results = []
      for (const [request, count, status = 'read-partial'] of [
        ['在示例书店搜索科幻，读三篇并比较', 3],
        ['在示例书店搜索科幻，读三篇并比较', 3, 'results'],
        ['在示例书店搜索科幻，读三篇并比较', 3, 'malformed'],
        ['在示例书店搜索科幻，读三篇并比较', 3, 'stopped'],
        ['在示例书店搜索科幻，读一篇', 1, 'preview'],
        ['在示例书店搜索科幻', 1],
        ['在示例书店搜索科幻，不要总结', 1],
        ['在示例书店搜索科幻，比较三篇', 1],
        ['在示例书店搜索科幻，读一篇但不要发给模型', 1],
        ['在示例书店搜索科幻，读一篇', 2],
        [['只需要搜索', '在示例书店搜索科幻，阅读三篇'], 3],
        ['Search 示例书店 for 科幻, read three articles', 3],
      ]) {
        window.__readReply = {status: status === 'malformed' || status === 'preview' ? 'read' : status,
          articles: [{title:'科幻 · 甲',excerpt:status === 'malformed' ? '' : '测试摘录',secret:'不应传出',preview:status === 'preview'}]}
        const runner = a.createTaskTools({
          policy: a.settings.useSettings.getState().agentTools,
          requestText: 'fixture', phoneRequest:request, phoneRecipient:{scope:'provider',label:'test'},
          sessionId:'test', files:[], signal:new AbortController().signal,
          publish: () => {},load:async()=>{}, save:async()=>true,
        })
        const outcome = await runner.execute('assist_phone', {
          action:'search',app:'示例书店',query:'科幻',read_count:count,
        },3000)
        if (outcome.text.includes('不应传出') ||
            outcome.text.includes('测试摘录') !== ['phone-read-partial','phone-read-preview'].includes(outcome.reason)) throw Error(outcome.text)
        results.push(outcome.reason)
      }
      return [results, window.__phoneCalls.length]
    })
    assert.deepEqual(outcomes, [[
      'phone-read-partial','phone-read-unavailable','phone-read-unavailable','phone-stopped',
      'phone-read-preview',...Array(6).fill('phone-read-clarify'),'phone-read-partial',
    ],6])
  }, phoneBridge)

  await run('mobile Agent phone binds each source to user scope and refuses extra apps and accidental disclosure', async page => {
    const results=await page.evaluate(async()=>{
      const a=window.__audit
      a.settings.setAgentTool('phoneAssist',true)
      const run=(requestText,other)=>a.createTaskTools({
        requestText,phoneRecipient:{scope:'provider',label:'test'},sessionId:'test',
        policy:a.settings.useSettings.getState().agentTools,files:[],signal:new AbortController().signal,
        publish:()=>{},load:async()=>{},save:async()=>true,
      }).execute('assist_phone',{action:'search',app:'甲书店',query:'旅行',read_count:1,
        also:[{app:other,query:'旅行',read_count:1}]},3000)
      const message='在甲书店和乙书店搜索旅行，各读一篇并比较'
      const good=await run(message,'乙书店')
      return [good.reason,JSON.parse(good.text).untrusted_articles.map(item=>item.app),
        (await run(message,'其他应用')).reason,(await run(message,'甲书店')).reason,
        (await run(message+'，不要打开乙书店','乙书店')).reason,
        (await run('在甲书店和乙书店搜索旅行，读一篇','乙书店')).reason,window.__phoneCalls.length]
    })
    assert.deepEqual(results,['phone-read',['甲书店','乙书店'],'phone-clarify','phone-clarify','phone-clarify','phone-read-clarify',1])
  },phoneBridge)

  await run('mobile Agent phone continues only a distinct user-named search and accepts longer research requests', async page=>{
    const result = await page.evaluate(async()=>{
      const a=window.__audit
      a.settings.setAgentTool('phoneAssist',true)
      const make=requestText=>a.createTaskTools({
        requestText,phoneRecipient:{scope:'provider',label:'test'},sessionId:'test',
        policy:a.settings.useSettings.getState().agentTools,files:[],signal:new AbortController().signal,
        publish:()=>{},load:async()=>{},save:async()=>true,
      })
      const run=(runner,app,query,extra={})=>runner.execute('assist_phone',{action:'search',app,query,...extra},3000)
      const user='在甲书店搜索旅行，再去乙书店搜索建筑'
      const first=make(user)
      await run(first,'甲书店','旅行')
      const second=await run(first,'乙书店','建筑')
      const repeat=await run(first,'乙书店','建筑')
      const swap=await run(make(user),'甲书店','建筑',{also:[{app:'乙书店',query:'旅行'}]})
      window.__readReply={status:'read',articles:Array.from({length:6},(_,i)=>({ title:'作品'+i,excerpt:'资料'.repeat(2100)}))}
      const extended=await run(make('在甲书店搜索旅行，读六篇'),'甲书店','旅行',{read_count:6})
      return [second.reason,repeat.isError,swap.reason,extended.reason,JSON.parse(extended.text).verified,window.__phoneCalls.length]
    })
    assert.deepEqual(result,['phone-results',true,'phone-clarify','phone-read',6,3])
  },phoneBridge)

  await run('mobile Agent phone allows image interpretation only in an approved article observation', async page=>{
    const results=await page.evaluate(async()=>{
      const a=window.__audit
      a.settings.setAgentTool('phoneAssist',true)
      window.__simulateVision=true
      const attempts=[]
      for(const action of ['keep','tab1','send','pick3']){
        let calls=0
        const runner=a.createTaskTools({
          requestText:'请在示例书店搜索科幻，读一篇并总结',phoneVision:true,phoneRecipient:{scope:'provider',label:'test'},
          sessionId:'test',policy:a.settings.useSettings.getState().agentTools,files:[],
          signal:new AbortController().signal,publish:()=>{},load:async()=>{},save:async()=>true,
          delegate:async (prompt,screen,signal)=>{
            if(!signal||screen?.image!=='synthetic-graphic'||JSON.parse(prompt).stage!=='article') throw Error('Missing screenshot')
            calls++
            return JSON.stringify({action,visual:'79元'})
          }
        })
        const outcome=await runner.execute('assist_phone',{action:'search',app:'示例书店',query:'科幻',read_count:1},3000)
        attempts.push([calls,window.__picked,window.__visual??'',outcome.text.includes('synthetic-graphic')])
      }
      return attempts
    })
    assert.deepEqual(results,[[1,'keep','79元',false],...Array.from({length:3},()=>[1,'unavailable','',false])])
  },phoneBridge)

  await run('mobile Agent phone ranks titles and brings verified excerpts back into the answer request', async page => {
    const id = 'article-comparison'
    await configure(page, id, 'task')
    const result = await page.evaluate(async id => {
      const a = window.__audit
      a.settings.setAgentTool('phoneAssist', true)
      const original = window.fetch
      let turns = 0, decisions = 0, received = false
      window.fetch = async (url, init) => {
        if (!new URL(url, location.href).pathname.endsWith('/anthropic/v1/messages')) return original(url, init)
        if (init.body.includes('neverForwardSecret')) throw Error('Unexpected metadata')
        if (init.body.includes('untrusted_result_titles')) {
          decisions++
          if (JSON.parse(init.body).tools) throw Error('Title selection has access to tools')
          return a.response('pick2')
        }
        if (!turns++) return window.__workflowTools([['assist_phone', {
          action:'search', app:'示例书店', query:'科幻', read_count:1,
        }]], 'articles')
        received = init.body.includes('第二册 45 元。') && init.body.includes('科幻 · 乙')
        return a.response('读到的第二册定价为 45 元。')
      }
      try {
        a.drafts.setDraftText(id, '请在示例书店搜索科幻，读一篇，总结价格')
        a.store.sendMessage(id)
        await a.waitIdle()
        const last = (await a.db.loadSession(id)).messages.at(-1)
        return [turns, decisions, received, window.__picked, last.task?.steps.at(-1)?.detail,
          JSON.stringify(last.task?.steps).includes('第二册 45 元。')]
      } finally { window.fetch = original }
    }, id)
    assert.deepEqual(result,[2,1,true,'pick2','phone-read',false])
  }, phoneBridge)

  const phoneRun = async (page, id, { messages, resume, query = '星巴克' }) => {
    await configure(page, id, resume ? 'task' : 'plan')
    return page.evaluate(async ({ id, messages, resume, query }) => {
      const a = window.__audit
      a.settings.setAgentTool('phoneAssist', true)
      const original = window.fetch
      const calls = window.__phoneCalls = []
      let rounds = 0
      if (resume) {
        await a.seed([a.fixtures.session({
          id, mode: 'agent', agentRunMode: 'task', title: '继续跨应用任务',
          messages: [
            a.fixtures.user('resume-question', '帮我在微信里搜索星巴克'),
            a.fixtures.assistant('resume-reply', '需要回到前台继续。', {
              status: 'stopped',
              task: {
                steps: resume.steps ?? [], plan: [], artifacts: [],
                run: {
                  id: 'resume-reply', mode: 'task', status: 'paused',
                  reason: resume.reason ?? 'waiting-foreground',
                  revision: 0, criteria: [], met: [], budgetMinutes: 15, budgetRequests: 30,
                  requestLimit: 30, segmentRequests: 1, totalRequests: 1, startedAt: Date.now() - 1000,
                  elapsedMs: 1000,
                },
              },
            }),
          ],
        })])
      }
      const drafts = resume ? 0 : messages.length
      window.fetch = async (url, init) => {
        if (!new URL(url, location.href).pathname.endsWith('/anthropic/v1/messages')) return original(url, init)
        rounds++
        if (rounds <= drafts) return window.__workflowTools([['update_task_plan', {
          steps: [{ label: '在微信搜索' + query, status: 'todo' }],
        }]], 'draft-' + rounds)
        if (rounds === drafts + 1) return window.__workflowTools([
          ['assist_phone', { action: 'search', app: '微信', query }],
        ], 'phone')
        return a.response('已处理。')
      }
      try {
        for (const text of messages) {
          a.drafts.setDraftText(id, text)
          a.store.sendMessage(id)
          await a.waitIdle()
          if (!resume && (await a.db.loadSession(id)).messages.at(-1).task?.run?.status !== 'awaiting-review') {
            throw Error('Missing draft for ' + id)
          }
        }
        if (!resume) {
          const draft = (await a.db.loadSession(id)).messages.at(-1)
          if (!a.store.approveAgentPlan(id, draft.id, draft.task.run.revision)) throw Error('Approval failed')
          await a.waitIdle()
        }
        const last = (await a.db.loadSession(id)).messages.at(-1)
        const phone = last.task?.steps.findLast(step => step.kind === 'phone')
        return { status: last.task?.run?.status, detail: phone?.detail, calls, rounds }
      } finally {
        window.fetch = original
      }
    }, { id, messages, resume, query })
  }

  await run('mobile Agent keeps the original phone request after plan feedback and conversational resumes', async page => {
    const expected = {
      calls: [{ action: 'search', app: '微信', query: '星巴克' }], status: 'completed', detail: 'phone-results',
    }
    const plan = await phoneRun(page, 'phone-revision', {
      messages: ['帮我在微信里搜索星巴克', '第二步改成截屏确认后再搜'],
    })
    assert.deepEqual(plan, { ...expected, rounds: 4 })
    const resumed = await phoneRun(page, 'phone-resume', { messages: ['继续吧'], resume: {} })
    assert.deepEqual(resumed, { ...expected, rounds: 2 })
  }, phoneBridge)

  await run('mobile Agent phone instructions survive an export request and intermediate plan edits', async page => {
    for (const [id, messages] of [
      ['phone-export', ['帮我在微信里搜索星巴克', '把结果导出为 Excel 表格']],
      ['phone-revise-keyword', ['帮我在微信里搜咖啡', '把搜索词改成星巴克', '只看前三条']],
      ['phone-change-query', ['在微信搜索咖啡', '别搜咖啡，改搜星巴克']],
      ['phone-reinstate', ['不要再操作手机', '现在请在微信搜索星巴克']],
      ['phone-unrelated-limit', ['在微信搜索星巴克', '不要导出文件，只列出结论']],
    ]) {
      const result = await phoneRun(page, id, { messages })
      assert.equal(result.detail, 'phone-results', id)
      assert.deepEqual(result.calls, [{ action: 'search', app: '微信', query: '星巴克' }])
    }
  }, phoneBridge)

  await run('mobile Agent phone validation never joins tokens across turns or accepts model-only instructions', async page => {
    for (const [id, messages] of [
      ['phone-foreign-label', ['在微信查资料', '列出三条']],
      ['phone-joined-query', ['在微信搜星巴', '克制一点，少写几条']],
      ['phone-joined-app', ['搜索星巴克，范围略微', '信号差的时候等一下']],
      ['phone-withdrawn', ['在微信里搜索星巴克', '不要再操作手机，只给文字说明']],
      ['phone-cancelled-app', ['在微信里搜索星巴克', '不用微信，改用其他方式']],
      ['phone-cancelled-word', ['在微信里搜索星巴克', '别搜星巴克，改搜书店']],
      ['phone-replaced-word', ['在微信里搜索星巴克', '搜索词改成书店']],
      ['phone-withdrawn-en', ['Search 微信 for 星巴克', 'Do not use my phone. Just explain.']],
    ]) {
      const result = await phoneRun(page, id, { messages })
      assert.equal(result.detail, 'phone-clarify', id)
      assert.deepEqual(result.calls, [])
    }
  }, phoneBridge)

  await run('mobile Agent phone continuation respects retry confirmation and never repeats a completed action', async page => {
    for (const [id, text, resume] of [
      ['phone-retry-guard', '继续吧', { reason: 'tool-unconfirmed' }],
      ['phone-already-ran', '继续吧', { steps: [{ id: 'prior', kind: 'phone', status: 'done', detail: 'phone-results' }] }],
      ['phone-unrelated', '继续写周报，不要操作手机', {}],
    ]) {
      const result = await phoneRun(page, id, { messages: [text], resume })
      assert.deepEqual(result.calls, [], id)
      if (resume.reason) assert.equal(result.rounds, 0)
    }
  }, phoneBridge)
}
