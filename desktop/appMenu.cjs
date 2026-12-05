const { Menu } = require('electron')

const createAppMenu = (window, chinese) => {
  const label = (zh, en) => chinese ? zh : en
  const command = (id, zh, en, accelerator) => ({
    id,
    label: label(zh, en),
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
      label: label('文件', 'File'),
      submenu: [
        command('new-chat', '新对话', 'New chat', 'CommandOrControl+N'),
        command('settings', '设置', 'Settings', 'CommandOrControl+,'),
        { type: 'separator' },
        { role: 'quit', label: label('退出', 'Quit') },
      ],
    },
    {
      label: label('编辑', 'Edit'),
      submenu: [
        { role: 'undo', label: label('撤销', 'Undo') },
        { role: 'redo', label: label('重做', 'Redo') },
        { type: 'separator' },
        { role: 'cut', label: label('剪切', 'Cut') },
        { role: 'copy', label: label('复制', 'Copy') },
        { role: 'paste', label: label('粘贴', 'Paste') },
        { role: 'selectAll', label: label('全选', 'Select all') },
        { type: 'separator' },
        command('search', '搜索会话', 'Search chats', 'CommandOrControl+F'),
      ],
    },
    {
      label: label('视图', 'View'),
      submenu: [
        command('regenerate', '重新生成回复', 'Regenerate reply', 'CommandOrControl+R'),
        { type: 'separator' },
        { role: 'resetZoom', label: label('实际大小', 'Actual size') },
        { role: 'zoomIn', label: label('放大', 'Zoom in') },
        { role: 'zoomOut', label: label('缩小', 'Zoom out') },
        { role: 'togglefullscreen', label: label('全屏', 'Full screen') },
      ],
    },
  ])
}

module.exports = { createAppMenu }
