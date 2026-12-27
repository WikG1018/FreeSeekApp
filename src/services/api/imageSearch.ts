import { create } from 'zustand'
import { thirdPartySearchKey, useSettings } from '../settings.js'
import { supportsOfficialChatExtensions } from './types.js'
import type { ConnectionRef } from '../providers.js'
import { containsCredential } from '../assistants/library.js'

const numberIndex = (value: string) => {
  if (/^\d+$/.test(value)) { return Number(value) }
  const digits = '零一二三四五六七八九'
  const [tens, ones] = value.replace('两', '二').split('十')
  if (ones === undefined) { return tens.length === 1 ? digits.indexOf(tens) : -1 }
  if (!/^[一二三四五六七八九]?十[一二三四五六七八九]?$/.test(value)) { return -1 }
  return (tens ? digits.indexOf(tens) : 1) * 10 + (ones ? digits.indexOf(ones) : 0)
}

// Keep invalid ordinals distinct from a request that did not specify an image.
export function imageOrdinals(text: string) {
  const result = new Set<number>()
  const add = (value: string) => {
    const n = numberIndex(value)
    result.add(n >= 1 && n <= 50 ? n : -1)
  }
  if (!/第|图|image|picture|photo/iu.test(text)) { return [] }
  const s = text.normalize('NFKC')
  for (const m of s.matchAll(/第\s*([零一二两三四五六七八九十百\d]+(?:\s*[、,和及]\s*[零一二两三四五六七八九十百\d]+)*)\s*(?:张|幅|个图)|图\s*#?(\d+)(?!\d)|\b(?:images?|pictures?|photos?)\s*#?(\d+(?:\s*(?:,|and|&)\s*#?\d+)*)/giu)) {
    const group = m[1] ?? m[2] ?? m[3]
    for (const n of group.match(/[零一二两三四五六七八九十百\d]+/g) ?? []) { add(n) }
  }
  return [...result]
}
export const imageOrdinal = (s: string) => imageOrdinals(s)[0] ?? 0
export const noNetwork = (s: string) =>
  /(?:别|不要|无需|不用|不许|不允许|禁止|不必|请勿|不能|不得|不)\s*(?:(?:再|去|给我|帮我|尝试|主动|另外|自动|使用|进行|在网上|用|图片|图像|以图|网络|智能|反向)\s*){0,5}(?:联网|上网|网搜|搜索|搜|查图|找图|找.{0,20}(?:图片|照片|实拍|同款|相似))|(?:do not|don['’]t|without|no|never)\s+(?:use\s+|using\s+)?(?:reverse\s+)?(?:(?:image|picture|photo|online)\s+)?(?:search|brows|web|internet|going online)/iu.test(s)

// A prior consent to search with an image cannot override this turn’s text-only scope.
export const textOnlyPictures = (s: string) =>
  /(?:别|不要|无需|不用|不许|不允许|禁止|不必|请勿|不能|不再|不得)[^。！？,，;；\n]{0,16}(?:上传|发送|传给|发给|提交|分享|使用|用)[^。！？,，;；\n]{0,10}(?:图|照片|相片|原件|附件)|(?:图|照片|相片|附件)[^。！？,，;；\n]{0,6}(?:别|不要|禁止|请勿|不允许)(?:上传|发送|发给)|(?:只用|仅用|按|仅按|只按|只根据|仅根据)(?:文字|文本)(?:找|搜|查)|(?:do not|don['’]t|without|never|no)\s+(?:upload(?:ing)?|send(?:ing)?|shar(?:e|ing)|us(?:e|ing))\b[^,;.!\n]{0,35}\b(?:photos?|images?|pictures?|attachments?|files?|originals?)\b|text[- ]only/iu.test(s)

export type PictureIntent = { query: string; count: number; explain: boolean; index: number }
export function pictureIntent(text: string, hasImage: boolean): PictureIntent | undefined {
  if (
    !text ||
    text.length > 10000 ||
    !/[图款张片照拍纸幅似找搜此看址源处样色]|image|photo|picture|similar|colou?r|wallpaper|match|original|source/iu.test(
      text
    ) ||
    noNetwork(text)
  ) {
    return
  }
  const q = text.replace(/`[^`]*`|“[^”]*”|「[^」]*」|"[^"]*"|^>.*$/gmu, ' ').trim()
  if (
    !q ||
    (/(?:图片|照片|相片|截图|图像|图)(?:中|内|里|上)(?:的|有|是|藏|写|画|显示)|(?:看|分析|描述|解读|识别|解释|评价|处理|裁剪|修改|检查|上传|编辑|压缩)(?:一下|看)?(?:这|那|该)?(?:[张个幅])?(?:图片|照片|图像|截图)|(?:图|照片)里找|(?:in|from) (?:this|the) (?:photo|picture|image)/iu.test(
      q
    ) &&
      !/(同款|相似|类似|出处|原图|similar)/iu.test(q)) ||
    /(翻译|OCR|识别文字|提取文字|画一|生成(?:一|几|两|\d|图)|文生图|图生图|如何搜|怎么搜|搜图功能|translate|generate (?:a|an)|draw a|how to search)/iu.test(
      q
    )
  ) {
    return
  }
  const indices = imageOrdinals(q)
  const index = indices.length > 1 ? -1 : indices[0] ?? 0
  hasImage = hasImage && !textOnlyPictures(text)
  const byImage =
    hasImage &&
    /(?:[搜找查].{0,12}(?:同款|相似|类似|原图|出处|来源|这张图|高清|一样的|类似款|这种|这个款)|以图搜图|搜图|识图搜索|有.{0,10}(?:同款|相似|类似)|reverse image|(?:search|find|show).{0,24}(?:similar|match|original|source))/iu.test(
      q
    )
  const explicit =
    /(?:[搜找]|搜索|查一下|来|给我看|给我(?:几|两|一|\d+)张|看看|推荐|提供|给我发|展示).{0,50}(?:图片|照片|相片|实拍|壁纸|参考图|效果图|原图|高清图|配图|张图|款图|组图|[张幅][^，。？]{0,20}图)|(?:以文搜图|搜图|图片搜索)[：:\s]|(?:show|find|search|look up|get).{0,55}\b(?:images?|pictures?|photos?|wallpapers?)\b/iu.test(
      q
    )
  if (
    !byImage &&
    !explicit &&
    !(hasImage && index && /黑色|白色|其他颜色|同款|相似|其他款|other colou?rs/iu.test(q))
  ) {
    return
  }
  if (containsCredential(text) || /\b(?:https?|file):\/\//i.test(text)) {
    return
  }
  const count = /(\d{1,2}|[一二三四五六七八九十两])\s*(?:张|幅|images?|photos?|pictures?)/iu.exec(
    q
  )?.[1]
  const query = text
    .replace(/^\s*>.*$/gmu, '')
    .trim()
    .replace(
      /^(?:(?:请|麻烦)?(?:帮我|给我)?(?:找找|找|搜搜|搜索|搜|查找)(?:一下|一找|一搜)?(?:几张|一些|\d+张)?|(?:please )?(?:show me|find|search for)\s*)/iu,
      ''
    )
    .trim()
  return {
    index,
    count:
      count && !index ? Math.max(1, Math.min(50, count === '两' ? 2 : numberIndex(count))) : 10,
    query:
      hasImage &&
      /^(?:同款|搜图|相似图片|类似的|相似的|以图搜图|原图|出处|来源)[。！!？?]*$/u.test(query)
        ? ''
        : query || text.trim(),
    explain:
      /比较|对比|分析|说明|尺寸|价格|多少钱|型号|介绍|解释|总结|推荐理由|差异|compare|explain|price|differences?/iu.test(
        q
      ),
  }
}

export const pictureKey = (connection: ConnectionRef | undefined, model: string | null) => {
  const settings = useSettings.getState()
  const native =
    connection?.providerId === 'deepseek' && supportsOfficialChatExtensions(model ?? '')
  return native ? settings.apiKey : thirdPartySearchKey(settings)
}
const memory = new Set<string>()
const temporaryGrants = new Map<string, string>()
const keyName = 'freeseek:picture-consent:'
export async function consentID(
  connection: ConnectionRef | undefined,
  key: string,
  photo: boolean
) {
  const value = JSON.stringify([connection?.providerId, connection?.revision, key, photo])
  if (!crypto.subtle) {
    let token = temporaryGrants.get(value)
    if (!token) {
      token = 'temporary-' + crypto.getRandomValues(new Uint32Array(2)).join('-')
      temporaryGrants.set(value, token)
    }
    return token
  }
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return keyName + Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('')
}
export const allowedPictures = (id: string) => {
  if (memory.has(id)) {
    return true
  }
  try {
    return id.startsWith(keyName) && localStorage.getItem(id) === '1'
  } catch {
    return false
  }
}
export function authorizePictures(id: string) {
  memory.add(id)
  if (id.startsWith(keyName)) {
    try {
      localStorage.setItem(id, '1')
    } catch {
      /* session only */
    }
  }
}
export function revokePictures() {
  memory.clear()
  temporaryGrants.clear()
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(keyName)) {
        localStorage.removeItem(key)
      }
    }
  } catch {
    /* no persistent permission */
  }
}
type Approval = {
  sessionId: string | null
  refresh?: boolean
  needsPermission: boolean
  photo: boolean
  choices: { id: string; name: string }[]
  respond: (answer?: string) => void
}
export const usePictureApproval = create<{ items: Approval[] }>(() => ({ items: [] }))
export function requestPictureApproval(options: Omit<Approval, 'respond'>, signal: AbortSignal) {
  signal.throwIfAborted()
  return new Promise<string | undefined>((resolve) => {
    const abort = () => respond()
    const respond = (answer?: string) => {
      signal.removeEventListener('abort', abort)
      usePictureApproval.setState((s) => ({ items: s.items.filter((i) => i.respond !== respond) }))
      resolve(answer)
    }
    signal.addEventListener('abort', abort, { once: true })
    usePictureApproval.setState((s) => ({ items: [...s.items, { ...options, respond }] }))
  })
}
