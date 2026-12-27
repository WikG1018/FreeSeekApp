import { coveredTaskSource } from './coverage.js'
import { validOfficeReceipt, type OfficeReceipt } from './officeReceipt.js'
import type { TaskArtifact, TaskStep } from './tools.js'
import { currentDeliverables, describeTargets, htmlNeeds, missingFiles, observedHtml, pdfOpened, regexMatches, requestedFiles, targetFormat, understoodHtmlCriterion } from './delivery.js'
import type { AgentTaskRun } from './runState.js'

const differenceLabel = /差额|差价|差异|绝对差(?:值)?|\b(?:difference|variance)\b/i
const amountLabel =
  /合计金额|总计金额|总金额|总价|合计|总计|总额|金额|\b(?:grand total|total amounts?|totals?|amounts?)\b/i
const officeFields = new RegExp(`${differenceLabel.source}|${amountLabel.source}`, 'i')
const officeHints = /含税|未税|税前|税后|税额|核对.{0,24}(?:清单|报价)|\b(?:reconcil\w*|tax)\b/i
const moneyMention =
  /(?:[¥$€£]|人民币|\b(?:CNY|RMB|USD|EUR)\b)\s*[+-]?\d|\d\s*(?:万?元|人民币|\b(?:CNY|RMB|USD|EUR|yuan|dollars?)\b)/i
const exactAmount = new RegExp(
  String.raw`^(.*?)(${officeFields.source})\s*(?:(?:应为|须为|为|是|等于|of|equals?|is|should be|must be|=)\s*)?:?\s*(?:人民币|¥|CNY|RMB)?\s*([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)\s*(?:元|人民币|CNY|RMB|yuan)?\s*$`,
  'i'
)
const sourceLabels =
  /(?:清单|报价单?|表|附件|\blist|\bworkbook|\bsource|\bquote)\s*([a-z])\b|\b([a-z])\s*(?:表|清单|报价单?)/gi
const compareTotals = (clause: string, difference: number): CriterionOutcome => {
  if (/是否|\b(?:whether|if)\b|四份|各格式|各报告|报告之间|across (?:formats|reports)/i.test(clause)) {
    return 'verified'
  }
  const different = /不(?:一致|相等|相同|同|等)|\b(?:different|unequal|not\s+(?:match|agree|equal))\b/i
  const equal = /一致|相等|相同|\b(?:match|agree|equal)\b/i
  if (/税额|税率|明细|每项|单价|折扣|并非|并不|不能|不得|不应|不一定/.test(clause)) { return 'review' }
  if (different.test(clause)) {
    if (equal.test(clause.replace(different, ''))) { return 'review' }
    return difference !== 0 ? 'verified' : 'mismatch'
  }
  if (equal.test(clause)) { return difference === 0 ? 'verified' : 'mismatch' }
  if (/多于|少于|大于|小于|高于|低于|比|差额.*零/.test(clause)) { return 'review' }
  return 'verified'
}

/** Reconciliation receipts store B minus A, in cents. */
const directedDifference = (subject: string, metric: string, delta: number) => {
  const named = subject.replace(/清单|报价单?|表|附件|\s+/gi, '').toUpperCase()
  const comparison = /([AB])比([AB])(多|少|高|低)(?:出|了)?的?$/.exec(named)
  const subtraction = /([AB])(?:减去?|[-−]|MINUS)([AB])的?$/.exec(named)
  const direction = comparison ?? subtraction
  if (/绝对|\babsolute\b/i.test(subject + metric)) {
    return comparison ? undefined : Math.abs(delta)
  }
  if (direction) {
    if (direction[1] === direction[2]) { return undefined }
    const reverse = direction[1] === 'A'
    const less = !!comparison && /少|低/.test(comparison[3])
    return reverse !== less ? -delta : delta
  }
  return /比|减|多|少|高|低|[-−]|\b(?:minus|less|more|greater|higher|lower|than)\b/i.test(subject)
    ? undefined : delta
}

const officeEvidence = (references: unknown[], artifacts: TaskArtifact[]) =>
  artifacts.flatMap((file) => {
    const receipt = file.officeReceipt
    if (
      !references.includes(file.id) ||
      file.officeImported ||
      !validOfficeReceipt(receipt) ||
      receipt.unresolved !== 0 ||
      !file.sha256
    ) {
      return []
    }
    const kind = file.name.split('.').pop()?.toLowerCase() as keyof typeof receipt.outputs
    if (
      receipt.outputs[kind] !== file.sha256 ||
      !Object.entries(receipt.outputs).every(([extension, hash]) =>
        artifacts.some((a) => a.sha256 === hash && a.name.toLowerCase().endsWith('.' + extension))
      )
    ) {
      return []
    }
    return [receipt]
  })

