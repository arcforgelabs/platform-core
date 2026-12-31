import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  HIGH_CONNECTION_FAILED,
  HIGH_OUTCOME_UNKNOWN,
  STEP_UP_NEEDED,
  HIGH_SIGN_IN_NEEDED,
  sendHigh,
} from './staff-api'

const path = '/api/staff/high/adoptions'
afterEach(() => vi.unstubAllGlobals())

describe('sendHigh at the fetch boundary', () => {
  it('checks the protected session before sending exactly one write', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ ready: true }))
      .mockResolvedValueOnce(Response.json({ id: 'saved' }))
    vi.stubGlobal('fetch', fetcher)
    expect(await sendHigh('POST', path, { name: 'Reef' })).toEqual({
      id: 'saved',
    })
    expect(fetcher.mock.calls).toEqual([
      [
        '/api/staff/high/session',
        {
          credentials: 'same-origin',
          redirect: 'manual',
          cache: 'no-store',
          headers: { accept: 'application/json' },
        },
      ],
      [
        path,
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            accept: 'application/json',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ name: 'Reef' }),
        },
      ],
    ])
  })

  it('opens a safe sign-in check after a redirect, without claiming a key fault or sending a write', async () => {
    const fetcher = vi.fn().mockResolvedValue({ type: 'opaqueredirect' })
    vi.stubGlobal('fetch', fetcher)
    await expect(sendHigh('POST', path, {})).rejects.toThrow(
      HIGH_SIGN_IN_NEEDED
    )
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('asks for a key after the Worker verifies missing step-up, without sending a write', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(
        Response.json({ error: STEP_UP_NEEDED }, { status: 403 })
      )
    vi.stubGlobal('fetch', fetcher)
    await expect(sendHigh('POST', path, {})).rejects.toThrow(STEP_UP_NEEDED)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('does not call a network failure an authentication failure', async () => {
    const fetcher = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fetcher)
    await expect(sendHigh('POST', path, {})).rejects.toThrow(
      HIGH_CONNECTION_FAILED
    )
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('keeps an uncertain write outcome distinct and never replays it', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ ready: true }))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fetcher)
    await expect(sendHigh('POST', path, {})).rejects.toThrow(
      HIGH_OUTCOME_UNKNOWN
    )
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(fetcher.mock.calls.filter(([url]) => url === path)).toHaveLength(1)
  })

  it('keeps unreadable write bodies unknown after a successful session check', async () => {
    for (const response of [
      new Response('{'),
      {
        ok: true,
        status: 200,
        json: async () => {
          throw new TypeError('body lost')
        },
      },
    ]) {
      const fetcher = vi
        .fn()
        .mockResolvedValueOnce(Response.json({ ready: true }))
        .mockResolvedValueOnce(response)
      vi.stubGlobal('fetch', fetcher)
      await expect(sendHigh('POST', path, {})).rejects.toThrow(
        HIGH_OUTCOME_UNKNOWN
      )
      expect(fetcher).toHaveBeenCalledTimes(2)
      expect(fetcher.mock.calls.filter(([url]) => url === path)).toHaveLength(1)
    }
  })

  it('does not send a write after a login page or a non-auth refusal', async () => {
    for (const response of [
      new Response('<html>Sign in</html>'),
      Response.json({ error: 'forbidden' }, { status: 403 }),
      Response.json({ error: 'not found' }, { status: 404 }),
    ]) {
      const fetcher = vi.fn().mockResolvedValue(response)
      vi.stubGlobal('fetch', fetcher)
      await expect(sendHigh('POST', path, {})).rejects.not.toThrow(
        STEP_UP_NEEDED
      )
      expect(fetcher).toHaveBeenCalledTimes(1)
    }
  })
})
