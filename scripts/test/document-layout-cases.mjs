import assert from 'node:assert/strict'
import { strToU8, zipSync } from 'fflate'
import { mkdir, readFile, writeFile } from 'node:fs/promises'

const media = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const rels = 'http://schemas.openxmlformats.org/package/2006/relationships'
const packageOf = (parts) =>
  zipSync(Object.fromEntries(Object.entries(parts).map(([name, xml]) => [name, strToU8(xml)])))
const samplePDF = () => {
  const draw = (text, fill) => {
    const content =
      fill + ' rg 12 20 76 48 re f BT /F1 10 Tf 0 0 0 rg 12 85 Td (' + text + ') Tj ET'
    return '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream'
  }
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 2 /Kids [3 0 R 5 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 200] /Resources << /Font << /F1 7 0 R >> >> /Contents 4 0 R >>',
    draw('FreeSeek first page', '0.2 0.5 0.8'),
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Resources << /Font << /F1 7 0 R >> >> /Contents 6 0 R >>',
    draw('Landscape page', '0.7 0.3 0.3'),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let file = '%PDF-1.4\n'
  const offsets = ['0000000000 65535 f \n']
  for (const [index, object] of objects.entries()) {
    offsets.push(String(file.length).padStart(10, '0') + ' 00000 n \n')
    file += index + 1 + ' 0 obj\n' + object + '\nendobj\n'
  }
  return strToU8(
    file +
      'xref\n0 ' +
      offsets.length +
      '\n' +
      offsets.join('') +
      'trailer\n<< /Root 1 0 R /Size ' +
      offsets.length +
      ' >>\nstartxref\n' +
      file.length +
      '\n%%EOF\n'
  )
}

const sampleDeck = () => {
  const d = 'http://schemas.openxmlformats.org/drawingml/2006/main'
  const p = 'http://schemas.openxmlformats.org/presentationml/2006/main'
  const slide = (paragraphs) =>
    '<p:sld xmlns:p="' +
    p +
    '" xmlns:a="' +
    d +
    '"><p:cSld><p:spTree>' +
    '<p:nvGrpSpPr><p:cNvPr id="1" name="root"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>' +
    '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>' +
    '<p:spPr><a:xfrm><a:off x="914400" y="571500"/><a:ext cx="4600000" cy="870000"/></a:xfrm>' +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="244A6C"/></a:solidFill></p:spPr>' +
    '<p:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/>' +
    paragraphs +
    '</p:txBody></p:sp></p:spTree></p:cSld></p:sld>'
  const inherited = (label) =>
    '<a:p><a:pPr algn="ctr"><a:defRPr sz="2400"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:defRPr></a:pPr>' +
    '<a:r><a:t>' + label + '</a:t></a:r></a:p>'
  return packageOf({
    '[Content_Types].xml':
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>' +
      '<Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>' +
      '<Override PartName="/ppt/slides/slide2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>',
    '_rels/.rels':
      '<Relationships xmlns="' +
      rels +
      '"><Relationship Id="rId1" Type="' +
      media +
      '/officeDocument" Target="ppt/presentation.xml"/></Relationships>',
    'ppt/presentation.xml':
      '<p:presentation xmlns:p="' +
      p +
      '" xmlns:r="' +
      media +
      '"><p:sldIdLst>' +
      '<p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst><p:sldSz cx="8000000" cy="6000000"/></p:presentation>',
    'ppt/_rels/presentation.xml.rels':
      '<Relationships xmlns="' +
      rels +
      '">' +
      '<Relationship Id="rId1" Type="' +
      media +
      '/slide" Target="slides/slide1.xml"/>' +
      '<Relationship Id="rId2" Type="' +
      media +
      '/slide" Target="slides/slide2.xml"/></Relationships>',
    'ppt/slides/slide1.xml': slide(
      '<a:p><a:pPr algn="ctr"/><a:r><a:rPr sz="2800"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr>' +
      '<a:t>先看这一页</a:t></a:r></a:p>'
    ),
    'ppt/slides/slide2.xml': slide(inherited('最终核对事项') + inherited('样式沿用默认')),
  })
}

const sampleSheet = () => {
  const s = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
  return packageOf({
    '[Content_Types].xml':
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
    '_rels/.rels':
      '<Relationships xmlns="' +
      rels +
      '"><Relationship Id="rId1" Type="' +
      media +
      '/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml':
      '<workbook xmlns="' +
      s +
      '" xmlns:r="' +
      media +
      '"><sheets><sheet name="核对表" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':
      '<Relationships xmlns="' +
      rels +
      '">' +
      '<Relationship Id="rId1" Type="' +
      media +
      '/worksheet" Target="worksheets/sheet1.xml"/>' +
      '<Relationship Id="rId2" Type="' +
      media +
      '/styles" Target="styles.xml"/></Relationships>',
    'xl/styles.xml':
      '<styleSheet xmlns="' +
      s +
      '"><fonts count="2"><font><sz val="11"/><name val="Arial"/></font>' +
      '<font><b/><sz val="12"/><color rgb="FFFFFFFF"/><name val="Arial"/></font></fonts>' +
      '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FF244A6C"/></patternFill></fill></fills>' +
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
      '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="center"/></xf>' +
      '<xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>',
    'xl/worksheets/sheet1.xml':
      '<worksheet xmlns="' +
      s +
      '"><sheetViews><sheetView workbookViewId="0">' +
      '<pane xSplit="1" ySplit="1" topLeftCell="B2" state="frozen"/></sheetView></sheetViews>' +
      '<cols><col min="1" max="1" width="24" customWidth="1"/><col min="2" max="2" width="14" customWidth="1"/></cols>' +
      '<sheetData><row r="1" ht="34" customHeight="1"><c r="A1" t="inlineStr" s="1"><is><t>费用汇总</t></is></c></row>' +
      '<row r="2"><c r="A2" t="inlineStr"><is><t>合计</t></is></c><c r="B2" s="2"><f>40+2</f><v>42</v></c></row></sheetData>' +
      '<mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells></worksheet>',
  })
}

const sourceReply = async (page, text) => {
  await page.evaluate((initial) => {
    const a = window.__audit
    a.settings.setApiKey('source-reply-fixture')
    a.settings.setShowUsage(true)
    a.settings.setSearch(true)
    const fetcher = window.fetch
    window.fetch = (url, init) => {
      if (!String(url).endsWith('/anthropic/v1/messages')) return fetcher(url, init)
      return Promise.resolve(new Response(new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder()
          const emit = (event) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
          const start = (index, content_block) => emit({ type: 'content_block_start', index, content_block })
          const end = (index) => emit({ type: 'content_block_stop', index })
          emit({ type: 'message_start', message: { usage: { input_tokens: 16200, cache_read_input_tokens: 40000 } } })
          start(0, { type: 'server_tool_use', id: 'source-reply', name: 'deepseek_web_search', kind: 'search',
            input: { action: 'search', queries: ['雨天观测'] } })
          end(0)
          start(1, { type: 'web_search_tool_result', tool_use_id: 'source-reply', kind: 'search',
            content: [{ type: 'web_search_result', title: '雨天资料', url: 'https://example.test/reading', encrypted_content: 'fixture' }] })
          end(1)
          start(2, { type: 'text', text: initial })
          window.__sourceReply = {
            add: (value) => emit({ type: 'content_block_delta', index: 2,
              delta: { type: 'text_delta', text: value } }),
            finish: () => {
              end(2)
              emit({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1800 } })
              emit({ type: 'message_stop' })
              controller.close()
            },
          }
        },
      }), { headers: { 'content-type': 'text/event-stream' } }))
    }
    a.drafts.setDraftText(null, '请查阅雨天观测资料。')
    a.store.sendMessage(null)
  }, text)
}

