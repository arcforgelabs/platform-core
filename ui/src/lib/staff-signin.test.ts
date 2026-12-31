import { describe, expect, it } from 'vitest'
import { staffSignInHref } from './staff-signin'

function memory() {
  const m = new Map<string, string>()
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
  }
}

describe('staffSignInHref', () => {
  it('opens the staff sign-in for a staff call, once a minute at most', () => {
    const storage = memory()
    const at = (now: number, path = '/api/staff/tickets') =>
      staffSignInHref(path, { storage, now, here: '/staff/tickets' })
    expect(at(1000)).toBe('/api/staff/ready?to=%2Fstaff%2Ftickets')
    expect(at(30_000)).toBeNull()
    expect(at(62_000)).toBe('/api/staff/ready?to=%2Fstaff%2Ftickets')
  })

  it('leaves other calls and the staff step-up alone', () => {
    const storage = memory()
    for (const path of ['/api/me', '/api/staff/high/adoptions', '/api/staffx'])
      expect(
        staffSignInHref(path, { storage, now: 1000, here: '/staff' })
      ).toBeNull()
  })
})
