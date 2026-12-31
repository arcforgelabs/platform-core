import { describe, expect, it } from 'vitest'
import { installation } from './installation'
import {
  alarmFor,
  attendedStatus,
  breakglassDelayMs,
  checkAttendedGrant,
  checkGrant,
  decodeGrant,
  encodeGrant,
  type Grant,
  GrantError,
  isOpen,
  standingAll,
  standingFor,
} from './support-grants'

const NOW = Date.parse('2026-11-24T07:00:00.000Z')
const STAFF = '154503e8-c46d-48e2-80f3-a6e05ee4278b'
const OWNER = '2b1f0c7e-9d3a-4e5b-8f6a-1c2d3e4f5a6b'
const JOB = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d'
const iso = (ms: number) => new Date(ms).toISOString()

const customer = (over: Partial<Grant> = {}): Grant => ({
  lane: 'mirror',
  level: 'box.user',
  scope: {
    kind: 'box',
    account: installation.diagnosticsBox,
    box: installation.diagnosticsBox,
  },
  source: 'customer',
  role: 'support',
  holders: [],
  until: iso(NOW + 2 * 3600 * 1000),
  at: iso(NOW),
  reason: 'Paste the HubSpot keys',
  approval: { kind: 'customer', uid: OWNER },
  ...over,
})

const glass = (over: Partial<Grant> = {}): Grant => ({
  ...customer(),
  source: 'breakglass',
  holders: [STAFF],
  until: iso(NOW + 4 * 3600 * 1000),
  approval: { kind: 'yubikey-job', job: JOB, approver: STAFF },
  ...over,
})

describe('attended support', () => {
  const approved = {
    staff: STAFF,
    job: JOB,
    account: 'c00001',
    box: 'b00001',
    level: 'box.root',
  } as const
  const grant = glass({
    source: 'self',
    lane: 'deep',
    role: 'support-deep',
    scope: { kind: 'box', account: approved.account, box: approved.box },
    level: approved.level,
    until: iso(NOW + 3600000),
  })

  const target = {
    ...approved,
    instance: '00000000-0000-4000-8000-000000000003',
    boot: '00000000-0000-4000-8000-000000000004',
    closeRequestedAt: null,
  }
  const live = {
    ...target,
    observedAt: NOW,
    connected: true,
    grantActive: true,
  }
  const off = { ...live, connected: false, grantActive: false }

  it('requires both sides off after the close request', () => {
    const closing = { ...target, closeRequestedAt: NOW + 1 }
    expect(attendedStatus(grant, target, live, NOW)).toBe('open')
    expect(attendedStatus(grant, target, off, NOW)).toBe('unverified')
    expect(attendedStatus(grant, closing, off, NOW + 1)).toBe('unverified')
    for (const change of [{}, { connected: false }, { grantActive: false }]) {
      expect(
        attendedStatus(
          grant,
          closing,
          { ...live, ...change, observedAt: NOW + 1 },
          NOW + 1
        )
      ).toBe('close-required')
    }
    expect(
      attendedStatus(grant, closing, { ...off, observedAt: NOW + 1 }, NOW + 1)
    ).toBe('closed')
  })

  it('requires a new report when manual closure follows expiry', () => {
    const end = NOW + 3600000
    const closing = { ...target, closeRequestedAt: end + 5000 }
    const report = { ...off, observedAt: end }
    expect(attendedStatus(grant, closing, report, end + 6000)).toBe(
      'unverified'
    )
    expect(
      attendedStatus(
        grant,
        closing,
        { ...report, observedAt: end + 6000 },
        end + 6000
      )
    ).toBe('closed')
  })

  it.each(['boot', 'instance'])(
    'rejects placeholder %s identities',
    (field) => {
      const invalid = { [field]: '00000000-0000-0000-0000-000000000000' }
      expect(
        attendedStatus(
          grant,
          { ...target, ...invalid },
          { ...live, ...invalid },
          NOW
        )
      ).toBe('unverified')
    }
  )

  it.each([1, 4])(
    'checks the earlier of grant expiry and the session limit (%i hours)',
    (hours) => {
      const current = { ...grant, until: iso(NOW + hours * 3600000) }
      const end = NOW + Math.min(hours, 2) * 3600000
      expect(
        attendedStatus(
          current,
          target,
          { ...live, observedAt: end - 1 },
          end - 1
        )
      ).toBe('open')
      expect(
        attendedStatus(current, target, { ...live, observedAt: end }, end)
      ).toBe('close-required')
      expect(attendedStatus(current, target, null, end)).toBe('unverified')
      expect(
        attendedStatus(current, target, { ...off, observedAt: end }, end)
      ).toBe('closed')
    }
  )

  it.each([
    { instance: JOB },
    { boot: JOB },
    { job: OWNER },
    { staff: OWNER },
    { box: 'b00002' },
    { account: 'c00002' },
    { level: 'box.shell' as const },
    { observedAt: NOW - 1 },
    { observedAt: NOW + 1 },
    { observedAt: NaN },
  ])('ignores unrelated or invalid evidence %o', (change) => {
    const closing = { ...target, closeRequestedAt: NOW }
    expect(attendedStatus(grant, closing, { ...off, ...change }, NOW)).toBe(
      'unverified'
    )
  })

  it('does not reuse an old observation or accept an invalid approval', () => {
    expect(attendedStatus(grant, target, live, NOW + 30001)).toBe('unverified')
    expect(() =>
      attendedStatus(grant, { ...target, staff: OWNER }, live, NOW)
    ).toThrow(GrantError)
  })

  it.each(['box.shell', 'box.root'] as const)(
    'matches the approved operator and job for %s',
    (level) => {
      const request = { ...grant, level }
      expect(checkAttendedGrant(request, { ...approved, level }, NOW)).toBe(
        request
      )
    }
  )

  it.each([
    { staff: OWNER },
    { job: '00000000-0000-4000-8000-000000000002' },
    { account: 'c00002' },
    { box: 'b00002' },
    { level: 'box.shell' as const },
  ])('rejects a different approval context %o', (change) => {
    expect(() =>
      checkAttendedGrant(grant, { ...approved, ...change }, NOW)
    ).toThrow(GrantError)
  })

  it('checks both the holder and the person who approved', () => {
    const approval = { kind: 'yubikey-job' as const, job: JOB, approver: OWNER }
    for (const change of [{ holders: [OWNER] }, { approval }]) {
      expect(() =>
        checkAttendedGrant({ ...grant, ...change }, approved, NOW)
      ).toThrow(GrantError)
    }
  })

  it('keeps emergency grants separate and checks the underlying grant', () => {
    expect(() =>
      checkAttendedGrant({ ...grant, source: 'breakglass' }, approved, NOW)
    ).toThrow(/self-grant/)
    expect(() =>
      checkAttendedGrant({ ...grant, reason: '' }, approved, NOW)
    ).toThrow(/reason/)
  })

  it.each([NOW - 1, NOW + 3600000, NaN])(
    'refuses a closed or invalid time %s',
    (now) => {
      expect(() => checkAttendedGrant(grant, approved, now)).toThrow(GrantError)
    }
  )
})

