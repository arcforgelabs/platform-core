import { installationValues } from './installation-values'

// These fixed identifiers also occur in historical SQL and invitation text.
// Check the alphabet before building either. Never resolve them from requests.
export function validateInstallation(values: typeof installationValues) {
  const accounts = [
    values.staffAccount,
    values.excludedPayer,
    values.devAccount,
    values.trialAccount,
    values.diagnosticsBox,
  ]
  const billing = [
    values.sandboxCreditType,
    values.sandboxCreditProduct,
    values.sandboxRateCard,
  ]
  if (
    accounts.some(
      (id) => typeof id !== 'string' || !/^c[0-9a-hjkmnp-tv-z]{5}$/.test(id)
    ) ||
    billing.some(
      (id) =>
        typeof id !== 'string' ||
        !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)
    ) ||
    new Set(accounts).size !== accounts.length ||
    new Set(billing).size !== billing.length
  )
    throw new Error('Invalid Console installation identifiers')
  return Object.freeze({ ...values })
}

export const installation = validateInstallation(installationValues)
