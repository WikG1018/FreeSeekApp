// Extra selectors shared between chat history and search results. Distinguish
// an ordinal ("second photo") from a quantity ("find two photos").
export type ReferenceKind = 'image' | 'document' | 'file'
type Reference = { kind: ReferenceKind; position: number }
const nouns = {
  image:
    '画像|写真|スクリーンショット|사진|이미지|스크린샷|imagen(?:es)?|imágenes|fotografías?|fotos?|imagens?|imagem|фото(?:графи[яиуюе])?|изображени[еяюи]|картинк[аиеу]|снимо?к[аиу]?|images?|photos?|bild(?:er|es)?|fotos?|gambar|foto|hình ảnh|bức ảnh|tấm ảnh|ảnh|(?:ال)?صور(?:ة)?',
  document:
    '文書|書類|ドキュメント|문서|documentos?|documents?|документ[ауые]?|dokument(?:e|es)?|dokumen|tài liệu|(?:ال)?مستند',
  file: 'ファイル|添付|파일|첨부|archivos?|adjuntos?|arquivos?|anexos?|файл[ауые]?|вложени[еяю]|fichiers?|pièces? jointes?|datei(?:en)?|anhang|berkas|file|lampiran|tệp|tập tin|(?:ال)?(?:ملف|مرفق)',
}
const noun = Object.values(nouns).join('|')
const first =
  '最初|一番目|一枚目|첫\\s*번째|첫째|첫|prim(?:er[ao]?|eir[ao])|premi(?:er|ère)|erst(?:e[nrms]?)?|перв(?:ый|ая|ое|ую|ой|ого|ом|ые|ому)|pertama|đầu tiên|thứ nhất|(?:ال)?[أا]ول(?:ى)?'
const second =
  '二番目|二枚目|두\\s*번째|둘째|segund[ao]|deuxième|second[ei]?|zweit(?:e[nrms]?)?|втор(?:ой|ая|ое|ую|ого|ом|ому)|kedua|thứ hai|(?:ال)?ثاني(?:ة)?'
const third =
  '三番目|三枚目|세\\s*번째|셋째|tercer[ao]?|terceir[ao]|troisième|dritt(?:e[nrms]?)?|трет(?:ий|ья|ье|ью|ьей|ьего|ьем)|ketiga|thứ ba|(?:ال)?ثالث(?:ة)?'
const last =
  '直前|最後|前回|最新|마지막|이전|최근|[úu]ltim[ao]|anterior|dern(?:ier|ière)|précédente?|letzt(?:e[nrms]?)?|vorherige[nrms]?|последн(?:ий|яя|ее|юю|ей|его|ем)|предыдущ(?:ий|ая|ее|ую)|terakhir|sebelumnya|cuối cùng|trước đó|(?:ال)?(?:أخير|اخير|سابق)(?:ة)?'
const qualifiers = [first, second, third, last]
const positionMatchers = qualifiers.map((prefix) => new RegExp('^(?:' + prefix + ')$', 'iu'))
const image = new RegExp('^(?:' + nouns.image + ')$', 'iu')
const documentWord = new RegExp('^(?:' + nouns.document + ')$', 'iu')
const words = qualifiers.join('|')
const boundary = '(?:^|[^a-zà-ÿа-яё\\d])'
const end = '(?![a-zà-ÿа-яё\\d])'
const before = new RegExp(
  boundary +
    '(' +
    words +
    '|\\d{1,4}(?:枚目|番目|\\s*번째|[.ªº]|e|ème|-(?:й|я|ю|е)))\\s*(?:の)?(' +
    noun +
    ')' +
    end,
  'giu'
)
const after = new RegExp(
  boundary +
    '(' +
    noun +
    ')\\s+(' +
    words +
    '|(?:#|n[.º°o]*\\s*|số\\s*|رقم\\s*|ke[- ]?)?\\d{1,4})' +
    end,
  'giu'
)
// Japanese and Korean have no word boundary before the ordinal and may use a postfix particle.
const compact =
  /(最初|最後|最新|直前|前回|[一二三\d]+(?:枚|番)目)(?:の)?(写真|画像|文書|書類|ファイル|添付|スクリーンショット)|((?:첫|두|세|\d+)\s*번째|첫(?:째)?|둘째|셋째|마지막|이전|최근)\s*(사진|이미지|문서|첨부|파일|스크린샷)/gu

export function extraReferences(text: string): Reference[] {
  const result: Reference[] = []
  const add = (positionWord: string, kindWord: string) => {
    const number = positionWord.match(/\d+/)
    const rank = positionMatchers.findIndex((p) => p.test(positionWord))
    const position = number ? Number(number[0]) : rank === 3 ? -1 : rank + 1
    const kind = image.test(kindWord) ? 'image' : documentWord.test(kindWord) ? 'document' : 'file'
    result.push({ kind, position })
  }
  for (const match of text.matchAll(compact)) {
    add(match[1] ?? match[3], match[2] ?? match[4])
  }
  for (const match of text.matchAll(before)) {
    add(match[1], match[2])
  }
  for (const match of text.matchAll(after)) {
    add(match[2], match[1])
  }
  return result
}

export const priorWord =
  /(?:前回|以前|前に|直前|이전|지난|앞서|anteriores?|précédent|auparavant|vorher|früher|предыдущ|ранее|sebelumnya|trước đó|السابق)/iu
export const comparisonWord =
  /比較|比べ|비교|compar(?:a|e|er|ar|aison)|verglei|сравн|banding|so sánh|قارن/iu
export const currentWord =
  /今回|新しい|この|지금|방금|새로운|\b(?:nuev[ao]|nov[ao]|nouve(?:au|lle)|neue[nrs]?|baru)\b|mới|нов(?:ый|ая|ое|ую)|الجديد/iu
export const onlyWord =
  /だけ|のみ|だけを|만\s*(?:봐|보|확인|읽|사용|검토)|\b(?:[sS][oó]lo|solamente|apenas|somente|uniquement|seulement|nur|ausschließlich|hanya|saja)\b|только|chỉ\s+(?:đọc|xem|dùng|sử dụng|kiểm tra)|فقط/iu
export const negativeFile =
  /(?:使わない|使わず|除いて|見ない|読まない|送らない|無視|を除く|제외|무시|하지\s*마|지\s*말|읽지\s*마|보내지\s*마|забудь|игнориру|исключ|кроме|(?:^|\s)не\s+(?:чита|использ|отправ|анализиру|смотр)|\b(?:excepto|salvo|exceto|menos|excluir|ignora|ignore|exclua|sauf|exclure|ignorer|ohne|ausser|außer|ignoriere|überspringe|kecuali|abaikan|jangan)\b|(?:^|\s)(?:no|n[aã]o|ne)\s+(?:le[ae]|us|env|inclu|envi|utilis|lis|lire|regard|analys|analiz|abra|consult)|\bn['’](?:utilis|envoi|inclu|ouvr)|nicht\s+(?:lesen|nutzen|verwenden|senden|öffnen)|đừng|không (?:đọc|xem|gửi|dùng|sử dụng)|bỏ qua|ngoại trừ|باستثناء|تجاهل|ما عدا|لا (?:تقرأ|تستخدم|ترسل|تفتح|تنظر))/iu
export const exceptWord =
  /^(?:excepto|exceto|salvo|sauf|außer|ausser|кроме|kecuali|ngoại trừ|باستثناء|ما عدا)(?=\s)/iu
