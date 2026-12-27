import { Capacitor, registerPlugin } from '@capacitor/core'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { fileDigest, validOfficeReceipt, type OfficeReceipt } from './officeReceipt.js'
import type { SourceProject } from './projectFiles.js'
import type { FileAttachment } from '../chat/types.js'
import { taskFileKind, taskFileMime } from './artifacts.js'
import { recordSchema } from './toolSchema.js'

export type RuntimeInfo = {
  compatible: boolean
  installed: boolean
  availableBytes: number
  downloadAvailable?: boolean
  downloadBytes?: number
  installedBytes?: number
  downloaded?: number
  downloadId?: number
  downloadState?: 'ready' | 'failed' | 'queued' | 'downloading' | 'paused'
  downloadWait?: 'network' | 'wifi' | 'retry'
  downloadFailure?: string
}
export const runtimeStages = [
  'connecting',
  'preparing',
  'reading',
  'writing',
  'verifying',
  'packages',
  'executing',
  'testing',
] as const
export type RuntimeStage = (typeof runtimeStages)[number]
type Job = { state: string; path?: string; stage?: string; output?: string }
const native = registerPlugin<{
  status(): Promise<RuntimeInfo>
  checkConnection(): Promise<{ connected: boolean }>
  openRuntimeSettings(): Promise<void>
  download(): Promise<RuntimeInfo>
  install(): Promise<void>
  dependency(input: {
    manager: 'npm' | 'pip'
    name: string
    version: string
    integrity?: string
    network: boolean
  }): Promise<{ name: string; path: string; cached: boolean }>
  chunk(input: { id: string; offset: number; data: string }): Promise<void>
  submit(input: { id: string }): Promise<Job>
  job(input: { id: string }): Promise<Job>
  release(input: { id: string; cancel?: boolean }): Promise<void>
}>('DeviceRuntime')
export const deviceRuntimeAvailable = () =>
  Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('DeviceRuntime')
export const runtimeInfo = () =>
  deviceRuntimeAvailable()
    ? native.status()
    : Promise.resolve<RuntimeInfo>({ compatible: false, installed: false, availableBytes: 0 })
export const downloadRuntime = () => native.download()
export const installRuntime = () => native.install()
export const checkRuntimeConnection = async () => (await native.checkConnection()).connected === true
export const openRuntimeSettings = () => native.openRuntimeSettings()
export const runtimeInstallError = (error: unknown) => {
  const code = (error as { code?: string } | undefined)?.code
  if (code === 'runtime-install-permission') {
    return 'agentRuntimePermission'
  }
  switch (code) {
    case 'runtime-space':
      return 'agentRuntimeSpaceLow'
    case 'runtime-download-failed':
      return 'agentRuntimeDownloadFailed'
    case 'runtime-download-missing':
      return 'agentRuntimeDownloadMissing'
    case 'runtime-download-restart':
      return 'agentRuntimeDownloadRestart'
    case 'runtime-download-server':
      return 'agentRuntimeDownloadServer'
    case 'runtime-download-not-ready':
      return 'agentRuntimeDownloadNotReady'
    case 'runtime-storage':
      return 'agentRuntimeStorageUnavailable'
    case 'runtime-package-checksum':
    case 'runtime-package-identity':
    case 'runtime-package-signature':
    case 'runtime-size':
      return 'agentRuntimePackageInvalid'
    case 'runtime-package-unavailable':
      return 'agentRuntimeUnavailable'
    case 'runtime-install-background':
      return 'agentRuntimeContinueTip'
    default:
      return 'agentRuntimeInstallError'
  }
}
export const releaseRuntimeJob = (id: string, cancel = false) => native.release({ id, cancel })

/** This attempt did not stage input or dispatch a job. */
export class RuntimeLookupError extends Error {}

const s = { type: 'string' },
  n = { type: 'integer', minimum: 1 }
