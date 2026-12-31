import type { Identity } from '../access'
import { allowed, HttpError } from '../authz'
import type { ConsoleDb } from '../db'
import { installation } from '../installation'
import type { AccountsDirectory } from '../keycloak'

type Discovery =
  | { state: 'unavailable' | 'ambiguous' | 'incomplete' }
  | { state: 'unlinked'; account: string }
  | {
      state: 'linked'
      account: string
      customer: string
      contract: string
      topups: number
    }

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/

// Internal discovery only. Supply the authenticated owner and the active
// runner's uncached system DB. Account RLS would hide collisions. Never
// serialize provider IDs to a client or use this as spending authority.
// A missing local link does not rule out an existing provider customer.
export async function discoverPayer(
  directory: AccountsDirectory,
  owner: Identity,
  account: string,
  systemDb: ConsoleDb
): Promise<Discovery> {
  if (
    !/^c[0-9a-hjkmnp-tv-z]{5}$/.test(account) ||
    account === installation.excludedPayer
  )
    throw new HttpError(404, 'not found')
  // roleOf may repair membership. Discovery must never create an owner.
  if (
    !owner.uid ||
    !allowed('owner', 'billing.manage') ||
    (await directory.inGroup(account, owner.uid, 'owners')) !== true
  )
    throw new HttpError(404, 'not found')
  try {
    // One statement so the link, reverse uniqueness and prior attempts
    // come from the same snapshot even during a concurrent checkout.
    const row = await systemDb
      .prepare(
        `SELECT a.account_id, a.metronome_customer_id AS customer,
                a.metronome_contract_id AS contract, t.topups,
                (SELECT COUNT(*) FROM credit_accounts other
                  WHERE other.account_id <> a.account_id AND (
                    lower(trim(other.metronome_customer_id)) = lower(trim(a.metronome_customer_id))
                    OR lower(trim(other.metronome_contract_id)) = lower(trim(a.metronome_contract_id))
                  )) AS conflicts
           FROM (SELECT COUNT(*) AS topups FROM credit_topups WHERE account_id = ?) t
           LEFT JOIN credit_accounts a ON a.account_id = ?`
      )
      .bind(account, account)
      .first<{
        account_id: string | null
        customer: string | null
        contract: string | null
        topups: number
        conflicts: number
      }>()
    if (!row || !Number.isSafeInteger(row.topups) || row.topups < 0)
      return { state: 'unavailable' }
    if (row.conflicts !== 0) return { state: 'ambiguous' }
    if (
      row.account_id === null &&
      row.customer === null &&
      row.contract === null &&
      row.topups === 0
    )
      return { state: 'unlinked', account }
    const { customer, contract, topups } = row
    if (
      row.account_id !== account ||
      typeof customer !== 'string' ||
      typeof contract !== 'string' ||
      !uuid.test(customer) ||
      !uuid.test(contract) ||
      customer === contract
    )
      return { state: 'incomplete' }
    return { state: 'linked', account, customer, contract, topups }
  } catch {
    return { state: 'unavailable' }
  }
}
