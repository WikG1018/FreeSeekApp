import { foldCommand } from './commands.js'

// Check what was written, independent of the UI language. A language preference
// is not permission to use external tools. Negative instructions win even when a
// previous turn granted permission to search with a photo.
const rules = [
  {
    deny: /(?:别(?!忘)|不要|无需|不用|不许|不允许|禁止|不必|请勿|不能|不得|不再|不需|不准|勿|切勿|莫要)/u,
    network: /联网|连网|连上网络|上网|网搜|网络|搜索|搜图|查图|找图|在线查询|访问网页/u,
    transfer: /上传|发送|传给|发给|提交|分享|传送|使用|用图|用这|用我|用原|用照|用附件|提供/u,
    photo: /图|照片|相片|原件|附件|档案/u,
    text: /(?:只用|仅用|只按|仅按|只根据|仅根据|只传|只发|仅限|只使用|纯)(?:文字|文本|文字描述)/u,
  },
  {
    deny: /\b(?:do not|don't|without|no|never|must not|cannot|can't|avoid)\b/iu,
    network:
      /\b(?:search(?:es|ing)?|brows(?:e|ing)|look up|go(?:ing)? online|web access|network access|internet|web tools?)\b/iu,
    transfer: /\b(?:upload|send|transmit|share|sharing|use|using|attach|include)\w*/iu,
    photo: /\b(?:photos?|images?|pictures?|attachments?|files?|originals?)\b/iu,
    text: /\b(?:text[- ]only|(?:only use|use only|just use) (?:the )?(?:text|description))\b/iu,
  },
  {
    after: true,
    deny: /しない|使わな|せず|しな[いく]|やめて|禁止|不要|なしで|せぬ|しちゃだめ|しないで|しなくて|せんといて|使わず|送らな|送らず|しません|無しで/u,
    network: /ネット|オンライン|ウェブ|web検索|検索|搜尋|ブラウズ|調べ|接続/u,
    transfer: /アップロード|送信|共有|転送|使[うわ]|利用|添付|送ら/u,
    photo: /画像|写真|添付|スクリーンショット|ファイル/u,
    text: /(?:テキスト|文字|文章|説明)(?:のみ|だけ)/u,
  },
  {
    after: true,
    deny: /(?:않[고는아도록게]|지\s*마|말고|없이|금지|하지\s*말|말아|안\s*해|필요\s*없)/u,
    network: /인터넷|온라인|웹|검색|네트워크|접속/u,
    transfer: /공유|전송|올리|보내|업로드|사용|첨부/u,
    photo: /이미지|사진|첨부|파일/u,
    text: /(?:글자|설명|텍스트|글)(?:로만|만)/u,
  },
  {
    deny: /\b(?:no|sin|nunca|evita|prohibido|n[aã]o|sem|nada de|evite)\b/u,
    network:
      /\b(?:internet|red|web|rede|online|pesquis\w*|b[uú]squed\w*|busc\w*|busqu\w*|procur\w*|naveg\w*|consulte?|conect\w*)/u,
    transfer:
      /\b(?:sub[aiíe]\w*|envi\w*|env[ií]\w*|mand\w*|anex\w*|carreg\w*|compart\w*|usar?|us[ae]\w*|utili[cz]\w*|upload|carg\w*|adjunt\w*|fa[çz]\w* upload)/u,
    photo: /\b(?:im[aá]ge\w*|fotos?|fotograf[ií]as?|archivos?|adjuntos?|anexos?|arquivos?)\b/u,
    text: /(?:solo|s[oó]lo|apenas|somente|s[oó])\s+(?:con |com |el |o |usar? |use |por )*(?:texto|descripci[oó]n|descriç[aã]o)/u,
  },
  {
    deny: /(?:^|[^а-яё])(?:не|без|никогда не|запрещаю|никак(?:их|ого)|нельзя|запрещено)(?![а-яё])/u,
    network: /интернет|сети(?![а-я])|онлайн|веб|поиск|ищи|искать|ищите|гугли|браузер|сеть/u,
    transfer: /отправ|загруж|загруз|переда|передав|выклады|публику|использ|посыла|залива|делись/u,
    photo: /фото|изображ|картин[ок]|файл|вложени|снимок/u,
    text: /только (?:по )?текст/u,
  },
  {
    deny: /\b(?:sans|aucun\w*|pas|jamais|interdit)\b/u,
    network: /\b(?:web|en ligne|internet|r[eé]seau|recherch\w*|cherch\w*|navigu\w*)/u,
    transfer:
      /(?:t[eé]l[eé]vers|envoy|envoi|enver|charg|partag|utilis|transf[eéè]r|joindre|envoie|t[eé]l[eé]charg)/u,
    photo: /\b(?:photo|image|fichier|pi[eè]ce jointe|original)\w*/u,
    text: /uniquement (?:le |du )?texte|texte (?:seul|uniquement)/u,
  },
  {
    after: true,
    deny: /\b(?:kein(?:e|en|em|er|es)?|ohne|nicht|nie|niemals|vermeide)\b/u,
    network: /internet|online|netz|such(?:en|e|t)?\b|web|brows/u,
    transfer:
      /hochlad|hochzulad|lad.{0,20}hoch|send|schick|übertrag|teil|verwend|nutz|hoch|anhäng/u,
    photo: /foto|bild|anhang|anhänge|datei|original/u,
    text: /\bnur (?:mit )?(?:dem |den )?text\b|ausschließlich text/u,
  },
  {
    deny: /\b(?:jangan|tanpa|tidak perlu|dilarang|tidak usah)\b/u,
    network:
      /\b(?:internet|daring|web|jaringan|online|mencari|cari|penelusuran|pencarian|menelusuri|telusuri)\b/u,
    transfer: /unggah|kirim|upload|bagikan|guna(?:kan)?|pakai|lampir/u,
    photo: /gambar|foto|berkas|lampiran|file/u,
    text: /\b(?:hanya (?:gunakan |pakai )?teks|teks saja)\b/u,
  },
  {
    deny: /(?:^|\s)(?:đừng|không|chớ|cấm|khỏi)(?:\s|$)/u,
    network:
      /internet|trực tuyến|trên mạng|kết nối mạng|tìm|tra cứu|vào mạng|web|lên mạng|dùng mạng|mạng internet/u,
    transfer: /tải|gửi|đăng|dùng|dụng|chia sẻ|đính kèm/u,
    photo: /hình|ảnh|đính kèm|tệp/u,
    text: /chỉ (?:dùng |sử dụng |bằng )?(?:chữ|văn bản|mô tả)/u,
  },
  {
    deny: /(?:^|[^\u0621-\u064a])(?:لا|دون|بدون|ممنوع|تجنب|لن|عدم|بلا)(?![\u0621-\u064a])/u,
    network: /الويب|ويب|[إا]نترنت|الشبكة|بحث|تصفح|ابحث|متصل|محرك البحث/u,
    transfer: /[إأا]?رسال|رسل|رفع|تحميل|تحمل|شارك|مشاركة|استخدام|تستخدم|تستعمل|إرفاق/u,
    photo: /صور|صورة|مرفق|ملف|لقطة/u,
    text: /النص فقط|فقط النص|باستخدام النص وحده|نصيا فقط/u,
  },
]

