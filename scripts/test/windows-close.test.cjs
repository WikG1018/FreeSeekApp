const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { setImmediate: turn } = require('node:timers/promises')
const { protectWindowClose } = require('../../desktop/closeGuard.cjs')

const fixture = (language = true, onCancel) => {
  const ipc = new EventEmitter()
  const window = new EventEmitter()
  const requests = []
  const warnings = []
  const frame = { url: 'freeseek://app/' }
  let closed = false
  let choice = 0
  const renderer = Object.assign(new EventEmitter(), {
    mainFrame: frame,
    isCrashed: () => false,
    isDestroyed: () => closed,
    send: (channel, id) => requests.push({ channel, id }),
  })
  window.webContents = renderer
  window.isDestroyed = () => closed
  window.close = () => {
    const e = { preventDefault() { this.defaultPrevented = true } }
    window.emit('close', e)
    if (!e.defaultPrevented) {
      closed = true
      window.emit('closed')
    }
  }
  const dialog = {
    async showMessageBox(_window, options) {
      warnings.push(options)
      return { response: choice }
    },
  }
  protectWindowClose(window, ipc, dialog, () => language, { record() {} }, onCancel)
  const main = { sender: renderer, senderFrame: frame }
  ipc.emit('freeseek:close-ready', main)
  return {
    window, ipc, requests, warnings,
    exitAnyway() { choice = 1 },
    reply: (id, saved, sender = main) => ipc.emit('freeseek:close-result', sender, id, saved),
  }
}

test('repeated close waits for one save, ignores unrelated frames and cleans up', () => {
  const { window, ipc, requests, reply } = fixture()
  window.close()
  window.close()
  assert.equal(requests.length, 1)
  assert.equal(requests[0].channel, 'freeseek:close-request')
  reply(requests[0].id, true, { sender: window.webContents, senderFrame: { url: 'freeseek://app/' } })
  assert.equal(window.isDestroyed(), false)
  reply(requests[0].id, true)
  assert.equal(window.isDestroyed(), true)
  assert.equal(ipc.listenerCount('freeseek:close-result'), 0)
})

test('a failed save defaults to staying open and escape never approves exit', async () => {
  const { window, requests, warnings, reply, exitAnyway } = fixture()
  window.close()
  reply(requests[0].id, false)
  await turn()
  assert.equal(warnings[0].defaultId, 0)
  assert.equal(warnings[0].cancelId, 0)
  window.close()
  reply(requests[0].id, true)
  assert.equal(window.isDestroyed(), false)
  exitAnyway()
  reply(requests[1].id, false)
  await turn()
  assert.equal(window.isDestroyed(), true)
})

test('cancelling an unsaved close notifies the caller so quit state can reset', async () => {
  let cancelled = 0
  const { window, requests, reply } = fixture(true, () => cancelled++)
  window.close()
  reply(requests[0].id, 'draft-unsaved')
  await turn()
  assert.equal(cancelled, 1)
  assert.equal(window.isDestroyed(), false)
})

test('unsent drafts get a specific warning and are not closed by default', async () => {
  for (const [result, message] of [['draft-attachments', '未发送的附件'], ['draft-unsaved', '草稿文字']]) {
    const { window, requests, reply, warnings } = fixture()
    window.close()
    reply(requests[0].id, result)
    await turn()
    assert.ok(warnings[0].message.includes(message))
    assert.equal(window.isDestroyed(), false)
    window.close()
    reply(requests[1].id, true)
    assert.equal(window.isDestroyed(), true)
  }
})

test('a silent renderer cannot auto-close the window after timeout', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { window, requests, warnings, reply } = fixture()
  window.close()
  t.mock.timers.tick(8000)
  await turn()
  assert.equal(warnings.length, 1)
  reply(requests[0].id, true)
  assert.equal(window.isDestroyed(), false)
  window.close()
  reply(requests[1].id, true)
  assert.equal(window.isDestroyed(), true)
})
test('desktop prompts support every app language without changing the default close action', async () => {
  const { supportedLanguage, systemLanguage, labelsFor } = require('../../desktop/language.cjs')
  const languages = require('../../desktop/languages.json')
  assert.equal(systemLanguage('zh-Hant-HK'), 'zh-TW')
  assert.equal(systemLanguage('zh-Hans-TW'), 'zh-CN')
  assert.equal(systemLanguage('pt-PT'), 'pt-BR')
  assert.equal(systemLanguage('in_ID'), 'id-ID')
  assert.equal(systemLanguage('en-AU'), 'en-US')
  assert.equal(systemLanguage('bad'), 'en-US')
  for (const bad of [null, true, 'constructor', '__proto__', '../languages']) {
    assert.equal(supportedLanguage(bad),false)
  }
  assert.equal(Object.keys(languages).length, 13)
  for (const [locale,labels] of Object.entries(languages)) {
    for (const key of ['goalSaveFailed', 'goalTrayRunning', 'openApp', 'pauseGoal',
      'pauseAndQuit', 'quitApp', 'goalRunning', 'continueInTray', 'cancel']) {
      assert.ok(labels[key]?.trim(), locale + ' missing ' + key)
    }
    assert.deepEqual(Object.keys(labels), Object.keys(languages['en-US']))
    assert.equal(supportedLanguage(locale),true)
    assert.equal(labelsFor(locale),labels)
    const { window, requests, warnings, reply } = fixture(locale)
    window.close()
    reply(requests[0].id,'draft-attachments')
    await turn()
    assert.equal(warnings[0].message,labels.attachments)
    assert.equal(warnings[0].defaultId,0)
    assert.equal(warnings[0].buttons[0],labels.returnToApp)
    assert.equal(window.isDestroyed(),false)
    window.close()
    reply(requests[1].id,true)
  }
})
