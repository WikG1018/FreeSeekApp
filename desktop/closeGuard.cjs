const { labelsFor } = require('./language.cjs')
// Only an explicit close of this window can ask the renderer to flush a snapshot.
// A late result must not close a window the user chose to keep open.
const protectWindowClose = (window, ipc, dialog, language, diagnostics, onCancel) => {
  const renderer = window.webContents
  let ready = false
  let closing = false
  let waiting = false
  let serial = 0
  let timer
  const fromApp = event => event.sender === renderer && event.senderFrame === renderer.mainFrame &&
    event.senderFrame?.url.split(/[?#]/, 1)[0] === 'freeseek://app/'
  const onReady = event => {
    if (fromApp(event)) ready = true
  }
  const finish = async (id, saved) => {
    if (!waiting || id !== serial || window.isDestroyed()) return
    clearTimeout(timer)
    serial++
    if (saved !== true) {
      diagnostics.record('desktop.close-save-unconfirmed', {}, 'warn')
      const text = labelsFor(language())
      const draftRisk = saved === 'draft-attachments' || saved === 'draft-unsaved'
      const choice = await dialog.showMessageBox(window, {
        type: 'warning',
        title: 'FreeSeek',
        message: draftRisk
          ? (saved === 'draft-attachments' ? text.attachments : text.drafts)
          : text.closeWarning,
        detail: draftRisk ? text.draftDetail : text.closeDetail,
        buttons: [text.returnToApp, text.exitAnyway],
        defaultId: 0,
        cancelId: 0,
      }).catch(() => ({ response: 0 }))
      if (choice.response !== 1 || window.isDestroyed()) {
        waiting = false
        onCancel?.()
        return
      }
    }
    closing = true
    window.close()
  }
  const onResult = (event, id, saved) => {
    if (fromApp(event)) void finish(id, saved)
  }
  ipc.on('freeseek:close-ready', onReady)
  ipc.on('freeseek:close-result', onResult)
  renderer.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) ready = false
  })
  window.on('close', event => {
    if (event.defaultPrevented || closing || !ready || renderer.isDestroyed() || renderer.isCrashed()) return
    event.preventDefault()
    if (waiting) return
    waiting = true
    const id = ++serial
    timer = setTimeout(() => void finish(id, false), 8000)
    try {
      renderer.send('freeseek:close-request', id)
    } catch {
      void finish(id, false)
    }
  })
  window.once('closed', () => {
    clearTimeout(timer)
    ipc.removeListener('freeseek:close-ready', onReady)
    ipc.removeListener('freeseek:close-result', onResult)
  })
}

module.exports = { protectWindowClose }
