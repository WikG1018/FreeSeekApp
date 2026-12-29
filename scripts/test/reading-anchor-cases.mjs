import assert from 'node:assert/strict'

export const runReadingAnchorCases = async (run) => {
  await run('reading anchor keeps the first extra Agent file visible when expanding a long list', async page => {
    await page.setViewportSize({ width: 360, height: 678 })
    await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures
      a.settings.setFontScale(1.25)
      const artifacts = Array.from({ length: 17 }, (_, i) => ({
        id: 'file-' + i, name: '第' + (i + 1) + '段.txt', size: 1, mimeType: 'text/plain', serverId: null,
      }))
      await a.seed([f.session({ id: 'outputs', mode: 'agent', messages: [
        f.user('u', '把行程拆成小段。'),
        f.assistant('a', '整理好了。', { task: { steps: [], artifacts, plan: [] } }),
      ] })])
    })
    const more = page.getByRole('button', { name: '查看其余 15 个文件' })
    await more.waitFor()
    await more.evaluate(button => {
      button.addEventListener('click', () => {
        window.__extraFilesTop = button.getBoundingClientRect().top
      }, { capture: true, once: true })
    })
    await more.click()
    const top = await page.evaluate(() => window.__extraFilesTop)
    const fold = page.getByRole('button', { name: '收起文件' })
    await fold.evaluate(b => Promise.allSettled(document.getElementById(b.getAttribute('aria-controls'))
      .getAnimations().map(a => a.finished)))
    const third = await page.getByTestId('task-output').nth(2).boundingBox()
    const dock = await page.getByTestId('chat-dock').boundingBox()
    const current = (await fold.boundingBox()).y
    assert.ok(Math.abs(current - top) < 2, JSON.stringify({ current, top, third }))
    assert.ok(third.y > top && third.y + third.height <= dock.y + 1, JSON.stringify({ top, third, dock }))
    await fold.click()
    await page.getByTestId('task-output').nth(2).waitFor({ state: 'detached' })
  })

  for (const agent of [false, true]) {
    await run('reading anchor stays on the historical ' + (agent ? 'Agent trace' : 'thought') + ' toggle', async (page) => {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.evaluate(async (agent) => {
        const a = window.__audit, f = a.fixtures
        a.settings.setFontScale(1.25)
        const detail = '沿着河边走到小桥。\n\n'.repeat(45)
        const thought = { type: 'thinking', thinking: detail, startedAt: 1000, endedAt: 4000 }
        await a.seed([f.session({
          ...(agent && { mode: 'agent' }),
          messages: [
            f.user('before', '介绍一下周围的环境。'),
            f.assistant('history', '河边有一片树林。\n\n'.repeat(15), { createdAt: 1 }),
            f.user('q', '安排一段散步路线。'),
            f.assistant('a', '', {
              createdAt: 1,
              blocks: [
                ...(agent ? [{ type: 'text', text: detail }] : []),
                thought,
                { type: 'text', text: '可以从河边出发。' },
              ],
            }),
          ],
        })])
      }, agent)
      const toggle = agent ? page.getByTestId('agent-trace-toggle') : page.locator('[data-thought-state="settled"]')
      const samples = await toggle.evaluate(async (button) => {
        await document.fonts.ready
        const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
        await frame()
        const top = () => button.getBoundingClientRect().top
        const positions = [top()]
        button.click()
        await Promise.resolve()
        const body = document.getElementById(button.getAttribute('aria-controls'))
        // Activity now opens into compact rows. Expand the long note to exercise the same large resize.
        const note = body.querySelector('[data-kind="text"] > button')
        if (note) {
          note.click()
          await Promise.resolve()
        }
        const panel = body.closest('[data-testid="agent-trace"]') ? body.parentElement : body
        do {
          await frame()
          positions.push(top())
        } while ((panel.getAnimations().length || note?.parentElement.querySelector('[id]')?.getAnimations().length) && positions.length < 90)
        await frame()
        positions.push(top())
        return { positions, height: panel.offsetHeight, expanded: button.getAttribute('aria-expanded') }
      })
      assert.equal(samples.expanded, 'true')
      assert.ok(samples.height > 300 && samples.positions[0] > 0, JSON.stringify(samples))
      assert.ok(Math.max(...samples.positions) - Math.min(...samples.positions) < 2, JSON.stringify(samples))
      await page.getByRole('button', { name: '回到底部', exact: true }).waitFor()
      await toggle.click()
      await page.getByRole('button', { name: '回到底部', exact: true }).waitFor({ state: 'hidden' })
    })
  }

  await run('reading anchor preserves the version switcher at both zoom limits', async (page) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures
      const branch = (id, count) => [
        f.assistant(id, '一段散步路线。\n\n'.repeat(count), { createdAt: 1 }),
        f.user('q-' + id, '下一站呢？'),
        f.assistant('a-' + id, '继续沿着河岸走。\n\n'.repeat(12), { createdAt: 1 }),
      ]
      const first = f.session({ messages: [f.user('q', '规划路线。'), ...branch('short', 20)] })
      const branches = a.branches.appendBranch(first, 'q', branch('long', 90))
      await a.seed([a.branches.selectVersion(branches, 'short')])
    })
    for (const [scale, label] of [[1.25, '下一个版本'], [0.85, '上一个版本']]) {
      await page.evaluate(scale => window.__audit.settings.setFontScale(scale), scale)
      await page.waitForFunction(scale => Number(document.documentElement.style.getPropertyValue('--fs-ui-scale')) === scale, scale)
      const switcher = page.locator('[data-message-version]')
      const before = await switcher.evaluate(async (node) => {
        await document.fonts.ready
        node.scrollIntoView({ block: 'center', behavior: 'instant' })
        await new Promise(resolve => requestAnimationFrame(resolve))
        return node.getBoundingClientRect().top
      })
      await switcher.getByRole('button', { name: label, exact: true }).click()
      const next = page.locator('[data-message-version="' + (scale > 1 ? 'long' : 'short') + '"]')
      const after = await next.evaluate(node => node.getBoundingClientRect().top)
      assert.ok(Math.abs(after - before) < 2, JSON.stringify({ scale, before, after }))
    }
  })

  for (const collapsed of [false, true]) {
    const kind = collapsed ? 'collapsed' : 'stopped'
    await run('reading anchor follows the appended tail when continuing a ' + kind + ' long answer', async (page) => {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.evaluate(async (collapsed) => {
        const a = window.__audit, f = a.fixtures
        const story = collapsed ? '远处亮着灯。'.repeat(2800) : '路边的灯亮了。\n\n'.repeat(72)
        a.settings.setApiKey('fixture')
        await a.seed([f.session({ messages: [
          f.user('q', '继续写这个故事。'),
          f.assistant('a', story + '\n\n原文末尾。', { status: 'stopped', createdAt: 1 }),
        ] })])
        const fetcher = window.fetch
        window.fetch = (url, init) => String(url).endsWith('/messages')
          ? new Promise(resolve => {
            window.__finishContinuation = () => resolve(a.response('\n\n继续向前走。\n\n稻田出现在眼前。'))
          })
          : fetcher(url, init)
      }, collapsed)
      const scroll = page.getByTestId('message-scroll')
      const gap = () => scroll.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)
      const last = scroll.getByText('原文末尾。', { exact: true })
      if (collapsed) await page.getByRole('button', { name: /展开全文/ }).waitFor()
      await page.getByRole('button', { name: '继续生成', exact: true }).click()
      await page.waitForFunction(() => !!window.__finishContinuation)
      await last.waitFor()
      await scroll.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      assert.ok(await gap() < 2)
      await page.evaluate(() => window.__finishContinuation())
      const tail = scroll.getByText('稻田出现在眼前。', { exact: true })
      await tail.waitFor()
      await page.waitForFunction(() => {
        const footer = document.querySelector('[data-testid="reply-footer"]')?.parentElement
        return footer && !footer.inert && !footer.hasAttribute('data-reveal-pending')
      })
      assert.ok(await gap() < 2)
      assert.ok(await tail.evaluate(node =>
        node.getBoundingClientRect().bottom < document.querySelector('[data-testid="chat-dock"]').getBoundingClientRect().top))
    })
  }
}
