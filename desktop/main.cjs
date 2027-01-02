const { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, net, protocol, screen, session, shell } = require('electron')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { registerWindowsUpdates } = require('./updates.cjs')
const { registerOutputShare } = require('./share.cjs')
const { registerOfficePreview } = require('./officePreview.cjs')
const { registerPublicWeb } = require('./publicWeb.cjs')
const { registerSyncTransport } = require('./syncTransport.cjs')
const { createDesktopDiagnostics } = require('./diagnostics.cjs')
const { supportedLanguage, systemLanguage } = require('./language.cjs')
const { createAppMenu } = require('./appMenu.cjs')
const { protectWindowClose } = require('./closeGuard.cjs')
const { restoreWindowState, rememberWindowState, MIN_WIDTH, MIN_HEIGHT } = require('./windowState.cjs')

const SCHEME = 'freeseek'
const HOME = 'freeseek://app/'
const integratedCaption = process.platform === 'win32'
const captionHeight = 32
const goalSmoke = !app.isPackaged && process.env.FREESEEK_GOAL_SMOKE === '1'
const assets = path.join(__dirname, '..', 'dist')
const allowedAssets =
  /^(?:index\.html|startup-(?:mark|classic)\.png|web-version\.json|LICENSE|static\/[\w./~-]+)$/
let mainWindow, agentHost, diagnostics, menuLocale

protocol.registerSchemesAsPrivileged([
  {
    scheme: SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
])

const isAppUrl = (value) => {
  try {
    const url = new URL(value)
    return url.protocol === 'freeseek:' && url.host === 'app' && !url.username && !url.password
  } catch {
    return false
  }
}

const httpUrl = (value) => {
  try {
    const url = new URL(value)
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) {
      return url
    }
  } catch {
    // Renderer URLs can be malformed.
  }
  return null
}

// Only the packaged renderer can use this route. Requests and responses stream through Chromium.
const requestProvider = async (request, address) => {
  const target = httpUrl(address)
  const origin = request.headers.get('origin')
  if (
    !target ||
    target.hash ||
    request.headers.get('x-freeseek-network') !== '1' ||
    (origin && !isAppUrl(origin)) ||
    request.headers.get('sec-fetch-site') === 'cross-site'
  ) {
    return new Response(null, { status: 403 })
  }
  const headers = new Headers(request.headers)
  for (const header of [...headers.keys()]) {
    if (
      /^(?:sec-|proxy-)/i.test(header) ||
      [
        'cookie',
        'origin',
        'referer',
        'host',
        'connection',
        'content-length',
        'transfer-encoding',
        'upgrade',
        'x-freeseek-network',
        'x-freeseek-request-id',
        'x-freeseek-transport-error',
      ].includes(header)
    ) {
      headers.delete(header)
    }
  }
  try {
    const response = await net.fetch(target.href, {
      method: request.method,
      headers,
      signal: request.signal,
      redirect: 'error',
      credentials: 'omit',
      ...(request.body ? { body: request.body, duplex: 'half' } : {}),
    })
    const forwarded = new Headers()
    for (const field of [
      'content-type', 'x-ds-request-id', 'x-request-id', 'request-id', 'mcp-session-id', 'retry-after',
    ]) {
      const value = response.headers.get(field)
      if (value) {
        forwarded.set(field, value)
      }
    }
    return new Response(response.body, { status: response.status, headers: forwarded })
  } catch (error) {
    const code =
      /^(?:net::)?(ERR_[A-Z0-9_]{1,64})$/.exec(error?.message)?.[1] ??
      (['ENOENT', 'EACCES', 'EPERM', 'EBUSY'].includes(error?.code) ? error.code : 'UNKNOWN')
    const requestId = request.headers.get('x-freeseek-request-id') ?? ''
    if (/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(requestId)) {
      diagnostics.record('desktop.provider-network-failed', { requestId, code }, 'warn')
    }
    // This header belongs to the bridge. The upstream response headers are allowlisted above.
    return new Response(null, { status: 502, headers: { 'x-freeseek-transport-error': code } })
  }
}