describe('support grants', () => {
  it('accepts a narrow customer grant', () => {
    expect(checkGrant(customer(), NOW)).toBeTruthy()
  })

  it('keeps level, lane and scope together', () => {
    expect(() => checkGrant(customer({ lane: 'deep' }), NOW)).toThrow(/lane/)
    expect(() =>
      checkGrant(
        customer({
          scope: { kind: 'account', account: installation.diagnosticsBox },
        }),
        NOW
      )
    ).toThrow(/box scope/)
    expect(() =>
      checkGrant(
        customer({
          level: 'console.view',
          scope: {
            kind: 'box',
            account: installation.diagnosticsBox,
            box: installation.diagnosticsBox,
          },
        }),
        NOW
      )
    ).toThrow(/account scope/)
  })

  it('never gives the deep lane as standing access', () => {
    expect(() =>
      checkGrant(
        customer({
          lane: 'deep',
          level: 'box.shell',
          role: 'support-deep',
          source: 'standing',
          until: null,
        }),
        NOW
      )
    ).toThrow(/standing grant cannot give box.shell/)
  })

  it('never lets a customer grant root', () => {
    expect(() =>
      checkGrant(
        customer({ lane: 'deep', level: 'box.root', role: 'support-deep' }),
        NOW
      )
    ).toThrow(/customer grant cannot give box.root/)
  })

  it('needs a YubiKey-approved gateway job for self and breakglass', () => {
    expect(checkGrant(glass(), NOW)).toBeTruthy()
    expect(() =>
      checkGrant(
        glass({ approval: { kind: 'staff-console', uid: STAFF } }),
        NOW
      )
    ).toThrow(/YubiKey/)
    expect(() =>
      checkGrant(
        customer({
          lane: 'deep',
          level: 'box.root',
          role: 'support-deep',
          source: 'self',
          holders: [STAFF],
          approval: { kind: 'customer', uid: OWNER },
        }),
        NOW
      )
    ).toThrow(/YubiKey/)
  })

  it('names only the person who asked on a breakglass', () => {
    expect(() => checkGrant(glass({ holders: [] }), NOW)).toThrow(/exactly/)
    expect(() => checkGrant(glass({ holders: [STAFF, OWNER] }), NOW)).toThrow(
      /exactly/
    )
    expect(() => checkGrant(customer({ holders: [STAFF] }), NOW)).toThrow(
      /role/
    )
  })

  it('limits how long each source lasts', () => {
    expect(() =>
      checkGrant(glass({ until: iso(NOW + 4 * 3600 * 1000 + 1000) }), NOW)
    ).toThrow(/too long/)
    expect(() =>
      checkGrant(customer({ until: iso(NOW + 8 * 24 * 3600 * 1000) }), NOW)
    ).toThrow(/too long/)
    expect(() =>
      checkGrant(customer({ source: 'standing', until: iso(NOW + 1000) }), NOW)
    ).toThrow(/no end/)
    expect(
      checkGrant(customer({ source: 'standing', until: null }), NOW)
    ).toBeTruthy()
  })

  it('refuses the deep lane on the ordinary support role', () => {
    expect(() =>
      checkGrant(
        glass({ lane: 'deep', level: 'box.shell', role: 'support' }),
        NOW
      )
    ).toThrow(/support-deep/)
  })

  it('knows when a grant is open', () => {
    expect(isOpen(customer(), NOW)).toBe(true)
    expect(isOpen(customer(), NOW + 3 * 3600 * 1000)).toBe(false)
    expect(isOpen(customer({ source: 'standing', until: null }), NOW)).toBe(
      true
    )
  })
})

