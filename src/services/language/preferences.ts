import { commandText } from './commands.js'

// These local rules deliberately require a self-reference or an explicit, durable
// instruction. Never translate user data to infer a preference.
const prefix =
  /^(?:(?:請|麻煩|幫我|請幫我)?記住|(?:從現在起|以後)(?:都|要|請|預設)?|これから(?:は)?|覚えておいて(?:ください)?|앞으로(?:는)?|(?:por favor,?\s+)?(?:recuerda|recuerde|lembre(?:-se)?|lembra)(?:\s+(?:que|de que))?\b|a partir de (?:ahora|agora)\b|(?:пожалуйста,?\s+)?(?:запомни(?:те)?(?:,?\s*что)?|отныне|впредь)(?=\s|[,.:]|$)|(?:retiens|retenez|souviens-toi|souvenez-vous|rappelle-toi)(?:\s+que)?\b|[àa] (?:partir de )?maintenant\b|(?:bitte\s+)?(?:merke? dir(?:,?\s+dass)?|ab jetzt|von nun an|zukünftig)\b|(?:tolong\s+)?(?:ingat(?:lah)?(?: bahwa)?|mulai sekarang|selalu)\b|(?:hãy\s+)?(?:ghi nhớ|nhớ|từ nay|từ giờ)(?: rằng| là)?(?=\s|[,.:]|$)|(?:تذكر|احفظ|من الآن فصاعدا|من الآن|تذكّر)(?: أنني| انني| أن| ان)?(?=\s|[،,:]|$))[\s,、，،:：]*/iu
const suffix =
  /(?:と(?:いうことを)?覚えておいて(?:ください)?|と記憶して(?:ください)?|(?:고|라고)?\s*기억해\s*(?:줘|주세요|둬|두세요))$/u