// Keep the scope local to a clause. In “don't upload my photo, search by text”
// it is still valid to send a text search. Restrict matching to nearby terms.
function denied(s: string, network: boolean) {
  for (const rule of rules) {
    if (!network && rule.text.test(s)) {
      return true
    }
    if (!rule.deny.test(s)) {
      continue
    }
    for (const clause of s.split(/[\n.!?。！？،؟,;؛]+/u)) {
      const position = clause.search(rule.deny)
      if (position === -1) {
        continue
      }
      // In Japanese, Korean and German the negative can follow the verb.
      const prefixOnly = network && !rule.after
      const near = clause.slice(prefixOnly ? position : Math.max(0, position - 65), position + 75)
      if (network ? rule.network.test(near) : rule.transfer.test(near) && rule.photo.test(near)) {
        return true
      }
    }
  }
  return false
}

export function searchDisabled(text: string) {
  const s = foldCommand(text)
  return (
    /(?:别|不要|无需|不用|不许|不允许|禁止|不必|请勿|不能|不得|不)\s*(?:(?:再|去|给我|帮我|尝试|主动|另外|自动|使用|进行|在网上|用|图片|图像|以图|网络|智能|反向)\s*){0,5}(?:联网|上网|网搜|搜索|搜|查图|找图|找.{0,20}(?:图片|照片|实拍|同款|相似))|(?:do not|don['’]t|without|no|never)\s+(?:use\s+|using\s+)?(?:reverse\s+)?(?:(?:image|picture|photo|online)\s+)?(?:search|brows|web|internet|going online)/iu.test(
      s
    ) || denied(s, true)
  )
}

export function imagesDisabled(text: string) {
  const s = foldCommand(text)
  return (
    /(?:别|不要|无需|不用|不许|不允许|禁止|请勿|不能|不再|不得)[^。！？,，;；\n]{0,16}(?:上传|发送|传给|发给|提交|分享|使用|用)[^。！？,，;；\n]{0,10}(?:图|照片|相片|原件|附件)|(?:图|照片|相片|附件)[^。！？,，;；\n]{0,6}(?:别|不要|禁止|请勿|不允许)(?:上传|发送|发给)|(?:只用|仅用|按|仅按|只按|只根据|仅根据)(?:文字|文本)(?:找|搜|查)|(?:do not|don['’]t|without|never|no)\s+(?:upload(?:ing)?|send(?:ing)?|shar(?:e|ing)|us(?:e|ing))\b[^,;.!\n]{0,35}\b(?:photos?|images?|pictures?|attachments?|files?|originals?)\b|text[- ]only/iu.test(
      s
    ) || denied(s, false)
  )
}
