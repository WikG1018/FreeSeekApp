const { contextBridge, ipcRenderer } = require('electron')

if (process.platform === 'win32') {
  contextBridge.exposeInMainWorld('freeseekCaption', {
    icon: (classic, shortcuts) => ipcRenderer.send('freeseek:caption-icon', classic, shortcuts),
    palette: (background, foreground) => ipcRenderer.send('freeseek:caption-palette', background, foreground),
    menu: () => ipcRenderer.send('freeseek:caption-menu'),
  })
  ipcRenderer.on('freeseek:caption-fullscreen', (_event, fullscreen) => {
    document.documentElement?.toggleAttribute('data-fs-fullscreen', fullscreen === true)
  })
}

contextBridge.exposeInMainWorld('freeseekBeforeClose', (save) => {
  const listener = async (_event, id) => {
    let saved = false
    try {
      const result = await save()
      saved = result === 'draft-unsaved' || result === 'draft-attachments' ? result : result === true
    } catch {
      // The main window offers a way back if the renderer cannot commit its data.
    }
    ipcRenderer.send('freeseek:close-result', id, saved)
  }
  ipcRenderer.on('freeseek:close-request', listener)
  ipcRenderer.send('freeseek:close-ready')
  return () => ipcRenderer.removeListener('freeseek:close-request', listener)
})

contextBridge.exposeInMainWorld('freeseekDesktopDiagnostics', () =>
  ipcRenderer.invoke('freeseek:diagnostics:snapshot')
)

contextBridge.exposeInMainWorld('freeseekCopyTaskOutput', (options) =>
  ipcRenderer.invoke('freeseek:file:copy-task-output', options)
)
contextBridge.exposeInMainWorld('freeseekOpenTaskOutput', (options) =>
  ipcRenderer.invoke('freeseek:file:open-task-output', options)
)
contextBridge.exposeInMainWorld('freeseekOfficePreview', (options) =>
  ipcRenderer.invoke('freeseek:file:office-layout', options)
)

contextBridge.exposeInMainWorld('freeseekWindowsUpdate', {
  get: (options) => ipcRenderer.invoke('freeseek:update:get', options),
  hasFile: (options) => ipcRenderer.invoke('freeseek:update:has', options),
  probe: (options) => ipcRenderer.invoke('freeseek:update:probe', options),
  download: (options) => ipcRenderer.invoke('freeseek:update:download', options),
  install: (options) => ipcRenderer.invoke('freeseek:update:install', options),
  addListener: async (_event, receive) => {
    const listener = (_ipcEvent, progress) => receive(progress)
    ipcRenderer.on('freeseek:update:progress', listener)
    return { remove: async () => ipcRenderer.removeListener('freeseek:update:progress', listener) }
  },
})

contextBridge.exposeInMainWorld('freeseekPublicWeb', {
  read: (options) => ipcRenderer.invoke('freeseek:task-web:read', options),
  cancel: (options) => ipcRenderer.invoke('freeseek:task-web:cancel', options),
})

contextBridge.exposeInMainWorld('freeseekDesktopMenu', {
  setLocale: (locale) => ipcRenderer.send('freeseek:desktop-menu-locale', locale),
  subscribe: (receive) => {
    const listener = (_event, command) => receive(command)
    ipcRenderer.on('freeseek:desktop-command', listener)
    return () => ipcRenderer.removeListener('freeseek:desktop-command', listener)
  },
})

if (process.argv.includes('--freeseek-goal-smoke')) {
  contextBridge.exposeInMainWorld(
    'freeseekAgentGoals',
    Object.fromEntries(
      ['permission', 'start', 'snapshot', 'control', 'file', 'forget'].map((method) => [
        method,
        (args) => ipcRenderer.invoke('freeseek:goal:' + method, args),
      ])
    )
  )
}

contextBridge.exposeInMainWorld('freeseekSync', Object.fromEntries(
  ['dav', 'listen', 'accept', 'connect', 'send', 'receive', 'close',
    'discover', 'nextBeacon', 'beacon',
    'saveSecret', 'hasSecret', 'readSecret', 'clearSecret'].map((method) => [method, async (options) => {
    const result = await ipcRenderer.invoke('freeseek:sync:' + method, options)
    if (result.error) {
      throw Object.assign(new Error(result.error), { code: result.error })
    }
    return result.value
  }])
))
