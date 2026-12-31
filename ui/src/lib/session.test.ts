import { describe, expect, it, vi } from 'vitest'
import { ApiError } from './api'
import { NeedAccountSignIn } from './me-account-api'
import { createQueryClient, startUseTicker } from './session'

function memoryStorage() {
  const items = new Map<string, string>()
  return {
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
    removeItem: (k: string) => void items.delete(k),
  }
}

// One page load: a new query client asks the API for the signed-in person,
// as the console layout does. sessionStorage outlives the reload.
async function pageLoad(
  storage: ReturnType<typeof memoryStorage>,
  answer: () => Promise<unknown>
) {
  const reload = vi.fn()
  const showSignedOut = vi.fn()
  const signOutIdle = vi.fn()
  const client = createQueryClient({
    storage,
    reload,
    showSignedOut,
    signOutIdle,
  })
  await client.fetchQuery({ queryKey: ['me'], queryFn: answer }).catch(() => {})
  return { reload, showSignedOut, signOutIdle }
}

const signedOut = () => Promise.reject(new ApiError(401))
const signedIn = () => Promise.resolve({ email: 'jordan@acme.example' })

describe('signed out (API answers 401)', () => {
  it('reloads once, then shows the signed-out page instead of reloading again', async () => {
    const storage = memoryStorage()

    const first = await pageLoad(storage, signedOut)
    expect(first.reload).toHaveBeenCalledTimes(1)

    // The page after that reload gets a 401 again.
    const second = await pageLoad(storage, signedOut)
    expect(second.reload).not.toHaveBeenCalled()
    expect(second.showSignedOut).toHaveBeenCalledTimes(1)
  })

  it('reloads again after the session worked in between', async () => {
    const storage = memoryStorage()

    await pageLoad(storage, signedOut)
    await pageLoad(storage, signedIn)
    const later = await pageLoad(storage, signedOut)

    expect(later.reload).toHaveBeenCalledTimes(1)
    expect(later.showSignedOut).not.toHaveBeenCalled()
  })

  it('does not reload when only the Keycloak token for Settings is missing', async () => {
    const storage = memoryStorage()
    const load = await pageLoad(storage, () =>
      Promise.reject(new NeedAccountSignIn())
    )
    expect(load.reload).not.toHaveBeenCalled()
    expect(load.showSignedOut).not.toHaveBeenCalled()
  })
})

describe('after 1 hour with no use (API answers 401 idle)', () => {
  it('signs out at once, with no reload', async () => {
    const load = await pageLoad(memoryStorage(), () =>
      Promise.reject(new ApiError(401, 'idle'))
    )
    expect(load.signOutIdle).toHaveBeenCalledTimes(1)
    expect(load.reload).not.toHaveBeenCalled()
  })
})

describe('the use ticker', () => {
  function page() {
    const on = new Map<string, () => void>()
    const listen = {
      addEventListener: (e: string, f: () => void) => void on.set(e, f),
    }
    let t = 1000
    const sent: (string | undefined)[] = []
    let answer: Response = Response.json({ leftSeconds: 3600 })
    const fetch = vi.fn(async (_: unknown, init?: RequestInit) => {
      sent.push((init?.headers as Record<string, string>)['x-af-use'])
      return answer.clone()
    })
    const signOutIdle = vi.fn()
    const stop = startUseTicker(signOutIdle, {
      fetch: fetch as unknown as typeof globalThis.fetch,
      target: listen as unknown as Window,
      doc: { ...listen, visibilityState: 'visible' } as unknown as Document,
      now: () => t,
    })
    return {
      on,
      sent,
      signOutIdle,
      stop,
      later: (ms: number) => void (t += ms),
      answer: (r: Response) => void (answer = r),
    }
  }

  it('counts opening the page as use, and a minute with no input as none', async () => {
    vi.useFakeTimers()
    const p = page()
    await vi.advanceTimersByTimeAsync(0)
    p.later(60_000)
    await vi.advanceTimersByTimeAsync(60_000)
    p.later(1_000)
    p.on.get('keydown')!()
    p.later(59_000)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(p.sent).toEqual(['1', undefined, '1'])
    p.stop()
    vi.useRealTimers()
  })

  it('signs out once when the Worker says idle', async () => {
    vi.useFakeTimers()
    const p = page()
    const idle = {
      status: 401,
      json: async () => ({ error: 'idle' }),
      clone: () => idle,
    } as Response
    p.answer(idle)
    // Both visibility checks can be in flight before either reads the reply.
    p.on.get('visibilitychange')!()
    p.on.get('visibilitychange')!()
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(p.signOutIdle).toHaveBeenCalledTimes(1)
    p.stop()
    vi.useRealTimers()
  })
})
