// Only an explicit close of this window can ask the renderer to flush a snapshot.
// A late result must not close a window the user chose to keep open.
const protectWindowClose = (window, ipc, dialog, chinese, diagnostics) => {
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
      const zh = chinese()
      const draftRisk = saved === 'draft-attachments' || saved === 'draft-unsaved'
      const choice = await dialog.showMessageBox(window, {
        type: 'warning',
        title: 'FreeSeek',
        message: zh ? '最近的聊天可能还没保存好' : 'Your latest messages may not be saved',
        detail: zh ? '现在退出可能会丢失刚收到的内容。可以先返回应用，稍后再试。' :
          'Closing now could lose part of the reply. Return to FreeSeek and try again in a moment.',
        ...(draftRisk && {
          message: saved === 'draft-attachments'
            ? (zh ? '草稿里还有未发送的附件' : 'Your drafts include unsent attachments')
            : (zh ? '有草稿文字还没保存' : 'Some draft text could not be saved'),
          detail: zh ? '现在退出会丢失未保存的草稿内容。可以先返回应用，发送或另存这些内容。'
            : 'Unsaved draft content will be lost on exit. Return to FreeSeek to send or save it first.',
        }),
        buttons: zh ? ['返回应用', '仍然退出'] : ['Return to FreeSeek', 'Exit anyway'],
        defaultId: 0,
        cancelId: 0,
      }).catch(() => ({ response: 0 }))
      if (choice.response !== 1 || window.isDestroyed()) {
        waiting = false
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
