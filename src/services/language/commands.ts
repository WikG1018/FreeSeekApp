// These helpers only classify a copy of a user instruction. Never use that copy as
// a search query, a saved message, a filename, a memory, or a model prompt.
const variants: Record<string, string> = {
  請: '请',
  聯: '联',
  網: '网',
  絡: '络',
  連: '连',
  許: '许',
  僅: '仅',
  傳: '传',
  給: '给',
  檔: '档',
  個: '个',
  張: '张',
  圖: '图',
  畫: '画',
  識: '识',
  資: '资',
  來: '来',
  發: '发',
  頁: '页',
  結: '结',
  絕: '绝',
  鏈: '链',
  說: '说',
  繼: '继',
  續: '续',
  記: '记',
  輪: '轮',
  這: '这',
  內: '内',
  時: '时',
  剛: '刚',
  歷: '历',
  從: '从',
  開: '开',
  頭: '头',
  別: '别',
  裡: '里',
  對: '对',
  話: '话',
  樣: '样',
  類: '类',
  試: '试',
  動: '动',
  當: '当',
  幫: '帮',
  無: '无',
  須: '须',
  為: '为',
  組: '组',
  幾: '几',
  兩: '两',
  較: '较',
  異: '异',
  檢: '检',
  繪: '绘',
  碼: '码',
  過: '过',
  紙: '纸',
  實: '实',
  價: '价',
  與: '与',
  讀: '读',
  譯: '译',
  顏: '颜',
  處: '处',
  進: '进',
  長: '长',
  選: '选',
  舉: '举',
  體: '体',
  嘗: '尝',
  閉: '闭',
  訪: '访',
  遞: '递',
}
const changed = new RegExp('[' + Object.keys(variants).join('') + ']', 'g')
export const westernDigits = (s: string) =>
  s.replace(/[٠-٩۰-۹]/g, (c) => String(c.charCodeAt(0) & 15))

export const commandText = (s: string) =>
  westernDigits(s.normalize('NFKC'))
    .replace(/[\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
    .replace(/[\u0640\u064b-\u065f\u0670]/g, '')
    .replace(/[’‘]/g, "'")
    .toLowerCase()

export const foldCommand = (s: string) =>
  commandText(s)
    .replace(changed, (c) => variants[c])
    .replace(/上載/g, '上传')
    .replace(/网際网路|网路/g, '网络')
    .replace(/相片|相簿照片/g, '照片')
    .replace(/档案/g, '文件')
    .replace(/搜尋/g, '搜索')
    .replace(/影像/g, '图像')

export const continueRequest = (value: string) =>
  /^(?:請?繼續(?:說|分析|檢查|修改)?|続けて(?:ください)?|続きを(?:お願い(?:します)?)?|계속(?:해\s*줘|해\s*주세요|하세요)?|contin[uú]a(?:r)?|sigue|продолж(?:ай|и|ите)|continu(?:e|ez|er)|weiter(?:machen)?|mach weiter|lanjut(?:kan)?|tiếp tục|تابع|أكمل|اكمل|استمر)[。.!！؟?\s]*$/iu.test(
    value.trim()
  )
