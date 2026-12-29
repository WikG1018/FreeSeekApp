import { continueRequest, foldCommand } from '../language/commands.js'
import {
  extraReferences,
  priorWord,
  comparisonWord,
  currentWord,
  negativeFile,
  exceptWord,
  onlyWord,
} from '../language/fileWords.js'
import { ApiError } from '../api/errorTypes.js'
import type { FileAttachment, UserMessage } from './types.js'

const normalize = (text: string) => text.normalize('NFKC').toLowerCase()
const followsReference =
  /^(?:请)?(?:继续(?:说|刚才的|上面的话题|分析|检查|核对|修改)?|接着(?:说|分析|检查|核对|修改)?|再检查一下|continue|go on|keep going)[。.！!？?\s]*$/i
const digits = '零一二三四五六七八九'
const ordinal = (value: string) => {
  if (/^\d+$/.test(value)) {
    return Number(value)
  }
  const parts = value.replace('两', '二').split('十')
  if (parts.length === 1) {
    return digits.indexOf(parts[0])
  }
  if (parts.length !== 2 || parts.some((part) => part.length > 1)) {
    return -1
  }
  return (parts[0] ? digits.indexOf(parts[0]) : 1) * 10 + (parts[1] ? digits.indexOf(parts[1]) : 0)
}

const mentions = (text: string, names: Map<string, FileAttachment[]>) => {
  // Resolve overlapping names by position. Chinese words may touch a filename.
  const spans: { start: number; end: number; group: FileAttachment[] }[] = []
  for (const [name, group] of names) {
    if (!name) {
      continue
    }
    for (let i = text.indexOf(name); i !== -1; i = text.indexOf(name, i + name.length)) {
      if (
        !/[a-z0-9_.-]/.test(text[i - 1] ?? '') &&
        !/[a-z0-9_-]/.test(text[i + name.length] ?? '')
      ) {
        spans.push({ start: i, end: i + name.length, group })
      }
    }
  }
  const result = new Set<FileAttachment[]>()
  let until = 0
  for (const span of spans.sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (span.start >= until) {
      result.add(span.group)
      until = span.end
    }
  }
  return result
}

