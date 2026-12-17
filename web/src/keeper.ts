import { EMPTY, MAX, min, ONE, positive, price, target, totals, VAULT, type Allocation, type State } from './model'

export interface Stake extends Allocation {
  bonded: bigint
  unbonding: bigint
  eligible: boolean
  open: boolean
}
const id = (r: Stake) => "'" + r.program.replace(/\.aleo$/, '') + "'"
const u128 = (amount: bigint) => amount + 'u128'
const vaultCall = (method: string, ...inputs: string[]) => ({ program: VAULT, function: method, inputs })

// Suggest one permissionless call. No key or signing interface is involved.
// The vault checks the queue, price, eligible destinations and amounts again.
export function planAction(published: State, rows: Stake[]) {
  const s = { ...published, rows }
  const { cash, free } = totals(s)
  const req = s.requests.find(r => r.id === s.head)
  if (s.head !== EMPTY && (!req || req.status !== 1)) throw Error('Queue changed during the read.')
  const payout = req ? price(s, 'withdraw', req.shares) : 0n
  if (!s.paused && req) {
    if (payout < req.minimum || !payout || payout > MAX) return vaultCall('defer_withdraw', req.id)
    if (payout <= cash) return vaultCall('fund_withdrawal', req.id, u128(req.shares))
  }
  for (const r of rows) {
    if (r.liquid) return vaultCall('collect', id(r), u128(r.liquid))
    if (r.unbonding && r.unlock && r.unlock <= s.evaluated) {
      return { program: 'credits.aleo', function: 'claim_unbond_public', inputs: [r.address] }
    }
  }
  if (s.paused) return null
  const available = rows.filter(r => !r.pending && !r.unbonding && r.bonded > 0n)
  if (req) {
    const incoming = rows.reduce((n, r) => n + r.unbonding, 0n)
    if (payout <= cash + incoming || !available.length) return null
    const score = (r: Stake) => positive(r.assets - target(s, r))
    const r = available.reduce((a, b) => score(a) >= score(b) ? a : b)
    const amount = min(payout - cash - incoming + s.buffer, r.bonded)
    return vaultCall('start_unbond', id(r), req.id, u128(amount))
  }
  const retired = available.find(r => r.status === 3)
  if (retired) return vaultCall('exit_retired', id(retired), u128(retired.bonded))
  const deficit = (r: Stake) => positive(min(r.cap, target(s, r)) - r.assets)
  const candidates = rows.filter(r => r.status === 1 && r.eligible && (r.bonded || r.open) &&
    !r.unbonding && !r.pending && min(free, deficit(r)) >= (r.bonded ? ONE : 10_000n * ONE))
  if (!candidates.length) return null
  const r = candidates.reduce((a, b) => deficit(a) >= deficit(b) ? a : b)
  // Rewards can shrink the deficit while the transaction is being proved.
  // Leave 1 ALEO of room on existing bonds. Initial bonds earn nothing yet.
  const amount = min(free, deficit(r) - (r.bonded ? ONE : 0n))
  if (amount < ONE) return null
  return vaultCall('allocate', id(r), r.destination, u128(amount))
}
