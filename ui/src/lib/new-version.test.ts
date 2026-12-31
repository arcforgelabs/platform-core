import { afterEach, describe, expect, it, vi } from 'vitest'
import { newVersionReady } from './new-version'

const html = (entry: string) =>
  `<!doctype html><html><head><script type="module" crossorigin src="${entry}"></script></head></html>`

describe('new console version', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('is ready when the server names another entry script', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(html('/assets/index-NEW.js')))
    )
    expect(await newVersionReady('/assets/index-OLD.js')).toBe(true)
  })

  it('is not ready for the same build, a failed read or development', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(html('/assets/index-OLD.js')))
    )
    expect(await newVersionReady('/assets/index-OLD.js')).toBe(false)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 502 }))
    )
    expect(await newVersionReady('/assets/index-OLD.js')).toBe(false)
    expect(await newVersionReady(null)).toBe(false)
  })
})