describe('alarms', () => {
  it('pages for breakglass, whole account and root, even on purpose', () => {
    expect(alarmFor({ level: 'console.view', source: 'breakglass' })).toBe(
      'critical'
    )
    expect(alarmFor({ level: 'account.admin', source: 'customer' })).toBe(
      'critical'
    )
    expect(alarmFor({ level: 'account.owner', source: 'standing' })).toBe(
      'critical'
    )
    expect(alarmFor({ level: 'box.root', source: 'self' })).toBe('critical')
  })

  it('emails Owners for a box door and logs console view', () => {
    expect(alarmFor({ level: 'box.user', source: 'customer' })).toBe('email')
    expect(alarmFor({ level: 'box.shell', source: 'self' })).toBe('email')
    expect(alarmFor({ level: 'console.view', source: 'standing' })).toBe('log')
  })
})

describe('standing access setting', () => {
  it('uses the per-box switch over the account switch', () => {
    const s = { all: true, boxes: { b23456: false } }
    expect(standingFor(s, installation.diagnosticsBox)).toBe(true)
    expect(standingFor(s, 'b23456')).toBe(false)
    expect(standingFor({ all: false, boxes: { b23456: true } }, 'b23456')).toBe(
      true
    )
    expect(standingFor(null, installation.diagnosticsBox)).toBe(false)
  })

  it('has one big switch that clears the overrides', () => {
    expect(standingAll(false)).toEqual({ all: false, boxes: {} })
    expect(standingFor(standingAll(true), 'b23456')).toBe(true)
  })
})

describe('breakglass wait', () => {
  it('has no wait by default', () => {
    expect(breakglassDelayMs(undefined)).toBe(0)
    expect(breakglassDelayMs(0)).toBe(0)
  })

  it('allows a wait for chosen accounts, within a day', () => {
    expect(breakglassDelayMs(15)).toBe(15 * 60 * 1000)
    expect(() => breakglassDelayMs(-1)).toThrow()
    expect(() => breakglassDelayMs(24 * 60 + 1)).toThrow()
  })
})

