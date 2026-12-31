import { expect, it } from 'vitest'
import { compareMigration, type MigrationEvidence } from './migration'
import { rehearsalFixture } from './rehearsal.fixture'

it('compares one monthly draft to staggered paid coverage and quarantines unsafe retries', () => {
  const { customer, setting, from, until, legacy, event, evidence } =
    rehearsalFixture()
  const run = (override: Partial<MigrationEvidence> = {}) =>
    compareMigration(setting, { ...evidence, ...override }, until)
  expect(run()).toMatchObject({
    state: 'matched',
    grossMinor: 1800,
    tokensMinor: 200,
    netMinor: 1650,
    creditRemainingMinor: 200,
  })
  expect(run()).toEqual(run({ usage: [event] }))
  const { draft } = evidence
  for (const change of [
    { pendingInvoices: 1 },
    {
      legacy: legacy.slice(1),
      draft: { ...draft, lines: draft.lines.slice(1), totalMinor: 650 },
    },
    {
      draft: {
        ...draft,
        lines: draft.lines.map((l) => ({ ...l, renewalItemId: null })),
      },
    },
    {
      until: until + 86400000,
      draft: {
        ...draft,
        lines: draft.lines.map((l) => ({ ...l, until: until + 86400000 })),
      },
    },
    { legacy: legacy.map((l) => ({ ...l, ratedUntil: until - 1 })) },
    { live: true },
    { validUntil: until },
    { verifiedCustomers: [{ customer, accountId: 'c00002' }] },
    { legacy: legacy.concat(legacy[1]) },
    { legacy: legacy.map((l) => ({ ...l, renewalStoppedAt: null })) },
    { draft: { ...draft, lines: draft.lines.slice(1) } },
    { draft: { ...draft, lines: draft.lines.map((l) => ({ ...l, from })) } },
    { draft: { ...draft, totalMinor: 1651 } },
    { draft: { ...draft, balanceMinor: 0 } },
    { draft: { ...draft, watermark: 'w0' } },
    { usage: [event, { ...event, amountMinor: 1 }] },
    { usage: [{ ...event, serviceAt: until }] },
  ])
    expect(run(change)).toMatchObject({ state: 'review' })
})
