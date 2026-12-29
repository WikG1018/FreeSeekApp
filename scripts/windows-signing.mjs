import { realpath, stat } from 'node:fs/promises'
import path from 'node:path'

// Never inherit signing credentials from another Electron project.
export async function configureWindowsSigning(root, env) {
  const file = env.FREESEEK_WINDOWS_CERT_FILE
  const password = env.FREESEEK_WINDOWS_CERT_PASSWORD
  for (const key of [
    'CSC_LINK',
    'WIN_CSC_LINK',
    'CSC_KEY_PASSWORD',
    'WIN_CSC_KEY_PASSWORD',
    'FREESEEK_WINDOWS_CERT_PASSWORD',
    'FREESEEK_WINDOWS_CERT_FILE',
  ]) {
    delete env[key]
  }
  env.CSC_IDENTITY_AUTO_DISCOVERY = 'false'
  if (!file && !password) return false
  if (!file || !path.isAbsolute(file) || !/\.(pfx|p12)$/i.test(file) || !password) {
    throw new Error('Set a local FreeSeek certificate path and its password together.')
  }
  const source = await realpath(file)
  const relative = path.relative(await realpath(root), source)
  if (
    (!path.isAbsolute(relative) && !relative.startsWith('..' + path.sep)) ||
    !(await stat(source)).isFile() ||
    !/\.(pfx|p12)$/i.test(source)
  ) {
    throw new Error('The FreeSeek certificate must be a file outside the project.')
  }
  env.WIN_CSC_LINK = source
  env.WIN_CSC_KEY_PASSWORD = password
  return true
}
