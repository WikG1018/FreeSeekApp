const path = require('node:path')
const fs = require('node:fs')

const same = (a, b) => Boolean(a && b && path.normalize(a).toLowerCase() === path.normalize(b).toLowerCase())

// Only change the artwork of this installation's unmodified, per-user shortcuts.
// Never create a missing link, alter a pin or accept a path from the renderer.
function updateShortcuts(shell, app, exe, resources, classic) {
  if (process.platform !== 'win32' || path.basename(exe).toLowerCase() !== 'freeseek.exe') return
  const original = path.join(resources, 'windows-classic.ico')
  if (classic && !fs.existsSync(original)) return
  for (const place of ['desktop', 'appData']) {
    try {
      const base = app.getPath(place)
      const dir = place === 'desktop' ? base : path.join(base, 'Microsoft', 'Windows', 'Start Menu', 'Programs')
      const file = path.join(dir, 'FreeSeek.lnk')
      const info = fs.lstatSync(file, { throwIfNoEntry: false })
      if (!info?.isFile() || info.nlink !== 1) continue
      const link = shell.readShortcutLink(file)
      if (!same(link.target, exe) || link.args || link.iconIndex) continue
      const wasClassic = same(link.icon, original)
      if ((link.icon && !wasClassic && !same(link.icon, exe)) || wasClassic === classic) continue
      shell.writeShortcutLink(file, 'update', { icon: classic ? original : exe, iconIndex: 0 })
    } catch {
      // Redirected or read-only desktops do not prevent the in-app icon from changing.
    }
  }
}
module.exports = { updateShortcuts }
