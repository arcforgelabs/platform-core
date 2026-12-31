// For tests: a Miniflare D1 with every console migration applied, as the
// live database has them.
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'

const dir = path.join(import.meta.dirname, '../migrations')

export async function migratedD1(
  name: string
): Promise<{ d1: D1Database; dispose(): Promise<void> }> {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name,
          modules: true,
          compatibilityDate: '2026-10-01',
          script: 'export default { fetch() { return new Response("") } }',
          d1Databases: { DB: name },
        },
      ],
    })
  )
  const d1 = (await mf.getD1Database('DB', name)) as unknown as D1Database
  for (const file of readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()) {
    const sql = readFileSync(path.join(dir, file), 'utf8').replace(
      /^\s*--.*$/gm,
      ''
    )
    // A trigger body holds ";" inside BEGIN ... END: keep it as one statement.
    const parts = sql.split(/;\s*(?=\n|$)/).reduce<string[]>((acc, part) => {
      const last = acc[acc.length - 1]
      if (
        last !== undefined &&
        /\bBEGIN\b/i.test(last) &&
        !/\bEND$/i.test(last.trim())
      )
        acc[acc.length - 1] = `${last};${part}`
      else acc.push(part)
      return acc
    }, [])
    for (const part of parts.filter((p) => p.trim()))
      await d1.prepare(part).run()
  }
  return { d1, dispose: () => mf.dispose() }
}
