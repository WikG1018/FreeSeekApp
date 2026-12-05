export type OfficeSource = {
  fileId: string
  name: string
  sha256: string
  sheet: string
  cell: string
  cents: number
  rows: number
  controlVerified?: boolean
}

export const fileDigest = async (blob: Blob) =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())),
    (byte) => byte.toString(16).padStart(2, '0')
  ).join('')
export type OfficeReceipt = {
  version: 1
  basis: 'gross' | 'net'
  currency: string
  sources: [OfficeSource, OfficeSource]
  differenceCents: number
  unresolved: number
  outputs: Record<'xlsx' | 'docx' | 'pdf' | 'pptx', string>
}

const digest = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
const bounded = (v: unknown, n: number) =>
  typeof v === 'string' && v.trim().length > 0 && v.length <= n

export const validOfficeReceipt = (value: unknown): value is OfficeReceipt => {
  const r = obj(value),
    outputs = obj(r.outputs)
  if (
    r.version !== 1 ||
    (r.basis !== 'gross' && r.basis !== 'net') ||
    typeof r.currency !== 'string' ||
    !/^[A-Z]{3}$/.test(r.currency) ||
    !Number.isSafeInteger(r.unresolved) ||
    Number(r.unresolved) < 0 ||
    !Array.isArray(r.sources) ||
    r.sources.length !== 2 ||
    Object.keys(outputs).length !== 4 ||
    !['xlsx', 'docx', 'pdf', 'pptx'].every((k) => digest(outputs[k]))
  ) {
    return false
  }
  const sources = r.sources.map(obj)
  return (
    sources[0].fileId !== sources[1].fileId &&
    sources.every(
      (s) =>
        bounded(s.fileId, 512) &&
        bounded(s.name, 256) &&
        digest(s.sha256) &&
        bounded(s.sheet, 31) &&
        typeof s.cell === 'string' &&
        /^[A-Z]{1,3}[1-9]\d{0,6}$/.test(s.cell) &&
        Number.isSafeInteger(s.cents) &&
        Number.isSafeInteger(s.rows) &&
        (s.controlVerified === undefined || typeof s.controlVerified==='boolean') &&
        Number(s.rows) > 0
    ) &&
    Number.isSafeInteger(r.differenceCents) &&
    r.differenceCents === Number(sources[1].cents) - Number(sources[0].cents)
  )
}