/** Scope original files to this request. Never rewrite stored messages or summary boundaries. */
export const resolveHistoryFiles = (
  question: UserMessage,
  questions: UserMessage[],
  recall = true
) => {
  const excluded = new Set<string>()
  if (!question.content || !questions.some((user) => user.files.length)) {
    return { requested: [] as FileAttachment[], excluded }
  }
  let source = question
  let end = questions.length
  while (end > 0 && !source.files.length && (followsReference.test(source.content.trim()) || continueRequest(source.content))) {
    source = questions[--end]
  }
  const current = new Set([...question.files, ...source.files].map((file) => normalize(file.name)))
  const unique = new Map<string, FileAttachment>()
  for (let i = 0; i < end; i++) {
    for (const file of questions[i].files) {
      unique.set(file.id, file)
    }
  }
  const files = [...unique.values()]
  const names = new Map<string, FileAttachment[]>()
  for (const file of files) {
    const name = normalize(file.name)
    const group = names.get(name) ?? []
    group.push(file)
    names.set(name, group)
  }
  // A longer name in this turn must also mask its shorter historical suffix.
  for (const name of current) {
    if (!names.has(name)) { names.set(name, []) }
  }
  const images = files.filter((file) => file.isImage)
  const documents = files.filter((file) => !file.isImage)
  const selected = new Set<FileAttachment>()
  const resolve = (raw: string, negative: boolean) => {
    const query = foldCommand(raw)
    const references = extraReferences(query)
    const add = (file: FileAttachment) => {
      if (negative) {
        excluded.add(file.id)
      } else if (!excluded.has(file.id)) {
        selected.add(file)
      }
    }
    const choose = (list: FileAttachment[], index: number) => {
      const file = list[index < 0 ? list.length + index : index]
      if (file) {
        add(file)
      }
    }
    const previous = priorWord.test(query) ||
      /之前|以前|历史|最早|最初|最开始|上次|上轮|上一个|开头|第一次发|本对话|这段聊天|earlier|previous|original|at the start|first uploaded/.test(
        query
      )
    const compare = comparisonWord.test(query) ||
      /对比|比对|核对|比较|区别|差异|\b(?:compare|contrast|against|difference)\b/.test(query)
    const priorReference =
      !source.files.length ||
      previous ||
      negative ||
      (compare &&
        source.files.length === 1 &&
        (currentWord.test(query) || /新图|刚发|我发的|新文件|\b(?:new|this|current)\b/.test(query)))
    if (!priorReference && compare && source.files.length === 1 && images.length &&
        source.files[0].isImage && (references.some(r=>r.kind==='image' && r.position===1) || /第[1一]张|first (?:image|photo|picture)/.test(query))) {
      throw new ApiError('protocol', { key: 'historyImageAmbiguous' })
    }
    if (priorReference) {
      const candidates = (kind: string) =>
        /张|图|照片|截图|image|photo|picture/.test(kind)
          ? images
          : /文档|document/.test(kind)
            ? documents
            : files

      for(const ref of references) {
        if (ref.position!==0) {choose(candidates(ref.kind),ref.position<0?-1:ref.position-1)}
      }
      for (const [, index, kind] of query.matchAll(
        /第\s*([零一二两三四五六七八九十\d]+)\s*(张(?:图片|照片|截图|图纸|图)?|[个份张]?\s*(?:附件|文件|文档|图片|照片|截图|图纸))/g
      )) {
        const n = ordinal(index)
        if (n > 0) {
          choose(candidates(kind), n - 1)
        }
      }
      for (const [, position, kind] of query.matchAll(
        /(最早|最初|最开始|一开始|最后|上次|刚才|最近|上一|上(?=张|图))(?:上传|发来|发送|发过|发)?的?(?:那|这)?一?([张个份]?(?:图片|照片|截图|图纸|图|附件|文件|文档)|张)/g
      )) {
        choose(candidates(kind), /^最早|最初|最开始|一开始/.test(position) ? 0 : -1)
      }
      for (const [, position, kind] of query.matchAll(
        /\b(first|second|third|last|previous|earliest|original|latest|\d+(?:st|nd|rd|th))\s+(?:uploaded\s+)?(image|picture|photo|file|document|attachment)\b/g
      )) {
        const index = ['first', 'second', 'third'].indexOf(position)
        choose(
          candidates(kind),
          index >= 0
            ? index
            : /earliest|original/.test(position)
              ? 0
              : /^\d/.test(position)
                ? parseInt(position, 10) - 1
                : -1
        )
      }
      for (const match of query.matchAll(
        /(?:所有|全部|每一)(?:的|上传的)?([个张份]?(?:附件|文件|文档|图片|照片|截图|图纸))|\ball (?:the )?(?:uploaded |attached |other )?(images|files|photos|attachments|documents)\b/g
      )) {
        const kind = match[1] ?? match[2]
        const start = match.index ?? 0
        const near = query.slice(Math.max(0, start - 24), start + match[0].length + 24)
        const explicit =
          /附件|attachments|上传(?:过)?的|我发|发给你|本对话|这段聊天|已发|uploaded|attached|i sent|this chat/.test(
            near
          )
        const generic = /怎么|如何|教程|编程|批量重命名|文件夹|(?:脚本|代码).*?文件|\b(?:python|javascript|script|code|folders?|director(?:y|ies)|how (?:to|can|do))\b/.test(near)
        const linked = /我(?:刚才|之前|曾经)?(?:上传|发)|本对话|这段聊天|i (?:sent|uploaded)|this chat/.test(near)
        if (!negative && generic && !linked) { continue }
        const others = excluded.size && /其他|其余|剩余|\b(?:other|remaining)\b/.test(near)
        const directComparison =
          /^(?:请|帮我|please )?(?:对比|比对|比较|核对|compare)\s*$/.test(
            query.slice(0, start).trim()
          ) && !/(?:代码|编程|文件夹|目录|\b(?:code|script|folder|directory)\b)/.test(near)
        if (
          negative ||
          explicit ||
          others ||
          directComparison ||
          (excluded.size && /except|排除|除了/.test(normalize(source.content)))
        ) {
          candidates(kind).forEach(add)
        }
      }
    }
    for (const group of mentions(raw, names)) {
      if (!group.length) { continue }
      if (negative) {
        group.forEach(add)
      } else if (!current.has(normalize(group[0].name))) {
        const allowed = group.filter((file) => !excluded.has(file.id))
        if (allowed.length === 1) {
          add(allowed[0])
        } else if (allowed.length && !allowed.some((file) => selected.has(file))) {
          throw new ApiError('protocol', {
            key: 'historyFileAmbiguous',
            params: { file: group[0].name },
          })
        }
      }
    }
  }
  // Scan exclusions before inclusions, including a negation after a filename.
  // A period within a filename is not an English sentence boundary.
  const clauses = normalize(source.content).replace(/’/g, "'").split(
    /[,;،؛؟。；！？!?\n]|\.(?=\s|$)|\b(?:and|but|then)\s+(?=(?:only )?(?:read|use|send|check|review|include|analyze)\b)|(?=(?:只|仅)(?:看|读|发|用|分析|检查|核对))/
  )
  const positive: string[] = []
  let negativeList = false
  for (const clause of clauses) {
    const negative = negativeFile.exec(clause) ?? /請勿|不許|別再|不允許|無需|不要|不必|不用|不再|不许|请勿|禁止|不得|不允许|没有要求|忽略|排除|无需|(?<!分|区|特|识|个|辨)别(?:再|用|发|看|读|上传|传|给|打开|引用|把)|除了|\b(?:ignore|skip|exclude|except|without|do not|don't|never)\b/.exec(clause)
    if (!negative) {
      // A comma may delimit more names in the same exclusion list.
      if (negativeList && !/(?:只|仅|看|读|用|核对|发|传|分析|对比|比对|检查|所有|其他|其余|剩余|\b(?:read|use|check|compare|only|include|all|other|send)\b)/.test(clause)
          && mentions(clause, names).size) {
        resolve(clause, true)
      } else {
        negativeList = false
        positive.push(clause)
      }
      continue
    }
    negativeList = true
    const split = negative.index
    const before = clause.slice(0, split)
    const after = clause.slice(split)
    // "read all except A" keeps the positive selector; "A 不要上传" excludes A.
    if (split && (exceptWord.test(after) || /^(?:除了|排除|忽略|\b(?:except|without|exclude|ignore)\b)/.test(after))) {
      positive.push(before)
      resolve(after, true)
    } else {
      resolve(clause, true)
    }
  }
  const query = positive.join(', ')
  const only = onlyWord.test(query) || /(?:只|仅)(?:看|读|发|用|分析|检查|核对)|\bonly\b/.test(foldCommand(query))
  if (recall || only) {
    resolve(query, false)
    if (only && (selected.size || [...mentions(query, names)].some(group => !group.length))) {
      for (const file of files) {
        if (!selected.has(file)) { excluded.add(file.id) }
      }
    }
  }
  return {
    requested: recall ? [...selected].filter(file => !question.files.some(item => item.id === file.id)) : [],
    excluded,
  }
}

export const requestedHistoryFiles = (question: UserMessage, questions: UserMessage[]) =>
  resolveHistoryFiles(question, questions).requested

/** Number by original local ID on this path, even if the intervening messages
 * have been summarized. The label is user data, never a system instruction. */
export const historyFileLabels = (questions: UserMessage[], requested: FileAttachment[]) => {
  const labels = new Map<string, string>()
  if (!requested.length) {
    return labels
  }
  const wanted = new Set(requested.map((file) => file.id))
  const seen = new Set<string>()
  let images = 0
  for (const user of questions) {
    for (const file of user.files) {
      if (seen.has(file.id)) {
        continue
      }
      seen.add(file.id)
      if (file.isImage) {
        images++
      }
      if (wanted.has(file.id)) {
        const index = file.isImage ? 'image #' + images : 'document #' + (seen.size - images)
        labels.set(
          file.id,
          '[Requested earlier attachment #' +
            seen.size +
            ', ' +
            index +
            ', name ' +
            JSON.stringify(file.name) +
            ']'
        )
      }
    }
  }
  return labels
}
