import { describe, expect, it } from 'vitest'
import { act, age, demo, format, parse, price, totals, type State } from '../src/model'

const one = 1_000_000n
const queue = (s: State, shares = 18_000n * one) => act(s, { type: 'request_withdraw', amount: shares, output: shares, id: '1field' })
const advance = (s: State) => act(s, { type: 'advance' })

describe('Public ALEO and shALEO', () => {
  it('preserves microcredits beyond Number precision and rejects excess digits, signs and overflow', () => {
    expect(parse('18446744073709.551615')).toBe(18446744073709551615n)
    expect(format(18446744073709551615n)).toBe('18,446,744,073,709.551615')
    for (const value of ['18446744073709.551616', '-1', '1e3', '.1234567', '1,000', '1.0.0', '']) expect(parse(value)).toBeNull()
    expect(parse('.000001')).toBe(1n)
  })

  it('rounds exact quotes down and rejects a stale quote or a deposit below the minimum', () => {
    const s = demo()
    s.cash += 100n * one
    expect(price(s, 'deposit', one)).toBe(999000n)
    expect(price(s, 'withdraw', one)).toBe(1_001_000n)
    expect(() => act(s, { type: 'deposit', amount: one, output: one })).toThrow()
    expect(() => act(s, { type: 'deposit', amount: one - 1n, output: 999000n })).toThrow()
    const after = act(s, { type: 'deposit', amount: one, output: 999000n })
    expect(after.shares - s.shares).toBe(999000n)
    expect(s.balance - after.balance).toBe(one)
    expect(totals(after).nav).toBe(100_101n * one)
  })

  it('protects the operating buffer and older requests from instant exits', () => {
    const s = demo()
    const withdraw = { type: 'withdraw_immediate', amount: 8_000n * one, output: 8_000n * one } as const
    const paid = act(s, withdraw)
    expect(totals(paid).free).toBe(0n)
    expect(paid.balance).toBe(s.balance + 8_000n * one)
    expect(() => act(paid, { ...withdraw, amount: one, output: one })).toThrow()
    expect(() => act(queue(s, one), withdraw)).toThrow()
  })

  it('settles the worked example without double-counting unbonding, cash or reservations', () => {
    const before = demo()
    const requested = queue(before)
    expect(requested.shares).toBe(before.shares - 18_000n * one)
    expect(requested.supply).toBe(before.supply)
    const pending = advance(requested)
    expect(pending.rows[0].pending).toBe(10_000n * one)
    expect(totals(pending).nav).toBe(100_000n * one)
    const matured = advance(pending)
    expect(matured.rows[0].liquid).toBe(10_000n * one)
    expect(totals(matured).nav).toBe(100_100n * one)
    const returned = advance(matured)
    expect(returned.cash).toBe(20_000n * one)
    const funded = advance(returned)
    expect(funded.supply).toBe(82_000n * one)
    expect(funded.reserved).toBe(18_018n * one)
    expect(totals(funded).nav).toBe(82_082n * one)
    funded.paused = true
    expect(() => act(funded, { type: 'cancel_withdraw', id: '1field', amount: 18_000n * one })).toThrow()
    const claim = { type: 'claim_withdraw', id: '1field', amount: 18_018n * one } as const
    const paid = act(funded, claim)
    expect(paid.cash).toBe(1_982n * one)
    expect(paid.balance).toBe(before.balance + 18_018n * one)
    expect(totals(paid).nav).toBe(totals(funded).nav)
    expect(() => act(paid, claim)).toThrow()
  })

  it('keeps a cancelled unbond in flight and returns escrow exactly once', () => {
    const s = demo()
    const unbonding = advance(queue(s))
    const cancel = { type: 'cancel_withdraw', id: '1field', amount: 18_000n * one } as const
    const cancelled = act(unbonding, cancel)
    expect(cancelled.shares).toBe(s.shares)
    expect(cancelled.rows[0].pending).toBe(10_000n * one)
    expect(() => act(cancelled, cancel)).toThrow()
    expect(advance(advance(cancelled)).cash).toBe(20_000n * one)
  })

  it('moves a below-minimum request out of the queue and requeues at the tail', () => {
    let s = act(demo(), { type: 'request_withdraw', amount: one, output: 2n * one, id: '2field' })
    s = advance(queue(s, one))
    expect(s.head).toBe('1field')
    expect(s.requests.find(r => r.id === '2field')?.status).toBe(2)
    s = act(s, { type: 'requeue_withdraw', id: '2field', output: one })
    expect(s.head).toBe('1field')
    expect(advance(s).head).toBe('2field')
  })

  it('takes freshness from the oldest report and preserves funded claims on pause', () => {
    const s = demo()
    s.rows[1].height = s.height - 6
    expect(age(s)).toBe(6)
    expect(() => act(s, { type: 'deposit', amount: one, output: one })).toThrow()
  })
})
