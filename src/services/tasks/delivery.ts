import { taskFileKind, type taskFileMime } from './artifacts.js'
import type { TaskArtifact } from './tools.js'

type Format = keyof typeof taskFileMime
type Target = Format | 'file' | { format: Format; name: string }
export type FileRequest = Target[][]
export const targetFormat = (target: Target) => typeof target === 'string' ? target : target.format
export const describeTargets = (group: Target[]) =>
  group.map(target => typeof target === 'string' ? target : target.name).join(' or ')

const formats: Record<string, Format> = {
  html: 'html',
  htm: 'html',
  html5: 'html',
  网页: 'html',
  web页面: 'html',
  webpage: 'html',
  'web page': 'html',
  markdown: 'md',
  md: 'md',
  word: 'docx',
  docx: 'docx',
  excel: 'xlsx',
  xlsx: 'xlsx',
  电子表格: 'xlsx',
  powerpoint: 'pptx',
  pptx: 'pptx',
  ppt: 'pptx',
  pdf: 'pdf',
  csv: 'csv',
  json: 'json',
  txt: 'txt',
  zip: 'zip',
  压缩包: 'zip',
  webm: 'webm',
  glb: 'glb',
  stl: 'stl',
}
const formatWords =
  /\b(?:html5?|htm|web ?page|markdown|md|word|docx|excel|xlsx|powerpoint|pptx?|pdfs?|csv|json|txt|zip|glb|stl|webm)\b|web页面|网页|电子表格|压缩包/gi
const deliveryVerb =
  /生成|制作|做(?:出|成|一)|创建|编写|写(?:一|个|成|出)|导出|输出为|交付|保存|另存为|提供|给我|发(?:给)?我|打包|下载版|转换?(?:为|成)|\b(?:create|generate|make|build|write|deliver|provide|produce|attach|export|save|give me|send me|convert\b.{0,70}?\bto)\b/i
const explanation =
  /如何|怎么(?:样|做|用|才能)|怎样|解释|教我|教程|示例代码|\b(?:how (?:do|can|to)|explain how|show me how|example code)\b/i
const sourceAction =
  /^\s*(?:(?:我|帮我|先|一份|一个)\s*)*(?:解释|对比|比较|总结|概括|翻译|阅读|分析|检查|解读|审阅|读取)(?!报告|文件)|^\s*(?:(?:a|an|the)\s+)?(?:explanation|comparison|summary|review|analysis|translation)\s+(?:of|on)\b/i