export const runDocumentLayoutCases = async (run) => {
  await run('settings header follows actual scroll, ignores small reversals and restores with navigation', async page => {
    await page.setViewportSize({ width: 360, height: 540 })
    await page.evaluate(() => window.__audit.settingsDialog.openSettings('home'))
    const scroll = page.getByTestId('settings-scroll')
    await scroll.waitFor()
    const bar = page.getByRole('dialog').locator('header').first()
    const top = async value => {
      await page.mouse.wheel(0, value - await scroll.evaluate(el => el.scrollTop))
      await page.waitForFunction(y => document.querySelector('[data-testid=settings-scroll]').scrollTop === y, value)
    }
    const bounds = () => scroll.evaluate(el => [el.scrollHeight, el.clientHeight])
    await scroll.evaluate(el => { el.scrollTop = 98 })
    await page.waitForTimeout(180)
    assert.equal(await bar.getAttribute('data-tucked'), null, 'layout and focus jumps keep navigation visible')
    await scroll.evaluate(el => { el.scrollTop = 0 })
    await page.mouse.move(178, 200)
    const original = await bounds()
    assert.ok(original[0] - original[1] > 104)
    await top(9)
    assert.equal(await bar.getAttribute('data-tucked'), null)
    await top(106)
    await page.waitForFunction(() => document.querySelector('header[data-tucked]')?.getBoundingClientRect().bottom <= 1)
    assert.deepEqual(await bounds(), original)
    await top(103)
    assert.notEqual(await bar.getAttribute('data-tucked'), null)
    await top(96)
    assert.equal(await bar.getAttribute('data-tucked'), null)
    await top(120)
    await page.waitForFunction(() => document.querySelector('header[data-tucked]'))
    await page.evaluate(() => window.__audit.settingsDialog.openSettings('usage'))
    await page.locator('[data-settings-page="usage"]').waitFor()
    assert.equal(await bar.getAttribute('data-tucked'), null)
  })

  await run('usage bottom rows visibly follow a continuous pull and settle without changing the scroll range', async page => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.evaluate(async () => {
      const a = window.__audit
      await a.seed(Array.from({ length: 6 }, (_, i) => a.fixtures.session({
        title: '会话 ' + i,
        messages: [a.fixtures.assistant('reply', '计费', {
          usage: { input_tokens: 42, output_tokens: 81, cache_read_input_tokens: 8, cache_creation_input_tokens: 0 },
        })],
      })))
      a.settingsDialog.openSettings('usage')
    })
    await page.locator('[data-settings-page="usage"] input[type="range"]').waitFor()
    const scroll = page.getByTestId('settings-scroll')
    const stats = () => scroll.evaluate(el => ({
      range: el.scrollHeight - el.clientHeight,
      position: el.scrollTop,
      bottom: el.querySelector('[data-scroll-edge-content]').getBoundingClientRect().bottom,
    }))
    await page.waitForFunction(() => document.querySelector('[data-testid="settings-scroll"]').getBoundingClientRect().left < 1)
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
    const before = await stats()
    for (let n = 0; n <= 12; n++) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: n === 0 ? 'touchStart' : 'touchMove', touchPoints: [{ x: 140, y: 725 - n * 22 }],
      })
    }
    await page.waitForFunction(() => document.querySelector('[data-edge-end=bottom]'))
    const during = await stats()
    assert.equal(during.range, before.range)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.waitForFunction(() => !document.querySelector('[data-edge-motion]'))
    const after = await stats()
    assert.ok(after.bottom - during.bottom >= 10, JSON.stringify({ before, during, after }))
    assert.equal(after.range, before.range)
    assert.ok(Math.abs(after.position - before.range) <= 1)
  })

  await run('usage chart yields vertical edge pulls while preserving horizontal date selection', async page => {
    await page.setViewportSize({ width: 360, height: 720 })
    await page.evaluate(async () => {
      const a = window.__audit
      await a.seed(Array.from({ length: 6 }, (_, index) => a.fixtures.session({
        title: '会话 ' + index,
        messages: [a.fixtures.assistant('reply', '计费', {
          usage: { input_tokens: 42, output_tokens: 81, cache_read_input_tokens: 8, cache_creation_input_tokens: 0 },
        })],
      })))
      a.settingsDialog.openSettings('usage')
    })
    const chart = page.locator('[data-settings-page="usage"] input[type="range"]')
    await chart.waitFor()
    const scroll = page.getByTestId('settings-scroll')
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="settings-scroll"]')
      return el.scrollHeight > el.clientHeight && el.getBoundingClientRect().left < 1
    })
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
    const drag = async (x, y) => {
      const box = await chart.boundingBox()
      for (let i = 0; i <= 6; i++) {
        await cdp.send('Input.dispatchTouchEvent', {
          type: i ? 'touchMove' : 'touchStart',
          touchPoints: [{ x: box.x + box.width / 2 + i * x, y: box.y + box.height / 2 + i * y }],
        })
      }
    }
    const release = async () => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await page.waitForFunction(() => !document.querySelector('[data-edge-motion]'))
    }
    for (const edge of ['top', 'bottom']) {
      const date = await chart.inputValue()
      await scroll.evaluate((s, bottom) => { s.scrollTop = bottom ? s.scrollHeight : 0 }, edge === 'bottom')
      await drag(0, edge === 'top' ? 10 : -10)
      await page.waitForFunction(end => document.querySelector('[data-testid="settings-scroll"]')?.dataset.edgeEnd === end, edge)
      assert.ok(await scroll.evaluate(el => el.getBoundingClientRect().height > el.offsetHeight * 1.01))
      await release()
      assert.equal(await chart.inputValue(), date)
    }
    const before = await chart.inputValue()
    await drag(-12, 0)
    assert.equal(await scroll.getAttribute('data-edge-motion'), null)
    await release()
    assert.notEqual(await chart.inputValue(), before)
    const box = await chart.boundingBox()
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart',
      touchPoints: [{ x: box.x + box.width - 4, y: box.y + box.height / 2 }] })
    await release()
    await page.waitForFunction(() => document.querySelector('[data-edge-pan-y]')?.value === '13')
    await chart.press('ArrowLeft')
    assert.equal(await chart.inputValue(), '12')
    await cdp.detach()
  })

  await run('expanding an earlier reply keeps its usage above the dock without jumping to the last turn', async (page) => {
    await page.setViewportSize({ width: 390, height: 786 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures
      await a.seed([f.session({ messages: [
        f.user('first-q', '第一段'),
        f.assistant('first-a', '这是较早的回复。'.repeat(120), {
          model: 'deepseek-flash',
          usage: { input_tokens: 1400, cache_read_input_tokens: 4500, cache_creation_input_tokens: 0, output_tokens: 920 },
          timing: { elapsedMs: 12400 },
        }),
        f.user('last-q', '第二段'),
        f.assistant('last-a', '这是最后一条消息。'.repeat(240)),
      ] })])
    })
    const trigger = page.locator('[data-message-id="first-a"] button').filter({ hasText: 'tok' })
    await trigger.evaluate(button => {
      const scroll = button.closest('[data-testid="message-scroll"]')
      const dockTop = document.querySelector('[data-testid="chat-composer"]').getBoundingClientRect().top
      scroll.scrollTop += button.getBoundingClientRect().top - dockTop + 120
    })
    await trigger.click()
    await page.waitForFunction(() => {
      const detail = document.querySelector('[data-message-id="first-a"] dl')?.parentElement
      if (!detail) return false
      const rect = detail.getBoundingClientRect()
      const header = document.querySelector('[data-testid="chat-header"]').getBoundingClientRect()
      const dock = document.querySelector('[data-testid="chat-composer"]').getBoundingClientRect()
      return rect.height > 80 && rect.top >= header.bottom && rect.bottom <= dock.top - 44
    })
    assert.ok(await page.getByTestId('message-scroll').evaluate(el =>
      el.scrollHeight - el.clientHeight - el.scrollTop > 500))
  })

  await run('narrow preferences keep their selected theme and back navigation readable', async (page) => {
    await page.setViewportSize({ width: 320, height: 640 })
    await page.evaluate(() => {
      const a = window.__audit
      a.settings.setFontScale(1.25)
      a.settingsDialog.openSettings('home')
    })
    const exit = page.locator('[data-settings-close]')
    await exit.waitFor()
    const enter = page.locator('[data-settings-target="appearance"]')
    await enter.click()
    const screen = page.locator('[data-settings-page="appearance"]')
    const selected = screen.getByRole('radiogroup', { name: '主题风格' })
    await selected.waitFor()
    for (const label of ['主题风格', '经典蓝（默认）', '跟随系统']) {
      const height = await screen.getByText(label, { exact: true }).evaluate(el =>
        el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight))
      assert.ok(height < 1.6, label + ' wraps unexpectedly')
    }
    const dark = screen.getByRole('radio', { name: '深色' })
    await dark.check()
    await page.waitForFunction(() => document.body.hasAttribute('data-ds-dark-theme'))
    await page.getByRole('button', { name: '返回', exact: true }).click()
    await exit.click()
    await page.getByTestId('settings-scroll').waitFor({ state: 'hidden' })
  })

  await run('a long code line and large reply cost stay inside the reading column', async (page) => {
    await page.setViewportSize({ width: 320, height: 710 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures
      a.settings.setFontScale(1.25)
      await a.seed([f.session({ messages: [
        f.user('read-q', '请写出具体步骤。'),
        f.assistant('read-a', '\x60\x60\x60javascript\nconst note = "' + 'a'.repeat(120) + '"\n\x60\x60\x60', {
          model: 'deepseek-flash',
          usage: { input_tokens: 1416, cache_read_input_tokens: 4520, cache_creation_input_tokens: 0, output_tokens: 924 },
          timing: { elapsedMs: 74300, generation: { tokens: 924, elapsedMs: 20000 } },
        }),
      ] })])
    })
    const reply = page.locator('[data-message-id="read-a"]')
    await reply.getByRole('button').filter({ hasText: 'tok' }).click()
    const price = reply.locator('dd').last()
    await price.waitFor()
    assert.match(await price.textContent(), /^¥\d+\.\d{5}$/)
    assert.ok(await price.evaluate(el => el.clientHeight <= parseFloat(getComputedStyle(el).lineHeight) + 1))
    assert.ok(await reply.locator('pre').evaluate(el => {
      el.scrollLeft = 50
      return el.scrollLeft > 0 && el.textContent.includes('a'.repeat(120))
    }))
    assert.ok(await page.getByTestId('message-scroll').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  })

  await run('daily estimates support pointer and keyboard inspection with no fictitious zero bars', async (page) => {
    await page.setViewportSize({ width: 320, height: 740 })
    await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures
      a.settings.setFontScale(1.25)
      const usage = { input_tokens: 2400, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 720 }
      await a.seed([f.session({ messages: [
        f.user('chart-q', '计算用量'),
        f.assistant('chart-a', '这是一条示例。', { model: 'deepseek-flash', usage, createdAt: Date.now() }),
      ] })])
      a.settingsDialog.openSettings('usage')
    })
    const slider = page.getByRole('slider', { name: '近 14 天每日费用' })
    await slider.waitFor()
    assert.equal(await slider.inputValue(), '13')
    const initial = await slider.getAttribute('aria-valuetext')
    assert.match(initial, /1 次请求/)
    const plot = slider.locator('..')
    assert.equal(await plot.locator('[style*="height"]').count(), 1)
    await slider.press('ArrowLeft')
    assert.equal(await slider.inputValue(), '12')
    assert.match(await slider.getAttribute('aria-valuetext'), /0 次请求/)
    await slider.press('End')
    assert.equal(await slider.getAttribute('aria-valuetext'), initial)
    // Direct pointer coordinates must refer to the settled sheet, including its zoom.
    await slider.evaluate(el => Promise.allSettled(el.closest('[role="dialog"]').getAnimations()
      .map(animation => animation.finished)))
    await slider.scrollIntoViewIfNeeded()
    const rect = await slider.boundingBox()
    for (const index of [0, 6, 9, 13]) {
      await page.mouse.click(rect.x + (index + 0.5) * rect.width / 14, rect.y + rect.height / 2)
      assert.equal(await slider.inputValue(), String(index))
    }
    await slider.focus()
    await page.keyboard.press('Home')
    assert.equal(await slider.inputValue(), '0')
  })

  await run('artifact previews separate missing originals from readable plain text on small phones', async (page) => {
    await page.setViewportSize({ width: 320, height: 680 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.evaluate(async () => {
      const a = window.__audit, f = a.fixtures
      a.settings.setShowModelSwitcher(true)
      a.settings.setShowReasoningPicker(true)
      a.settings.setFontScale(1.25)
      const blob = new Blob(['路线说明\n河岸边的旧书店\n出发去公园'], { type: 'text/plain' })
      const file = { id: 'readable', name: '周末时间安排与随身物品清单（最终校对稿）_v3.txt',
        size: blob.size, mimeType: blob.type, isImage: false, serverId: null }
      const missing = { ...file, id: 'missing', name: '交通安排.txt' }
      await a.seed([f.session({ id: 'narrow', mode: 'agent', title: '周末散步', messages: [
        f.user('task-q', '写两份说明。'),
        f.assistant('task-a', '两份说明已整理。', { task: { plan: [], steps: [], artifacts: [missing, file] } }),
      ] })], [{ id: file.id, blob }])
    })
    const cards = page.getByTestId('task-output')
    await cards.first().waitFor()
    const name = cards.nth(1).locator('strong')
    assert.match(await name.textContent(), /_v3\.txt$/)
    assert.ok(await name.evaluate(node => node.scrollWidth <= node.clientWidth + 1))
    await cards.first().click()
    const reader = page.getByRole('dialog')
    await reader.getByRole('alert').waitFor()
    assert.equal(await reader.getByRole('button', { name: '保存原件' }).count(), 0)
    await reader.getByRole('button', { name: '重试' }).click()
    await reader.getByRole('alert').waitFor()
    await page.keyboard.press('Escape')
    await reader.waitFor({ state: 'hidden' })
    await cards.nth(1).click()
    const document = page.getByTestId('task-document-preview')
    await document.waitFor()
    assert.ok((await document.textContent()).startsWith('路线说明'))
    await reader.getByRole('searchbox').fill('公园')
    await document.locator('mark').filter({ hasText: '公园' }).waitFor()
    await reader.getByRole('searchbox').clear()
    assert.equal(await document.locator('[data-reader-hit="true"]').count(), 0)
    assert.ok(await reader.getByRole('button', { name: '保存原件' }).isEnabled())
    assert.ok(await reader.getByRole('button', { name: '分享' }).isEnabled())
  })

  await run('streamed source links keep their labels while the address and title arrive', async (page) => {
    const preface = '雨后的灯光在湿路面上更加明显。\n\n'.repeat(164)
    await sourceReply(page, preface + '\n[已核对资料](https://example.test/reading) 和 [**雨天观测记录**](https://example.test/archive_(read')
    const reply = page.locator('.ds-assistant-message-main-content')
    const label = reply.locator('strong').getByText('雨天观测记录', { exact: true })
    await label.waitFor()
    assert.doesNotMatch(await reply.textContent(), /https:\/\/example\.test\/archive/)
    assert.equal(await reply.getByRole('link', { name: '已核对资料', exact: true }).getAttribute('href'), 'https://example.test/reading')
    assert.equal(await reply.getByRole('link', { name: '雨天观测记录', exact: true }).count(), 0)
    await page.evaluate(() => window.__sourceReply.add(')/sheet "原件'))
    await page.waitForTimeout(180)
    assert.equal(await reply.getByRole('link', { name: '雨天观测记录', exact: true }).count(), 0)
    assert.doesNotMatch(await reply.textContent(), /archive|原件/)
    await page.evaluate(() => window.__sourceReply.add('链接")。\n\n见[水洼照片](<https://example.test/road'))
    await reply.locator('a:not([href])').getByText('水洼照片', { exact: true }).waitFor()
    assert.doesNotMatch(await reply.textContent(), /example\.test\/road/)
    await page.evaluate(() => {
      window.__sourceReply.add('>)。\n\n`[样例](https://example.test/code`\n\n原始网址 https://example.test/page](x')
      window.__sourceReply.finish()
    })
    const link = reply.getByRole('link', { name: '雨天观测记录', exact: true })
    await link.waitFor()
    assert.equal(await link.getAttribute('href'), 'https://example.test/archive_(read)/sheet')
    assert.equal(await link.getAttribute('title'), '原件链接')
    assert.equal(await reply.getByRole('link', { name: '水洼照片', exact: true }).getAttribute('href'), 'https://example.test/road')
    await reply.getByRole('link', { name: 'https://example.test/page', exact: true }).waitFor()
    assert.match(await reply.textContent(), /https:\/\/example\.test\/page\]\(x$/)
    assert.equal(await reply.locator('code').textContent(), '[样例](https://example.test/code')
  })

  await run('a wrapped reply footer opens as one group without pulling the text', async (page) => {
    await page.setViewportSize({ width: 320, height: 730 })
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await sourceReply(page, '湿地面更容易把灯光反射向观察者。')
    const reply = page.locator('.ds-assistant-message-main-content')
    await reply.getByText('湿地面更容易把灯光反射向观察者。', { exact: true }).waitFor()
    await page.waitForFunction(() => [...document.querySelectorAll('[data-reply-reveal]')]
      .every(node => Number(getComputedStyle(node).opacity) > 0.99))
    const frames = await reply.evaluate(node => new Promise(resolve => {
      const message = node.closest('[data-message-id]')
      const begin = performance.now()
      const initialHeight = message.offsetHeight
      const samples = []
      const sample = (now) => {
        samples.push({ height: message.offsetHeight - initialHeight, answerTop: node.getBoundingClientRect().top })
        if (now - begin > 500) resolve(samples)
        else requestAnimationFrame(sample)
      }
      window.__sourceReply.finish()
      requestAnimationFrame(sample)
    }))
    const target = frames.at(-1).height
    const intermediate = new Set(frames.map(frame => frame.height).filter(height => height > 0 && height < target))
    assert.ok(intermediate.size >= 4, `footer height should expand through distinct frames: ${frames.map(frame => frame.height)}`)
    assert.ok(Math.max(...frames.map(frame => frame.answerTop)) - Math.min(...frames.map(frame => frame.answerTop)) < 2)
    const footer = page.getByTestId('reply-footer')
    const centers = await footer.getByRole('button').evaluateAll(buttons => buttons.map(button => {
      const { top, height } = button.getBoundingClientRect()
      return top + height / 2
    }))
    assert.ok(Math.max(...centers) - Math.min(...centers) > 20, 'the test must exercise the wrapped controls')
    await footer.getByRole('button', { name: /本轮回复详情/ }).click()
    await footer.getByRole('region', { name: '本轮回复详情' }).waitFor()
  })

  await run('first send keeps the composer visible and reply controls wait for the last glyphs', async (page) => {
    await page.setViewportSize({ width: 1060, height: 780 })
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.evaluate(() => {
      window.__audit.settings.setApiKey('handoff-fixture')
      const fetcher = window.fetch
      const encoder = new TextEncoder()
      window.fetch = (url, init) => {
        if (!new URL(url).pathname.endsWith('/anthropic/v1/messages')) return fetcher(url, init)
        return Promise.resolve(new Response(new ReadableStream({
          start(controller) {
            window.__handoffFeed = (events, finish = false) => {
              for (const event of events) {
                controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
              }
              if (finish) controller.close()
            }
          },
        }), { headers: { 'content-type': 'text/event-stream' } }))
      }
    })
    const composer = page.getByTestId('chat-composer')
    await composer.locator('textarea').fill('这些云是怎么形成的？')
    const positions = await page.locator('[data-chat-mode-send]').evaluate(button => new Promise(resolve => {
      const surface = '[data-testid="composer-input-surface"]'
      const initial = document.querySelector(surface).getBoundingClientRect().bottom
      const frames = []
      const began = performance.now()
      const frame = (now) => {
        const view = document.querySelector('[data-testid="chat-view"]')
        if (view) {
          frames.push({
            bottom: Math.round(view.querySelector(surface).getBoundingClientRect().bottom),
            opacity: getComputedStyle(view).opacity,
          })
        }
        if (now - began > 500) resolve({ initial, frames })
        else requestAnimationFrame(frame)
      }
      button.click()
      requestAnimationFrame(frame)
    }))
    const { initial, frames } = positions
    assert.ok(frames.length > 0)
    assert.ok(frames.every(frame => frame.opacity === '1'), 'the entire chat must stay visible')
    assert.ok(Math.abs(initial - frames[0].bottom) < 55, 'the new composer starts near the old one')
    assert.ok(frames.at(-1).bottom - initial > 105, 'the composer reaches the bottom dock')
    assert.ok(new Set(frames.map(frame => frame.bottom)).size >= 4, 'the composer glides between both positions')
    assert.equal(await composer.locator('textarea').evaluate(node => node === document.activeElement), true)

    await page.getByTestId('reply-activity').getByText('等待模型响应', { exact: true }).waitFor()
    await page.waitForFunction(() => !!window.__handoffFeed)
    const reply = page.locator('.ds-assistant-message-main-content')
    const handoff = await page.evaluate(() => new Promise(resolve => {
      const began = performance.now()
      window.__handoffFeed([
        { type: 'message_start', message: { usage: { input_tokens: 5 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '水汽遇冷凝结成了小水滴。' } },
      ])
      const frame = () => {
        const outgoing = document.querySelector('[data-exiting][aria-hidden="true"] [data-testid="reply-activity"]')
        if (outgoing || performance.now() - began > 1500) {
          resolve(Boolean(outgoing?.closest('[inert]') && document.querySelector('.ds-assistant-message-main-content')))
        } else requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    }))
    assert.equal(handoff, true, 'the waiting row exits without announcing a stale status')
    await page.getByTestId('reply-activity').waitFor({ state: 'detached' })
    const finish = await reply.evaluate(node => new Promise(resolve => {
      let held = false
      let exposedEarly = false
      const began = performance.now()
      window.__handoffFeed([
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: ' 很多小水滴聚在一起，就形成了肉眼能看见的云。' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 40 } },
        { type: 'message_stop' },
      ], true)
      const frame = () => {
        const footer = document.querySelector('[data-testid="reply-footer"]')
        const pending = [...node.querySelectorAll('[data-reply-reveal]')].some(
          glyph => Number(getComputedStyle(glyph).opacity) < 0.95
        )
        const visible = !!footer && getComputedStyle(footer).visibility === 'visible'
        held ||= pending && !!footer && !visible
        exposedEarly ||= pending && visible
        if (visible && !pending || performance.now() - began > 1700) {
          resolve({ held, exposedEarly, finished: visible && !pending })
        } else requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    }))
    assert.deepEqual(finish, { held: true, exposedEarly: false, finished: true })
    await page.getByRole('button', { name: '重新生成', exact: true }).waitFor()
  })

  await run(
    'reply activity follows real stream phases and stops when the reply settles',
    async (page) => {
      await page.evaluate(() => {
        const a = window.__audit
        a.settings.setApiKey('activity-fixture')
        const fetcher = window.fetch
        const encoder = new TextEncoder()
        window.fetch = (url, init) => {
          if (!new URL(url).pathname.endsWith('/anthropic/v1/messages')) return fetcher(url, init)
          const readable = new ReadableStream({
            start(controller) {
              window.__replyActivityFeed = (events, end = false) => {
                for (const event of events)
                  controller.enqueue(encoder.encode('data: ' + JSON.stringify(event) + '\n\n'))
                if (end) controller.close()
              }
            },
          })
          return Promise.resolve(
            new Response(readable, { headers: { 'content-type': 'text/event-stream' } })
          )
        }
        a.drafts.setDraftText(null, '核对一下结果')
        a.store.sendMessage(null)
      })
      const status = page.getByTestId('reply-activity')
      await status.getByText('等待模型响应', { exact: true }).waitFor()
      assert.equal(await status.locator('i').count(), 3)
      await page.waitForFunction(() => Boolean(window.__replyActivityFeed))
      await page.evaluate(() =>
        window.__replyActivityFeed([
          { type: 'message_start', message: { usage: { input_tokens: 5, output_tokens: 0 } } },
          {
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'thinking', thinking: '正在核对' },
          },
        ])
      )
      await status.getByText('正在思考', { exact: true }).waitFor()
      assert.equal(await status.locator('i').count(), 0)
      const thought = page.getByTestId('reply-summary').locator('button[aria-expanded]')
      const preview = page.getByTestId('thought-preview')
      await preview.waitFor()
      await thought.evaluate(node => { window.__replyThoughtHeader = node })
      await preview.evaluate(node => {
        const frame = node.parentElement
        const observer = new MutationObserver(() => {
          if (frame.hasAttribute('data-thought-exiting')) {
            observer.disconnect()
            window.__replyPreviewExit = node.isConnected && node.textContent === '正在核对' && frame.getAnimations().length > 0
          }
        })
        observer.observe(frame, { attributes: true, attributeFilter: ['data-thought-exiting'] })
      })
      await page.evaluate(() => window.__replyActivityFeed([{ type: 'content_block_stop', index: 0 }]))
      await thought.getByText(/已思考/).waitFor()
      await status.waitFor({ state: 'detached' })
      await page.evaluate(() => window.__replyActivityFeed([{
        type: 'content_block_start',
        index: 1,
        content_block: { type: 'text', text: '已经核对。' },
      }]))
      await page.getByText('已经核对。', { exact: true }).waitFor()
      assert.equal(await page.evaluate(() => window.__replyPreviewExit), true)
      assert.equal(await thought.evaluate(node => node === window.__replyThoughtHeader), true)
      assert.match(await thought.textContent(), /已思考/)
      assert.equal(await thought.isDisabled(), true)
      assert.equal(await preview.count(), 0)
      await status.waitFor({ state: 'detached' })
      const reply = page.locator('.ds-assistant-message-main-content')
      assert.ok(await reply.locator('[data-reply-reveal]').count() > 0)
      await page.evaluate(() => window.__replyActivityFeed([{
        type: 'content_block_delta', index: 1,
        delta: { type: 'text_delta', text: ' 请查看 **数值** 和 `x+1`。🌦️' },
      }]))
      await reply.locator('strong').getByText('数值', { exact: true }).waitFor()
      assert.equal(await reply.locator('code').textContent(), 'x+1')
      assert.equal(await reply.locator('code [data-reply-reveal]').count(), 0)
      assert.equal(await reply.textContent(), '已经核对。 请查看 数值 和 x+1。🌦️')
      const burst = ' 一滴水轻轻落在水洼里，倒映着路边的灯和树。'
      const { frames: samples, lengths } = await reply.evaluate((node, text) => new Promise(resolve => {
        const opening = node.textContent.length
        const continuation = ' 下一批文字接着出现。'
        const frames = []
        let lengths = []
        let continued = false
        const add = (content) => window.__replyActivityFeed([{
          type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: content },
        }])
        const started = performance.now()
        const frame = (now) => {
          if (node.textContent.length >= opening + text.length) {
            let visible = 0
            let offset = 0
            const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
            for (let leaf = walker.nextNode(); leaf; leaf = walker.nextNode()) {
              const end = offset + leaf.length
              if (end > opening && Number(getComputedStyle(leaf.parentElement).opacity) > 0.55) {
                visible += end - Math.max(opening, offset)
              }
              offset = end
            }
            frames.push(visible)
            if (!continued && visible > 0) {
              continued = true
              const glyphs = [...node.querySelectorAll('[data-reply-reveal]')].slice(-text.length)
              lengths = glyphs.map(glyph => glyph.textContent.length)
              add(continuation)
            }
            if (visible === text.length + continuation.length) {
              resolve({ frames, lengths })
              return
            }
          }
          if (now - started > 2000) {
            resolve({ frames, lengths })
            return
          }
          requestAnimationFrame(frame)
        }
        add(text)
        requestAnimationFrame(frame)
      }), burst)
      assert.deepEqual(lengths, Array(burst.length).fill(1), 'an ordinary batch animates each character separately')
      assert.ok(new Set(samples.filter(n => n > 0 && n < burst.length)).size >= 5,
        `a single network batch should extend visibly over several frames: ${samples}`)
      assert.ok(samples.every((n, index) => index === 0 || n >= samples[index - 1]),
        `new packets should not restart the animation of visible text: ${samples}`)
      assert.equal(samples.at(-1), burst.length + ' 下一批文字接着出现。'.length)
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.evaluate(() => window.__replyActivityFeed([{
        type: 'content_block_delta', index: 1,
        delta: { type: 'text_delta', text: ' 效果相同。' },
      }]))
      await reply.getByText(/效果相同/).waitFor()
      assert.equal(await reply.locator('[data-reply-reveal]').count(), 0)
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      const fast = await reply.evaluate(async node => {
        const opening = node.textContent
        const chunk = ' 快速到达的长回答也能完整阅读。'.repeat(15)
        for (let index = 0; index < 8; index++) {
          window.__replyActivityFeed([{
            type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: chunk },
          }])
          await new Promise(resolve => setTimeout(resolve, 16))
        }
        window.__replyActivityFeed([
            { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: ' 回复已完整显示。' } },
            { type: 'content_block_delta', index: 1, delta: { type: 'citations_delta', citation: {
              type: 'web_search_result_location', url: 'https://example.test/rain', title: '雨后的道路',
              cited_text: '回复已完整显示。',
            } } },
            { type: 'content_block_stop', index: 1 },
            {
              type: 'message_delta',
              delta: { stop_reason: 'end_turn' },
              usage: { output_tokens: 4 },
            },
            { type: 'message_stop' },
        ], true)
        const end = opening + chunk.repeat(8) + ' 回复已完整显示。1'
        const finishedAt = performance.now()
        return new Promise(resolve => {
          const frame = () => {
            const text = node.textContent
            const faded = [...node.querySelectorAll('[data-reply-reveal]')].every(
              glyph => Number(getComputedStyle(glyph).opacity) >= 0.99
            )
            const ms = performance.now() - finishedAt
            if ((text === end && faded) || ms > 1600) resolve({ exact: text === end, faded, ms })
            else requestAnimationFrame(frame)
          }
          requestAnimationFrame(frame)
        })
      })
      assert.ok(fast.exact && fast.faded && fast.ms < 1600, `rapid stream should settle with the exact answer: ${JSON.stringify(fast)}`)
      assert.equal(await reply.locator('.ds-markdown-cite').textContent(), '1')
      await page.waitForFunction(() => !document.querySelector('[data-testid="reply-summary"] button[disabled]'))
      assert.equal(await thought.getAttribute('aria-expanded'), 'false')
      assert.equal(await thought.evaluate(node => node === window.__replyThoughtHeader), true)
      await thought.click()
      await page.getByText('正在核对', { exact: true }).waitFor()
    }
  )

  await run('long replies expose completion controls only after the final Markdown arrives', async (page) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.evaluate(() => {
      const a = window.__audit
      a.settings.setApiKey('final-layout-fixture')
      window.Worker = class extends Worker {
        postMessage(request) {
          if (request?.content?.endsWith('**结尾核对通过。**')) {
            window.__publishFinalLayout = () => super.postMessage(request)
          } else {
            super.postMessage(request)
          }
        }
      }
      const original = window.fetch
      window.fetch = (url, init) => {
        if (!String(url).endsWith('/anthropic/v1/messages')) return original(url, init)
        return Promise.resolve(new Response(new ReadableStream({
          start(controller) {
            const encoder = new TextEncoder()
            const emit = event => controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
            emit({ type: 'message_start', message: { usage: { input_tokens: 5 } } })
            emit({ type: 'content_block_start', index: 0, content_block: { type: 'text',
              text: '开头。\n\n' + '沿着岸边慢慢观察水面。\n\n'.repeat(220) + '已收到的段落。' } })
            window.__finishLongLayout = () => {
              emit({ type: 'content_block_delta', index: 0,
                delta: { type: 'text_delta', text: '\n\n**结尾核对通过。**' } })
              emit({ type: 'content_block_stop', index: 0 })
              emit({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 480 } })
              emit({ type: 'message_stop' })
              controller.close()
            }
          },
        }), { headers: { 'content-type': 'text/event-stream' } }))
      }
      a.drafts.setDraftText(null, '描述一篇长文章。')
      a.store.sendMessage(null)
    })
    const reply = page.locator('.ds-assistant-message-main-content')
    await reply.getByText('已收到的段落。', { exact: true }).waitFor()
    await page.evaluate(() => window.__finishLongLayout())
    await page.waitForFunction(() => !!window.__publishFinalLayout)
    const regenerate = page.getByRole('button', { name: '重新生成', exact: true })
    await page.waitForTimeout(700)
    assert.equal(await regenerate.count(), 0, 'the last parsed snapshot is still incomplete')
    await page.getByRole('status').filter({ hasText: '正在排版长回复' }).waitFor()
    await page.evaluate(() => window.__publishFinalLayout())
    await reply.locator('strong').getByText('结尾核对通过。', { exact: true }).waitFor()
    await regenerate.waitFor()
    assert.equal(await page.getByText('正在排版长回复', { exact: true }).count(), 0)
  })

  await run('long assistant replies keep Markdown formatting in the collapsed preview', async (page) => {
    await page.evaluate(async () => {
      const { seed, fixtures: f } = window.__audit
      const text = '## 夜间观察\n\n路面的**反光**取决于角度。\n\n' + '继续观察灯下的湿路面。'.repeat(1_700) + '最后一段。'
      await seed([f.session({ messages: [f.user('reply-preview-q', '说说雨后的街道'), f.assistant('reply-preview-a', text)] })])
    })
    const body = page.locator('.ds-assistant-message-main-content')
    await body.getByRole('heading', { name: '夜间观察', exact: true }).waitFor()
    assert.equal(await body.locator('strong').textContent(), '反光')
    assert.equal((await body.textContent()).includes('最后一段。'), false)
    await page.getByRole('button', { name: /展开全文/ }).click()
    // Expansion parses the saved answer off-thread. Check the rendered end,
    // then ensure the full content and formatting survived the handoff.
    await page.waitForFunction(() => document.querySelector('.ds-assistant-message-main-content')
      ?.textContent.endsWith('最后一段。'))
    assert.equal((await body.textContent()).endsWith('最后一段。'), true)
    assert.equal(await body.locator('strong').textContent(), '反光')
    assert.equal((await body.textContent()).split('继续观察灯下的湿路面。').length - 1, 1700)
  })

  await run('streamed Markdown keeps the stable prefix and revises earlier blocks when needed', async (page) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.evaluate(async () => {
      const a = window.__audit
      const f = a.fixtures
      const prefix = '## 开头\n\n' + '反复核对原始记录。\n\n'.repeat(240)
      const session = a.branches.normalizeSession(f.session({
        id: 'worker-history', messages: [f.user('q', '整理记录'), f.assistant('a', '', { status: 'streaming' })],
      }))
      await a.seed([session])
      window.__updateMarkdown = (heading, suffix, done = false) => {
        const reply = { ...session.messages[1], status: done ? 'done' : 'streaming',
          blocks: [{ type: 'text', text: prefix + heading + '\n\n' + suffix }] }
        a.store.useChatStore.setState({
          sessionCache: { [session.id]: a.branches.replaceReplyBody(session, reply) },
          streaming: done ? {} : { [session.id]: true },
        })
      }
      window.__updateMarkdown('### 待核对', '第一批已收到')
    })
    const body = page.locator('.ds-assistant-message-main-content')
    await body.getByText('第一批已收到', { exact: true }).waitFor()
    const settledHeading = await body.locator('h2').elementHandle()
    await page.evaluate(() => window.__updateMarkdown('### 待核对', '项目 | 结果\n--- | ---\n甲 | 完成'))
    await body.getByRole('cell', { name: '完成' }).waitFor()
    await page.evaluate(() => window.__updateMarkdown('### 定稿', '保留**结论**。\n第二行\n\n- 第一项\n- 第二项', true))
    await body.locator('strong').getByText('结论', { exact: true }).waitFor()
    assert.ok(await settledHeading.evaluate(node => node.isConnected))
    assert.equal(await body.locator('p br').count(), 1)
    assert.deepEqual(await body.locator('li').allTextContents(), ['第一项', '第二项'])
    assert.equal(await body.locator('li span').count(), 0)
    assert.equal(await body.locator('h2').textContent(), '开头')
    assert.equal(await body.locator('h3').textContent(), '定稿')
    assert.equal(await body.locator('table').count(), 0)
    assert.equal(await body.getByText('反复核对原始记录。', { exact: true }).count(), 240)
  })

  await run(
    'scroll edge feedback settles on the active scroll surface and respects reduced motion',
    async (page) => {
      await page.evaluate(async () => {
        const a = window.__audit
        await a.seed([
          a.fixtures.session({
            title: '回弹验收',
            messages: Array.from({ length: 20 }, (_, i) => [
              a.fixtures.user('edge-q-' + i, '问题 ' + i),
              a.fixtures.assistant('edge-a-' + i, '内容。'.repeat(100)),
            ]).flat(),
          }),
        ])
      })
      const chat = page.getByTestId('message-scroll')
      await chat.waitFor()
      const chatStretch = await chat.evaluate(async (node) => {
        const frame = () => new Promise((done) => requestAnimationFrame(done))
        const composer = document.querySelector('[data-testid="chat-composer"]')
        const header = document.querySelector('[data-testid="chat-header"]')
        const read = () => [
          node.scrollTop, node.scrollHeight, node.clientHeight,
          composer?.getBoundingClientRect().top, header?.getBoundingClientRect().top,
        ]
        const emit = (type, y) => {
          const event = new Event(type, { bubbles: true, cancelable: true })
          Object.defineProperty(event, 'touches', {
            value: y ? [{ identifier: 19, clientX: 140, clientY: y }] : [],
          })
          node.dispatchEvent(event)
        }
        node.scrollTop = node.scrollHeight
        await frame()
        const baseline = read()
        emit('touchstart', 420)
        emit('touchmove', 300)
        await frame()
        const rect = node.getBoundingClientRect()
        const active = read()
        const edge = node.dataset.edgeEnd
        emit('touchend')
        await frame()
        const before = node.getBoundingClientRect().height
        emit('touchstart', 300)
        await frame()
        const caught = node.getBoundingClientRect().height
        emit('touchmove', 326)
        await frame()
        const reversed = node.getBoundingClientRect().height
        emit('touchcancel')
        await frame()
        return { baseline, active, edge, height: rect.height, before, caught, reversed, end: read() }
      })
      assert.equal(chatStretch.edge, 'bottom')
      assert.ok(chatStretch.height > chatStretch.baseline[2] + 12)
      assert.deepEqual(chatStretch.active, chatStretch.baseline)
      assert.deepEqual(chatStretch.end, chatStretch.baseline)
      assert.ok(Math.abs(chatStretch.before - chatStretch.caught) < 0.5)
      assert.ok(chatStretch.reversed < chatStretch.caught)
      assert.equal(await chat.getAttribute('data-edge-motion'), null)
      // 设置页内容可能不足一屏，先插入一块撑高的占位，确保容器可滚动。
      await page.evaluate(() => window.__audit.settingsDialog.openSettings('about'))
      await page.evaluate(() => {
        const scroller = document.querySelector('[data-testid="settings-scroll"]')
        const content = scroller?.querySelector('[data-scroll-edge-content]')
        if (!content) return
        const spacer = document.createElement('div')
        spacer.style.height = '2400px'
        spacer.dataset.edgeTestSpacer = ''
        content.appendChild(spacer)
        scroller.scrollTop = 0
      })
      const scroll = page.locator('[data-testid="settings-scroll"]')
      await page.waitForFunction(() => {
        const node = document.querySelector('[data-testid="settings-scroll"]')
        return node && node.scrollHeight > node.clientHeight + 4
      })
      const gesture = async (end = false, bottom = false) =>
        scroll.evaluate(
          (node, { finish, bottom }) => {
            // 事件从内容层派发（冒泡到可滚动容器），滚动位置设在外层容器上
            const target = node.querySelector('[data-scroll-edge-content]') || node
            const emit = (type, distance) => {
              const event = new Event(type, { bubbles: true, cancelable: true })
              Object.defineProperty(event, 'touches', {
                value:
                  type === 'touchend' ? [] : [{ identifier: 17, clientX: 120, clientY: distance }],
              })
              target.dispatchEvent(event)
            }
            if (finish) {
              emit('touchend', 250)
            } else {
              node.scrollTop = bottom ? node.scrollHeight : 0
              emit('touchstart', 180)
              emit('touchmove', bottom ? 110 : 250)
            }
          },
          { finish: end, bottom }
        )
      await scroll.waitFor()
      for (const bottom of [false, true]) {
        const height = await scroll.evaluate((node) => node.scrollHeight)
        await gesture(false, bottom)
        await page.waitForFunction(() => !!document.querySelector('[data-edge-motion="drag"]'))
        const state = await scroll.evaluate((node) => {
          const style = getComputedStyle(node)
          return {
            offset: Number.parseFloat(node.style.getPropertyValue('--fs-edge-shift')),
            ratio: node.getBoundingClientRect().height / node.offsetHeight,
            range: node.scrollHeight,
            edge: node.dataset.edgeEnd,
            shadow: style.boxShadow,
            overscroll: style.overscrollBehaviorY,
          }
        })
        assert.equal(state.range, height)
        assert.equal(state.edge, bottom ? 'bottom' : 'top')
        assert.ok(state.ratio > 1.01 && state.ratio < 1.106)
        assert.ok((bottom ? state.offset < 0 : state.offset > 0) && Math.abs(state.offset) < 60)
        assert.equal(state.shadow, 'none')
        assert.equal(state.overscroll, 'none')
        await gesture(true)
        // A second tap during the rebound used to cancel the animation and leave the content offset.
        await scroll.evaluate((node) => {
          const event = new Event('touchstart', { bubbles: true })
          Object.defineProperty(event, 'touches', { value: [{ identifier: 23, clientX: 30, clientY: 50 }] })
          node.dispatchEvent(event)
          node.dispatchEvent(new Event('touchend', { bubbles: true }))
        })
        await page.waitForFunction(() => !document.querySelector('[data-edge-motion]'))
        assert.equal(await scroll.evaluate((node) => node.style.getPropertyValue('--fs-edge-shift')), '')
      }
      await gesture()
      await page.waitForFunction(() => !!document.querySelector('[data-edge-motion="drag"]'))
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.waitForFunction(() => !document.querySelector('[data-edge-motion]'))
      await gesture()
      await scroll.evaluate(() => new Promise((done) => requestAnimationFrame(done)))
      assert.equal(await scroll.getAttribute('data-edge-motion'), null)
      assert.equal(
        await scroll.evaluate((node) => node.style.getPropertyValue('--fs-edge-shift')),
        ''
      )
      await gesture(true)
    }
  )

  await run('scroll edge stretch handles nested menus, touch flings and wheel input without stealing gestures', async (page) => {
    await page.evaluate(() => window.__audit.settingsDialog.openSettings('home'))
    const scroll = page.getByTestId('settings-scroll')
    await scroll.waitFor()
    const result = await scroll.evaluate(async (outer) => {
      const frame = () => new Promise((done) => requestAnimationFrame(done))
      const inner = document.createElement('div')
      inner.style.cssText = 'height: 220px; overflow: auto;'
      inner.innerHTML = '<div style="height: 950px">测试文件预览</div>'
      outer.appendChild(inner)
      const emit = (type, y, x = 80, count = 1) => {
        const event = new Event(type, { bubbles: true, cancelable: true })
        Object.defineProperty(event, 'touches', {
          value: y ? Array.from({ length: count }, (_, identifier) =>
            ({ identifier, clientX: x, clientY: y })) : [],
        })
        return inner.firstChild.dispatchEvent(event)
      }
      const state = () => [inner.dataset.edgeEnd ?? null, outer.dataset.edgeEnd ?? null]
      emit('touchstart', 180)
      emit('touchmove', 235)
      await frame()
      const top = state()
      emit('touchmove', 295, 80, 2)
      const pinch = state()
      emit('touchstart', 260)
      emit('touchmove', 272, 160)
      await frame()
      const horizontal = state()
      emit('touchend')
      inner.scrollTop = 665
      emit('touchstart', 310)
      const native = emit('touchmove', 250)
      emit('touchend')
      const inside = state()
      // The last few pixels of a native fling arrive after touchend.
      inner.scrollTop = 730
      inner.dispatchEvent(new Event('scroll'))
      await frame()
      await frame()
      const fling = state()
      emit('touchstart', 250)
      emit('touchcancel')
      inner.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 100, ctrlKey: true }))
      await frame()
      const zoom = state()
      inner.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 100 }))
      await frame()
      await frame()
      return { top, pinch, horizontal, native, inside, fling, zoom, wheel: state() }
    })
    assert.equal(result.native, true)
    assert.deepEqual(result.top, ['top', null])
    for (const name of ['pinch', 'horizontal', 'inside', 'zoom']) {
      assert.deepEqual(result[name], [null, null], name)
    }
    assert.deepEqual(result.fling, ['bottom', null])
    assert.deepEqual(result.wheel, ['bottom', null])
    await page.waitForFunction(() => !document.querySelector('[data-edge-motion]'))
  })

  await run('touching the edge of a long draft scrolls the textarea without stretching the editor', async page => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.locator('#fs-startup').waitFor({ state: 'hidden' })
    const touch = await page.context().newCDPSession(page)
    await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
    const draft = Array.from({ length: 55 }, (_, i) => '第' + (i + 1) + '行，明天一起去书店。').join('\n')
    const input = page.getByTestId('chat-composer').locator('textarea')
    const drag = async (field, edge, dy, selected = false) => {
      const start = await field.evaluate(async (el, { edge, selected }) => {
        // The persona editor grows with its content. Check its scrollable
        // ancestor too, or the field-only assertion would pass even on a regression.
        const scroller = el.id === 'persona-prompt' ? el.closest('[data-scroll-edge]') : el
        el.setSelectionRange(2, selected ? 6 : 2)
        // The keyboard, expanding draft and page transition can all change
        // the visible rectangle. Wait for a stable, hit-testable point.
        const deadline = performance.now() + 3000
        let previous
        do {
          scroller.scrollTop = edge === 'top' ? 0 : scroller.scrollHeight
          await new Promise(resolve => requestAnimationFrame(resolve))
          const rect = el.getBoundingClientRect()
          const outer = scroller.getBoundingClientRect()
          const top = Math.max(rect.top, outer.top + (el === scroller ? 0 : 64), 0)
          const bottom = Math.min(rect.bottom, outer.bottom, innerHeight)
          const x = Math.round(rect.left + rect.width / 2)
          const y = Math.round((top + bottom) / 2)
          const range = scroller.scrollHeight - scroller.clientHeight
          const key = [x, y, range, scroller.scrollTop].join('/')
          if (key === previous && range > 40 && bottom - top > 24 &&
              document.elementFromPoint(x, y) === el) return { x, y, top: scroller.scrollTop }
          previous = key
        } while (performance.now() < deadline)
        throw Error('Editor unavailable: ' + (el.id || 'composer') + ' ' + edge + ' @ ' + previous)
      }, { edge, selected })
      try {
        for (let i = 0; i <= 6; i++) {
          await touch.send('Input.dispatchTouchEvent', {
            type: i ? 'touchMove' : 'touchStart',
            touchPoints: [{ x: start.x, y: start.y + dy * i / 6 }],
          })
        }
        const after = await field.evaluate(async el => {
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
          const scroller = el.id === 'persona-prompt' ? el.closest('[data-scroll-edge]') : el
          return {
            top: scroller.scrollTop, selection: [el.selectionStart, el.selectionEnd],
            stretching: !!el.closest('[data-edge-motion]'),
            scale: el.style.getPropertyValue('--fs-edge-scale'),
            shift: el.style.getPropertyValue('--fs-edge-shift'),
          }
        })
        assert.equal(after.stretching, false)
        assert.equal(after.scale, '')
        assert.equal(after.shift, '')
        assert.deepEqual(after.selection, [2, selected ? 6 : 2])
        assert.equal(await field.inputValue(), draft)
        return after.top - start.top
      } finally {
        await touch.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
      }
    }
    const check = async field => {
      assert.equal(await drag(field, 'top', 90), 0)
      assert.equal(await drag(field, 'bottom', -90), 0)
      assert.ok(await drag(field, 'top', -90) > 0, 'Scrolling inside the editor must still work')
      assert.ok(await drag(field, 'bottom', 90, true) < 0, 'A selection survives scrolling back')
    }
    await input.fill(draft)
    const expand = page.getByRole('button', { name: '展开编辑', exact: true })
    await expand.waitFor()
    await check(input)
    await expand.click()
    const collapse = page.getByRole('button', { name: '收起编辑', exact: true })
    await collapse.click({ trial: true })
    await check(input)
    await collapse.click()
    await expand.click({ trial: true })
    await page.evaluate(() => window.__audit.settingsDialog.openSettings('personas'))
    await page.getByRole('button', { name: /新建人设/ }).click()
    const instructions = page.locator('#persona-prompt')
    await instructions.fill(draft)
    await check(instructions)
    await touch.detach()
  })

  await run(
    'offline document viewers retain PDF and PPT geometry and styled XLSX cells',
    async (page) => {
      const files = [
        ['版式.pdf', 'application/pdf', samplePDF()],
        [
          '演示.pptx',
          'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          sampleDeck(),
        ],
        [
          '汇总.xlsx',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          sampleSheet(),
        ],
      ].map(([name, mimeType, data], index) => ({
        name,
        mimeType,
        id: 'layout-' + index,
        bytes: Array.from(data),
      }))
      const external = []
      page.on('request', (request) => {
        if (/^https?:\/\/(?!127\.0\.0\.1)/.test(request.url())) external.push(request.url())
      })
      await page.evaluate(async (fixtures) => {
        const a = window.__audit
        const artifacts = fixtures.map(({ name, mimeType, id, bytes }) => ({
          name,
          mimeType,
          id,
          serverId: null,
          size: bytes.length,
          isImage: false,
        }))
        await a.seed(
          [
            a.fixtures.session({
              id: 'layout-fixture',
              mode: 'agent',
              messages: [
                a.fixtures.user('layout-q', '核对三种文件的版式'),
                a.fixtures.assistant('layout-r', '文件已准备。', {
                  task: { plan: [], steps: [], artifacts },
                }),
              ],
            }),
          ],
          fixtures.map(({ id, bytes, mimeType }) => ({
            id,
            blob: new Blob([new Uint8Array(bytes)], { type: mimeType }),
          }))
        )
      }, files)
      if (process.env.FREESEEK_TASK_PREVIEWS) {
        const backup = await page.evaluate(async () => {
          const exported = await window.__audit.backup.exportHistory()
          return Array.from(new Uint8Array(await exported.blob.arrayBuffer()))
        })
        await mkdir('tmp/regression/task', { recursive: true })
        await writeFile('tmp/regression/task/layout-native-fixture.zip', Uint8Array.from(backup))
      }
      const open = async (name) => {
        await page.getByTestId('session-artifacts-button').click()
        await page.getByRole('button', { name: '预览 ' + name, exact: true }).click()
        return page.getByRole('dialog', { name: '预览 ' + name, exact: true })
      }
      const ratio = async (dialog, expected) => {
        const image = dialog.getByTestId('rendered-artifact-page')
        await image.waitFor()
        await page.waitForFunction(
          ({ expected: value }) => {
            const image = document.querySelector('[data-testid="rendered-artifact-page"]')
            return (
              !!image?.naturalHeight &&
              Math.abs(image.naturalWidth / image.naturalHeight - value) < 0.02
            )
          },
          { expected }
        )
      }
      const slideInk = (slide) =>
        slide.getByTestId('rendered-artifact-page').evaluate((image) => {
          const canvas = document.createElement('canvas')
          canvas.width = image.naturalWidth
          canvas.height = image.naturalHeight
          const context = canvas.getContext('2d')
          context.drawImage(image, 0, 0)
          // Sample inside the blue rectangle, clear of the slide's white background.
          const { data, width, height } = context.getImageData(
            Math.ceil(canvas.width * 0.14), Math.ceil(canvas.height * 0.103),
            Math.floor(canvas.width * 0.52), Math.floor(canvas.height * 0.128)
          )
          const bands = [0, 0]
          let x = 0
          let y = 0
          for (let row = 0; row < height; row++) {
            for (let col = 0; col < width; col++) {
              const offset = 4 * (row * width + col)
              if (data[offset] > 170 && data[offset + 1] > 170 && data[offset + 2] > 170) {
                bands[row * 2 >= height ? 1 : 0]++
                x += col
                y += row
              }
            }
          }
          const count = bands[0] + bands[1]
          return { bands, count, x: x / count / width, y: y / count / height }
        })
      const capture = async (name) => {
        if (process.env.FREESEEK_TASK_PREVIEWS) {
          await page.screenshot({ path: 'tmp/regression/task/' + name + '.png', animations: 'disabled' })
        }
      }
      const saveOriginal = async (dialog, name) => {
        const download = page.waitForEvent('download')
        await dialog.getByRole('button', { name: '保存原件', exact: true }).click()
        const original = await download
        assert.equal(original.suggestedFilename(), name)
        assert.deepEqual(
          await readFile(await original.path()),
          Buffer.from(files.find((file) => file.name === name).bytes)
        )
        if (process.env.FREESEEK_TASK_PREVIEWS) {
          await original.saveAs('tmp/regression/task/' + name)
        }
      }
      const close = async (dialog) => {
        await page.keyboard.press('Escape')
        await dialog.waitFor({ state: 'hidden' })
        await page.keyboard.press('Escape')
        await page
          .getByRole('dialog', { name: '对话成果', exact: true })
          .waitFor({ state: 'hidden' })
      }
      const pdf = await open('版式.pdf')
      await ratio(pdf, 0.5)
      await capture('pdf-page-1')
      // Hold only the matching page's text until the user dismisses search or turns the page.
      await page.evaluate(async (bytes) => {
        const loading = window.freeseekPdfRuntime.getDocument({ data: new Uint8Array(bytes) })
        const sample = await loading.promise
        const prototype = Object.getPrototypeOf(await sample.getPage(1))
        await loading.destroy()
        const readText = prototype.getTextContent
        window.__delayPdfHit = (target) => {
          prototype.getTextContent = async function (...args) {
            const content = await readText.apply(this, args)
            if (this.pageNumber === target) {
              prototype.getTextContent = readText
              await new Promise((resolve) => { window.__releasePdfHit = resolve })
            }
            return content
          }
        }
      }, files[0].bytes)
      const toggleSearch = pdf.getByRole('button', { name: '在文件中查找', exact: true })
      const query = pdf.getByRole('searchbox')
      const delayMatch = async (target, text) => {
        await page.evaluate((number) => window.__delayPdfHit(number), target)
        await query.fill(text)
        await query.press('Enter')
        await page.waitForFunction(() => Boolean(window.__releasePdfHit))
      }
      const releaseMatch = () => page.evaluate(async () => {
        window.__releasePdfHit()
        delete window.__releasePdfHit
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      })
      await toggleSearch.click()
      await delayMatch(2, 'Landscape')
      await query.press('Escape')
      await query.waitFor({ state: 'hidden' })
      await releaseMatch()
      assert.equal(await pdf.getByText('1/2 页', { exact: true }).count(), 1)
      await toggleSearch.click()
      assert.ok(await pdf.getByRole('button', { name: '查找', exact: true }).isEnabled())
      await delayMatch(1, 'FreeSeek')
      await pdf.getByRole('button', { name: '下一页', exact: true }).click()
      await releaseMatch()
      assert.equal(await pdf.getByText('2/2 页', { exact: true }).count(), 1)
      await ratio(pdf, 2)
      await query.press('Enter')
      await ratio(pdf, 0.5)
      await query.press('Escape')
      await pdf.getByRole('button', { name: '下一页', exact: true }).click()
      await ratio(pdf, 2)
      await capture('pdf-page-2')
      await saveOriginal(pdf, '版式.pdf')
      await pdf.getByRole('button', { name: '放大', exact: true }).click()
      await pdf.getByText('120%', { exact: true }).waitFor()
      await close(pdf)
      const reopened = await open('版式.pdf')
      await ratio(reopened, 2)
      await reopened.getByText('120%', { exact: true }).waitFor()
      await close(reopened)
      const slides = await open('演示.pptx')
      await ratio(slides, 4 / 3)
      await capture('ppt-slide-1')
      const customInk = await slideInk(slides)
      assert.ok(customInk.count > 30, 'custom run text appears inside the slide shape')
      assert.ok(Math.abs(customInk.x - 0.5) < 0.12 && Math.abs(customInk.y - 0.5) < 0.18)
      await slides.getByRole('button', { name: '下一页', exact: true }).click()
      await slides.getByText('2/2 页', { exact: true }).waitFor()
      await ratio(slides, 4 / 3)
      await capture('ppt-slide-2')
      const inheritedInk = await slideInk(slides)
      assert.ok(inheritedInk.bands.every((count) => count > 30), 'both inherited-style lines appear')
      assert.ok(Math.abs(inheritedInk.x - 0.5) < 0.12 && Math.abs(inheritedInk.y - 0.5) < 0.18)
      await saveOriginal(slides, '演示.pptx')
      await close(slides)
      const sheet = await open('汇总.xlsx')
      const merged = sheet.getByRole('columnheader', { name: '费用汇总' })
      await merged.waitFor()
      assert.equal(await merged.getAttribute('colspan'), '2')
      assert.equal(
        await merged.evaluate((node) => getComputedStyle(node).backgroundColor),
        'rgb(36, 74, 108)'
      )
      const result = sheet.getByRole('cell', { name: '42.00', exact: true })
      await result.click()
      await sheet.getByText('单元格公式 · =40+2', { exact: true }).waitFor()
      await capture('xlsx-styled-sheet')
      await saveOriginal(sheet, '汇总.xlsx')
      assert.deepEqual(
        external.filter((url) => /googleapis|fonts\.gstatic|unpkg|cdn/i.test(url)),
        []
      )
    }
  )
}
