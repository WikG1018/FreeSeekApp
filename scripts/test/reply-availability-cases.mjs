import assert from 'node:assert/strict'

const start = async (page, scenario, official = true) => {
  await page.evaluate(
    async ({ scenario, official }) => {
      const a = window.__audit
      a.settings.setSearch(false)
      a.settings.setThinking(false)
      if (official) {
        a.settings.setApiKey('availability-fixture')
      } else {
        a.providers.saveProvider(
          {
            ...a.providers.emptyProfile(),
            name: '自定义模型',
            url: 'https://availability.invalid/v1',
            apiKey: 'availability-fixture',
            model: 'test-model',
          },
          true
        )
      }
      const limit = scenario === 'wait' ? 90_000 : 500
      Object.assign(a.sse.streamIdle, {
        timeoutMs: limit,
        longTimeoutMs: limit,
        progressTimeoutMs: limit,
        reconnectWaitMs: 160,
      })
      await a.seed([a.fixtures.session({ id: 'network-state', title: '模型回复测试' })])
      const original = window.fetch
      window.replyCalls = 0
      window.fetch = async (url, init) => {
        if (!String(url).endsWith(official ? '/anthropic/v1/messages' : '/chat/completions')) {
          return original(url, init)
        }
        window.replyCalls++
        if (scenario === 'headers' || scenario === 'wait') {
          return new Promise((resolve, reject) => {
            window.failReply = () => reject(new TypeError('Failed to fetch'))
            init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true })
          })
        }
        if (typeof scenario === 'number') {
          return new Response('<html>private gateway error</html>', { status: scenario })
        }
        if (scenario === 'unreachable') throw new TypeError('Failed to fetch')
        if (scenario === 'json-wait') {
          return new Response(new ReadableStream(), {
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return new Response(
          new ReadableStream({
            start(controller) {
              const data =
                scenario === 'silent'
                  ? ': ping\n\n'
                  : 'event: error\ndata: ' +
                    JSON.stringify({
                      error: {
                        type: scenario,
                        message:
                          scenario === 'overloaded_error' ? undefined : 'provider diagnostic',
                      },
                    }) +
                    '\n\n'
              controller.enqueue(new TextEncoder().encode(data))
              if (scenario !== 'silent') controller.close()
            },
          }),
          { headers: { 'Content-Type': 'text/event-stream' } }
        )
      }
      a.drafts.setDraftText('network-state', '请问今天有什么新闻？')
      a.store.sendMessage('network-state')
    },
    { scenario, official }
  )
  await page.waitForFunction(() => window.replyCalls > 0)
}

const check = async (page, message, key) => {
  await page.getByText(message, { exact: true }).waitFor()
  const result = await page.evaluate(async () => {
    const a = window.__audit
    await a.waitIdle()
    const error = a.store.useChatStore
      .getState()
      .sessionCache['network-state'].messages.at(-1).error
    const { events } = await a.diagnostics.readDiagnosticLogs()
    const details = events.findLast((e) => e.event === 'reply.settled')?.details
    return {
      noticeKey: details?.noticeKey,
      attempts: window.replyCalls,
      offline: error?.offline,
      localKey: error?.localMessage?.key,
    }
  })
  assert.equal(result.noticeKey, key)
  assert.equal(result.attempts, 1)
  assert.doesNotMatch(
    await page.locator('body').innerText(),
    /private gateway error|provider diagnostic|请检查网络|请检查你的网络/
  )
  return result
}

export const runReplyAvailabilityCases = async (run) => {
  await run(
    'reply availability recognises a custom JSON body timeout after connection',
    async (page) => {
      await page.clock.install()
      await start(page, 'json-wait', false)
      await page.waitForFunction(
        () =>
          window.__audit.store.useChatStore.getState().sessionCache['network-state'].messages.at(-1)
            .status === 'streaming'
      )
      await page.clock.fastForward(61_000)
      const result = await check(
        page,
        '已连接模型服务，但未收到回复。请稍后重试。',
        'replyNoContentTimeout'
      )
      assert.equal(result.localKey, 'streamProgressTimeout')
    }
  )
  for (const official of [true, false]) {
    const protocol = official ? 'DeepSeek' : 'custom'
    await run(
      'reply availability distinguishes initial timeout (' + protocol + ')',
      async (page) => {
        await start(page, 'headers', official)
        const result = await check(
          page,
          '等待超时，未收到模型响应。请稍后重试。',
          'streamIdleTimeout'
        )
        assert.equal(result.localKey, 'streamIdleTimeout')
        await page.evaluate(() => window.__audit.settings.setLocale('en-US'))
        await page
          .getByText(
            'Timed out waiting for the model service to respond. Please try again later.',
            { exact: true }
          )
          .waitFor()
      }
    )
    await run(
      'reply availability distinguishes a connected but silent stream (' + protocol + ')',
      async (page) => {
        await start(page, 'silent', official)
        const result = await check(
          page,
          '已连接模型服务，但未收到回复。请稍后重试。',
          'replyNoContentTimeout'
        )
        assert.equal(result.localKey, 'streamProgressTimeout')
      }
    )
  }
  for (const [scenario, label, key] of [
    [504, '模型服务响应超时，请稍后重试。', 'replyServiceTimeout'],
    [503, '模型服务暂时不可用，请稍后重试。', 'replyServiceUnavailable'],
    [502, '模型服务暂时不可用，请稍后重试。', 'replyServiceUnavailable'],
    [408, '模型服务接收请求超时，请重试。', 'replyRequestTimeout'],
    [429, '请求过于频繁，请稍后再试', 'replyRateLimited'],
    ['unreachable', '暂时连不上模型服务，请稍后重试。', 'replyConnectionFailed'],
    ['overloaded_error', '模型服务繁忙，请稍后重试。', 'completionServerBusyToast'],
    ['upstream_timeout', '模型服务响应超时，请稍后重试。', 'replyServiceTimeout'],
  ]) {
    await run('reply availability classifies ' + scenario, async (page) => {
      await start(page, scenario, scenario !== 'upstream_timeout')
      await check(page, label, key)
    })
  }
  await run(
    'reply availability keeps previous failures independent of the current network',
    async (page) => {
      await page.evaluate(async () => {
        const a = window.__audit
        const f = a.fixtures
        const failures = [
          { kind: 'network', localMessage: { key: 'streamIdleTimeout' } },
          { kind: 'network', localMessage: { key: 'streamProgressTimeout' } },
          { kind: 'http', status: 504, localMessage: { key: 'providerHttpError' } },
          { kind: 'network', localMessage: { key: 'providerNetworkTls' } },
        ]
        await a.seed([
          f.session({
            id: 'previous',
            messages: failures.flatMap((failure, i) => [
              f.user('question' + i, '之前的问题 ' + i),
              f.assistant('reply' + i, i === 1 ? '已经收到的回复。' : '', {
                status: 'error',
                error: { message: 'original failure', ...failure },
              }),
            ]),
          }),
        ])
      })
      await page.context().setOffline(true)
      await page.getByText('等待超时，未收到模型响应。请稍后重试。', { exact: true }).waitFor()
      await page.getByText(/长时间没有收到模型的新内容/).waitFor()
      await page.getByText('模型服务响应超时，请稍后重试。', { exact: true }).waitFor()
      await page.getByText(/无法建立安全连接/).waitFor()
      assert.doesNotMatch(
        await page.locator('body').innerText(),
        /设备断网|请检查网络|original failure/
      )
    }
  )
  await run(
    'reply availability shows a longer wait and persists only observed offline failures',
    async (page) => {
      await page.clock.install()
      await start(page, 'wait')
      const activity = page.getByTestId('reply-activity')
      await activity.getByText('等待模型响应', { exact: true }).waitFor()
      await page.clock.fastForward(21_000)
      await activity.getByText('模型暂未回复，仍在等待', { exact: true }).waitFor()
      await page.context().setOffline(true)
      await activity.getByText('设备已离线，等待网络恢复', { exact: true }).waitFor()
      await page.evaluate(() => window.failReply())
      const message = '设备断网了，重新联网后请重试。'
      const result = await check(page, message, 'replyDeviceOffline')
      assert.equal(result.offline, true)
      await page.context().setOffline(false)
      await page.evaluate(async () => {
        const a = window.__audit
        const session = await a.db.loadSession('network-state')
        if (!session.messages.at(-1).error.offline) throw Error('Missing connectivity snapshot')
        await a.seed([session])
      })
      await page.getByText(message, { exact: true }).waitFor()
    }
  )
}
