import assert from 'node:assert/strict'

export const runThemeCases = async ({ run }) => {
  await run('returning users see the theme preview once and can go directly to appearance', async (page) => {
    await page.setViewportSize({ width: 320, height: 660 })
    const dialog = page.getByRole('dialog', { name: '试试三款新主题', exact: true })
    await dialog.waitFor()
    assert.deepEqual(await dialog.locator('li').allTextContents(), ['晨雾陶土', '暮色暖陶', '萤夜苔绿'])
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth))
    assert.equal(await dialog.getByRole('button').count(), 2)
    assert.equal(await page.locator('body').getAttribute('data-fs-theme'), 'dusk')
    await dialog.getByRole('button', { name: '去选主题' }).click()
    await page.locator('[data-settings-page="appearance"]').waitFor()
    const font = page.getByRole('button', { name: '字体选择' })
    await font.click()
    assert.equal(await page.getByRole('option', { name: '系统字体（默认）' }).getAttribute('aria-selected'), 'true')
    await page.getByRole('option', { name: 'MiSans' }).click()
    await page.reload()
    await page.locator('#fs-startup').waitFor({ state: 'hidden' })
    assert.equal(await dialog.count(), 0)
    assert.equal(await page.locator('html').getAttribute('data-fs-system-font'), null)
    assert.equal(await page.evaluate(() => localStorage.getItem('freeseek:theme-intro-seen')), '1')
  }, context => context.addInitScript(() => {
    localStorage.setItem('freeseek:notice-version', '1')
    localStorage.setItem('freeseek:author-note-seen', '1')
    localStorage.setItem('freeseek:role-voice-intro-seen', '1')
    localStorage.setItem('freeseek:use-system-font', 'false')
    localStorage.setItem('freeseek:fs-theme', 'dusk')
  }))

  await run('fresh installs skip the theme preview, while a multi-release upgrade gets one intro per launch', async (page) => {
    const theme = page.getByRole('dialog', { name: '试试三款新主题' })
    const voice = page.getByRole('dialog', { name: '让故事里的角色开口' })
    await page.waitForFunction(() => localStorage.getItem('freeseek:theme-intro-seen') === '1')
    assert.equal(await theme.count(), 0)
    await page.reload()
    await page.locator('#fs-startup').waitFor({ state: 'hidden' })
    assert.equal(await theme.count(), 0)
    await page.evaluate(() => {
      localStorage.removeItem('freeseek:theme-intro-seen')
      localStorage.removeItem('freeseek:role-voice-intro-seen')
      localStorage.setItem('freeseek:onboarded', '1')
      localStorage.setItem('freeseek:notice-version', '1')
    })
    await page.reload()
    await theme.getByRole('button', { name: '知道了' }).click()
    await theme.waitFor({ state: 'detached' })
    assert.equal(await voice.count(), 0)
    assert.equal(await page.evaluate(() => localStorage.getItem('freeseek:role-voice-intro-seen')), null)
    await page.reload()
    await voice.waitFor()
    assert.equal(await theme.count(), 0)
  })

  await run('expanded reply metrics use the active palette without changing the figures', async (page) => {
    await page.setViewportSize({ width: 320, height: 740 })
    await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures
      const usage = a.normalizeProviderUsage({ prompt_tokens: 2400, completion_tokens: 840,
        prompt_tokens_details: { cached_tokens: 1200 } }, 'openai')
      await a.seed([f.session({ id: 'theme-usage', messages: [f.user('u', '查看用量'),
        f.assistant('a', '这次的用量如下。', { model: 'deepseek-flash', usage,
          timing: { elapsedMs: 18000, generation: { elapsedMs: 14000, tokens: 840 } } })] })])
    })
    const toggle = page.getByRole('button', { name: /本轮回复详情/ })
    await toggle.click()
    const region = page.getByRole('region', { name: '本轮回复详情' })
    await region.getByText('50%', { exact: true }).waitFor()
    const figures = await region.textContent()
    const surfaces = new Set()
    for (const [style, mode] of [['classic','light'], ['classic','dark'], ['dawn','light'], ['dawn','dark'], ['dusk','light'], ['firefly','light']]) {
      await page.evaluate(([s,m]) => { window.__audit.settings.setFsTheme(s); window.__audit.settings.setThemePreference(m) }, [style, mode])
      await page.waitForFunction(s => document.body.dataset.fsTheme === s, style)
      const facts = await region.evaluate(el => {
        const expected = (token) => {
          const probe = document.createElement('span')
          probe.style.color = 'var(' + token + ')'
          el.append(probe)
          const actual = getComputedStyle(probe).color
          probe.remove()
          return actual
        }
        const track = el.querySelector('[aria-hidden="true"] > span').parentElement
        return [ [getComputedStyle(el).backgroundColor, expected('--fs-accent-wash')],
          [getComputedStyle(el.querySelector('dd')).color, expected('--dsw-alias-label-primary')],
          [getComputedStyle(el.querySelectorAll('dd')[1]).color, expected('--fs-accent-text')],
          [getComputedStyle(track).backgroundColor, expected('--fs-accent-line')],
          [getComputedStyle(track.firstElementChild).backgroundColor, expected('--fs-brand-ink')] ]
      })
      for (const [actual, expected] of facts) assert.equal(actual, expected, style + ' / ' + mode)
      surfaces.add(facts[0][0])
      assert.equal(await region.textContent(), figures)
    }
    assert.equal(surfaces.size, 6)
    await toggle.click()
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  })
  await run(
    'theme style preserves classic blue and exposes the effective light or dark mode',
    async (page) => {
      const result = await page.evaluate(async () => {
        const wait = (ms = 300) => new Promise((resolve) => setTimeout(resolve, ms))
        const s = window.__audit.settings
        const read = () => {
          const cs = getComputedStyle(document.body)
          return {
            fsTheme: s.useSettings.getState().fsTheme,
            fsAttr: document.body.getAttribute('data-fs-theme'),
            darkAttr: document.body.getAttribute('data-ds-dark-theme'),
            darkClass: document.body.classList.contains('dark'),
            lightClass: document.body.classList.contains('light'),
            colorScheme: document.documentElement.style.colorScheme,
            bodyBg: cs.backgroundColor,
            bodyColor: cs.color,
          }
        }
        const steps = { initial: read() }
        s.setFsTheme('dusk')
        await wait()
        steps.dusk = read()
        s.setFsTheme('firefly')
        await wait()
        steps.firefly = read()
        // 晨雾陶土同时支持深浅切换。
        s.setFsTheme('dawn')
        s.setThemePreference('dark')
        await wait()
        steps.dawnDark = read()
        s.setThemePreference('light')
        await wait()
        steps.dawnLight = read()
        s.setThemePreference('system')
        await wait()
        return steps
      })
      assert.equal(result.initial.fsTheme, 'classic')
      assert.equal(result.initial.fsAttr, 'classic')
      assert.equal(result.dusk.fsAttr, 'dusk')
      assert.equal(result.dusk.darkAttr, 'dark')
      assert.equal(result.dusk.darkClass, true)
      assert.equal(result.dusk.lightClass, false)
      assert.equal(result.dusk.colorScheme, 'dark')
      assert.equal(result.firefly.fsAttr, 'firefly')
      assert.equal(result.firefly.darkAttr, 'dark')
      assert.equal(result.firefly.colorScheme, 'dark')
      // 回到默认主题：深浅切换完全恢复
      assert.equal(result.dawnDark.fsAttr, 'dawn')
      assert.equal(result.dawnDark.darkAttr, 'dark')
      assert.equal(result.dawnDark.darkClass, true)
      assert.equal(result.dawnDark.colorScheme, 'dark')
      assert.equal(result.dawnLight.darkAttr, null)
      assert.equal(result.dawnLight.lightClass, true)
      assert.equal(result.dawnLight.colorScheme, 'light')
      // ⚠️ dawn 主题必须保留深浅切换：theme-fs.css 后加载会覆盖 theme.css 的深色规则，
      // 所以 dawn 的深色变体必须单独声明（body[data-fs-theme='dawn'][data-ds-dark-theme='dark']）。
      // 只断言属性不够——要确认实际背景真的变了。
      assert.notEqual(
        result.dawnDark.bodyBg,
        result.dawnLight.bodyBg,
        '晨雾陶土的深色模式必须真的改变背景色'
      )
      assert.notEqual(
        result.dawnDark.bodyColor,
        result.dawnLight.bodyColor,
        '晨雾陶土的深色模式必须真的改变文字色'
      )
    }
  )

  await run('open dashboards and a rendered diagram update when switching between two dark palettes', async (page) => {
    await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures
      a.settings.setShowUsage(true)
      a.settings.setFsTheme('dusk')
      const usage = a.normalizeProviderUsage({ prompt_tokens: 100, completion_tokens: 30 }, 'openai')
      await a.seed([f.session({ id: 'graph-theme', messages: [f.user('q', '画流程图'),
        f.assistant('a', ['```mermaid', 'flowchart LR', ' A[春天] --> B[夏天]', '```'].join('\n'), { model: 'deepseek-flash', usage })] })])
    })
    const matches = (selector, property, token) => page.waitForFunction(([selector, property, token]) => {
      const node = document.querySelector(selector)
      if (!node) return false
      const probe = document.createElement('span')
      probe.style.color = 'var(' + token + ')'
      document.body.append(probe)
      const expected = getComputedStyle(probe).color
      probe.remove()
      return getComputedStyle(node)[property] === expected
    }, [selector, property, token])
    const graphNode = '.md-mermaid-diagram g.node rect'
    await matches(graphNode, 'fill', '--fs-accent-wash')
    await page.evaluate(() => window.__audit.settings.setFsTheme('firefly'))
    await matches(graphNode, 'fill', '--fs-accent-wash')
    for (const [id, selector, property, token] of [
      ['screenTime', '[data-testid="screen-time-today"]', 'color', '--fs-accent-text'],
      ['usage', '[data-settings-page="usage"] [class^="hero-"]', 'backgroundColor', '--fs-accent-wash'],
      ['usageModels', '[data-settings-page="usageModels"] [class^="track-"] > span', 'backgroundColor', '--fs-brand-ink'],
    ]) {
      await page.evaluate(id => window.__audit.settingsDialog.openSettings(id), id)
      await matches(selector, property, token)
      await page.evaluate(() => window.__audit.settings.setFsTheme('dusk'))
      await matches(selector, property, token)
      await page.evaluate(() => window.__audit.settings.setFsTheme('firefly'))
    }
  })

  await run(
    'theme style survives reload and falls back to classic for unknown values',
    async (page) => {
      await page.evaluate(() => window.__audit.settings.setFsTheme('firefly'))
      await page.waitForTimeout(300)
      await page.reload()
      await page.waitForFunction(() => window.__audit?.store.useChatStore.getState().ready)
      assert.equal(
        await page.evaluate(() => window.__audit.settings.useSettings.getState().fsTheme),
        'firefly'
      )
      assert.equal(await page.evaluate(() => document.body.getAttribute('data-fs-theme')), 'firefly')
      // 损坏的持久化值不能让界面失去配色
      await page.evaluate(() => localStorage.setItem('freeseek:fs-theme', 'not-a-theme'))
      await page.reload()
      await page.waitForFunction(() => window.__audit?.store.useChatStore.getState().ready)
      assert.equal(
        await page.evaluate(() => window.__audit.settings.useSettings.getState().fsTheme),
        'classic'
      )
      assert.equal(await page.evaluate(() => document.body.getAttribute('data-fs-theme')), 'classic')
    }
  )

  await run(
    'theme style keeps text, buttons and links readable in all additional palettes',
    async (page) => {
      const ratios = await page.evaluate(async () => {
        const wait = (ms = 300) => new Promise((resolve) => setTimeout(resolve, ms))
        const parse = (value) => {
          const rgb = value.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/)
          if (rgb) return [+rgb[1], +rgb[2], +rgb[3]]
          const hex = value.match(/^#([0-9a-f]{6})$/i)
          if (hex) {
            const n = parseInt(hex[1], 16)
            return [n >> 16, (n >> 8) & 255, n & 255]
          }
          return null
        }
        const luminance = (value) => {
          const parts = parse(value)
          if (!parts) return null
          const [r, g, b] = parts.map((n) => {
            const c = n / 255
            return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
          })
          return 0.2126 * r + 0.7152 * g + 0.0722 * b
        }
        const ratio = (a, b) => {
          const l1 = luminance(a)
          const l2 = luminance(b)
          if (l1 === null || l2 === null) return null
          const hi = Math.max(l1, l2)
          const lo = Math.min(l1, l2)
          return (hi + 0.05) / (lo + 0.05)
        }
        const s = window.__audit.settings
        const out = {}
        for (const [theme, mode] of [['dawn', 'light'], ['dawn', 'dark'], ['dusk', 'dark'], ['firefly', 'dark']]) {
          s.setThemePreference(mode)
          s.setFsTheme(theme)
          await wait()
          const cs = getComputedStyle(document.body)
          const get = (name) => cs.getPropertyValue(name).trim()
          out[`${theme}-${mode}`] = {
            primary: ratio(get('--dsw-alias-label-primary'), get('--dsw-alias-bg-base')),
            secondary: ratio(get('--dsw-alias-label-secondary'), get('--dsw-alias-bg-base')),
            tertiary: ratio(get('--dsw-alias-label-tertiary'), get('--dsw-alias-bg-base')),
            bubble: ratio(get('--dsw-alias-label-primary'), get('--dsw-specific-bubble')),
            primaryButton: ratio(get('--dsw-alias-label-primary-foreground'), get('--dsw-alias-button-primary-fill')),
            accentButton: ratio(get('--fs-on-accent'), get('--fs-accent-fill')),
            brandLink: ratio(get('--fs-brand-ink'), get('--dsw-alias-bg-base')),
            accentText: ratio(get('--dsw-alias-brand-text'), get('--dsw-alias-bg-base')),
          }
        }
        s.setFsTheme('dawn')
        return out
      })
      for (const [theme, r] of Object.entries(ratios)) {
        assert.ok(r.primary >= 4.5, `${theme} 主文字对比度 ${r.primary?.toFixed(2)} 低于 4.5`)
        assert.ok(r.secondary >= 4.5, `${theme} 次文字对比度 ${r.secondary?.toFixed(2)} 低于 4.5`)
        assert.ok(r.tertiary >= 4.5, `${theme} 三级文字对比度 ${r.tertiary?.toFixed(2)} 低于 4.5`)
        for (const token of ['primaryButton', 'accentButton', 'brandLink']) {
          assert.ok(r[token] >= 4.5, `${theme} ${token} 对比度 ${r[token]?.toFixed(2)} 低于 4.5`)
        }
        assert.ok(r.bubble >= 4.5, `${theme} 气泡文字对比度 ${r.bubble?.toFixed(2)} 低于 4.5`)
        assert.ok(r.accentText >= 4.5, `${theme} 强调文字对比度 ${r.accentText?.toFixed(2)} 低于 4.5`)
      }
    }
  )

  await run(
    'theme style applies its own accent and shape tokens',
    async (page) => {
      const values = await page.evaluate(async () => {
        const wait = (ms = 300) => new Promise((resolve) => setTimeout(resolve, ms))
        const s = window.__audit.settings
        const out = {}
        for (const theme of ['dawn', 'dusk', 'firefly']) {
          s.setFsTheme(theme)
          await wait()
          const cs = getComputedStyle(document.body)
          out[theme] = {
            accent: cs.getPropertyValue('--fs-accent-fill').trim(),
            // 派生 token 必须跟着主题走：global.css 在 :root 上把 --fs-brand-ink 写成
            // var(--fs-accent-fill)，只改 body 的源变量不会让 :root 的派生值更新，
            // 所以主题块必须显式声明它们，否则链接与选中项会停留在默认主题的颜色。
            brandInk: cs.getPropertyValue('--fs-brand-ink').trim(),
            brand: cs.getPropertyValue('--fs-brand').trim(),
            brandSoft: cs.getPropertyValue('--fs-brand-soft').trim(),
            canvas: cs.getPropertyValue('--fs-settings-canvas').trim(),
            shapeBtn: cs.getPropertyValue('--fs-shape-btn').trim(),
            pressY: cs.getPropertyValue('--fs-btn-press-y').trim(),
            firefly: cs.getPropertyValue('--fs-isle-firefly').trim(),
          }
        }
        s.setFsTheme('dawn')
        return out
      })
      assert.equal(values.dawn.accent, '#c8613a')
      assert.equal(values.dusk.accent, '#e88a5a')
      assert.equal(values.firefly.accent, '#d9d36a')
      // 派生品牌 token 必须与本主题的源 token 一致（防止 CSS 变量定义处求值的陷阱）
      const brandSoftByTheme = { dawn: '#f7e7dd', dusk: '#3d2c2a', firefly: '#232b1e' }
      for (const theme of ['dawn', 'dusk', 'firefly']) {
        assert.equal(values[theme].brandInk, theme === 'dawn' ? '#994524' : values[theme].accent, `${theme} --fs-brand-ink 应跟随强调色`)
        assert.equal(values[theme].brand, values[theme].accent, `${theme} --fs-brand 应跟随强调色`)
        assert.equal(values[theme].brandSoft, brandSoftByTheme[theme], `${theme} --fs-brand-soft 应跟随强调淡底`)
      }
      assert.equal(values.dawn.canvas, '#f6f1ea')
      assert.equal(values.dusk.canvas, '#2a2226')
      assert.equal(values.firefly.canvas, '#131a17')
      // 三套主题的形状语言各不相同
      assert.equal(new Set([values.dawn.shapeBtn, values.dusk.shapeBtn, values.firefly.shapeBtn]).size, 3)
      // 萤火虫只在萤夜苔绿出现
      assert.equal(values.dawn.firefly, 'none')
      assert.equal(values.dusk.firefly, 'none')
      assert.equal(values.firefly.firefly, 'block')
      for (const theme of ['dawn', 'dusk', 'firefly']) {
        assert.equal(values[theme].pressY, '2px', `${theme} 应有黏土压感位移`)
      }
    }
  )

  await run(
    'appearance page lets users choose four styles, preserving their preferred mode and illustration setting',
    async (page) => {
      await page.evaluate(() => window.__audit.settingsDialog.openSettings('appearance'))
      const appearance = page.getByRole('radiogroup', { name: '外观', exact: true })
      const stylesGroup = page.getByRole('radiogroup', { name: '主题风格', exact: true })
      const art = page.getByRole('switch', { name: '欢迎页背景插画' })
      const choose = async (name) => {
        assert.equal(await stylesGroup.getByRole('radio').count(), 4)
        await stylesGroup.getByRole('radio', { name, exact: true }).click()
      }
      await appearance.waitFor()
      assert.equal(await appearance.getByRole('radio').count(), 3)
      assert.equal(await art.count(), 0)
      await appearance.getByRole('radio', { name: '浅色' }).check()
      await choose('暮色暖陶')
      await page.getByText('此主题使用深色外观。').waitFor()
      assert.equal(await appearance.count(), 0)
      await art.click()
      await choose('经典蓝（默认）')
      assert.equal(await appearance.getByRole('radio', { name: '浅色' }).isChecked(), true)
      assert.equal(await art.count(), 0)
      await choose('晨雾陶土')
      assert.equal(await art.getAttribute('aria-checked'), 'false')
      assert.equal(await appearance.getByRole('radio', { name: '浅色' }).isChecked(), true)
      await page.evaluate(() => {
        const setItem = Storage.prototype.setItem
        Storage.prototype.setItem = function (key, value) {
          if (key === 'freeseek:fs-theme') {
            Storage.prototype.setItem = setItem
            throw new DOMException('Cannot persist appearance', 'QuotaExceededError')
          }
          return setItem.call(this, key, value)
        }
      })
      await choose('萤夜苔绿')
      await page.getByRole('alert').filter({ hasText: '外观设置未能保存' }).waitFor()
      assert.equal(await page.locator('body').getAttribute('data-fs-theme'), 'dawn')
      await choose('萤夜苔绿')
      assert.equal(await page.locator('body').getAttribute('data-fs-theme'), 'firefly')
      assert.equal(await page.getByRole('alert').filter({ hasText: '外观设置未能保存' }).count(), 0)
      await page.evaluate(() => window.__audit.settingsDialog.openSettings('home'))
      await page.getByRole('button', { name: /外观与语言.*萤夜苔绿/ }).waitFor()
    }
  )

  await run('startup theme and font match the saved selection before the app loads', async (page) => {
    await page.route('**/static/js/main.*.js', (route) => route.abort())
    for (const [saved, pref, font, style, mode, background] of [
      [null, 'light', null, 'classic', 'light', '#ffffff'],
      ['invalid', 'dark', 'invalid', 'classic', 'dark', '#151517'],
      ['dawn', 'dark', 'misans', 'dawn', 'dark', '#1f1b18'],
      ['dawn', 'light', 'system', 'dawn', 'light', '#f6f1ea'],
      ['dusk', 'light', null, 'dusk', 'dark', '#2a2226'],
      ['firefly', 'light', null, 'firefly', 'dark', '#131a17'],
    ]) {
      await page.evaluate(([style, pref, font]) => {
        localStorage.setItem('freeseek:use-system-font', 'false')
        for (const [key, value] of [['fs-theme', style], ['theme-preference', pref], ['font-family', font]]) {
          if (value === null) localStorage.removeItem('freeseek:' + key)
          else localStorage.setItem('freeseek:' + key, value)
        }
      }, [saved, pref, font])
      await page.reload({ waitUntil: 'domcontentloaded' })
      const root = page.locator('html')
      assert.equal(await root.getAttribute('data-fs-theme'), style)
      assert.equal(await root.getAttribute('data-fs-startup-theme'), mode)
      assert.equal(await root.getAttribute('data-fs-system-font'), font === 'misans' ? null : '')
      assert.equal(await page.locator('meta[name="theme-color"]').getAttribute('content'), background)
    }
  })

  await run(
    'theme style changes button, card, composer and bubble shapes but keeps functional circles',
    async (page) => {
      const shapes = await page.evaluate(async () => {
        const wait = (ms = 350) => new Promise((resolve) => setTimeout(resolve, ms))
        const s = window.__audit.settings
        await s.useSettings.getState().fsTheme
        const a = window.__audit
        await a.seed([
          a.fixtures.session({
            id: 'shape-proof',
            title: '形状验收',
            messages: [a.fixtures.user('u1', '测试消息'), a.fixtures.assistant('a1', '回答')],
          }),
        ])
        a.store.selectSession('shape-proof')
        await wait(600)
        const radius = (selector) => {
          const el = document.querySelector(selector)
          return el ? getComputedStyle(el).borderRadius : null
        }
        const out = {}
        for (const theme of ['dawn', 'dusk', 'firefly']) {
          s.setFsTheme(theme)
          await wait()
          out[theme] = {
            // 主题个性元素：应随主题变
            composer: radius('[class*="ChatInput"][class*="surface"]') ?? radius('[class*="surface-"]'),
            bubble: radius('[class*="UserMessage"][class*="bubble"]') ?? radius('[class*="bubble-"]'),
            // 功能性圆形：必须保持 50%，否则 44px 热区与语义会坏。
            // CSS Modules 的类名带 hash（button-_7c3cd），用 aria-label 定位消息操作钮更稳。
            iconButton: radius('button[aria-label="复制"], button[aria-label="重新生成"]'),
            pressY: getComputedStyle(document.body).getPropertyValue('--fs-btn-press-y').trim(),
            btnDepth: getComputedStyle(document.body).getPropertyValue('--fs-btn-depth').trim(),
          }
        }
        s.setFsTheme('dawn')
        return out
      })
      const distinct = (key) => new Set([shapes.dawn[key], shapes.dusk[key], shapes.firefly[key]]).size
      assert.equal(distinct('composer'), 3, '输入胶囊三套主题圆角应各不相同')
      assert.equal(distinct('bubble'), 3, '用户气泡三套主题圆角应各不相同')
      for (const theme of ['dawn', 'dusk', 'firefly']) {
        assert.equal(shapes[theme].iconButton, '50%', `${theme} 图标钮必须保持圆形`)
        assert.equal(shapes[theme].pressY, '2px', `${theme} 应启用黏土压感位移`)
        assert.notEqual(shapes[theme].btnDepth, 'none', `${theme} 主按钮应有黏土厚度`)
      }
    }
  )

  await run(
    'welcome page shows the floating isle with themed colours, hides it in chat and honours the toggle',
    async (page) => {
      const result = await page.evaluate(async () => {
        const wait = (ms = 400) => new Promise((resolve) => setTimeout(resolve, ms))
        const s = window.__audit.settings
        const a = window.__audit
        const isle = () => document.querySelector('svg[viewBox="0 0 1440 900"]')
        const out = {}
        out.classicIsle = Boolean(isle())
        s.setFsTheme('dawn')
        await wait()
        out.onWelcome = Boolean(isle())
        if (isle()) {
          const svg = isle()
          out.elements = {
            path: svg.querySelectorAll('path').length,
            circle: svg.querySelectorAll('circle').length,
            rect: svg.querySelectorAll('rect').length,
            ellipse: svg.querySelectorAll('ellipse').length,
            tree: svg.querySelectorAll('[class*="tree"]').length,
            cloud: svg.querySelectorAll('[class*="cloud"]').length,
            fly: svg.querySelectorAll('[class*="fly"]').length,
            blade: svg.querySelectorAll('[class*="blade"]').length,
          }
          out.pointerEvents = getComputedStyle(svg.parentElement).pointerEvents
          const cloud = svg.querySelector('[class*="cloud"]')
          const frame = svg.closest('[data-fs-app-frame]')
          const animation = () => getComputedStyle(cloud).animationPlayState
          out.beforeKeyboard = animation()
          frame.setAttribute('data-ime-open', '')
          await wait(240)
          out.duringKeyboard = [getComputedStyle(svg).visibility, animation()]
          frame.removeAttribute('data-ime-open')
          out.afterKeyboard = animation()
          // 窗户颜色必须解析成功（曾因变量名不匹配渲染成黑色）
          const win = svg.querySelector('rect[class*="win"]')
          out.windowFill = win ? getComputedStyle(win).fill : null
          // 主题换色
          out.colors = {}
          for (const theme of ['dawn', 'dusk', 'firefly']) {
            s.setFsTheme(theme)
            await wait()
            const cs = getComputedStyle(document.body)
            out.colors[theme] = {
              sky: cs.getPropertyValue('--fs-isle-sky-1').trim(),
              roof: cs.getPropertyValue('--fs-isle-roof-1').trim(),
              firefly: cs.getPropertyValue('--fs-isle-firefly').trim(),
            }
          }
          s.setFsTheme('dawn')
          await wait()
        }
        // 开关
        s.setShowWelcomeIsle(false)
        await wait()
        out.afterOff = Boolean(isle())
        s.setShowWelcomeIsle(true)
        await wait()
        out.afterOn = Boolean(isle())
        // 对话页不应有浮岛：正文密度高，插画会干扰阅读
        await a.seed([
          a.fixtures.session({
            id: 'isle-chat',
            title: '浮岛验证',
            messages: [a.fixtures.user('u1', '问题'), a.fixtures.assistant('a1', '回答')],
          }),
        ])
        a.store.selectSession('isle-chat')
        await wait(600)
        out.inChat = Boolean(isle())
        a.store.returnToWelcome()
        await wait(600)
        out.backOnWelcome = Boolean(isle())
        return out
      })
      assert.equal(result.classicIsle, false)
      assert.equal(result.onWelcome, true, '欢迎页应显示浮岛')
      assert.equal(result.pointerEvents, 'none', '浮岛不能拦截点击')
      assert.deepEqual(result.duringKeyboard, ['hidden', 'paused'])
      assert.equal(result.afterKeyboard, result.beforeKeyboard)
      assert.equal(result.elements.path, 66)
      assert.equal(result.elements.circle, 29)
      assert.equal(result.elements.rect, 23)
      assert.equal(result.elements.ellipse, 14)
      assert.equal(result.elements.tree, 6)
      assert.equal(result.elements.cloud, 3)
      assert.equal(result.elements.fly, 5)
      assert.equal(result.elements.blade, 1)
      // 窗户必须是暖黄，不能是黑色（变量名曾不匹配导致 fill 解析失败）
      assert.equal(result.windowFill, 'rgb(255, 224, 168)', '窗户应渲染为暖黄色')
      assert.equal(result.colors.dawn.sky, '#fdf8f0')
      assert.equal(result.colors.dusk.sky, '#33283a')
      assert.equal(result.colors.firefly.sky, '#131c1a')
      assert.equal(result.colors.dawn.firefly, 'none')
      assert.equal(result.colors.dusk.firefly, 'none')
      assert.equal(result.colors.firefly.firefly, 'block', '萤火虫只在萤夜苔绿显示')
      assert.equal(result.afterOff, false, '关闭开关后应移除浮岛')
      assert.equal(result.afterOn, true, '打开开关后应恢复')
      assert.equal(result.inChat, false, '对话页不应显示浮岛')
      assert.equal(result.backOnWelcome, true, '回到欢迎页应恢复')
    }
  )

  await run(
    'whale logo follows the theme accent colour',
    async (page) => {
      const open = () => page.evaluate(() => window.__audit.settingsDialog.openSettings('appearance'))
      const choose = (icon) => page.locator('[data-app-icon-choice="' + icon + '"]').click()
      const mark = page.locator('[data-testid="welcome-whale"] img').first()
      await page.evaluate(() => window.__audit.settings.setFsTheme('firefly'))
      await mark.waitFor({ state: 'attached' })
      assert.equal(await mark.getAttribute('src'), './startup-mark.png')
      assert.equal(await mark.evaluate(el => getComputedStyle(el).filter), 'none')
      await open()
      assert.equal(await page.locator('[data-app-icon-choice="whales"] input').isChecked(), true)
      await choose('classic')
      await page.waitForFunction(() => document.documentElement.dataset.fsIcon === 'classic')
      assert.equal(await page.locator('link[rel=manifest]').getAttribute('href'), './manifest-classic.webmanifest')
      await page.reload()
      await page.waitForFunction(() => window.__audit && document.querySelector('[data-whale-ride] img')?.naturalWidth)
      assert.equal(await mark.getAttribute('src'), './startup-classic.png')
      assert.equal(await page.locator('link[rel=icon]').getAttribute('href'), './startup-classic.png')
      const result = await page.evaluate(async () => {
        const wait = (ms = 400) => new Promise((resolve) => setTimeout(resolve, ms))
        const s = window.__audit.settings
        const whale = document.querySelector('.fs-whale-image')
        if (!whale) return { error: 'no whale' }
        const out = {}
        for (const theme of ['dawn', 'dusk', 'firefly']) {
          s.setFsTheme(theme)
          await wait()
          out[theme] = {
            filter: getComputedStyle(whale).filter,
            accent: getComputedStyle(document.body).getPropertyValue('--fs-accent-fill').trim(),
          }
        }
        s.setFsTheme('dawn')
        return out
      })
      assert.equal(result.error, undefined)
      for (const theme of ['dawn', 'dusk', 'firefly']) {
        assert.ok(
          result[theme].filter.includes('fs-whale-brand'),
          `${theme} 鲸鱼应使用品牌色滤镜`
        )
      }
      assert.equal(result.dawn.accent, '#c8613a')
      assert.equal(result.dusk.accent, '#e88a5a')
      assert.equal(result.firefly.accent, '#d9d36a')
      await open()
      await page.evaluate(() => {
        const original = Storage.prototype.setItem
        Storage.prototype.setItem = function (key, value) {
          if (key === 'freeseek:app-icon') {
            Storage.prototype.setItem = original
            throw new DOMException('Cannot store icon', 'QuotaExceededError')
          }
          return original.call(this, key, value)
        }
      })
      await choose('whales')
      await page.getByText('图标未能切换，请重试。').waitFor()
      assert.equal(await mark.getAttribute('src'), './startup-classic.png')
      await choose('whales')
      await page.waitForFunction(() => document.documentElement.dataset.fsIcon === 'whales')
      assert.equal(await mark.getAttribute('src'), './startup-mark.png')
      assert.equal(await page.locator('link[rel=manifest]').getAttribute('href'), './manifest.webmanifest')
      assert.equal(await mark.evaluate(el => getComputedStyle(el).filter), 'none')
    }
  )
}