const taxBasisMatches = (criterion: string, basis: 'gross' | 'net') =>
  (!/(?:^|[^不])含税|税后|after tax|including tax|gross/i.test(criterion) || basis === 'gross') &&
  (!/未税|不含税|税前|before tax|excluding tax|\bnet\b/i.test(criterion) || basis === 'net')
export type CriterionOutcome = 'verified' | 'mismatch' | 'review'

const centsFromText = (text: string) => {
  const [whole, fraction = ''] = text.replace(/,/g, '').split('.')
  return (
    (Math.abs(Number(whole)) * 100 + Number(fraction.padEnd(2, '0'))) *
    (whole.startsWith('-') ? -1 : 1)
  )
}

const assessOfficeReceipt = (criterion: string, receipt: OfficeReceipt): CriterionOutcome => {
  if (!taxBasisMatches(criterion, receipt.basis)) {
    return 'review'
  }

  let mismatch = false
  for (const clause of criterion.split(/[\n。!?;、]|,(?!\d{3}\b)/)) {
    const numericAmount =
      moneyMention.test(clause) ||
      (/\d/.test(clause) && (officeFields.test(clause) || officeHints.test(clause)))
    if (!numericAmount) {
      const comparison = compareTotals(clause, receipt.differenceCents)
      if (comparison === 'review') { return 'review' }
      mismatch ||= comparison === 'mismatch'
      continue
    }

    const match = exactAmount.exec(clause.trim())
    if (
      !match ||
      receipt.currency !== 'CNY' ||
      /不应|不得|不要|不能|不少于|不高于|不超过|小于|大于|至少|至多|约为|区间|误差|\b(?:not|between|within|at least|at most|approximately)\b/i.test(
        clause
      )
    ) {
      return 'review'
    }

    const [, subject, metric, amount] = match
    const expected = centsFromText(amount)
    if (
      !Number.isSafeInteger(expected) ||
      officeFields.test(subject) ||
      /\d/.test(subject) ||
      /税额|单价|折扣|小计|每(?:项|行|个)|第.{0,12}[行项页列]|\b(?:subtotal|unit price|tax amount)\b/i.test(
        subject
      )
    ) {
      return 'review'
    }

    const sources = new Set(
      regexMatches(sourceLabels, subject).map((m) => (m[1] ?? m[2]).toLowerCase())
    )
    if ([...sources].some((source) => source !== 'a' && source !== 'b')) {
      return 'review'
    }
    const hasNamedSource = sources.size === 1
    for (const label of regexMatches(/\b([AB])\b/g, subject)) {
      sources.add(label[1].toLowerCase())
    }

    if (differenceLabel.test(metric)) {
      if (sources.size === 1) {
        return 'review'
      }
      const actual = directedDifference(subject, metric, receipt.differenceCents)
      if (actual === undefined) { return 'review' }
      mismatch ||= actual !== expected
      continue
    }

    if (!hasNamedSource || sources.size !== 1) {
      return 'review'
    }
    mismatch ||= receipt.sources[sources.has('a') ? 0 : 1].cents !== expected
  }

  return mismatch ? 'mismatch' : 'verified'
}

const testCriterion =
  /测试.{0,20}通过|通过.{0,20}测试|(?:执行|运行|跑).{0,24}测试|\btests?\b.{0,40}\bpass|\brun\b.{0,40}\btests?\b/i
const closedMesh = /网格闭合|封闭网格|水密|watertight|manifold/i
const dimensions = /尺寸|\bdimensions?\b/i

const countValue = (raw: string) => {
  if (/^\d+$/.test(raw)) { return Number(raw) }
  const words = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty'.split(' ')
  if (/^[a-z]+$/.test(raw)) { return words.indexOf(raw) }
  const digits = '零一二三四五六七八九'
  if (!/^(?:[一二三四五六七八九两]|[一二三四五六七八九]?十[一二三四五六七八九]?)$/.test(raw)) { return -1 }
  const [a, b] = raw.replace('两','二').split('十')
  return b === undefined ? digits.indexOf(a) : (a ? digits.indexOf(a) : 1) * 10 + digits.indexOf(b)
}

