// Offline associations, not synonyms. Never use similarity to change a stored fact.
// Load with the memory feature only. No prompts or notes go to an embedding service.
import type { MemoryNote } from './library.js'

type Dictionary = {
  ids: Map<string, number>
  lengths: Uint8Array
  offsets: Uint32Array
  neighbours: Uint16Array
  scores: Uint8Array
}
let ready: Dictionary | undefined
let loading: Promise<void> | undefined

async function decode(uri: string): Promise<Dictionary> {
  const data = atob(uri.slice(uri.indexOf(',') + 1))
  const bytes = new Uint8Array(data.length)
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = data.charCodeAt(i)
  }
  const blob = new DataView(bytes.buffer)
  const end = 4 + blob.getUint32(0, true)
  const words = new TextDecoder().decode(bytes.subarray(4, end)).split('\n')
  const ids = new Map<string, number>()
  const count = new Uint32Array(words.length)
  for (let i = 0, p = end; i < words.length; i++) {
    ids.set(words[i], i)
    const n = bytes[p++]
    count[i] += n
    for (let k = 0; k < n; k++, p += 3) {
      count[blob.getUint16(p, true)]++
    }
    if (i && i % 8192 === 0) {
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
  }
  const offsets = new Uint32Array(words.length + 1)
  for (let i = 0; i < words.length; i++) {
    offsets[i + 1] = offsets[i] + count[i]
  }
  const neighbours = new Uint16Array(offsets[words.length])
  const scores = new Uint8Array(neighbours.length)
  const head = offsets.slice()
  for (let i = 0, p = end; i < words.length; i++) {
    const n = bytes[p++]
    for (let k = 0; k < n; k++, p += 3) {
      const j = blob.getUint16(p, true)
      neighbours[head[i]] = j
      neighbours[head[j]] = i
      scores[head[i]++] = scores[head[j]++] = bytes[p + 2]
    }
  }
  return { ids, lengths: Uint8Array.from(words, (w) => w.length), offsets, neighbours, scores }
}

export function prepareWordIndex() {
  if (!loading) {
    loading = import('./zh.memory.bin')
      .then(async (mod) => {
        ready = await decode(mod.default)
      })
      .catch(() => {
        loading = undefined
      })
  }
  return loading
}

// Discard common discourse words: a question and a note may both say "prefer"
// without referring to the same thing.
const filler =
  /^(?:喜欢|偏好|想要|需要|习惯|常用|希望|时候|现在|这个|那个|意思|建议|记住|要求|过去|最近|上次|之前|以前|优先|默认|尽量|使用|采用|什么|哪个|哪种|告诉|为什么|一般|我会|平时|通常|怎么|或者|如何|应该|之前|今天|以后|每次|一定|必须|问题|办法|情况|方式|进行|知道|可以|选择|推荐|注意|考虑|处理|不同|东西|一些|安排|工作|方案|项目|风格|能力|有关|实际|相关|方面|其他|觉得|我们|帮忙|确定|内容|提到|资料|回答|结果|地方|影响|想起|计划|提供|简单|特别|适合|主要|说明|条件|重点|重要|联系|事情|更多|信息)$/u
function terms(text: string, dict: Dictionary) {
  const ids = new Set<number>()
  for (const part of text.match(/[\u3400-\u9fff]+/gu) ?? []) {
    for (let i = 0; i < part.length - 1; i++) {
      for (let n = Math.min(6, part.length - i); n >= 2; n--) {
        const term = part.slice(i, i + n)
        const id = dict.ids.get(term)
        if (id === undefined) {
          continue
        }
        if (!filler.test(term)) {
          ids.add(id)
        }
        // Chinese has no space separator. Another valid word may start inside
        // a longer one, so don't let the first match consume the next start.
        break
      }
    }
  }
  return ids
}
const cached = new WeakMap<MemoryNote, Set<number>>()
export const semanticMatches = (notes: MemoryNote[], query: string) => {
  const dict = ready
  if (!dict || !notes.length || !query) {
    return []
  }
  const words = terms(query, dict)
  const scores = new Map<number, number>()
  const explicit = /我|偏好|记得|之前|上次/u.test(query)
  const personal = /(?:我|偏好|要求|记得|之前|上次|哪种|选哪|用哪|怎么选|该用)/u.test(query)
  for (const word of words) {
    if (personal && dict.lengths[word] >= 3) {
      scores.set(word, 100)
    }
    for (let i = dict.offsets[word]; i < dict.offsets[word + 1]; i++) {
      const key = dict.neighbours[i]
      scores.set(key, Math.max(dict.scores[i], scores.get(key) ?? 0))
    }
  }
  const content = (value: string) =>
    value.replace(
      /[^\u3400-\u9fff]|[我是的吗他她它你们了也在想喜欢有没不很会都一二三四五六七八九十几多少能么样每里给时间哪为可要好还只现去来让爱说上个做和对该需之前下这那得看请就用到候最种常偏过别以但]/gu,
      ''
    )
  const cues = new Set(content(query))
  if (!scores.size && cues.size < 2) {
    return []
  }
  // Distinct shared neighbours can support a match between terms absent
  // from one another's direct lists. A single common association is too vague.
  const indirect = new Map<number, number>()
  const related = (key: number) => {
    const prior = indirect.get(key)
    if (prior !== undefined) {
      return prior
    }
    let first = 0,
      next = 0
    for (let i = dict.offsets[key]; i < dict.offsets[key + 1]; i++) {
      if (words.has(dict.neighbours[i])) {
        continue
      }
      const joint = Math.min(dict.scores[i], scores.get(dict.neighbours[i]) ?? 0)
      if (joint > first) {
        next = first
        first = joint
      } else if (joint > next) {
        next = joint
      }
    }
    const value = next >= 60 && first >= 63 ? 62 : 0
    indirect.set(key, value)
    return value
  }
  const ranked: { note: MemoryNote; score: number }[] = []
  for (const note of notes) {
    let keys = cached.get(note)
    if (!keys) {
      keys = terms(note.text, dict)
      cached.set(note, keys)
    }
    let best = 0,
      second = 0
    for (const key of keys) {
      const s = scores.get(key) ?? (explicit && !words.has(key) ? related(key) : 0)
      if (s > best) {
        second = best
        best = s
      } else if (s > second) {
        second = s
      }
    }
    if (explicit && cues.size >= 2) {
      const chars = new Set(content(note.text))
      let matched = 0
      for (const cue of cues) {
        if (chars.has(cue)) {
          matched++
        }
      }
      if (matched >= 2 && matched * 2 >= cues.size) {
        best = Math.max(best, 62)
      }
    }
    if (best >= (personal ? 62 : 73) || second >= 60) {
      ranked.push({ note, score: best + second / 5 })
    }
  }
  ranked.sort((a, b) => b.score - a.score)
  if (!ranked.length) {
    return []
  }
  // A weak tie between unrelated entries should not broaden the prompt.
  if (ranked[0].score < 70 && ranked.length > 1 && ranked[0].score - ranked[1].score < 4) {
    return []
  }
  return ranked.filter((item) => item.score >= ranked[0].score - 3).map((item) => item.note)
}
