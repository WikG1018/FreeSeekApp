const fs = require('node:fs')

const DEFAULT_SIZE = { width: 1240, height: 850 }
const MIN_WIDTH = 370
const MIN_HEIGHT = 420

const clamp = (value, minimum, maximum) => Math.max(minimum, Math.min(maximum, value))

const readSaved = (file) => {
  try {
    if (fs.statSync(file).size > 4096) return null
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
    return saved && Number.isSafeInteger(saved.width) && Number.isSafeInteger(saved.height) &&
      saved.width >= MIN_WIDTH && saved.height >= MIN_HEIGHT &&
      saved.width <= 8000 && saved.height <= 8000 ? saved : null
  } catch {
    return null
  }
}

const restoreWindowState = (file, screen) => {
  const saved = readSaved(file)
  const position = saved && Number.isSafeInteger(saved.x) && Number.isSafeInteger(saved.y)
    ? { x: saved.x, y: saved.y, width: saved.width, height: saved.height }
    : null
  const onScreen = position && screen.getAllDisplays().some(({ bounds }) =>
    position.x < bounds.x + bounds.width && position.x + position.width > bounds.x &&
    position.y < bounds.y + bounds.height && position.y + position.height > bounds.y
  )
  const display = onScreen ? screen.getDisplayMatching(position) : screen.getPrimaryDisplay()
  const area = display.workArea
  const width = clamp(saved?.width ?? DEFAULT_SIZE.width, MIN_WIDTH, area.width)
  const height = clamp(saved?.height ?? DEFAULT_SIZE.height, MIN_HEIGHT, area.height)
  return {
    bounds: {
      width,
      height,
      x: onScreen
        ? clamp(position.x, area.x, area.x + area.width - width)
        : area.x + Math.max(0, Math.floor((area.width - width) / 2)),
      y: onScreen
        ? clamp(position.y, area.y, area.y + area.height - height)
        : area.y + Math.max(0, Math.floor((area.height - height) / 2)),
    },
    maximized: saved?.maximized === true,
  }
}

const rememberWindowState = (window, file) => {
  let timer
  const save = () => {
    clearTimeout(timer)
    if (window.isDestroyed()) return
    const state = { ...window.getNormalBounds(), maximized: window.isMaximized() }
    try {
      fs.writeFileSync(file + '.new', JSON.stringify(state))
      fs.renameSync(file + '.new', file)
    } catch {
      // A read-only or temporarily unavailable profile must not stop the app.
    }
  }
  for (const event of ['move', 'resize', 'maximize', 'unmaximize']) {
    window.on(event, () => {
      clearTimeout(timer)
      timer = setTimeout(save, 500)
    })
  }
  window.on('close', save)
  window.on('closed', () => clearTimeout(timer))
}

module.exports = { restoreWindowState, rememberWindowState, MIN_WIDTH, MIN_HEIGHT }