const appResponse = async (request) => {
  if (!isAppUrl(request.url)) {
    return new Response(null, { status: 403 })
  }
  const url = new URL(request.url)
  if (url.pathname === '/_api' && ['POST', 'GET'].includes(request.method)) {
    return requestProvider(request, url.searchParams.get('url'))
  }
  const name = url.pathname.slice(1) || 'index.html'
  if (
    !['GET', 'HEAD'].includes(request.method) ||
    !allowedAssets.test(name) ||
    name.split('/').some((part) => part === '..')
  ) {
    return new Response(null, { status: 404 })
  }
  return net
    .fetch(pathToFileURL(path.join(assets, name)).href)
    .catch(() => new Response(null, { status: 404 }))
}

const createWindow = () => {
  const stateFile = path.join(app.getPath('userData'), 'window-state.json')
  const state = restoreWindowState(stateFile, screen)
  const backgroundColor = nativeTheme.shouldUseDarkColors ? '#151517' : '#ffffff'
  mainWindow = new BrowserWindow({
    ...state.bounds,
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    autoHideMenuBar: true,
    ...(integratedCaption && {
      show: false,
      backgroundColor,
      titleBarStyle: 'hidden',
      titleBarOverlay: {
        color: backgroundColor,
        symbolColor: nativeTheme.shouldUseDarkColors ? '#f3f5fa' : '#111827',
        height: captionHeight,
      },
    }),
    icon: path.join(assets, 'startup-mark.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      additionalArguments: goalSmoke ? ['--freeseek-goal-smoke'] : [],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      navigateOnDragDrop: false,
    },
  })
  if (integratedCaption) {
    const win = mainWindow
    win.once('ready-to-show', () => {
      if (!win.isDestroyed()) win.show()
    })
    // A hidden title bar removes the native menu strip. Keep a keyboard path to it.
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'F10' && !input.shift && !input.control &&
          !input.alt && !input.meta && !input.isAutoRepeat && !input.isComposing) {
        event.preventDefault()
        Menu.getApplicationMenu()?.popup({ window: win, x: 4, y: captionHeight })
      }
    })
    const markFullscreen = () => {
      if (!win.isDestroyed()) win.webContents.send('freeseek:caption-fullscreen', win.isFullScreen())
    }
    win.on('enter-full-screen', markFullscreen)
    win.on('leave-full-screen', markFullscreen)
    win.webContents.on('did-finish-load', markFullscreen)
  }
  if (state.maximized) mainWindow.maximize()
  rememberWindowState(mainWindow, stateFile)
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault())
  mainWindow.webContents.on('will-attach-webview', (event) => event.preventDefault())
  mainWindow.webContents.on('did-finish-load', () => diagnostics.record('desktop.renderer-ready'))
  mainWindow.webContents.on('did-fail-load', (_event, code, _description, _url, mainFrame) => {
    if (mainFrame && code !== -3) diagnostics.record('desktop.renderer-load-failed', { code }, 'error')
  })
  mainWindow.webContents.on('render-process-gone', (_event, { reason, exitCode }) => {
    diagnostics.record('desktop.renderer-exited', { reason, exitCode }, reason === 'clean-exit' ? 'info' : 'error')
  })
  mainWindow.on('unresponsive', () => diagnostics.record('desktop.renderer-unresponsive', {}, 'warn'))
  mainWindow.on('responsive', () => diagnostics.record('desktop.renderer-responsive'))
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    const target = httpUrl(url)
    if (target) {
      void shell.openExternal(target.href).catch(() => {})
    }
    return { action: 'deny' }
  })
  mainWindow.on('closed', () => {
    mainWindow = null
  })
  agentHost?.attach(mainWindow)
  protectWindowClose(mainWindow, ipcMain, dialog, () => menuLocale, diagnostics, () => {
    agentHost?.cancelQuit()
  })
  void mainWindow.loadURL(HOME).catch(() => {})
}

