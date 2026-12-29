// Require both the action and its object. A mention of a photo, a request to
// describe one, or a request to draw a picture is not consent to search.
const pair = (action: RegExp, what: RegExp) => ({ action, what })
const lookups = [
  pair(/探し|探す|見せて|検索|調べて/u, /写真|画像|壁紙/u),
  pair(/찾아|찾기|검색|보여|구해/u, /사진|이미지|배경화면/u),
  pair(
    /\b(?:busca(?:r|me)?|buscá|busque|buscar|mu[eé]stra(?:me)?|encuentra|enseña(?:me)?|procure|pesquise|mostre|encontre|mostra|ache|cherche[rz]?|affiche[rz]?|montre[rz]?|trouve[rz]?)\b/iu,
    /\b(?:imagenes|imágenes|imagens?|imagem|imagen|images?|fotos?|photos?|fotografías?|fondos? de pantalla|papeis de parede|papel de parede|fonds? d['’]écran)\b/iu
  ),
  pair(
    /найди(?:те)?|ищи(?:те)?|поищи(?:те)?|покажи(?:те)?|подбери(?:те)?/u,
    /фото|изображени|картинк|обои/u
  ),
  pair(
    /\b(?:suche?|finde|zeig(?:e)?|such(?:en|t))\b/iu,
    /bild(?:er)?|fotos?|aufnahmen|hintergrundbilder/iu
  ),
  pair(/\b(?:cari(?:kan)?|temukan|tampilkan|tunjukkan)\b/iu, /\b(?:gambar|foto|wallpaper)\b/iu),
  pair(/(?:^|\s)(?:tìm|kiếm|cho xem|cho tôi xem)(?:\s|$)/u, /hình|ảnh/u),
  pair(/ابحث|إبحث|اعرض|أرني|ارني|اعثر|أوجد/u, /صور|خلفيات/u),
]
const skip =
  /(?:描い|描き|生成して|作って|翻訳|訳して|使い方|検索方法|検索するには|探し方|그려|생성해|만들어|번역|검색하는 법|검색 방법|нарисуй|создай|сгенерируй|переведи|как искать|как найти|\b(?:dibuja|genera|crea|traduce|traduz|crie|gere|desenhe|traduis|dessine|génère|comment|crée|zeichne|erstelle|übersetze|buatkan|gambarkan|terjemahkan|bagaimana|como|wie)\b|dịch|hãy vẽ|cách tìm|tạo ảnh|ارسم|ترجم|أنشئ|كيف)/iu
const similarity =
  /似た|同じ|類似|出典|原图|画像の検索|画像で|写真で|비슷|유사|같은|출처|원본|同款|похож|источник|оригинал|так(?:ой|ую) же|\b(?:similares?|parecid[ao]s?|semelhantes?|similaires?|semblables?|source|mismo|igual|mesmo|origine|original|mirip|serupa|sumber)\b|ähnlich|herkunft|quelle|tương tự|giống|nguồn|مشابه|مصدر|مماثل/u

export function internationalPictureRequest(s: string, hasImage: boolean) {
  if (skip.test(s)) {
    return false
  }
  for (const { action, what } of lookups) {
    const pos = s.search(action)
    if (pos === -1) {
      continue
    }
    const near = s.slice(Math.max(0, pos - 64), pos + 80)
    if (hasImage && similarity.test(near)) {
      return true
    }
    if (!what.test(near)) {
      continue
    }
    if (
      /この(?:写真|画像)(?:の中|内|に|を見)|이 (?:사진|이미지)(?:에서|에 있는| 속)|en (?:esta|la) (?:foto|imagen)|nesta (?:foto|imagem)|dans (?:cette|la) (?:photo|image)|auf (?:dem|diesem) (?:bild|foto)|на (?:этой |этом )?(?:фото|картинке)|di (?:foto|gambar) ini|trong (?:ảnh|hình)|في (?:هذه )?الصورة/iu.test(
        near
      )
    ) {
      continue
    }
    return true
  }
  return false
}
export const asksForLinks =
  /リンク|出典|링크|출처|enlace|fuente|fonte|lien|quelle|ссылк|источник|tautan|sumber|liên kết|nguồn|رابط|مصدر/iu
export const asksForDetails =
  /説明|教えて|解説|分析|설명|분석|explic|expliqu|décris|décriv|describ|descrev|erklär|beschreib|опиш|описи|объясн|расскажи|jelaskan|terangkan|mô tả|giải thích|اشرح|صف لي|وصف/iu
export const asksForComparison =
  /比較|比べ|価格|値段|비교|가격|compar|precio|preço|prix|vergleich|preis|сравн|цен[уаы]|banding|harga|so sánh|giá|سعر|قارن/iu
