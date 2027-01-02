import {
  foreignFiction,
  foreignForgetTarget,
  foreignNegative,
  foreignPreference,
  foreignSecret,
  foreignTemporary,
  foreignThird,
  foreignTopic,
  internationalForget,
} from '../language/preferences.js'
export type AutoPreference = {
  text: string
  topic?: string
  relative?: boolean
  format?: string
}

const format = '(?:Markdown|Word|DOCX|PDF|Excel|XLSX|CSV|PPTX?|JSON|TXT|表格|列表|纯文本)'
const useFormat = new RegExp(
  '^(.{0,80}?)\\s*(?:默认采用|默认使用|默认用|统一用|改为|改用|采用|使用|用)\\s*(' +
    format +
    ')\\s*(?:格式|版)?$',
  'iu'
)
const englishFormat = new RegExp(
  '^(?:use|switch to)\\s+(' + format + ')(?:\\s+(?:for|in)\\s+(.{2,80}))?$',
  'iu'
)
const englishFormatChange = new RegExp(
  '(\\b(?:use|switch to)\\s+)' + format + '(?=\\s+(?:for|in)\\s+|$)',
  'iu'
)
const trailingFormat = new RegExp(format + '\\s*(?:格式|版)?$', 'iu')
export const replacePreferenceFormat = (prior: string, next: string) =>
  englishFormatChange.test(prior)
    ? prior.replace(englishFormatChange, (_, verb: string) => verb + next)
    : prior.replace(trailingFormat, next)
const enduring =
  /^(?:(?:请|麻烦)?(?:帮我)?记住[，,：:\s]*|(?:(?:我希望|我想要|请|麻烦)你?\s*)?(?:以后|今后|往后|从现在起|从现在开始|长期)[，,：:\s]*(?:都|要|请|默认)?\s*|(?:please\s+)?remember(?:\s+that)?[\s:]+|from now on[,\s]+|always\s+)/iu
const habit = /^(?:我(?:通常|一直|平时|习惯|偏好|更喜欢)|i (?:usually|prefer|always)\b)/iu
const temporary =
  /(?:这次|本次|本轮|今天|临时|只这一次|仅限本次|for this (?:one|reply|task)|just this once)/iu
const imagined =
  /(?:假设|假如|举例|举个例子|虚构|角色扮演|(?:小说|故事|剧本)[里中]|(?:对白|台词|角色说)[：:]|引用|引述|as an example|pretend|roleplay|quoted)/iu
const preferenceCue =
  /(?:喜欢|偏好|更想|希望|习惯|尽量|优先|一般|惯例|风格|prefer|usually|tend to|i like)/iu
export const isMemoryEvidence = (text: string) =>
  !!text.trim() &&
  !/^(?:[>“「『"'‘\x60]|[-*] )/u.test(text.trim()) &&
  !foreignTemporary.test(text) &&
  !foreignFiction.test(text) &&
  !foreignThird.test(text) &&
  !temporary.test(text) &&
  !imagined.test(text)
const formatKey = (topic: string) =>
  topic
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s的]+/gu, '')
    .slice(0, 80)

