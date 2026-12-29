const { labelsFor } = require('./language.cjs')
const { Menu } = require('electron')

const createAppMenu = (window, locale) => {
  const menu = labelsFor(locale)
  const command = (id, label, accelerator) => ({
    id,
    label,
    accelerator,
    click: () => {
      const contents = window()?.webContents
      if (contents && !contents.isDestroyed()) {
        contents.send('freeseek:desktop-command', id)
      }
    },
  })
  return Menu.buildFromTemplate([
    {
      label: menu.file,
      submenu: [
        command('new-chat', menu.newChat, 'CommandOrControl+N'),
        command('settings', menu.settings, 'CommandOrControl+,'),
        { type: 'separator' },
        { role: 'quit', label: menu.quit },
      ],
    },
    {
      label: menu.edit,
      submenu: [
        { role: 'undo', label: menu.undo },
        { role: 'redo', label: menu.redo },
        { type: 'separator' },
        { role: 'cut', label: menu.cut },
        { role: 'copy', label: menu.copy },
        { role: 'paste', label: menu.paste },
        { role: 'selectAll', label: menu.selectAll },
        { type: 'separator' },
        command('search', menu.search, 'CommandOrControl+F'),
      ],
    },
    {
      label: menu.view,
      submenu: [
        command('regenerate', menu.regenerate, 'CommandOrControl+R'),
        { type: 'separator' },
        { role: 'resetZoom', label: menu.resetZoom },
        { role: 'zoomIn', label: menu.zoomIn },
        { role: 'zoomOut', label: menu.zoomOut },
        { role: 'togglefullscreen', label: menu.fullscreen },
      ],
    },
  ])
}

module.exports = { createAppMenu }
