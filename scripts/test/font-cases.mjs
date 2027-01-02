import assert from 'node:assert/strict'

export const runFontCases = async (run) => {
  await run('zoomed context panels stay inside mobile and desktop windows', async (page) => {
    const anchor = page.getByTestId('context-usage')
    const panel = page.getByTestId('option-panel')
    for (const width of [390, 1366]) {
      await page.setViewportSize({ width, height: 844 })
      for (const scale of [0.85, 1.25]) {
        await page.evaluate((value) => window.__audit.settings.setFontScale(value), scale)
        await anchor.click()
        await panel.waitFor()
        await page.waitForFunction((value) => {
          const overlay = document.querySelector('[data-testid="option-panel"]')
          return Number(getComputedStyle(overlay).zoom) === value && overlay.style.left !== ''
        }, scale)
        const geometry = await panel.evaluate((node) => ({
          width: node.offsetWidth,
          rect: node.getBoundingClientRect().toJSON(),
        }))
        const trigger = await anchor.boundingBox()
        assert.ok(Math.abs(geometry.rect.width - geometry.width * scale) <= 2)
        assert.ok(geometry.rect.left >= 0 && geometry.rect.right <= width + 1)
        assert.ok(geometry.rect.top >= 0 && geometry.rect.bottom <= trigger.y + 2)
        await page.keyboard.press('Escape')
        await panel.waitFor({ state: 'detached' })
      }
    }
  })

  await run(
    'font setting covers app text, form controls, code, formula labels and Mermaid and persists',
    async (page) => {
      await page.evaluate(async () => {
        const a = window.__audit
        const f = a.fixtures
        const message = [
          '# 中文排版 Proof',
          '',
          '中英文链接 [字号表](https://example.test) 和 $\\text{中文说明}+x+\\frac{1}{2}$。',
          '',
          '| 标题 | 数值 |',
          '| --- | --- |',
          '| 正文 | 123 |',
          '',
          '```txt',
          'sample 中文',
          '```',
          '',
          '```mermaid',
          'flowchart TD',
          '  A[节点文字] --> B[Text label]',
          '```',
        ].join('\n')
        await a.seed([
          f.session({
            id: 'font-proof',
            title: '字体验收',
            messages: [f.user('q', '请核对字体'), f.assistant('r', message)],
          }),
        ])
      })
      const heading = page.getByRole('heading', { name: '中文排版 Proof', exact: true })
      const figure = page.locator('.md-mermaid-diagram svg')
      const formulaLabel = page.locator('.katex .text').filter({ hasText: '中文说明' }).first()
      const codeBlock = page.locator('.md-code-block pre').first()
      const textSamples = [
        heading,
        page.locator('[data-testid="chat-header"]').getByText('字体验收'),
        page.locator('.ds-markdown a').filter({ hasText: '字号表' }),
        page.getByRole('cell', { name: '123' }),
        formulaLabel,
        figure.getByText('节点文字', { exact: true }),
        page.locator('[data-testid="chat-composer"] textarea'),
      ]
      const face = (target) => target.evaluate((node) => getComputedStyle(node).fontFamily)
      const expectApp = async (target) => assert.match(await face(target), /MiSans/)
      const expectSystem = async (target) => assert.match(await face(target), /^system-ui\b/)
      const expectCodeSystem = async (target) => {
        const family = await face(target)
        assert.match(family, /\bmonospace\b/)
        assert.match(family, /\bsystem-ui\b/)
        assert.doesNotMatch(family, /MiSans/)
      }
      const expectCodeApp = async (target) => {
        const family = await face(target)
        assert.match(family, /\bmonospace\b/)
        assert.match(family, /MiSans/)
      }
      await figure.waitFor()
      for (const item of textSamples) await expectSystem(item)
      await expectCodeSystem(codeBlock)
      await page.evaluate(() => document.fonts.ready.then(() => {}))
      const devtools = await page.context().newCDPSession(page)
      await devtools.send('DOM.enable')
      await devtools.send('CSS.enable')
      const renderedFamilies = async () => {
        const { root } = await devtools.send('DOM.getDocument')
        const { nodeId } = await devtools.send('DOM.querySelector', {
          nodeId: root.nodeId,
          selector: '.ds-markdown h1',
        })
        const { fonts } = await devtools.send('CSS.getPlatformFontsForNode', { nodeId })
        return fonts.filter(({ glyphCount }) => glyphCount > 0)
      }
      const initialFonts = await renderedFamilies()
      assert.ok(
        initialFonts.length > 0 &&
          initialFonts.every(
            ({ isCustomFont }) => !isCustomFont
          )
      )

      const drawn = await figure.getAttribute('id')
      await page.evaluate(() => window.__audit.settingsDialog.openSettings('appearance'))
      const choice = page.getByRole('button', { name: '字体选择', exact: true })
      await expectSystem(choice)
      await choice.click()
      const miSans = page.getByRole('option', { name: 'MiSans', exact: true })
      const systemFont = page.getByRole('option', { name: '系统字体（默认）', exact: true })
      assert.equal(await systemFont.getAttribute('aria-selected'), 'true')
      await miSans.click()
      assert.match(await choice.textContent(), /MiSans/)
      await expectApp(choice)
      await page.evaluate(() => window.__audit.settingsDialog.closeSettings())
      await page.waitForFunction((drawn) => {
        const svg = document.querySelector('.md-mermaid-diagram svg')
        return svg && svg.id !== drawn
      }, drawn)
      for (const item of textSamples) await expectApp(item)
      await expectCodeApp(codeBlock)
      assert.match(await face(page.locator('.katex .mathnormal').last()), /KaTeX/)
      await page.evaluate(() => document.fonts.ready.then(() => {}))
      assert.ok((await renderedFamilies()).every(({ isCustomFont, familyName }) => isCustomFont && familyName.includes('MiSans')))
      await devtools.detach()
      await page.reload()
      await page.waitForFunction(() => !document.documentElement.hasAttribute('data-fs-system-font'))
      await expectApp(heading)
      await page.evaluate(() => window.__audit.settingsDialog.openSettings('appearance'))
      await choice.click()
      assert.equal(await miSans.getAttribute('aria-selected'), 'true')
      await systemFont.click()
      assert.match(await choice.textContent(), /系统字体/)
      await expectSystem(choice)
      assert.equal(await page.evaluate(() => localStorage.getItem('freeseek:font-family')), 'system')
    },
    (context) => context.addInitScript(() => localStorage.setItem('freeseek:use-system-font', 'false'))
  )

  await run(
    'startup fallback reads the system font choice even if the main script cannot load',
    async (page) => {
      await page.locator('#fs-startup-failure').waitFor({ state: 'visible', timeout: 12000 })
      assert.equal(await page.locator('html').getAttribute('data-fs-system-font'), '')
      assert.match(
        await page
          .locator('#fs-startup-title')
          .evaluate((node) => getComputedStyle(node).fontFamily),
        /^system-ui\b/
      )
    },
    async (context) => {
      await context.addInitScript(() => localStorage.setItem('freeseek:use-system-font', 'false'))
      await context.route('**/static/js/main.*.js', (route) => route.abort())
    },
    false
  )
  await run(
    'iPhone uses the system font by default and skips the 14 MB webfont',
    async (page) => {
      const origin = new URL(page.url()).origin
      const browser = page.context().browser()
      const ua =
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Mobile/15E148 Safari/604.1'
      const ios = await browser.newContext({
        userAgent: ua,
        locale: 'zh-CN',
        viewport: { width: 390, height: 844 },
      })
      try {
        const phone = await ios.newPage()
        const fonts = []
        phone.on('request', (request) => {
          if (/MiSans.*\.woff2$/i.test(request.url())) {
            fonts.push(request.url())
          }
        })
        await phone.goto(`${origin}/?e2e=1`)
        await phone.waitForFunction(
          () => window.__audit?.store.useChatStore.getState().ready,
          null,
          { timeout: 30000 }
        )
        // 字体是懒加载的，给足时间发起请求再断言「一个都没下」
        await phone.waitForTimeout(2000)
        assert.equal(
          await phone.evaluate(() => document.documentElement.hasAttribute('data-fs-system-font')),
          true
        )
        assert.deepEqual(fonts, [], 'iPhone must not download the MiSans webfont by default')
      } finally {
        await ios.close()
      }
    }
  )
}
