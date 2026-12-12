import { fail, hexId, isObject, requireSync, validEndpoint } from './common.js'
import { clearStatus, configureSync, setAutomatic } from './signals.js'
import { nativeSync } from './transport.js'

export type TrustedDevice = {
  id: string
  key: string
  platform: 'Windows' | 'Android'
  host: boolean
  address?: string
  added: number
}
const slot = { slot: 'peers' } as const
const limit = 12

export const trustedDevices = async (): Promise<TrustedDevice[]> => {
  const { value } = await nativeSync().readSecret(slot)
  if (!value) { return [] }
  try {
    const records: unknown = JSON.parse(value)
    requireSync(Array.isArray(records) && records.length <= limit)
    for (const d of records) {
      requireSync(isObject(d) && hexId(d.id) && typeof d.key === 'string' &&
        /^[A-Za-z0-9+/]{43}=$/.test(d.key) && typeof d.host === 'boolean' &&
        ['Windows', 'Android'].includes(String(d.platform)) && Number.isSafeInteger(d.added) &&
        (!d.address || (typeof d.address === 'string' && validEndpoint(d.address, 45839))))
    }
    return records
  } catch { return fail('SYNC_SECRET') }
}
export const rememberDevice = async (record: TrustedDevice) => {
  const records = await trustedDevices()
  requireSync(records.length < limit, 'SYNC_TOO_LARGE')
  await nativeSync().saveSecret({ ...slot, value: JSON.stringify([...records, record]) })
  setAutomatic('syncLan', true)
}
export const forgetDevice = async (id?: string) => {
  const keep = id ? (await trustedDevices()).filter(d => d.id !== id) : []
  if (!keep.length) {
    setAutomatic('syncLan', false)
    await nativeSync().clearSecret(slot)
    clearStatus('syncLan')
  } else {
    await nativeSync().saveSecret({ ...slot, value: JSON.stringify(keep) })
    configureSync()
  }
}
