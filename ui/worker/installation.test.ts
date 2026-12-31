import { expect, it } from 'vitest'
import { installation, validateInstallation } from './installation'

it('keeps identifiers fixed and refuses malformed or overlapping targets', () => {
  expect(Object.isFrozen(installation)).toBe(true)
  for (const change of [
    { staffAccount: installation.trialAccount },
    { diagnosticsBox: 'c1234.' },
    { diagnosticsBox: "c1234'" },
    { trialAccount: 'c12345\n' },
    { devAccount: '' },
    { sandboxCreditProduct: installation.sandboxCreditType },
    { sandboxRateCard: 'not-a-card' },
  ]) {
    expect(() => validateInstallation({ ...installation, ...change })).toThrow(
      'Invalid Console installation identifiers'
    )
  }
})