// Receipts prove pass counts, not coverage, test types, named suites or timing.
// Unknown qualifiers must never silently turn into “one passing assertion”.
const testRequirement = (value: string) => {
  const text = value.normalize('NFKC').toLowerCase().trim().replace(/[。.!]+$/, '')
  const match = /^(?:(?:请|要求|确保|必须|运行|执行|跑|至少|不少于|通过|所有|全部|的|\s)*([\d一二两三四五六七八九十百]+)?\s*(?:个|项|条|组)?\s*(?:单元)?测试(?:用例)?(?:全部|所有|全数|均|都|并|需|须|必须|应|要|成功|通过|,|\s)*|(?:(?:ensure|that|run|execute|at least|all|the|pass)\s+)*(\d+|[a-z]+)?\s*(?:unit\s+)?tests?(?:\s+(?:must|should|and|pass|passed|all|of|them|are|successfully))*)$/.exec(text)
  if (!match) { return }
  const raw = match[1] ?? match[2]
  if (!raw || raw === 'unit') { return { count: undefined } }
  const count = countValue(raw)
  return Number.isSafeInteger(count) && count > 0 ? { count } : undefined
}

/** Evidence comes from completed tool effects, not assertions made by the model. */
export const criterionOutcome = (
  criterion: string,
  references: unknown[],
  artifacts: TaskArtifact[],
  steps: TaskStep[],
  currentProjectHash?: string
): CriterionOutcome => {
  if (!criterion || references.length === 0 || references.length > 16) {
    return 'review'
  }
  const files = references.map((id) => artifacts.find((entry) => entry.id === id))
  const outcomes = references.map((id) => steps.find((entry) => entry.id === id))
  if (
    currentProjectHash &&
    outcomes.some((step) => step?.kind === 'script' && step.projectHash !== currentProjectHash)
  ) {
    return 'review'
  }
  const sources = steps.flatMap(({ evidence }) => evidence ?? [])
  if (
    !references.every(
      (_, index) =>
        files[index] ||
        (outcomes[index]?.status === 'done' &&
          !['files', 'plan', 'clarification', 'verification'].includes(outcomes[index].kind) &&
          (outcomes[index].evidence ?? []).every((entry) => coveredTaskSource(entry, sources)))
    )
  ) {
    return 'review'
  }
  if (/精细度|足够美观|视觉美观|visual quality/i.test(criterion)) {
    return 'review'
  }
  let checked = false
  const requested = requestedFiles(criterion)
  const citedFiles = files.filter((file): file is TaskArtifact => !!file)
  if (missingFiles(requested, citedFiles).length) {
    return 'review'
  }
  const html = citedFiles.filter(file => /\.html?$/i.test(file.name))
  const needs = htmlNeeds(criterion)
  if (needs.opened && /打开|\b(?:opens?|openable|opened)\b/i.test(criterion)) {
    const opened = citedFiles.filter(file => pdfOpened(file) || (html.includes(file) && observedHtml(file, needs)))
    if (!opened.length || missingFiles(requested, opened).length ||
        (/\bpdf\b/i.test(criterion) && !requested.length && !opened.some(pdfOpened))) { return 'review' }
    checked = true
  }
  if (requested.some(group => group.length === 1 && targetFormat(group[0]) === 'html') ||
      (html.length && Object.values(needs).some(Boolean))) {
    if (!understoodHtmlCriterion(criterion) || !html.some(file => observedHtml(file, needs))) {
      return 'review'
    }
    checked = true
  }
  // Intersect the evidence for every property on the same, current file.
  const citedModels = currentDeliverables(citedFiles).filter(file => /\.(?:glb|stl)$/i.test(file.name))
  let models = citedModels
  if (closedMesh.test(criterion)) {
    if (/非水密|不闭合|non[- ]?manifold|not watertight/i.test(criterion)) { return 'review' }
    models = models.filter(({ sha256, geometry }) =>
      !!sha256 && geometry?.sha256 === sha256 && geometry.parts > 0 &&
      geometry.open === 0 && geometry.nonManifold === 0 && geometry.degenerate === 0
    )
    if (!models.length) { return 'review' }
    checked = true
  }
  const officeCriterion = criterion.normalize('NFKC')
  if (
    officeFields.test(officeCriterion) ||
    moneyMention.test(officeCriterion) ||
    officeHints.test(officeCriterion)
  ) {
    const outcomes = new Set(
      officeEvidence(references, artifacts).map((receipt) =>
        assessOfficeReceipt(officeCriterion, receipt)
      )
    )
    if (outcomes.size !== 1) {
      return 'review'
    }
    if (!outcomes.has('verified')) {
      return outcomes.has('mismatch') ? 'mismatch' : 'review'
    }
    checked = true
  }
  if (testCriterion.test(criterion)) {
    const requirement = testRequirement(criterion)
    if (!requirement) { return 'review' }
    const { count } = requirement
    const scripts = outcomes.filter((step): step is TaskStep => step?.kind === 'script')
    if (!scripts.length || scripts.some(step => {
      if (step.exitCode !== undefined && step.exitCode !== 0) { return true }
      // Built-in JS assertions do not establish a count of unit tests. Legacy
      // interpreter receipts reported discovered tests, including skipped tests.
      if (!step.language) { return !step.quickJsAssertions || count !== undefined || !step.assertions }
      const stats = step.testCounts
      return !stats || !Number.isSafeInteger(stats.passed) || stats.passed < 1 || stats.failed !== 0 || stats.skipped !== 0 ||
        stats.expectedFailures !== 0 || stats.notRun !== 0 || (count !== undefined && stats.passed < count)
    })) {
      return 'review'
    }
    checked = true
  }
  if (/运行.{0,8}(?:脚本|程序)|\b(?:execute|run)\b.{0,25}\b(?:script|program)\b/i.test(criterion)) {
    if (!outcomes.some((step) => step?.kind === 'script')) {
      return 'review'
    }
    checked = true
  }
  if (dimensions.test(criterion)) {
    const constraint = criterion.normalize('NFKC').replace(/3d/gi, '')
      .replace(/(?:不得|不能|不可|不应|不要|禁止)(超过|低于|小于|大于|高于)/g, '不$1')
    if (/不能为|不得为|不能是|不是|禁止|不等于|不得等于|不得是|!=|≠|不可|不应|不能|严禁|并非|\b(?:not|never|except|exclude|different from)\b/i.test(constraint)) {
      return 'review'
    }
    const bounds = constraint.match(/不得小于|不得大于|不小于|不低于|不大于|不高于|不超过|不少于|至少|至多|小于|低于|少于|大于|高于|超过|<=|>=|[<>≤≥]|at least|at most|less than|smaller than|greater than|larger than|\b(?:under|over|below|above)\b/gi) ?? []
    if (bounds.length > 1) { return 'review' }
    const bound = bounds[0]?.toLowerCase()
    const match = /(\d+(?:\.\d+)?)\s*(毫米|厘米|米|mm|cm|m)?\s*[×x*]\s*(\d+(?:\.\d+)?)\s*(毫米|厘米|米|mm|cm|m)?\s*[×x*]\s*(\d+(?:\.\d+)?)\s*(毫米|厘米|米|mm|cm|m)?/i.exec(constraint)
    if (/\d/.test(constraint) && (!match || /\d/.test(constraint.replace(match[0], '')) ||
      /[+−.-]\s*$/.test(constraint.slice(0, match.index)) ||
      /^(?!(?:and|or|with)\b)(?:[a-z]|英寸|公分|寸|英尺|微米|千米|公里|[×*])/i.test(constraint.slice(match.index + match[0].length).trimStart()) ||
      (!!(match[2] || match[4]) && !(match[2] && match[4] && match[6])))) { return 'review' }
    const expected = match && [1, 3, 5].map(index => {
      const unit = (match[index + 1] || match[6] || 'mm').toLowerCase()
      return Number(match[index]) * (unit === '米' || unit === 'm' ? 1000 : unit === '厘米' || unit === 'cm' ? 10 : 1)
    })
    if ((bound && !expected) || (!match && /[一二三四五六七八九十百]+(?:毫米|厘米|米|乘|×)/.test(constraint))) { return 'review' }
    models = models.filter(file => {
      const sizes = file.sizeMm
      return !!file.sha256 && file.geometry?.sha256 === file.sha256 &&
        Array.isArray(sizes) && sizes.length === 3 && [0, 1, 2].every(i => {
          const size = sizes[i]
          if (!Number.isFinite(size) || size < 0) { return false }
          if (!expected) { return true }
          const value = expected[i]
          if (!Number.isFinite(value)) { return false }
          if (!bound) {
            const exact = /精确|严格|恰好|exact(?:ly)?/i.test(constraint)
            return exact ? size === value : Math.abs(size - value) <= Math.max(1, value * 0.01)
          }
          if (/^(?:不得小于|不小于|不低于|不少于|至少|>=|≥|at least)$/.test(bound)) { return size >= value }
          if (/^(?:不得大于|不大于|不高于|不超过|至多|<=|≤|at most)$/.test(bound)) { return size <= value }
          if (/^(?:小于|低于|少于|<|less than|smaller than|under|below)$/.test(bound)) { return size < value }
          return size > value
        })
    })
    if (!models.length) { return 'review' }
    checked = true
  }
  if (closedMesh.test(criterion) || dimensions.test(criterion)) {
    const requestedModels = requested.filter(group =>
      group.some(target => ['glb', 'stl'].includes(targetFormat(target))))
    if (missingFiles(requestedModels, models).length) { return 'review' }
    const all = /均|每个|每份|全部|各自|\b(?:all|each|both)\b/i.test(criterion)
    if (all && citedModels.length !== models.length) {
      return 'review'
    }
  }
  if (/\b(?:GLB|STL)\b|三维模型|3D\s*模型/i.test(criterion)) {
    const formats = criterion.match(/\b(?:glb|stl)\b/gi) ?? []
    if (
      !files.some((file) => /\.(?:glb|stl)$/i.test(file?.name ?? '')) ||
      (!requested.length && formats.some(format => !citedFiles.some(file => file.name.toLowerCase().endsWith('.' + format.toLowerCase()))))
    ) {
      return 'review'
    }
    checked = true
  }
  if (requested.length) {
    checked = true
  }
  if (/(?:读取|阅读|读完|\bread\b)/i.test(criterion)) {
    if (
      !outcomes.some(
        (step) =>
          step?.evidence?.length && step.evidence.every((e) => coveredTaskSource(e, sources))
      )
    ) {
      return 'review'
    }
    checked = true
  }
  if (
    /(?:保存|导出|写|生成|制作|\b(?:write|save|create|export)\b).*(?:代码|报告|源码|\b(?:report|source|code)\b)/i.test(
      criterion
    )
  ) {
    if (
      !files.some(Boolean) &&
      !outcomes.some((s) => s?.kind === 'project' || s?.kind === 'docx')
    ) {
      return 'review'
    }
    checked = true
  }
  return checked ? 'verified' : 'review'
}