const habits =
  /^(?:我(?:偏好|喜歡|更喜歡|習慣|平時|希望以後)|私は.{1,65}(?:が好き|を好み|が好み|してほしい)|(?:저는|나는).{1,70}(?:선호|좋아)|(?:yo )?(?:prefiero |me gusta |suelo )|я (?:люблю |предпочитаю |обычно )|(?:eu )?(?:prefiro |gosto de |costumo )|je (?:préfère |préf[eè]re |veux toujours )|j['’]aime |ich (?:bevorzuge |mag |möchte immer )|(?:saya|aku) (?:suka |lebih suka |biasanya )|(?:tôi|mình) (?:thích |thường |ưu tiên )|(?:أنا )?(?:أفضل |أحب |افضل |احب ))/iu
export const foreignTemporary =
  /(?:這次|這一回|本輪|臨時|這一條|這一次|這次就|今回|今日は|一度だけ|今だけ|이번|오늘만|잠깐|esta (?:vez|respuesta|resposta)|desta vez|por (?:hoy|hoje)|только сейчас|на этот раз|сегодня|cette fois|pour (?:aujourd.hui|cette réponse)|dies(?:es)? mal|nur heute|kali ini|hari ini|lần này|hôm nay|هذه المرة|اليوم فقط)/iu
export const foreignFiction =
  /(?:小說|虛構|角色扮演|舉例|假設|劇本|小説|架空|例えば|ロールプレイ|소설|가상|예를 들어|novela|conto fictício|historia ficticia|personaje|história fictícia|персонаж|вымышлен|jeu de rôle|personnage|imaginons|rollenspiel|fiktiv|beispiel|cerita fiksi|contohnya|tiểu thuyết|giả sử|ví dụ|شخصية خيالية|رواية|على سبيل المثال)/iu
export const foreignThird =
  /(?:他說|她說|轉述|請翻譯|朋友說|友達|彼女は|彼は|翻訳|친구|번역|(?:mi|meu|minha) amig[oa]|tradu(?:ce|zca|za)|me pidió|моя подруга|мой друг|переведи|mon ami|ma (?:collègue|copine)|tradui[ts]|mein(?:e|er)? (?:freund|kolleg)|übersetz|teman saya|terjemahkan|bạn tôi|dịch giúp|صديقي|قالت|ترجم)/iu
export const foreignSecret = (s: string) =>
  /(?:密碼|私鑰|金鑰|密鑰|驗證碼|信用卡|卡號|詳細地址|收件地址|パスワード|暗証番号|認証コード|カード番号|自宅住所|秘密鍵|apiキー|비밀번호[는은]?|암호|인증번호|인증 코드|카드번호|api 키|contraseña|clave (?:secreta|de api)|código de (?:verificación|verificação)|número (?:da|de) (?:tarjeta|cartão)|пароль|код (?:доступа|подтверждения)|номер карты|ключ api|senha|chave (?:da )?api|mot de passe|clé (?:secrète|api)|code de vérification|numéro de carte|passwort|kennwort|bestätigungscode|kreditkartennummer|api-schlüssel|kata sandi|sandi saya|kode verifikasi|kunci api|mật khẩu|mã xác (?:nhận|minh)|số thẻ|khóa api|كلمة (?:المرور|السر)|رمز (?:التأكيد|التحقق)|رقم البطاقة|مفتاح api)\s*(?:是|为|は|です|[:：=]|es|ist|est|is|è|é|là|هي)?\s*[^\s。!？]{2,}/iu.test(
    commandText(s)
  )

const language =
  /(?:繁體中文|繁体中文|日[语文]|韩[语文]|西班牙语|阿拉伯语|俄语|葡萄牙语|法语|德语|印尼语|越南语|日本語|英語|韓国語|中国語|한국어|영어|일본어|중국어|\b(?:arabic|chinese|korean|japanese|spanish|russian|portuguese|german|french|indonesian|vietnamese|ingl[eéê]s|español|castellano|portugu[eê]s|chino|chine[sz]e?|anglais|français|allemand|deutsch|englisch|japanisch|bahasa indonesia|bahasa inggris)\b|по-русски|на русском|на английском|на китайском|tiếng (?:việt|anh|trung|nhật)|العربية|الانجليزية|الإنجليزية|الصينية)/iu
export const foreignReplyLanguage = (s: string) =>
  language.test(s) &&
  /(?:回答|回覆|回复|說|說話|用|答え|返事|返答|書いて|답변|말해|reply in|answer in|respond in|respon|contest|fale|отве|пиши|répond|écris|antworte|schreib|jawab|gunakan|trả lời|viết|أجب|اكتب|رد )/iu.test(
    s
  )

const nameFact =
  /^(?:我的名字是|請叫我|稱呼我|私は.{1,30}と申します|私の名前は|.{1,32}と呼んで|(?:제|내) 이름은|저를 .{1,30}불러|me llamo |llámame |меня зовут |зови меня |meu nome é |me chame de |chame-me de |je m['’]appelle |appelle-moi |ich heiße |ich heisse |nenn mich |nama saya |panggil saya |tên tôi là |gọi tôi là |اسمي |نادني )/iu
const locationFact =
  /^(?:我現在住在|我常駐|私は.{2,45}に住んで|저는 .{1,45}에 살|vivo (?:en|em) |я живу |moro em |j['’]habite |ich wohne |saya tinggal |tôi sống |أعيش في )/iu
const workFact =
  /^(?:我從事|私の仕事は|제 직업은|trabajo como |я работаю |trabalho como |je travaille comme |ich arbeite als |saya bekerja |tôi làm nghề |أعمل ك)/iu

export function foreignTopic(text: string) {
  if (nameFact.test(text)) {
    return 'name'
  }
  if (locationFact.test(text)) {
    return 'location'
  }
  if (workFact.test(text)) {
    return 'occupation'
  }
  if (foreignReplyLanguage(text)) {
    return 'reply-language'
  }
  if (
    /簡短|簡潔|詳細|短い回答|簡潔|詳しく|짧은 답변|간결|자세한|respuest\w* (?:breve|corta|detallada)|respost\w* (?:curta|breve|detalhada)|кратки|подробн|réponses? (?:courtes?|brèves?|détaillées?)|kurze antwort|ausführlich|jawaban (?:singkat|terperinci)|câu trả lời (?:ngắn|chi tiết)|الإجابات (?:القصيرة|المختصرة|المفصلة)/iu.test(
      text
    )
  ) {
    return 'detail'
  }
  return undefined
}

const foreignForget =
  /^(?:(?:請|幫我|請幫我)?(?:忘記|刪除關於|別再記|不要再記)|(?:私の)?(?:名前|言語|住所)(?:を|は)忘れて|(?:내|제)\s*(?:이름|언어|주소)[을를]?\s*잊어|(?:por favor,?\s+)?(?:olvida|olvide|esqueça|esquece)\s+|забудь(?:те)?\s+|(?:oublie|oubliez)\s+|vergiss\s+|lupakan\s+|(?:hãy\s+)?quên\s+|(?:انس|انسى|احذف)\s+)/iu
export function foreignForgetTarget(text: string) {
  if (!foreignForget.test(text.trim()) || /[?？؟]/.test(text)) {
    return
  }
  const item = text
    .trim()
    .replace(/[。！!.]+$/u, '')
    .trim()
  const body = item
    .replace(foreignForget, '')
    .replace(
      /^(?:我的|我之前的|關於|mi |meu |minha |o meu |мо[ёеяй] |mon |ma |meinen? |meine |meinen |nama lengkap saya$)/iu,
      ''
    )
    .trim()
  if (
    /^(?:(?:私の)?名前(?:を|は)忘れて(?:ください)?|(?:내|제)\s*이름[을를]?\s*잊어\s*(?:줘|주세요)?)$/iu.test(
      item
    ) ||
    /^(?:名字|稱呼|姓名|nombre|имя|nome|nom|namen?|nama saya|tên tôi|اسمي)$/iu.test(body)
  ) {
    return 'name'
  }
  if (
    /^(?:(?:私の)?言語(?:を|は)忘れて(?:ください)?|(?:내|제)\s*언어[을를]?\s*잊어\s*(?:줘|주세요)?)$/iu.test(
      item
    ) ||
    /^(?:語言|回覆語言|idioma|язык|langue|sprache|bahasa saya|ngôn ngữ của tôi|لغتي)$/iu.test(body)
  ) {
    return 'reply-language'
  }
  if (
    /^(?:地點|住址|所在地|ubicación|местоположение|localização|adresse|wohnort|lokasi saya|nơi ở của tôi|موقعي)$/iu.test(
      body
    )
  ) {
    return 'location'
  }
  return undefined
}
export const internationalForget = (s: string) => foreignForget.test(s.trim())

export function foreignPreference(s: string) {
  const value = s.trim()
  if (
    !value ||
    value.length > 640 ||
    foreignTemporary.test(value) ||
    foreignThird.test(value) ||
    foreignFiction.test(value) ||
    foreignSecret(value) ||
    /[?？؟“”「」『』«»]/u.test(value) ||
    internationalForget(value)
  ) {
    return
  }
  const durable = prefix.test(value) || suffix.test(value)
  if (
    !durable &&
    !habits.test(value) &&
    !nameFact.test(value) &&
    !locationFact.test(value) &&
    !workFact.test(value)
  ) {
    return
  }
  const text = value.replace(prefix, '').replace(suffix, '').trim()
  if (
    text.length < 2 ||
    text.length > 400 ||
    /^(?:如果|假如|假設|若是|si |se |wenn |если |jika |nếu |إذا )/iu.test(text)
  ) {
    return
  }
  return { text, topic: foreignTopic(text) }
}
export const foreignNegative =
  /(?:不喜歡|討厭|いらない|ないで|しない|嫌い|싫어|하지 마|않아|no me gusta|no quiero|nunca|не люблю|не хочу|não gosto|não quero|n'aime pas|ne veux pas|nicht|kein |tidak suka|không thích|لا أحب|لا أريد)/iu