const basis = { type: 'string', enum: ['gross', 'net'] }
const sheet = recordSchema(
  {
    name: s,
    firstRow: n,
    lastRow: n,
    idColumn: s,
    amountColumn: s,
    controlCell: s,
    controlBasis: basis,
    basis,
    taxColumn: s,
    taxRate: { type: 'number', minimum: 0, maximum: 1 },
  },
  ['name', 'firstRow', 'idColumn', 'amountColumn', 'basis']
)
export const officeReportTool = {
  name: 'create_office_report',
  description:
    'Compare two actual CNY procurement XLSX workbooks and produce editable Excel, Word, PowerPoint and a searchable PDF together. Inspect the selected sheets and headers first. Ask the user about an ambiguous tax basis before proceeding. Use actual worksheet names, 1-based data rows, Excel column letters, and taxRate as a decimal. Exclude only confirmed non-data sheets; never omit data to resolve a mismatch.',
  parameters: recordSchema(
    {
      basis,
      language: {
        type: 'string',
        enum: ['zh', 'en'],
        description: 'Use the language of the requested reports.',
      },
      sources: {
        type: 'array',
        minItems: 2,
        maxItems: 2,
        items: recordSchema(
          {
            file: n,
            sheets: { type: 'array', minItems: 1, maxItems: 50, items: sheet },
            excludeSheets: { type: 'array', items: s },
            duplicatePolicy: { type: 'string', enum: ['review', 'sum'] },
          },
          ['file', 'sheets']
        ),
      },
    },
    ['basis', 'sources']
  ),
}
export type TestCounts = {
  passed: number
  failed: number
  skipped: number
  expectedFailures: number
  notRun: number
}

export const validTestCounts = (value: unknown): value is TestCounts =>
  !!value && typeof value === 'object' && ['passed', 'failed', 'skipped', 'expectedFailures', 'notRun']
    .every(key => {
      const count = (value as Record<string, unknown>)[key]
      return typeof count === 'number' && Number.isSafeInteger(count) && count >= 0
    })

export const runtimeOutputProblem = (outputs: unknown) => {
  if (!Array.isArray(outputs)) { return undefined }
  const names = new Set<string>()
  for (const path of outputs) {
    if (typeof path !== 'string') { continue }
    const name = path.split('/').pop() ?? ''
    if (name.toLowerCase() === 'result.json') {
      return 'Rename result.json in both the script and outputs before running. This name is reserved for the runtime receipt.'
    }
    if (name.length > 90 || names.has(name.toLowerCase())) {
      return 'Use distinct output file names up to 90 characters, including files in different directories.'
    }
    names.add(name.toLowerCase())
  }
  return undefined
}

type Result = {
  output: string
  assertions: number
  testCounts?: TestCounts
  exitCode: number
  files?: { name: string; blob: Blob; sha256: string }[]
  receipt?: OfficeReceipt
}
export type RuntimePackageSource = { fileId: string; name: string; sha256: string }

export type RuntimeJob = {
  id: string
  tool: 'create_office_report' | 'run_project_script'
  args: Record<string, unknown>
  sourceIds: string[]
  projectHash?: string
  installRequested?: boolean
  submitted?: boolean
  packageSources?: RuntimePackageSource[]
}

export const projectDigest = (project: SourceProject) =>
  fileDigest(new Blob([JSON.stringify(project.map((f) => [f.path, f.text]))]))
export const runtimeLanguage = (input: Record<string, unknown>) =>
  input.runtime === 'node'
    ? 'node'
    : input.runtime === 'python' || (typeof input.path === 'string' && /\.py$/i.test(input.path))
      ? 'python'
      : undefined