const negative =
  /(?:不(?:要|用|需要|必)|无需|别|跳过|\b(?:without|no need to|do not|don't|skip)\b)\s*(?:再|另行|另外|帮我)?\s*$/i
const genericFile = /可下载|附件|文件|安装包|\b(?:downloadable|files?|attachments?)\b/i
const visibleText = (text: string) => text.replace(/```[\s\S]*?(?:```|$)/g, '').normalize('NFKC')

const quantity = (prefix: string) => {
  const match = /(?:^|\s|要|为|成|出|成了)(\d{1,2}|[两二三四五六七八九十]|two|three|four|five)\s*(?:份|个|张|本|套|篇)?\s*(?:独立的?|separate\s+)?$/i.exec(prefix)
  if (!match) { return 1 }
  const words: Record<string, number> = { 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10, two: 2, three: 3, four: 4, five: 5 }
  // One more than the task's artifact cap is enough to flag an unfulfillable request.
  return Math.min(13, words[match[1].toLowerCase()] || Number(match[1]) || 1)
}

const deliveryTarget = (prefix: string, token: string): Target => {
  const format = formats[token.toLowerCase().replace(/^pdfs$/, 'pdf')]
  if (prefix.endsWith('.')) {
    const base = prefix.slice(0, -1).split(/[\s、,，和及或为:：'"“”《》]/).pop()?.replace(/^一(?:个|份)/, '')
    const name = base && base + '.' + token
    if (name && taskFileKind(name) === format) { return { format, name } }
  }
  return format
}

// The Android background engine supports RegExp.exec, but not String.matchAll.
export function regexMatches(pattern: RegExp, text: string) {
  const matcher = new RegExp(pattern.source, pattern.global ? pattern.flags : pattern.flags + 'g')
  const matches: RegExpExecArray[] = []
  let match
  while ((match = matcher.exec(text)) !== null) {
    matches.push(match)
    if (!match[0].length) {
      matcher.lastIndex++
    }
  }
  return matches
}

/** Interpret explicit requests for a file. Source formats before a conversion and inline answers aren't deliverables. */
export const requestedFiles = (request: string): FileRequest => {
  const result: FileRequest = []
  if (
    /(?:只(?:需|要|用)|仅(?:需|用)?).{0,8}(?:在对话|在聊天|贴出代码|在这里回复)|\b(?:respond|answer|reply) inline only\b/i.test(
      visibleText(request)
    )
  ) {
    return result
  }
  // Preserve comma-separated format lists; split independent instructions, especially negative ones.
  const clauses = visibleText(request).replace(
    /[,，]\s*(?=(?:\.?\b(?:html5?|word|docx|excel|xlsx|pptx?|pdf|csv|json|txt|zip|md|markdown|glb|stl|webm)\b|网页|电子表格)(?=\s*(?:[,，、。.!；;]|$|和|及|或|\band\b|\bor\b)))/gi,
    '、'
  )
  const requirements = new Map<string, { group: Target[]; count: number }>()
  const add = (group: Target[], count = 1) => {
    const key = JSON.stringify(group).toLowerCase()
    if ((requirements.get(key)?.count ?? 0) < count) { requirements.set(key, { group, count }) }
  }
  for (let clause of clauses.split(/[。；;！？!?\n，,]|(?:并且|然后|and then)\s*|(?:并|及|和|\band\b)\s*(?=(?:另行|再|also\s+)?(?:导出|交付|保存|另存为|生成|创建|export\b|save\b|create\b))/i)) {
    const action = deliveryVerb.exec(clause)
    if (
      !action ||
      negative.test(clause.slice(0, action.index)) ||
      explanation.test(clause.slice(0, action.index).replace(/(?:把|将)(?:这份|上述)?解释$/, '')) ||
      /(?:在|用|以).{0,12}(?:格式)?(?:直接)?(?:回复|回答)|\b(?:inline|in (?:the )?chat)\b/i.test(
        clause
      )
    ) {
      continue
    }
    clause = clause.slice(action.index + action[0].length)
    const destination = /(?:转换?(?:为|成)|导出(?:为|成)?|保存[为成]|另存为|\b(?:as|into|to)\b)\s*/gi
    const targets = regexMatches(destination, clause)
    const last = targets.at(-1)
    if (last && regexMatches(formatWords, clause.slice(last.index + last[0].length)).length) {
      clause = clause.slice(last.index + last[0].length)
    }
    if (
      ((sourceAction.test(clause) || /的(?:区别|差别|异同|对比|总结|摘要|解读)\s*$/.test(clause)) &&
       !/可下载|\bdownloadable\b|导出为|保存为/i.test(clause)) ||
      /^(?:我)?(?:讲讲|说说|说明|介绍|推荐|找找)|(?:在聊天里|直接用文字|只需代码)/.test(
        clause.trim()
      )
    ) {
      continue
    }
    let group: FileRequest[number] = []
    let count = 1
    let end = 0
    for (const match of regexMatches(formatWords, clause)) {
      const prefix = clause.slice(end, match.index)
      if (/(?:不要|不需要|不用|无需|\b(?:not|without|no)\s*)$/i.test(prefix.trimEnd())) {
        continue
      }
      const kind = deliveryTarget(prefix, match[0])
      if (group.length && !/(?:或(?:者)?|二选一|\bor\b|\/)/i.test(prefix)) {
        add(group, count)
        group = []
        count = 1
      }
      count = Math.max(count, quantity(prefix))
      if (!group.includes(kind)) {
        group.push(kind)
      }
      end = (match.index ?? 0) + match[0].length
    }
    if (group.length) {
      add(group, count)
    } else if (/(?:动画视频|视频文件|短视频|一段视频|\b(?:a |short )?video\b)/i.test(clause) &&
               !/(?:教程|方案|分析|文案|脚本|分镜|说明|storyboard|script|tutorial|mp4)/i.test(clause)) {
      add(['webm'])
    } else if (/(?:3\s*d|三维).{0,18}(?:模型|model)|\b3d model\b/i.test(clause)) {
      add(['glb', 'stl'])
    } else if (genericFile.test(clause) && !explanation.test(clause)) {
      add(['file'])
    }
  }
  const named = new Map<Format, number>()
  for (const { group } of requirements.values()) {
    const target = group[0]
    if (group.length === 1 && typeof target === 'object') {
      named.set(target.format, (named.get(target.format) ?? 0) + 1)
    }
  }
  for (const { group, count } of requirements.values()) {
    const single = group.length === 1 && group[0]
    if (single === 'file' && requirements.size > 1) { continue }
    // The request may describe a 3D model and the approved plan then specify GLB.
    // A more precise format fulfills that same generic requirement.
    if (!single && count === 1 && group.every(item => typeof item === 'string') &&
      group.some(item => requirements.has(JSON.stringify([item])) || (item !== 'file' && named.has(item)))) { continue }
    const covered = single && typeof single === 'string' && single !== 'file' ? named.get(single) ?? 0 : 0
    for (let i = covered; i < count; i++) { result.push(group) }
  }
  return result
}

export const missingFiles = (required: FileRequest, files: TaskArtifact[]) => {
  const distinct = currentDeliverables(files)
  const owner = new Map<string, Target[]>()
  // An alternative such as PDF or Word may need to move to Word when another
  // requirement specifically needs the only PDF.
  const match = (group: Target[], seen: Set<string>): boolean => {
    for (const file of distinct) {
      const name = file.name.toLowerCase()
      if (seen.has(name) || !group.some(target => typeof target === 'string'
        ? target === 'file' || taskFileKind(name) === target : target.name.toLowerCase() === name)) { continue }
      seen.add(name)
      const previous = owner.get(name)
      if (!previous || match(previous, seen)) {
        owner.set(name, group)
        return true
      }
    }
    return false
  }
  return required.filter(group => !match(group, new Set()))
}

export type HtmlFacts = { opened: boolean; motion: boolean; paused: boolean; resumed: boolean }
export type HtmlReceipt = HtmlFacts & { sha256: string; testedMotion?: boolean }

export const htmlNeeds = (input: string) => {
  const text = visibleText(input)
  const motion = /动画|运动效果|动效|\banimat(?:e|ed|es|ion|ions|ing)\b|\bmotion\b/i.test(text)
  const paused = /暂停|\bpaus(?:e|es|ed|ing)\b/i.test(text)
  const resumed =
    /继续播放|恢复播放|重新播放|\b(?:resume[ds]?|continue (?:the )?(?:animation|playback))\b/i.test(
      text
    )
  const opened =
    /(?:可(?:以)?|能够?)(?:直接|正常|顺利)?打开|可运行|可播放|\b(?:opens?|openable|playable|opened)\b/i.test(text)
  // A pause probe says nothing about other controls or visual quality.
  const manual =
    /精细度|美观|流畅|逼真|无缝|首尾|交互|拖[动拽]|缩放|跳转|加速|切换.{0,8}(?:主题|场景)|\b(?:interactiv\w*|drag\w*|zoom\w*|seamless|smooth|realistic|visual quality)\b/i.test(
      text
    ) ||
    (!paused && !resumed && /点击|按钮|\b(?:click\w*|buttons?)\b/i.test(text))
  return { opened, motion, paused, resumed, manual }
}

/** A receipt describes the exact exported bytes. Earlier or imported, unverified claims don't count. */
export const observedHtml = (file: TaskArtifact, needs: ReturnType<typeof htmlNeeds>) => {
  const receipt = file.htmlReceipt
  if (needs.manual) {
    return false
  }
  if (!needs.opened && !needs.motion && !needs.paused && !needs.resumed) {
    return true
  }
  return (
    !!receipt &&
    !!file.sha256 &&
    receipt.sha256 === file.sha256 &&
    (!needs.opened || receipt.opened) &&
    (!needs.motion || receipt.motion) &&
    (!needs.paused || receipt.paused) &&
    (!needs.resumed || receipt.resumed)
  )
}

export const expectedDelivery = (request: string) => ({
  formats: requestedFiles(request),
  html: htmlNeeds(request),
})

export const pdfOpened = (file: TaskArtifact) =>
  taskFileKind(file.name) === 'pdf' && !!file.sha256 && file.sha256 === file.pdfOpenedSha256
export type ExpectedDelivery = ReturnType<typeof expectedDelivery>

/** Older exports remain available in the conversation. Check the current version of each named file. */
export const currentDeliverables = (files: TaskArtifact[]) => {
  const latest = new Map<string, TaskArtifact>()
  for (const file of files) {
    const name = file.name.toLowerCase()
    const existing = latest.get(name)
    if (!existing || (existing.createdAt ?? 0) <= (file.createdAt ?? 0)) {
      latest.set(name, file)
    }
  }
  return [...latest.values()]
}

/** Keep a useful account of what could not be done alongside the app's pending-delivery notice. */
export const reportsLimitation = (answer: string) =>
  /未(?:能|生成|完成|保存|交付|验证)|没(?:能|有)(?:生成|保存|完成|验证)|无法|不能|尚待|待验证|已关闭|\b(?:could not|couldn't|cannot|can't|unable to|not (?:yet |been )?(?:verified|saved|created|delivered)|unverified|disabled)\b/i.test(
    answer
  )

export const deliveryGap = (expected: ExpectedDelivery, files: TaskArtifact[]) => {
  if (missingFiles(expected.formats, files).length) {
    return 'deliverable-missing' as const
  }
  if (expected.html.opened &&
      missingFiles(expected.formats, files.filter(file => taskFileKind(file.name) !== 'pdf' || pdfOpened(file))).length) {
    return 'criteria-unmet' as const
  }
  if (expected.formats.some((group) => group.length === 1 && targetFormat(group[0]) === 'html')) {
    if (
      !files.some((file) => taskFileKind(file.name) === 'html' && observedHtml(file, expected.html))
    ) {
      return 'page-unverified' as const
    }
  }
  return undefined
}

const writers: Record<Format, string[]> = {
  webm: ['export_animation'],
  html: ['export_project', 'create_illustrated_file'],
  zip: ['export_project', 'create_illustrated_file'],
  stl: ['create_3d_model'],
  glb: ['create_3d_model'],
  md: ['create_markdown'],
  txt: ['create_data_file'],
  json: ['create_data_file'],
  csv: ['create_data_file'],
  xlsx: ['create_spreadsheet', 'create_office_report'],
  docx: ['create_document', 'create_office_report', 'create_illustrated_file'],
  pdf: ['create_office_report'],
  pptx: ['create_office_report', 'create_illustrated_file'],
}

export const deliveryCorrection = (
  expected: ExpectedDelivery,
  files: TaskArtifact[],
  tools: Set<string>,
  outputEnabled: boolean
) => {
  if (!outputEnabled) {
    return undefined
  }
  const missing = missingFiles(expected.formats, files)
  if (missing.length) {
    const canWrite =
      missing.some((group) =>
        group.some(
          (target) => {
            const format = targetFormat(target)
            return format === 'file' || writers[format]?.some((tool) => tools.has(tool))
          }
        )
      ) || tools.has('run_project_script')
    if (canWrite) {
      return (
        'Save the missing deliverables: ' +
        missing.map(describeTargets).join(', ') +
        '. Use a currently available output tool. Keep existing valid files. If a format cannot be saved, tell the user.'
      )
    }
  } else if (deliveryGap(expected, files) === 'page-unverified' && !expected.html.manual && tools.has('export_project')) {
    return 'The HTML file was saved, but its requested behavior has not been observed. Correct the page and export it again, or explain which checks need review.'
  }
  return undefined
}

// File existence cannot prove a free-form description of how a page should look or behave.
export const understoodHtmlCriterion = (criterion: string) =>
  !criterion
    .toLowerCase()
    .replace(formatWords, '')
    .replace(
      /生成|制作|创建|提供|交付|导出|保存|文件|网页|页面|动画|动效|能(?:够)?|可以|可供|可|直接|正常|打开|运行|播放|点击|按钮|以后|之后|后|暂停|继续|恢复|重新|一个|一份|这个|并且|并|会|下载|支持|含有|带有|包含|可用|的/g,
      ''
    )
    .replace(
      /\b(?:create|generate|make|build|deliver|provide|export|save|attach|an?|the|files?|pages?|web|downloadable|that|can|be|opened?|opens?|successfully|when|click(?:ed|ing|able)?|buttons?|animat(?:ed|ion|ions)|paus(?:e|es|ed)|resume[ds]?|and|on|after|with|to|plays?|playable|is|it)\b/g,
      ''
    )
    .replace(/[\s，、。,.！!;；:：“”‘’'"()（）+\-/]/g, '')
