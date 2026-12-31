import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, WRITE_OUTCOME_UNKNOWN, sendJson } from './api'

afterEach(() => vi.unstubAllGlobals())

describe('write response confirmation', () => {
  it('returns the confirmed JSON result', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(Response.json({ saved: true }))
    )
    expect(await sendJson('POST', '/api/high/claws/c7k2mq/removal')).toEqual({
      saved: true,
    })
  })

  it('accepts explicit no-content success without reading a body', async () => {
    for (const status of [204, 205]) {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(new Response(null, { status }))
      )
      expect(await sendJson('DELETE', '/api/high/item')).toEqual({})
    }
  })

  it('keeps a lost success body unknown instead of returning fake success', async () => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => {
        throw new TypeError('body connection lost')
      },
    })
    vi.stubGlobal('fetch', fetcher)
    await expect(
      sendJson('POST', '/api/high/claws/c7k2mq/removal')
    ).rejects.toThrow(WRITE_OUTCOME_UNKNOWN)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('keeps malformed successful JSON unknown without replay', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response('{'))
    vi.stubGlobal('fetch', fetcher)
    await expect(
      sendJson('POST', '/api/high/claws/c7k2mq/removal')
    ).rejects.toThrow(WRITE_OUTCOME_UNKNOWN)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('retains verified HTTP refusals', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          Response.json({ error: 'step-up needed' }, { status: 403 })
        )
    )
    try {
      await sendJson('POST', '/api/staff/high/adoptions')
      expect.unreachable('a verified refusal must not resolve')
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError)
      expect((error as ApiError).status).toBe(403)
      expect((error as Error).message).toBe('step-up needed')
    }
  })
})
