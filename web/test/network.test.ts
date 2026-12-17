import { expect, it } from 'vitest'
import { fetchState, decode, transaction, STRATEGIES, VAULT_ADDRESS } from '../src/network'
import { totals } from '../src/model'

import { account, config, vault, rows, rpc } from './fixtures'

it('does not round public amounts, discard a funded request or mix in padding', async () => {
  const s = await fetchState(config, account, rpc())
  expect(s.balance).toBe(18446744073709551615n)
  expect(s.allowance).toBe(303n)
  expect(s.rows.length).toBe(2)
  expect(s.requests[0]).toEqual({ id: '8field', shares: 800n, minimum: 799n, assets: 801n, status: 3 })
  expect(totals(s).nav).toBe(100000000000n)
  expect(s.evaluated).toBe(54001)
})
it('fails closed when a report is missing or an asset, program address, row total or target changes', async () => {
  const invalid: Record<string,string>[] = [
    { vault_state: vault.replace('0field', '1field') },
    { vault_state: vault.replace('shield_shares_test_v1', 'other_shares') },
    { allocation_rows: rows().replace(STRATEGIES['shield_stake_a_test_v1.aleo'], account) },
    { allocation_rows: rows().replace('50000000000u128', '70000000000u128') },
    { allocation_rows: rows().replace('49000000000u128', '49000000001u128') },
    { allocation_rows: '[]' },
  ]
  for (const bad of invalid) await expect(fetchState(config, undefined, rpc(bad))).rejects.toThrow()
})
it('rejects a publication that changed in the middle of a read', async () => {
  let first = true
  await expect(fetchState(config, undefined, async url => {
    const useOld = first
    if (url.includes('vault_state')) first = false
    return rpc(useOld ? {} : { vault_state: vault.replace('132u64', '133u64') })(url)
  })).rejects.toThrow(/changed/)
})
it('rejects duplicate fields and unexpected plaintext syntax', () => {
  for (const raw of ["{a: 1u8, a: 2u8}", '1u64 trailing', '{a: [0u8})', '[unknown]()']) expect(() => decode(raw)).toThrow()
})
it('uses direct vault calls and exact typed inputs for all depositor operations', () => {
  expect(transaction({ type: 'deposit', amount: 1000000n, output: 995000n })).toMatchObject({
    program: 'shield_vault_test_v1.aleo', function: 'deposit_min', inputs: ['1000000u128', '994901u128'], privateFee: false,
  })
  expect(transaction({ type: 'approve_public', amount: 50n })).toMatchObject({
    program: 'shield_shares_test_v1.aleo', function: 'approve_public', inputs: [VAULT_ADDRESS, '50u128'],
  })
  expect(transaction({ type: 'request_withdraw', id: '92field', amount: 50n, output: 49n }).inputs).toEqual(['50u128', '49u128', '92field'])
  expect(transaction({ type: 'cancel_withdraw', id: '92field', amount: 50n }).inputs).toEqual(['92field', '50u128'])
  expect(transaction({ type: 'claim_withdraw', id: '92field', amount: 51n }).inputs).toEqual(['92field', '51u128'])
  expect(transaction({ type: 'requeue_withdraw', id: '92field', output: 45n }).inputs).toEqual(['92field', '45u128'])
})
