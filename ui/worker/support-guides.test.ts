import { it, expect } from 'vitest'
import { findGuide } from './support-guides'

const article = {
  account_id: 42,
  id: 1,
  title: 'Pair laptop',
  slug: 'pair',
  status: 'published',
  locale: 'en',
  updated_at: 123,
  content: 'Select Pair.',
  draft_content: 'SECRET',
}
const read = (rows: unknown[], count = rows.length) =>
  findGuide(
    async (path) => {
      const page = Number(
        new URL(path, 'https://example.test').searchParams.get('page')
      )
      return {
        meta: { current_page: String(page), published_count: count },
        payload: rows.slice(page - 1, page),
      }
    },
    'https://desk.test',
    42,
    'help',
    'en',
    'How do I pair my laptop?'
  )
it('paginates published guidance without importing draft fields', async () => {
  expect(
    await read([{ ...article, id: 2, title: 'Updates' }, article])
  ).toEqual({
    id: 1,
    title: 'Pair laptop',
    revision: 123,
    text: 'Select Pair.',
    url: 'https://desk.test/hc/help/articles/pair',
  })
})
it('rejects partial, ambiguous, duplicate, withdrawn or unrelated guides', async () => {
  for (const rows of [
    [article, article],
    [article, { ...article, id: 2 }],
    ...[
      { status: 'draft' },
      { status: 'archived' },
      { locale: 'fr' },
      { account_id: 3 },
      { title: 'Printer' },
      { slug: '../bad' },
    ].map((v) => [{ ...article, ...v }]),
  ])
    expect(await read(rows)).toBeNull()
  expect(await read([article], 2)).toBeNull()
})