/** Older checkpoints may mark delivery verified without keeping any reference to the file. */
export const refreshDeliveryChecks = (run: AgentTaskRun, artifacts: TaskArtifact[], steps: TaskStep[]): AgentTaskRun => {
  const lost = run.met.filter(index => {
    const criterion = run.criteria[index - 1]
    if (!criterion) { return false }
    const check = run.checks?.find(item => item.criterion === index)
    const needs = htmlNeeds(criterion)
    const checksPage = (needs.opened || needs.motion || needs.paused || needs.resumed) &&
      artifacts.some(file => /\.html?$/i.test(file.name))
    if (!requestedFiles(criterion).length && !checksPage && !testCriterion.test(criterion) &&
        !closedMesh.test(criterion) && !dimensions.test(criterion)) { return false }
    return !check?.evidence?.length || criterionOutcome(criterion, check.evidence, artifacts, steps) !== 'verified'
  })
  return !lost.length ? run : { ...run, met: run.met.filter(index => !lost.includes(index)),
    checks: run.checks?.map(check => lost.includes(check.criterion) ? { ...check, outcome: 'review' } : check) }
}

export const verificationNote = (criterion: string, refs: unknown[], files: TaskArtifact[], outcome: CriterionOutcome) => {
  if (outcome === 'verified') { return undefined }
  if (outcome === 'mismatch') { return 'The recorded result differs from the criterion.' }
  const cited = files.filter(file => refs.includes(file.id))
  const missing = missingFiles(requestedFiles(criterion), cited)
  if (missing.length) {
    return 'Reference a saved file for: ' + missing.map(describeTargets).join(', ')
  }
  if (htmlNeeds(criterion).opened && cited.some(file => /\.pdf$/i.test(file.name) && !pdfOpened(file))) {
    return 'The saved PDF could not be verified by opening and rendering its first page.'
  }
  const page = cited.find(file => /\.html?$/i.test(file.name))
  if (page) {
    const needs = htmlNeeds(criterion)
    const receipt = page.sha256 && page.htmlReceipt?.sha256 === page.sha256 ? page.htmlReceipt : undefined
    const required = (['opened', 'motion', 'paused', 'resumed'] as const).filter(key => needs[key] && !receipt?.[key])
    if (required.length) { return 'Not observed on the saved page: ' + required.join(', ') + '.' }
  }
  return 'The submitted evidence does not establish this criterion. Provide a relevant check or describe what needs user review.'
}