export async function prepareRuntimeInput(
  job: RuntimeJob,
  files: FileAttachment[],
  project: SourceProject,
  load: (id: string) => Promise<Blob | undefined>,
  signal: AbortSignal,
  allowNetwork = false,
  onPackageSources?: (sources: RuntimePackageSource[]) => void
) {
  const parts: Record<string, Uint8Array> = {}
  const packageSources: RuntimePackageSource[] = []
  let selectedBytes = 0
  const needFile = async (index: unknown) => {
    if (!Number.isInteger(index)) {
      throw Error('runtime-input-missing')
    }
    const file = files[Number(index) - 1]
    if (!file || !job.sourceIds.includes(file.id) || file.size > 32 * 1024 ** 2) {
      throw Error('runtime-input-missing')
    }
    const blob = await load(file.id)
    signal.throwIfAborted()
    if (!blob || blob.size !== file.size) {
      throw Error('runtime-input-missing')
    }
    selectedBytes += blob.size
    if (selectedBytes > 70 * 1024 ** 2) {
      throw Error('runtime-size')
    }
    return { file, blob }
  }
  let request: Record<string, unknown>
  if (job.tool === officeReportTool.name) {
    if (!Array.isArray(job.args.sources) || job.args.sources.length !== 2) {
      throw Error('runtime-input-missing')
    }
    const sources = []
    for (const raw of job.args.sources) {
      const { file, blob } = await needFile(raw?.file)
      if (!file.name.toLowerCase().endsWith('.xlsx')) {
        throw Error('runtime-input-missing')
      }
      parts['inputs/' + (sources.length + 1) + '.xlsx'] = new Uint8Array(await blob.arrayBuffer())
      sources.push({
        fileId: file.id,
        name: file.name,
        sha256: await fileDigest(blob),
        sheets: raw.sheets,
        excludeSheets: raw.excludeSheets,
        duplicatePolicy: raw.duplicatePolicy,
      })
    }
    request = {
      operation: 'office',
      basis: job.args.basis,
      language: job.args.language,
      currency: 'CNY',
      sources,
    }
  } else {
    const problem = runtimeOutputProblem(job.args.outputs)
    if (problem) { throw Error(problem) }
    if (!job.projectHash || (await projectDigest(project)) !== job.projectHash) {
      throw Error('runtime-project-changed')
    }
    const lang =
      runtimeLanguage({
        ...job.args,
        path: job.args.path ?? files[Number(job.args.file) - 1]?.name,
      }) ??
      (job.args.file !== undefined &&
      /\.(?:m?js|cjs)$/i.test(files[Number(job.args.file) - 1]?.name ?? '')
        ? 'node'
        : undefined)
    if (!lang) {
      throw Error('runtime-unsupported')
    }
    for (const file of project) {
      parts['project/' + file.path] = strToU8(file.text)
    }
    let entry = job.args.path
    if (job.args.file !== undefined) {
      const { file, blob } = await needFile(job.args.file)
      if (
        !/^[\p{L}\p{N}_ .+-]{1,96}\.(?:py|m?js|cjs)$/iu.test(file.name) ||
        file.size > 256 * 1024 ||
        parts['project/' + file.name]
      ) {
        throw Error('runtime-input-missing')
      }
      entry = file.name
      parts['project/' + file.name] = new Uint8Array(await blob.arrayBuffer())
    }
    if (typeof entry !== 'string' || !parts['project/' + entry]) {
      throw Error('runtime-input-missing')
    }
    const packages = job.args.packages ?? []
    if (!Array.isArray(packages) || packages.length > 12) {
      throw Error('runtime-size')
    }
    for (const index of packages) {
      const { file, blob } = await needFile(index)
      if (!/^[a-zA-Z0-9_.+-]{1,160}\.(whl|tgz)$/.test(file.name)) {
        throw Error('runtime-input-missing')
      }
      const path = 'packages/' + file.name
      if (parts[path]) {
        throw Error('runtime-dependency-conflict')
      }
      const sha256 = await fileDigest(blob)
      const previousHash = (file as FileAttachment & { dependencyHash?: string }).dependencyHash
      if (previousHash && sha256 !== previousHash) {
        throw Error('runtime-input-changed')
      }
      parts[path] = new Uint8Array(await blob.arrayBuffer())
      packageSources.push({ fileId: file.id, name: file.name, sha256 })
    }
    const dependencies = job.args.dependencies ?? []
    if (!Array.isArray(dependencies) || dependencies.length > 24) {
      throw Error('registry-spec')
    }
    let downloaded = Object.values(parts).reduce((n, f) => n + f.length, 0)
    for (const dependency of dependencies) {
      if (
        !dependency ||
        typeof dependency.name !== 'string' ||
        typeof dependency.version !== 'string'
      ) {
        throw Error('registry-spec')
      }
      const result = await native.dependency({
        manager: lang === 'python' ? 'pip' : 'npm',
        name: dependency.name,
        version: dependency.version,
        integrity: dependency.integrity,
        network: allowNetwork,
      })
      const response = await fetch(Capacitor.convertFileSrc(result.path), { signal })
      if (!response.ok || !/^[A-Za-z0-9_.+-]+\.(whl|tgz)$/.test(result.name)) {
        throw Error('registry-response')
      }
      const data = new Uint8Array(await response.arrayBuffer())
      const path = 'packages/' + result.name
      const previous = parts[path]
      if (previous) {
        if (data.length !== previous.length || !data.every((byte, index) => byte === previous[index])) {
          throw Error('runtime-dependency-conflict')
        }
        continue
      }
      downloaded += data.length
      if (downloaded > 70 * 1024 ** 2) {
        throw Error('runtime-size')
      }
      parts[path] = data
    }
    const outputs = job.args.outputs ?? []
    if (
      !Array.isArray(outputs) ||
      outputs.length > 8 ||
      !outputs.every(
        (p) =>
          typeof p === 'string' &&
          p.length <= 150 &&
          !p.split('/').some((part) => !part || part === '.' || part === '..') &&
          !/[\p{Cc}<>:"\\|?*]/u.test(p) &&
          taskFileKind(p) && taskFileKind(p) !== 'html' && taskFileKind(p) !== 'webm'
      )
    ) {
      throw Error('runtime-output')
    }
    request = { operation: lang, entry, tests: job.args.tests === true, outputs }
  }
  signal.throwIfAborted()
  parts['request.json'] = strToU8(JSON.stringify(request))
  if (Object.values(parts).reduce((sum, b) => sum + b.length, 0) > 70 * 1024 ** 2) {
    throw Error('runtime-size')
  }
  const archive = zipSync(parts, { level: 0 })
  onPackageSources?.(packageSources)
  return archive
}

export async function executeRuntimeJob(
  job: RuntimeJob,
  input: () => Promise<Uint8Array>,
  signal: AbortSignal,
  submitted: () => Promise<void>,
  onProgress?: (stage: RuntimeStage | undefined, output: string) => void
): Promise<Result> {
  let current: Job
  const connecting = setTimeout(() => {
    if (!signal.aborted) {
      onProgress?.('connecting', '')
    }
  }, 450)
  try {
    current = await native.job({ id: job.id })
  } catch (error) {
    if (job.submitted) { throw error }
    throw new RuntimeLookupError(error instanceof Error ? error.message : 'runtime-provider-unavailable')
  } finally {
    clearTimeout(connecting)
  }
  signal.throwIfAborted()
  if (current.state === 'new') {
    if (job.submitted) {
      throw Error('runtime-interrupted')
    }
    onProgress?.('preparing', '')
    const zip = await input()
    const chunkSize = 192 * 1024
    for (let i = 0; i < zip.length; i += chunkSize) {
      signal.throwIfAborted()
      const chunk = zip.subarray(i, i + chunkSize)
      let data = ''
      for (const byte of chunk) {
        data += String.fromCharCode(byte)
      }
      await native.chunk({ id: job.id, offset: i, data: btoa(data) })
    }
    signal.throwIfAborted()
    // Record an uncertain dispatch before crossing the process boundary.
    await submitted()
    current = await native.submit({ id: job.id })
    if (current.state === 'done') {
      current = await native.job({ id: job.id })
    }
  }
  while (current.state === 'running' || current.state === 'starting') {
    onProgress?.(
      runtimeStages.find((s) => s === current.stage),
      current.output?.slice(-4000) ?? ''
    )
    signal.throwIfAborted()
    await new Promise((resolve) => setTimeout(resolve, 450))
    current = await native.job({ id: job.id })
  }
  signal.throwIfAborted()
  if (current.state !== 'done' || !current.path) {
    throw Error('runtime-' + current.state)
  }
  const response = await fetch(Capacitor.convertFileSrc(current.path), { signal })
  if (!response.ok) {
    throw Error('runtime-output')
  }
  let total = 0
  const seen = new Set<string>()
  const packed = unzipSync(new Uint8Array(await response.arrayBuffer()), {
    filter: (entry) => {
      total += entry.originalSize
      if (
        seen.has(entry.name) ||
        seen.size >= 9 ||
        total > 40 * 1024 ** 2 ||
        entry.originalSize > 32 * 1024 ** 2 ||
        !/^[^/\\<>:"|?*\p{Cc}]{1,90}$/u.test(entry.name) ||
        !taskFileKind(entry.name) ||
        (entry.name === 'result.json' && entry.originalSize > 64000)
      ) {
        throw Error('runtime-output')
      }
      seen.add(entry.name)
      return true
    },
  })
  const data = JSON.parse(strFromU8(packed['result.json']))
  if (!Number.isInteger(data.exitCode)) {
    throw Error('runtime-output')
  }
  const testCounts = job.args.tests === true && validTestCounts(data.testCounts) ? data.testCounts : undefined
  const result: Result = {
    exitCode: data.exitCode,
    output: String(data.output ?? '').slice(-8000),
    assertions: !data.exitCode && testCounts ? testCounts.passed : 0,
    testCounts,
  }
  if (data.exitCode) {
    return result
  }
  if (job.tool !== officeReportTool.name) {
    const wanted = Array.isArray(job.args.outputs)
      ? job.args.outputs.map((p) => String(p).split('/').pop())
      : []
    if (
      wanted.length !== seen.size - 1 ||
      wanted.some((n) => !n || !seen.has(n) || n === 'result.json')
    ) {
      throw Error('runtime-output')
    }
    result.files = await Promise.all(
      wanted.map(async (name) => {
        const filename = String(name),
          kind = taskFileKind(filename)
        if (!kind) {
          throw Error('runtime-output')
        }
        const blob = new Blob([Uint8Array.from(packed[filename])], { type: taskFileMime[kind] })
        const sha256 = await fileDigest(blob)
        if (data.files?.[filename] !== sha256) {
          throw Error('runtime-output')
        }
        return { name: filename, blob, sha256 }
      })
    )
    return result
  }
  const receipt: unknown = data.receipt
  if (
    !validOfficeReceipt(receipt) ||
    !receipt.sources.every((source) => job.sourceIds.includes(source.fileId))
  ) {
    throw Error('runtime-output')
  }
  result.receipt = receipt
  result.files = []
  for (const [ext, hash] of Object.entries(receipt.outputs)) {
    const names = Object.keys(packed).filter((n) => n.endsWith('.' + ext))
    const kind = taskFileKind(names[0] ?? '')
    if (names.length !== 1 || !kind) {
      throw Error('runtime-output')
    }
    const blob = new Blob([Uint8Array.from(packed[names[0]])], { type: taskFileMime[kind] })
    if ((await fileDigest(blob)) !== hash) {
      throw Error('runtime-output')
    }
    result.files.push({ name: names[0], blob, sha256: hash })
  }
  return result
}
