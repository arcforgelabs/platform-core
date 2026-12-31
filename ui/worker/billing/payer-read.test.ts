import { convertV4MiniflareOptions, Miniflare } from 'miniflare'
import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { consoleData } from '../data'
import { installation } from '../installation'
import type { AccountsDirectory } from '../keycloak'
import { discoverPayer } from './payer-read'

it('checks live ownership and refuses conflicting or incomplete links on the active store', async () => {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      cf: false,
      workers: [
        {
          name: 'payer',
          modules: true,
          script: 'export default {fetch(){return new Response("")}}',
          d1Databases: { DB: 'payer' },
        },
      ],
    })
  )
  try {
    const raw = (await mf.getD1Database('DB', 'payer')) as unknown as D1Database
    const sql = readFileSync(
      import.meta.dirname + '/../migrations/0004_credit_topups.sql',
      'utf8'
    )
    const db = consoleData({ CHECKOUT_DB: raw })!.system()
    for (const query of sql
      .replace(/^--.*$/gm, '')
      .split(';')
      .filter((s) => s.trim()))
      await raw.prepare(query).run()

    const account = 'c00001'
    const owner = { uid: 'fixture', name: '', email: '', orgs: [account] }
    const inGroup = vi.fn<AccountsDirectory['inGroup']>()
    const dir = { inGroup } as unknown as AccountsDirectory
    const prepare = vi.fn((sql: string) => db.prepare(sql))
    const read = () =>
      discoverPayer(dir, owner, account, { prepare, batch: db.batch })
    await expect(
      discoverPayer(dir, { ...owner, uid: '' }, account, db)
    ).rejects.toMatchObject({ status: 404 })
    expect(inGroup).not.toHaveBeenCalled()
    inGroup.mockResolvedValue(false)
    await expect(read()).rejects.toMatchObject({ status: 404 })
    await expect(
      discoverPayer(dir, owner, installation.excludedPayer, db)
    ).rejects.toMatchObject({ status: 404 })
    expect(prepare).not.toHaveBeenCalled()
    inGroup.mockResolvedValue(true)
    expect(await read()).toEqual({ state: 'unlinked', account })
    expect(inGroup).toHaveBeenLastCalledWith(account, owner.uid, 'owners')
    await db
      .prepare(
        "INSERT INTO credit_topups(id,account_id,created_by,sku,price_id,price_cents,commit_cents,created_at) VALUES ('t',?,'owner','test','test',500,500,1)"
      )
      .bind(account)
      .run()
    expect(await read()).toEqual({ state: 'incomplete' })
    const customer = 'aaaaaaaa-0000-4000-8000-000000000001'
    const contract = 'bbbbbbbb-0000-4000-8000-000000000002'
    const insert = (id: string, c: string, k: string | null) =>
      db
        .prepare(
          'INSERT INTO credit_accounts(account_id,metronome_customer_id,metronome_contract_id) VALUES (?,?,?)'
        )
        .bind(id, c, k)
        .run()
    await insert(account, customer, null)
    expect(await read()).toEqual({ state: 'incomplete' })
    await db
      .prepare(
        'UPDATE credit_accounts SET metronome_contract_id=? WHERE account_id=?'
      )
      .bind(contract, account)
      .run()
    const linked = { state: 'linked', account, customer, contract, topups: 1 }
    expect(await read()).toEqual(linked)
    await insert('c00002', customer.toUpperCase(), null)
    expect(await read()).toEqual({ state: 'ambiguous' })
    await db
      .prepare(
        "UPDATE credit_accounts SET metronome_customer_id='other',metronome_contract_id=? WHERE account_id='c00002'"
      )
      .bind(contract)
      .run()
    expect(await read()).toEqual({ state: 'ambiguous' })
    prepare.mockImplementationOnce(() => {
      throw Error('private detail')
    })
    expect(await read()).toEqual({ state: 'unavailable' })
  } finally {
    await mf.dispose()
  }
}, 30000)
