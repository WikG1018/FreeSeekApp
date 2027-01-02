import { configureWindowsSigning } from './windows-signing.mjs'
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Arch, build, Platform } from 'electron-builder'

const root = fileURLToPath(new URL('../', import.meta.url))
const metadata = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
const work = path.join(root, 'build')
await mkdir(work, { recursive: true })
const stage = await mkdtemp(path.join(work, 'windows-app-'))

try {
  for (const source of ['dist', 'desktop']) {
    await cp(path.join(root, source), path.join(stage, source), { recursive: true })
  }
  await writeFile(
    path.join(stage, 'package.json'),
    JSON.stringify({
      name: 'freeseek',
      version: metadata.version,
      main: 'desktop/main.cjs',
      productName: 'FreeSeek',
      description: 'FreeSeek',
      license: 'MIT',
      author: 'FreeSeek contributors',
    })
  )

  const signing = await configureWindowsSigning(root, process.env)
  if (!signing) console.warn('FreeSeek signing is not configured. This Windows build will be unsigned.')
  await build({
    projectDir: stage,
    targets: Platform.WINDOWS.createTarget(['nsis'], Arch.x64),
    publish: 'never',
    config: {
      appId: 'app.freeseek.desktop',
      productName: 'FreeSeek',
      electronVersion: metadata.devDependencies.electron,
      npmRebuild: false,
      forceCodeSigning: signing,
      publish: null,
      directories: { output: path.join(work, 'windows') },
      extraResources: [{ from: path.join(root, 'assets/windows-classic.ico'), to: 'windows-classic.ico' }],
      files: [
        'desktop/**/*', 'dist/**/*', '!**/node_modules/**/*',
        '!desktop/agentHost.cjs', '!desktop/agentWorker.cjs',
        '!dist/agent-kernel.js',
      ],
      win: {
        signExecutable: signing,
        signtoolOptions: { signingHashAlgorithms: ['sha256'] },
        icon: path.join(root, 'assets/windows-icon.png'),
        artifactName: 'freeseek-v${version}-windows-x64-setup.${ext}',
      },
      nsis: {
        oneClick: false,
        perMachine: false,
        allowElevation: false,
        allowToChangeInstallationDirectory: true,
        deleteAppDataOnUninstall: false,
      },
    },
  })
} finally {
  const absoluteStage = await realpath(stage)
  if (
    path.dirname(absoluteStage) === (await realpath(work)) &&
    path.basename(absoluteStage).startsWith('windows-app-')
  ) {
    await rm(absoluteStage, { recursive: true, force: true })
  }
}
