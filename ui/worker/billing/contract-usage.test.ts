import { it, expect } from 'vitest'
import type { ConsoleDb } from '../db'
import { contractUsage, type UsageReader } from './contract-usage'

const db = {
  prepare: () => ({
    bind: () => ({
      first: async () => ({
        metronome_customer_id: 'customer',
        metronome_contract_id: 'contract',
      }),
    }),
  }),
} as unknown as ConsoleDb
const receipt = {
  contract: 'contract',
  event: {
    transaction_id: 'one',
    customer_id: 'customer',
    event_type: 'shared_aud_usage',
    timestamp: '2026-12-01T00:00:00Z',
    properties: { service: 'ai', amount_aud_1e8: '15000' },
  },
  pending: false,
  meter: 'tokens',
  quantity: 13,
} as const
const read = (reader: UsageReader) =>
  contractUsage(db, 'c7k2mq', Date.UTC(2026, 11, 1), '7', reader)
it('sums shared AUD debits separately from measured usage', async () => {
  const page = await read(async (scope) => {
    expect(scope).toEqual({
      customer: 'customer',
      contract: 'contract',
      account: 'c7k2mq',
      start: '2026-11-25',
      end: '2026-12-01',
    })
    return [
      receipt,
      { ...receipt, event: { ...receipt.event, transaction_id: 'two' } },
      {
        ...receipt,
        meter: 'access_seat',
        quantity: 1,
        event: {
          ...receipt.event,
          transaction_id: 'three',
          properties: { service: 'access', amount_aud_1e8: '100000000' },
        },
      },
    ]
  })
  expect(page.days[0]).toMatchObject({
    tokensMinor: 0.03,
    tokenUnits: 26,
    accessMinor: 100,
    computersMinor: null,
    backupsMinor: null,
  })
})
it('rejects duplicate transactions, mismatched payers, dates and meters', async () => {
  await expect(read(async () => [receipt, receipt])).rejects.toThrow()
  for (const bad of [
    { ...receipt, contract: 'other' },
    { ...receipt, meter: 'vultr_hour' as const },
    { ...receipt, event: { ...receipt.event, customer_id: 'other' } },
    {
      ...receipt,
      event: { ...receipt.event, timestamp: '2026-11-01T00:00:00Z' },
    },
  ]) {
    await expect(read(async () => [bad])).rejects.toThrow()
  }
})

it('keeps contract charges without reporting partial quantities', async () => {
  const page = await read(async () => [
    receipt,
    {
      contract: receipt.contract,
      pending: true,
      event: { ...receipt.event, transaction_id: 'missing' },
    },
    {
      contract: receipt.contract,
      pending: false,
      event: {
        ...receipt.event,
        transaction_id: 'compute',
        properties: { service: 'compute', amount_aud_1e8: '100000000' },
      },
    },
  ])
  expect(page.days[0]).toMatchObject({
    tokensMinor: 0.03,
    tokenUnits: null,
    computersMinor: 100,
    pending: true,
    meters: [],
  })
})
