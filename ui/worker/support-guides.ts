// Fetch a complete, bounded published snapshot. No customer text leaves Platform.
export type Guide = {
  id: number
  revision: number
  title: string
  text: string
  url: string
}
const slug = /^[a-zA-Z0-9_-]{1,120}$/
const words = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .match(/[\p{L}\p{N}]{3,}/gu)
      ?.filter(
        (w) =>
          ![
            'how',
            'the',
            'can',
            'you',
            'and',
            'for',
            'what',
            'which',
            'should',
            'use',
            'with',
            'from',
            'please',
            'this',
            'your',
          ].includes(w)
      )
  )
export async function findGuide(
  request: (path: string) => Promise<Record<string, unknown>>,
  origin: string,
  account: number,
  portal: string,
  locale: string,
  question: string
): Promise<Guide | null> {
  const query = words(question)
  if (!query.size) return null
  const guides = await publishedGuides(request, origin, account, portal, locale)
  if (!guides) return null
  let best: Guide | null = null,
    score = 0
  for (const guide of guides) {
    const tokens = words(guide.title)
    const hits = [...query].filter((w) => tokens.has(w)).length
    if (!hits || hits < Math.min(query.size, 2)) continue
    if (hits === score) best = null
    if (hits > score) {
      score = hits
      best = guide
    }
  }
  return best
}

export async function publishedGuides(
  request: (path: string) => Promise<Record<string, unknown>>,
  origin: string,
  account: number,
  portal: string,
  locale: string
): Promise<Guide[] | null> {
  if (!slug.test(portal) || !/^[a-z]{2,3}(?:-[a-zA-Z]{2,4})?$/.test(locale))
    return null
  const guides: Guide[] = []
  const seen = new Set<number>()
  let count: number | undefined
  for (let page = 1; page <= 6; page++) {
    const result = await request(
      '/api/v1/accounts/' +
        account +
        '/portals/' +
        portal +
        '/articles?status=published&locale=' +
        locale +
        '&page=' +
        page
    )
    const meta = result.meta as
      { published_count: number; current_page: number | string } | undefined
    if (
      !meta ||
      !Number.isSafeInteger(meta.published_count) ||
      meta.published_count < 1 ||
      String(meta.current_page) !== String(page) ||
      !Array.isArray(result.payload) ||
      !result.payload.length
    )
      return null
    count ??= meta.published_count
    if (count !== meta.published_count) return null
    for (const row of result.payload) {
      if (
        !row ||
        row.account_id !== account ||
        row.locale !== locale ||
        row.status !== 'published' ||
        !Number.isSafeInteger(row.id) ||
        row.id < 1 ||
        seen.has(row.id) ||
        !Number.isSafeInteger(row.updated_at) ||
        row.updated_at < 1 ||
        typeof row.slug !== 'string' ||
        !slug.test(row.slug) ||
        typeof row.title !== 'string' ||
        typeof row.content !== 'string'
      )
        return null
      seen.add(row.id)
      const title = row.title.trim(),
        text = row.content.trim()
      if (!title || title.length > 200 || !text || text.length > 8000) continue
      guides.push({
        id: row.id,
        revision: row.updated_at,
        title,
        text,
        url: origin + '/hc/' + portal + '/articles/' + row.slug,
      })
    }
    if (seen.size >= count) return seen.size === count ? guides : null
  }
  return null
}
