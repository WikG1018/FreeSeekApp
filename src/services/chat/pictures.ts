import type { WebSearchResult } from '../api/types.js'
export type PictureHit = {
  id: string
  source: string
  title: string
  alt: string
  origins: string[]
}
export const pictureHits = (entries: WebSearchResult[]) => {
  if (!entries.length) {
    return []
  }
  const items = new Map<string, PictureHit>()
  for (const entry of entries) {
    const key = entry.image_url || entry.picture_id
    if (!key) {
      continue
    }
    const existing = items.get(key)
    if (existing) {
      if (!existing.origins.includes(entry.url)) {
        existing.origins.push(entry.url)
      }
    } else {
      items.set(key, {
        id: entry.picture_id ?? '',
        source: entry.url,
        title: entry.title,
        alt: entry.image_alt || entry.title,
        origins: [entry.url],
      })
    }
  }
  return [...items.values()]
}
