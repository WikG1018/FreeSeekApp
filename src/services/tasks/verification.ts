import { coveredTaskSource } from './coverage.js'
import { validOfficeReceipt, type OfficeReceipt } from './officeReceipt.js'
import type { TaskArtifact, TaskStep } from './tools.js'

const differenceLabel = /差额|差价|差异|\b(?:difference|variance)\b/i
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
const wantsEqual = (criterion: string) =>
  !/是否|\b(?:whether|if)\b/i.test(criterion) &&
  /一致|相等|相同|\b(?:match|agree|equal)\b/i.test(criterion) &&
  !/(?:四份|各格式|各报告|报告之间|across (?:formats|reports))/i.test(criterion)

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
      mismatch ||= wantsEqual(clause) && receipt.differenceCents !== 0
      continue
    }

    const match = exactAmount.exec(clause.trim())
    if (
      !match ||
      receipt.currency !== 'CNY' ||
      /不应|不得|不要|不能|不少于|不高于|不超过|小于|大于|至少|至多|约为|区间|误差|绝对|\b(?:not|between|within|at least|at most|approximately|absolute)\b/i.test(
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
      Array.from(subject.matchAll(sourceLabels), (m) => (m[1] ?? m[2]).toLowerCase())
    )
    if ([...sources].some((source) => source !== 'a' && source !== 'b')) {
      return 'review'
    }
    const hasNamedSource = sources.size === 1
    for (const label of subject.matchAll(/\b([AB])\b/g)) {
      sources.add(label[1].toLowerCase())
    }

    if (differenceLabel.test(metric)) {
      if (sources.size === 1) {
        return 'review'
      }
      // Receipts record B minus A. An explicitly reversed expression needs its own check.
      if (/\bA\s*(?:表|清单)?\s*(?:减|[-−]|minus)\s*(?:(?:清单|表)\s*)?B\b/i.test(subject)) {
        mismatch ||= -receipt.differenceCents !== expected
      } else {
        mismatch ||= receipt.differenceCents !== expected
      }
      continue
    }

    if (!hasNamedSource || sources.size !== 1) {
      return 'review'
    }
    mismatch ||= receipt.sources[sources.has('a') ? 0 : 1].cents !== expected
  }

  return mismatch ? 'mismatch' : 'verified'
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
  if (/网格闭合|封闭网格|水密|watertight|manifold/i.test(criterion)) {
    if (
      !files.some(
        (file) =>
          file?.geometry &&
          file.geometry.sha256 === file.sha256 &&
          file.geometry.parts > 0 &&
          file.geometry.open === 0 &&
          file.geometry.nonManifold === 0 &&
          file.geometry.degenerate === 0
      )
    ) {
      return 'review'
    }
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
  if (
    /测试.{0,8}通过|通过.{0,8}测试|(?:执行|运行|跑).{0,8}测试|\btests?\b.{0,25}\bpass|\brun\b.{0,25}\btests?\b/i.test(
      criterion
    )
  ) {
    if (!outcomes.some((step) => step?.kind === 'script' && (step.assertions ?? 0) > 0)) {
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
  if (/尺寸|\bdimensions?\b/i.test(criterion)) {
    const match =
      /(\d+(?:\.\d+)?)\s*[×x*]\s*(\d+(?:\.\d+)?)\s*[×x*]\s*(\d+(?:\.\d+)?)(?:\s*(毫米|厘米|米|(?:mm|cm|m)\b))?/i.exec(
        criterion
      )
    const unit = match?.[4]?.toLowerCase()
    const factor = unit === '米' || unit === 'm' ? 1000 : unit === '厘米' || unit === 'cm' ? 10 : 1
    const expected = match?.slice(1, 4).map((value) => Number(value) * factor)
    if (
      !files.some(
        (file) =>
          file?.geometry &&
          file.geometry.sha256 === file.sha256 &&
          file.sizeMm?.every(
            (size, index) =>
              Number.isFinite(size) &&
              size >= 0 &&
              (!expected || Math.abs(size - expected[index]) <= Math.max(1, expected[index] * 0.01))
          )
      )
    ) {
      return 'review'
    }
    checked = true
  }
  if (/\b(?:GLB|STL)\b|三维模型|3D\s*模型/i.test(criterion)) {
    const formats = criterion.match(/\b(?:glb|stl)\b/gi) ?? []
    if (
      !files.some((file) => /\.(?:glb|stl)$/i.test(file?.name ?? '')) ||
      !formats.every((format) =>
        files.some((f) => f?.name.toLowerCase().endsWith('.' + format.toLowerCase()))
      )
    ) {
      return 'review'
    }
    checked = true
  }
  if (
    /\b(?:Markdown|DOCX|XLSX|PDF|PPTX)\b/i.test(criterion) &&
    /写|生成|导出|制作|保存|\b(?:write|create|export|save)\b/i.test(criterion)
  ) {
    const formats = criterion.match(/\b(?:Markdown|DOCX|XLSX|PDF|PPTX)\b/gi) ?? []
    if (
      !formats.every((format) =>
        files.some((file) =>
          file?.name
            .toLowerCase()
            .endsWith('.' + (format.toLowerCase() === 'markdown' ? 'md' : format.toLowerCase()))
        )
      )
    ) {
      return 'review'
    }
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