// Preserve sentence boundaries without attributing quoted speech, example code or Markdown
// quotes to the user. Skip a sentence containing masked text instead of saving a partial quote.
export function* memoryStatements(input: string, keepPeriod = false) {
  if (imagined.test(input)) {
    return
  }
  const prose = input
    .replace(
      /\x60{3}[\s\S]*?(?:\x60{3}|(?![\s\S]))|~{3}[\s\S]*?(?:~{3}|(?![\s\S]))|^[ \t]*>[^\n]*|“[^”]*(?:”|$)|「[^」]*(?:」|$)|『[^』]*(?:』|$)|‘[^’]*(?:’|$)|"[^"]*(?:"|$)|\x60[^\x60\n]*(?:\x60|$)/gmu,
      '\uFFFC'
    )
    .replace(/(^|[\s（(：:，,。！？!?])'[^']*(?:'|$)/gu, '$1\uFFFC')
  const sentences = /[^。！？!?؟\r\n；;]+?(?:[。！？!?؟\r\n；;]+|\.(?=\s)|$)/gu
  let match: RegExpExecArray | null
  while ((match = sentences.exec(prose))) {
    const raw = match[0].trim()
    if (!raw || raw.includes('\uFFFC') || /[？?؟¿]/u.test(raw) || /^[>“「『]/u.test(raw)) {
      continue
    }
    yield raw.replace(keepPeriod ? /[。！!；;]+$/u : /[。！!；;.]+$/u, '').trim()
  }
}

export const maintenanceEvidence = (input: string) => {
  for (const sentence of memoryStatements(input)) {
    if (
      !forgetTopic(sentence) &&
      !isForgetRequest(sentence) &&
      sentence.length <= 640 &&
      isMemoryEvidence(sentence) &&
      !thirdPerson.test(sentence) &&
      (preferenceCue.test(sentence) || /^(?:我是做|我从事|我在做|I work as)/iu.test(sentence))
    ) {
      return sentence
    }
  }
  return undefined
}

export const automaticPreference = (input: string, stored = false): AutoPreference | undefined => {
  for (const sentence of memoryStatements(input)) {
    if (!isMemoryEvidence(sentence)) {
      continue
    }
    const localized = foreignPreference(sentence)
    if (localized) {return localized}
    const prefix = enduring.exec(sentence)
    if (stored || prefix || habit.test(sentence)) {
      const preference = parsePreference(prefix ? sentence.slice(prefix[0].length) : sentence)
      if (preference) {
        return preference
      }
    }
  }
  return undefined
}

const parsePreference = (statement: string): AutoPreference | undefined => {
  const text = statement
    .replace(/[,，]\s*(?:之前|以前|原来|原先).+$/u, '')
    .replace(/[.。]+$/u, '')
    .trim()
  if (text.length < 2 || text.length > 400) {
    return
  }
  const local = useFormat.exec(text)
  const english = englishFormat.exec(text)
  if (local || english) {
    const subject = (local?.[1] ?? english?.[2] ?? '').trim()
    const key = formatKey(subject.replace(/(?:一律|都|默认|统一)$/u, ''))
    const relative = !key && /^(?:改用|改为|switch to)/iu.test(text)
    if (/(?:不|不要|别)$/u.test(subject)) {
      return { text, topic: 'format:' + formatKey(subject.replace(/(?:不要|不|别)$/u, '')) }
    }
    return {
      text,
      format: local?.[2] ?? english?.[1],
      ...(key || !relative ? { topic: 'format:' + (key || 'default') } : { relative }),
    }
  }
  if (
    /^(?:回复|回答)?(?:默认)?(?:用|使用|换成)(?:简体中文|繁體中文|中文|英文|英语)|^(?:answer|reply) in [a-z]+$/iu.test(
      text
    )
  ) {
    return { text, topic: 'reply-language' }
  }
  return { text, topic: profileTopic(text) }
}

const thirdPerson =
  /(?:同事|客户|朋友|同学|老板|家人|他|她|别人)(?:说|希望|喜欢|偏好|要求|想|习惯|叫)|(?:他说|她说|转述|据说|请翻译|帮我翻译|(?:he|she|they|my \w+) (?:said|wants?|prefers?|likes?))/iu
export const sensitiveMemory = (text: string) => foreignSecret(text) ||
  /(?:验证码|校验码|动态码|短信码|口令|密码|密钥|令牌|卡号|银行卡|信用卡|身份证号?|手机号?|电话号码|收货地址|住址|家庭地址|详细地址|门牌号|支付码|安全码|助记词|私钥|(?:api[ _-]?key|access[ _-]?token|verification code|passcode|password|secret key|otp|cvv|credit card|my address|shipping address)\b)\s*(?:是|为|is|[:：=])?\s*[^\s，。]{2,}|(?:路|街|巷|大道)\s*\d{1,5}\s*号|(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)|(?<!\d)1[3-9]\d{9}(?!\d)|(?:\d[ -]?){15,19}(?!\d)|\b\d{4,8}\s*(?:是我的?|is my)\s*(?:验证码|密码|otp)/iu.test(
    text.normalize('NFKC')
  )
export const profileTopic = (text: string) => {
  const localized = foreignTopic(text)
  if (localized) {return localized}
  if (/^(?:我叫|我的名字是|叫我|称呼我|请叫我|call me |my name is )/iu.test(text)) {
    return 'name'
  }
  if (/^(?:我(?:现在)?(?:常驻|住在|居住在|定居在)|I live in )/iu.test(text)) {
    return 'location'
  }
  if (/^(?:我是做|我从事|我在做|I work as )/iu.test(text)) {
    return 'occupation'
  }
  if (
    /^(?:回答|回复|请|别|不要|先|我喜欢|我希望|I prefer|please|keep )?(?:先(?:给|说|写)(?:结论|过程|重点)|结论先行|先讲重点|conclusion first)/iu.test(
      text
    )
  ) {
    return 'order'
  }
  if (
    /^(?:回答|回复|请|尽量|我喜欢|keep |be |I prefer).{0,9}(?:简洁|简短|详细|精简|brief|concise|detailed)/iu.test(
      text
    )
  ) {
    return 'detail'
  }
  if (/^我(?:做|干|从事|负责).{1,50}(?:年|个月)(?:了|多了)?$/u.test(text)) {
    return 'occupation'
  }
  const diet =
    /^我(?:现在|已经|目前|平常|平时|最近)?(?:不再喜欢|不再|再也不|不喜欢|喜欢|从不|不|爱|讨厌|只)?(?:喝|吃)([^，,。！？]{1,30}?)(?:了)?$/u.exec(
      text
    )
  if (diet) {
    return 'food:' + diet[1]
  }
  const subject =
    /^(?:我(?:现在|已经|目前|平常|平时|最近)?(?:不再喜欢|不喜欢|喜欢|讨厌|偏爱|偏好|更喜欢|不再用|习惯用)|i (?:now |no longer )?(?:like|prefer|dislike|don't like) )([^，,。！？]{1,60}?)(?:了)?$/iu.exec(
      text
    )
  if (subject) {
    return 'preference:' + formatKey(subject[1])
  }
  return undefined
}
export const effectiveTopic = (note: { topic?: string; text: string }) =>
  profileTopic(note.text) ?? note.topic

export function preferences(input: string) {
  const found = new Map<string, AutoPreference>()
  if (thirdPerson.test(input) || isForgetRequest(input)) {
    return []
  }
  for (const sentence of memoryStatements(input)) {
    const localized = isMemoryEvidence(sentence) ? foreignPreference(sentence) : undefined
    if (localized) {
      found.set(localized.topic ?? localized.text, localized)
      continue
    }
    let carry = false
    for (const clause of sentence
      .replace(/^((?:请|麻烦)?(?:帮我)?记住|以后|今后|from now on)[，,]\s*/iu, '$1 ')
      .replace(
        /[,，]\s*(?:但(?:是)?|不过|只是|可)?(?=今天|这次|本次|临时|这回|本轮|明天|昨天|周[一二三四五六日天]|星期|下周|今晚|for this|just this)/giu,
        '，这次'
      )
      .split(
        /[,，、]\s*(?=(?:我们|我|以后|今后|这次|本轮|请|用|回复|回答|称呼|叫我|周报|月报|发票|[^\s,，]{1,14}(?:都用|改用|统一用)|always|use |call me |reply ))/iu
      )) {
      if (!isMemoryEvidence(clause)) {
        carry = false
        continue
      }
      const prefix = enduring.exec(clause)
      const body = (prefix ? clause.slice(prefix[0].length) : clause).trim()
      if (
        !body ||
        /^(?:再(?:说|聊|处理|看|讨论)|有空|等我|如果|可能|过两天|再帮我|later\b)/iu.test(body)
      ) {
        continue
      }
      if (prefix) {
        carry = true
      }
      // A personal fact can stand on its own. A passing project or a wish is not an occupation.
      const explicit =
        /^(?:我(?:从来|一般|平时|现在|已经|目前)?(?:不|不再|从不|不喜欢|喜欢|讨厌|偏爱)(?:吃|喝)[^，,]{1,30}|我(?:现在|已经|目前)?(?:不再喜欢|不喜欢|讨厌|偏爱).+|我(?:做|干|从事|负责).{1,50}(?:年|个月)(?:了|多了)?|我是(?:一名|个|一个).{1,36}(?:师|员|生|经理|顾问|主管)|我(?:常驻|住在|居住在|从事).+|i (?:work as|live in|don't eat|do not eat|no longer like|don't like) .+)$/iu.test(
          body
        ) ||
        carry ||
        habit.test(body) ||
        /^(?:我叫|我的名字是|我现在常驻|my name is |call me )/iu.test(body)
      if (
        !explicit ||
        /^(?:我叫(?:了|他|她|人帮|外卖|车)|我叫.*(?:来|帮忙|过来)$|我不吃(?:了|了吧)$)/u.test(body)
      ) {
        continue
      }
      const result = parsePreference(
        /^(?:我叫|我的名字是|叫我|称呼我|call me |my name is )/iu.test(body)
          ? body.split(/[,，]/u)[0]
          : body
      )
      if (result && !result.topic && /^我是(?:一名|个|一个)/u.test(body)) {
        result.topic = 'occupation'
      }
      if (result && typeof result.topic === 'undefined' && /^我对.{1,30}过敏$/u.test(body)) {
        result.topic = 'allergy:' + body.slice(2, -2)
      }
      if (result) {
        found.set(result.topic ?? result.text, result)
      }
    }
  }
  return [...found.values()]
}

const forgetCommand =
  /^(?:请|麻烦|帮我|请帮我)?(?:忘掉|忘记|忘了|别再记住?|不要再记住?|删除关于|删除记忆[：:]|(?:please )?forget (?:my |that )?)/iu
export const isForgetRequest = (input: string) => forgetCommand.test(input.trim()) || internationalForget(input)
export const forgetMatches = (target: string, note: { topic?: string; text: string }) => {
  const topic = effectiveTopic(note)
  if (target.startsWith('subject:')) {
    const subject = target.slice(8)
    if (!subject) {
      return false
    }
    const value = formatKey(note.text)
    return (
      value === subject ||
      topic?.split(':').slice(1).join(':') === subject ||
      (subject.length >= 2 &&
        value.includes(subject) &&
        (!topic ||
          topic.startsWith('preference:') ||
          topic.startsWith('food:') ||
          topic.startsWith('format:')))
    )
  }
  return topic === target
}
export function forgetTopic(input: string) {
  if (!isMemoryEvidence(input) || thirdPerson.test(input)) {
    return
  }
  if (internationalForget(input)) {return foreignForgetTarget(input)}
  const food = /^我现在(?:也)?可以(?:喝|吃)(.{1,10}?)了[。！!]?$/u.exec(input)
  if (food) {
    return 'food:' + food[1]
  }
  if (
    !isForgetRequest(input) ||
    /[?？]|怎么办|好像|是否|能否|别忘|记得吗|不要忘|还记得|怎么|为什么/iu.test(input)
  ) {
    return
  }
  if (
    /^(?:(?:请|帮我)?(?:忘掉|忘记|忘了|删除关于|别再记住?)(?:我(?:之前说过?的?|的)?)?(?:称呼|名字|我叫)|(?:please )?forget my name)/iu.test(
      input
    )
  ) {
    return 'name'
  }
  if (/常驻|居住|location/iu.test(input)) {
    return 'location'
  }
  if (/(?:回复|回答)语言|(?:忘记|忘掉)(?:我的)?语言|forget my language/iu.test(input)) {
    return 'reply-language'
  }
  const subject = formatKey(
    input
      .replace(forgetCommand, '')
      .split(/[，,。！!;；]/u)[0]
      .replace(
        /^(?:我之前说过?的?|关于|我对|我的|我不再喜欢|我不喜欢|我喜欢|我不|我)(?:喝|吃)?/iu,
        ''
      )
      .replace(
        /(?:方面的?|相关的?|的)?(?:这件事|的事|偏好|要求|习惯|记录|信息|记忆|preferences?|habit)?[.。 ]*$/iu,
        ''
      )
      .replace(/(?:的)?格式$/u, '')
  )
  if (
    subject &&
    subject.length <= 60 &&
    !/所有|全部|一切|这条|那条|所有|everything|all of/iu.test(subject)
  ) {
    return 'subject:' + subject
  }
  return undefined
}

const concepts = [
  /周报|每周(?:小结|报告)|(?:本|这)周.{0,6}(?:工作进展|工作总结)|weekly (?:report|update)/iu,
  /会议纪要|会议记录|开会.{0,8}(?:决定|定下来)|meeting (?:notes|minutes)/iu,
  /报价单|报价|报个价|quotation/iu,
  /验收报告|交付检查/iu,
  /邮件|回封信|email/iu,
  /对账|收支流水/iu,
  /英文翻译|翻译成英文|用英语说/iu,
  /旅行攻略|旅游攻略|出游/iu,
  /产品介绍|介绍产品/iu,
  /发票|invoice/iu,
  /代码示例|示例代码|函数演示/iu,
  /早餐|早饭|早上吃|breakfast/iu,
  /报告|汇报/iu,
  /结论|重点/iu,
  /目录|table of contents/iu,
  /常驻|居住|定居|住在哪/iu,
  /喝茶|喜欢茶|饮茶/iu,
  /暖通|hvac/iu,
  /空调|冷气机?|冷暖机|多联机|风管机|热泵|空调器/iu,
  /空调.{0,4}选型|制冷量|冷负荷|匹数|冷吨|制冷设备/iu,
  /乘机|机舱|机票|航班|航空公司|坐飞机|飞行座位|airline|flight/iu,
  /建筑图|施工图|工程图|图纸|制图|平面图|竣工图|CAD\b/iu,
  /旁白|有声书|配音|播音|朗读|声线|嗓音|音色|声优|配声|配音演员|TTS\b/iu,
  /女主(?:角)?|女一号|女主人公|女主演/u,
  /男主(?:角)?|男一号|男主人公|男主演/u,
  /拍照|摄影|相机|拍摄照片|照相|拍人像|拍风景/iu,
  /报销|报账|报帐|费用核销|差旅费|核销.{0,5}(?:票|款|凭证|费用)/iu,
  /奶茶|饮料|饮品|甜度|几分甜|几分糖|甜不甜|无糖|少糖|加糖/iu,
  /数据库|数据迁移|迁库|换库|换存储|存储方案|SQL(?:ite)?\b|数据存储/iu,
  /铺地|地砖|瓷砖|墙砖|地板|地面材料|铺砖|地面装修/u,
  /跑步|慢跑|晨跑|夜跑|马拉松|长跑|跑鞋|jogging/iu,
  /酒店|宾馆|旅馆|住处|住宿|客栈|民宿|旅店|hotel/iu,
  /地铁|轻轨|轨道交通|metro|subway/iu,
  /高铁|动车|火车|铁路|列车|车票|train ticket/iu,
  /食谱|菜谱|点菜|点餐|饮食|忌口|吃饭|餐厅|饭馆|用餐|晚饭|午饭|晚餐|午餐|餐馆/iu,
  /过敏|过敏原|不能吃|忌口|禁忌食物|allerg/iu,
  /幼儿园|幼儿教育|学前教育|早教|学龄前|幼教/u,
  /视频剪辑|短视频|宣传片|视频比例|横屏|竖屏|剪片|视频制作/u,
  /演示文稿|幻灯片|投影片|PPT(?:X)?\b|PowerPoint/iu,
  /文档排版|页面布局|版式|排版|页边距/u,
  /编程语言|写程序|开发语言|代码语言|程序设计|编程习惯/iu,
  /复盘|回顾总结|事后分析|经验总结|项目回顾/u,
  /合同|合约|契约|协议书|签约条款/u,
  /绩效|考核|业绩评估|KPI\b/iu,
  /室内设计|家装|装修|装潢|翻新房|装修材料/u,
  /天气|气温|降雨|几度|温度预报/u,
  /书单|阅读偏好|看书|推荐书|书籍|读物/u,
  /音乐|歌单|听歌|听什么歌|风格的歌|曲风|歌曲/u,
  /生日|生辰|诞辰|出生日期/u,
  /代步|通勤|上下班|上班路|交通方式/u,
]
export const topicsFor = (text: string) =>
  concepts.flatMap((pattern, i) => (pattern.test(text) ? [i] : []))
const termsFor = (text: string) => {
  const clean = text
    .toLowerCase()
    .replace(
      /(?:我|喜欢|偏好|希望|更想|习惯|一般|通常|平时|以后|请|尽量|prefer|usually|like|always)/giu,
      ' '
    )
  return new Set(
    clean
      .match(/[\p{Script=Latin}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Cyrillic}\p{Script=Arabic}\p{N}]+|[\u3400-\u9fff](?=[\u3400-\u9fff])/gu)
      ?.filter(
        (t) =>
          ![
            '的',
            '先',
            '用',
            '要',
            '看',
            '让',
            '时',
            '在',
            '是',
            '给',
            '有',
            '不',
            'to',
            'the',
            'and',
          ].includes(t)
      ) ?? []
  )
}
const phrases = (text: string) =>
  new Set(
    [...text.toLowerCase().matchAll(/(?=([\u3400-\u9fff]{2}))|[\p{Script=Latin}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Cyrillic}\p{Script=Arabic}\p{N}]{3,}/gu)]
      .map((m) => m[1] ?? m[0])
      .filter(
        (t) =>
          ![
            '喜欢',
            '我喜',
            '我更',
            '我希',
            '希望',
            '偏好',
            '更想',
            '想让',
            'usually',
            'like',
            'prefer',
            'always',
            'the',
            'and',
          ].includes(t)
      )
  )
export function evidenceKeys(text: string) {
  const keys = [...phrases(text), ...topicsFor(text).map((t) => '#' + t)]
  return keys
}
export const compatibleEvidence = (a: string, b: string) => {
  if (
    a.trim() === b.trim() ||
    (foreignNegative.test(a)||/(?:不要|不想|不喜欢|不喝|不吃|讨厌|never|don't)/iu.test(a)) !==
      (foreignNegative.test(b)||/(?:不要|不想|不喜欢|不喝|不吃|讨厌|never|don't)/iu.test(b))
  ) {
    return false
  }
  const p = phrases(b),
    topics = topicsFor(b)
  return (
    [...phrases(a)].some((t) => p.has(t)) ||
    topicsFor(a).some((t) => topics.includes(t)) ||
    (/(?:茶|咖啡)$/u.test(a) && a.at(-1) === b.at(-1))
  )
}
export const supportedConclusion = (text: string, quotes: string[], evidence: string[]) => {
  const joined = evidence.join(' ').toLowerCase()
  if (
    !quotes.every(
      (q) =>
        compatibleEvidence(text, q) ||
        text.includes(q) ||
        q.includes(text) ||
        [...termsFor(q)].some((t) => text.includes(t))
    )
  ) {
    return false
  }
  if (
    (foreignNegative.test(text)||/(?:不喜欢|不要|不喝|讨厌|never|don't)/iu.test(text)) !==
    (foreignNegative.test(joined)||/(?:不喜欢|不要|不喝|讨厌|never|don't)/iu.test(joined))
  ) {
    return false
  }
  const stripped = text
    .toLowerCase()
    .replace(
      /(?:喜欢|偏好|希望|通常|用户|习惯|倾向|主要|使用|采用|编程|开发|回答|回复|风格|格式|语言|内容|进行|保持|prefer|prefers|usually|always|like|likes|use|uses|using|[我把的要有先更用请让偏习])/gu,
      ''
    )
  const units =
    stripped.match(
      /[\p{Script=Latin}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Cyrillic}\p{Script=Arabic}\p{N}]+|[\u3400-\u9fff]/gu
    ) ?? []
  if (!units.length) {
    return false
  }
  const matched = units.filter((t) => joined.includes(t)).length
  return units.length <= 2 ? matched === units.length : matched / units.length >= 0.65
}

export const decisionEvidence = (text: string) =>
  isMemoryEvidence(text) &&
  !thirdPerson.test(text) &&
  !/[?？“”「」\x60]|建议|考虑|也许|可能|暂定|还没|没决定|打算|希望|如果|要不|待定|未定|没选|取消|不要|不选|不定|想选|不决定|不确定|没确定|再决定/u.test(
    text
  ) &&
  /^(?:最终|那就|我(?:最后|最终)?(?:决定|选择|选了?|确认)|就按|定下|确定用|采用|I (?:chose|decided|picked))|(?:最终|确定|最后|我们|咱们|我|还是|那|就|已)(?:就)?(?:选|定|用|采用|决定|按)|(?:方案|款|版本)(?:定了|敲定|拍板)/iu.test(
    text
  )