describe('records read from JSON', () => {
  it('refuses impossible times, so no time limit is skipped', () => {
    expect(() =>
      checkGrant(
        glass({
          at: '2026-11-24T99:00:00.000Z',
          until: '2027-11-24T07:00:00.000Z',
        }),
        NOW
      )
    ).toThrow(/start time/)
    expect(() =>
      checkGrant(customer({ until: '2026-11-24T99:00:00.000Z' }), NOW)
    ).toThrow(/end time/)
    expect(() =>
      checkGrant(
        customer({
          at: '2026-02-30T07:00:00.000Z',
          until: '2026-03-01T07:00:00.000Z',
        }),
        NOW
      )
    ).toThrow(/start time/)
    expect(isOpen(glass({ at: '2026-11-24T99:00:00.000Z' }), NOW)).toBe(false)
  })

  it('lets only the customer approve a customer grant', () => {
    expect(() =>
      checkGrant(
        customer({
          level: 'account.owner',
          scope: { kind: 'account', account: installation.diagnosticsBox },
          approval: { kind: 'staff-console', uid: STAFF },
        }),
        NOW
      )
    ).toThrow(/approval/)
    expect(() =>
      checkGrant(
        customer({
          approval: {
            kind: 'nope',
            uid: OWNER,
          } as unknown as Grant['approval'],
        }),
        NOW
      )
    ).toThrow(/approval/)
    expect(
      checkGrant(
        customer({
          source: 'standing',
          until: null,
          approval: { kind: 'staff-console', uid: STAFF },
        }),
        NOW
      )
    ).toBeTruthy()
  })

  it('refuses wrong JSON types with a grant error', () => {
    const bad = (over: Record<string, unknown>) => () =>
      checkGrant({ ...customer(), ...over } as unknown as Grant, NOW)
    expect(bad({ at: [iso(NOW)] })).toThrow(GrantError)
    expect(
      bad({
        scope: {
          kind: 'box',
          account: [installation.diagnosticsBox],
          box: installation.diagnosticsBox,
        },
      })
    ).toThrow(GrantError)
    expect(
      bad({
        scope: {
          kind: 'box',
          account: installation.diagnosticsBox,
          box: [installation.diagnosticsBox],
        },
      })
    ).toThrow(GrantError)
    expect(bad({ reason: 5 })).toThrow(GrantError)
    expect(bad({ level: '__proto__', lane: undefined })).toThrow(GrantError)
    expect(bad({ level: 'toString' })).toThrow(GrantError)
    expect(bad({ approval: { kind: 'customer', uid: [OWNER] } })).toThrow(
      GrantError
    )
  })

  it('needs a real job id on a YubiKey approval', () => {
    expect(() =>
      checkGrant(
        glass({
          approval: {
            kind: 'yubikey-job',
            job: '-'.repeat(36),
            approver: STAFF,
          },
        }),
        NOW
      )
    ).toThrow(/approval/)
  })
})

describe('stored grant lines', () => {
  const box = {
    kind: 'box',
    account: installation.diagnosticsBox,
    box: installation.diagnosticsBox,
  } as const

  it('round-trips a customer grant and a standing grant', () => {
    const g = customer()
    expect(decodeGrant(encodeGrant(g), box, NOW)).toEqual(g)
    const s = customer({ source: 'standing', until: null })
    expect(encodeGrant(s)).toBe(
      `1|box.user|standing||${iso(NOW)}|${OWNER}|Paste the HubSpot keys`
    )
    expect(decodeGrant(encodeGrant(s), box, NOW)).toEqual(s)
  })

  it('never stores a self-grant or a breakglass', () => {
    expect(() => encodeGrant(glass())).toThrow(GrantError)
    const line = `1|box.user|breakglass|${iso(NOW + 3600 * 1000)}|${iso(NOW)}|${OWNER}|x`
    expect(() => decodeGrant(line, box, NOW)).toThrow(GrantError)
  })

  it('keeps a | in the reason', () => {
    const g = customer({ reason: 'keys | logins' })
    expect(decodeGrant(encodeGrant(g), box, NOW).reason).toBe('keys | logins')
  })

  it('refuses a broken, unknown or rule-breaking line', () => {
    for (const line of [
      '',
      '2|box.user|customer||x|y|z',
      `1|__proto__|customer|${iso(NOW + 1000)}|${iso(NOW)}|${OWNER}|x`,
      // The deep lane is never stored, even with a customer source.
      `1|box.shell|customer|${iso(NOW + 1000)}|${iso(NOW)}|${OWNER}|x`,
      // An account level is never stored on a box.
      `1|console.view|customer|${iso(NOW + 1000)}|${iso(NOW)}|${OWNER}|x`,
      'x'.repeat(256),
    ])
      expect(() => decodeGrant(line, box, NOW)).toThrow(GrantError)
  })

  it('never decodes standing Owner of the whole account', () => {
    const account = {
      kind: 'account',
      account: installation.diagnosticsBox,
    } as const
    const ok = `1|account.owner|customer|${iso(NOW + 1000)}|${iso(NOW)}|${OWNER}|x`
    expect(decodeGrant(ok, account, NOW).level).toBe('account.owner')
    expect(() =>
      decodeGrant(
        `1|account.owner|standing||${iso(NOW)}|${OWNER}|x`,
        account,
        NOW
      )
    ).toThrow(/standing/)
  })

  it('refuses a reason over 100 characters', () => {
    expect(() => encodeGrant(customer({ reason: 'x'.repeat(101) }))).toThrow(
      /too long/
    )
  })
})
