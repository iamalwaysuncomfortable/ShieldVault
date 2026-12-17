import { expect, it } from 'vitest'
import { demo, ONE, type State } from '../src/model'
import { planAction, type Stake } from '../src/keeper'

function snapshot() {
  const s = demo()
  const stakes: Stake[] = s.rows.map(row => ({
    ...row, bonded: row.assets, unbonding: 0n, open: true, eligible: true,
  }))
  return { s, stakes }
}
function queue(s: State, amount = 18_000n) {
  s.head = '1field'
  s.requests = [{ id: s.head, status: 1, shares: amount * ONE, minimum: 0n, assets: 0n }]
}

it('fills an eligible deficit and excludes the buffer', () => {
  const { s, stakes } = snapshot()
  expect(planAction(s, stakes)?.inputs).toEqual(["'shield_stake_b_test_v1'", 'Validator B', '8000000000u128'])
  stakes[1].eligible = false
  expect(planAction(s, stakes)).toBeNull()
})

it('allows for rewards between a staking quote and settlement at the cap', () => {
  const { s, stakes } = snapshot()
  s.cash = 23_000n * ONE
  const [a, b] = stakes
  b.assets = b.bonded = a.assets
  const proposal = planAction(s, stakes)!
  expect(proposal.function).toBe('allocate')
  const amount = BigInt(proposal.inputs[2].replace(/u128$/, ''))
  expect(amount).toBe(a.cap - a.assets - ONE)
  expect(a.assets + 242n + amount).toBeLessThanOrEqual(a.cap)

  // A top-up must still meet the native minimum after reserving headroom.
  for (const r of stakes) r.assets = r.bonded = r.cap - ONE
  expect(planAction(s, stakes)).toBeNull()
})

it('uses the full minimum for an initial bond with no rewards yet', () => {
  const { s, stakes } = snapshot()
  s.cash = 22_000n * ONE
  for (const r of stakes) r.assets = r.bonded = 0n
  expect(planAction(s, stakes)?.inputs[2]).toBe('10000000000u128')
})

it('prioritizes the oldest request, then recovers a mature native release only once', () => {
  const { s, stakes } = snapshot()
  queue(s)
  expect(planAction(s, stakes)?.inputs).toEqual(["'shield_stake_a_test_v1'", '1field', '10000000000u128'])
  const a = stakes[0]
  a.unbonding = a.pending = 10_000n * ONE
  a.bonded -= a.unbonding
  a.unlock = s.evaluated + 360
  expect(planAction(s, stakes)).toBeNull()
  s.evaluated += 360
  expect(planAction(s, stakes)).toMatchObject({ program: 'credits.aleo', function: 'claim_unbond_public', inputs: [a.address] })
  a.liquid = a.unbonding
  a.unbonding = 0n
  expect(planAction(s, stakes)?.function).toBe('collect')
  s.cash += a.liquid
  a.assets -= a.liquid
  a.liquid = a.pending = 0n
  expect(planAction(s, stakes)?.function).toBe('fund_withdrawal')
})

it('defers an unattainable minimum, honors pauses, and exits retired stake', () => {
  const { s, stakes } = snapshot()
  stakes[0].status = 3
  expect(planAction(s, stakes)?.function).toBe('exit_retired')
  queue(s)
  s.requests[0].minimum = 20_000n * ONE
  expect(planAction(s, stakes)?.function).toBe('defer_withdraw')
  s.paused = true
  expect(planAction(s, stakes)).toBeNull()
})