const showMainWindow = () => {
  if (mainWindow?.isMinimized()) mainWindow.restore()
  mainWindow?.show()
  mainWindow?.focus()
}

if (app.requestSingleInstanceLock()) {
  diagnostics = createDesktopDiagnostics(app)
  diagnostics.record('desktop.started', { version: app.getVersion() })
  app.on('will-quit', () => diagnostics.record('desktop.quitting'))
  app.on('second-instance', showMainWindow)
  app.on('window-all-closed', () => app.quit())
  app
    .whenReady()
    .then(() => {
      const permissions = new Set(['media', 'fullscreen', 'clipboard-sanitized-write'])
      session.defaultSession.setPermissionCheckHandler(
        (_webContents, permission, origin) => isAppUrl(origin) && permissions.has(permission)
      )
      session.defaultSession.setPermissionRequestHandler(
        (_webContents, permission, respond, details) => {
          respond(isAppUrl(details.requestingUrl) && permissions.has(permission))
        }
      )
      protocol.handle(SCHEME, appResponse)
      registerWindowsUpdates(
        (event) => event.sender === mainWindow?.webContents && isAppUrl(event.senderFrame?.url)
      )
      const isMainFrame = (event) =>
        event.sender === mainWindow?.webContents &&
        event.senderFrame === event.sender.mainFrame &&
        isAppUrl(event.senderFrame?.url)
      if (integratedCaption) {
        ipcMain.on('freeseek:caption-icon', (event, classic, shortcuts) => {
          if (!isMainFrame(event) || typeof classic !== 'boolean') return
          const mark = path.join(assets, classic ? 'startup-classic.png' : 'startup-mark.png')
          mainWindow.setIcon(mark)
          agentHost?.setIcon(mark)
          if (app.isPackaged && shortcuts === true) {
            const { updateShortcuts } = require('./appIcon.cjs')
            updateShortcuts(shell, app, process.execPath, process.resourcesPath, classic)
          }
        })
        ipcMain.on('freeseek:caption-palette', (event, background, foreground) => {
          const color = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
          if (!isMainFrame(event) || !color(background) || !color(foreground)) return
          mainWindow.setBackgroundColor(background)
          mainWindow.setTitleBarOverlay({ color: background, symbolColor: foreground, height: captionHeight })
        })
        ipcMain.on('freeseek:caption-menu', event => {
          if (isMainFrame(event)) Menu.getApplicationMenu()?.popup({ window: mainWindow, x: 4, y: captionHeight })
        })
      }
      ipcMain.handle('freeseek:diagnostics:snapshot', (event) => {
        if (!isMainFrame(event)) throw new Error('Diagnostics require the app window')
        return diagnostics.snapshot()
      })
      const setLanguage = (locale) => {
        if (menuLocale !== locale) {
          menuLocale = locale
          Menu.setApplicationMenu(createAppMenu(() => mainWindow, locale))
          agentHost?.setLocale?.()
        }
      }
      setLanguage(systemLanguage(app.getLocale()))
      ipcMain.on('freeseek:desktop-menu-locale', (event, locale) => {
        if (isMainFrame(event) && supportedLanguage(locale)) {
          setLanguage(locale)
        }
      })
      registerOutputShare(isMainFrame)
      registerOfficePreview(isMainFrame)
      registerPublicWeb(isMainFrame)
      registerSyncTransport(isMainFrame)
      if (goalSmoke) {
        const { registerAgentHost } = require('./agentHost.cjs')
        agentHost = registerAgentHost(
          isMainFrame,
          () => {
            if (!mainWindow) createWindow()
            showMainWindow()
          },
          () => menuLocale
        )
      }
      createWindow()
    })
    .catch(() => {
      diagnostics.record('desktop.start-failed', {}, 'error')
      app.exit(1)
    })
} else {
  app.quit()
}
