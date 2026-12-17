export const ONE = 1_000_000n
export const MAX = (1n << 64n) - 1n
export const VAULT = 'shield_vault_test_v1.aleo'
export const SHARES = 'shield_shares_test_v1.aleo'
export const EMPTY = '0field'
export const min = (a: bigint, b: bigint) => a < b ? a : b
export const positive = (value: bigint) => value > 0n ? value : 0n

export interface Allocation {
  program: string
  address: string
  kind: string
  version: number
  protocol: string
  destination: string
  market: string
  hash: string
  status: number
  assets: bigint
  weight: bigint
  cap: bigint
  liquid: bigint
  pending: bigint
  height: number
  unlock?: number
}
export interface Withdrawal {
  id: string
  shares: bigint
  minimum: bigint
  assets: bigint
  status: 1 | 2 | 3 | 4 | 5
}
export interface State {
  snapshot: bigint
  height: number
  evaluated: number
  ageLimit: number
  paused: boolean
  supply: bigint
  cash: bigint
  reserved: bigint
  buffer: bigint
  queued: bigint
  head: string
  rows: Allocation[]
  balance: bigint
  shares: bigint
  allowance: bigint
  requests: Withdrawal[]
}
export type Action =
  | { type: 'deposit' | 'withdraw_immediate', amount: bigint, output: bigint }
  | { type: 'request_withdraw', amount: bigint, output: bigint, id: string }
  | { type: 'cancel_withdraw', id: string, amount: bigint }
  | { type: 'requeue_withdraw', id: string, output: bigint }
  | { type: 'claim_withdraw', id: string, amount: bigint }
  | { type: 'approve_public', amount: bigint }
export type DemoAction = Action | { type: 'advance' }

export function parse(input: string) {
  if (!/^(?:\d{1,14}(?:\.\d{0,6})?|\.\d{1,6})$/.test(input)) return null
  const [whole, fraction = ''] = input.split('.')
  const n = BigInt(whole) * ONE + BigInt(fraction.padEnd(6, '0'))
  return n <= MAX ? n : null
}

export function format(n: bigint, minDigits = 0) {
  const f = (n % ONE).toString().padStart(6, '0').replace(/0+$/, '').padEnd(minDigits, '0')
  return (n / ONE).toLocaleString('en-US') + (f ? '.' + f : '')
}
export const inputValue = (n: bigint) => format(n).replaceAll(',', '')
export const age = (s: State) => s.evaluated - Math.min(s.height, ...s.rows.map(r => r.height))
export const target = (s: State, r: Allocation) => positive(totals(s).nav - s.buffer) * r.weight / 10_000n
export const bps = (amount: bigint, total: bigint) => total ? amount * 10_000n / total : 0n
export const percent = (value: bigint) => format(value * 10_000n) + '%'

export function totals(s: State) {
  const allocated = s.rows.reduce((sum, r) => sum + r.assets, 0n)
  const cash = s.cash - s.reserved
  return { nav: allocated + cash, cash, allocated, free: positive(cash - s.buffer) }
}

export function price(s: State, side: 'deposit' | 'withdraw', amount: bigint) {
  const { nav } = totals(s)
  if (s.supply === 0n || nav <= 0n) return 0n
  return side === 'deposit' ? amount * s.supply / nav : amount * nav / s.supply
}

export function demo(): State {
  return {
    snapshot: 132n, height: 54_000, evaluated: 54_000, ageLimit: 5, paused: false,
    supply: 100_000n * ONE, cash: 10_000n * ONE, reserved: 0n, buffer: 2_000n * ONE,
    balance: 20_000n * ONE, shares: 24_000n * ONE, allowance: 0n, queued: 0n, head: EMPTY, requests: [],
    rows: ['a', 'b'].map((key, i) => ({
      program: 'shield_stake_' + key + '_test_v1.aleo', address: 'Demo strategy ' + key.toUpperCase(),
      kind: 'staking', version: 1, protocol: 'credits.aleo', destination: 'Validator ' + key.toUpperCase(),
      market: EMPTY, hash: EMPTY, status: 1, assets: (i ? 40_000n : 50_000n) * ONE, weight: 5000n,
      cap: 60_000n * ONE, liquid: 0n, pending: 0n, height: 54_000,
    })),
  }
}

export function keeperStep(s: State) {
  const next = s.requests.find(r => r.id === s.head)
  if (next) {
    const payout = price(s, 'withdraw', next.shares)
    if (!payout || payout < next.minimum) return 'Defer request'
    if (totals(s).cash >= payout) return 'Reserve payout'
  }
  if (s.rows.some(r => r.liquid)) return 'Return to vault'
  if (s.rows.some(r => r.pending)) return 'Advance 360 blocks'
  return next ? 'Start unbonding' : null
}

function settle(s: State) {
  const next = s.requests.find(r => r.id === s.head)
  switch (keeperStep(s)) {
    case 'Defer request':
      next!.status = 2
      break
    case 'Reserve payout': {
      const r = next!
      r.assets = price(s, 'withdraw', r.shares)
      s.reserved += r.assets
      s.supply -= r.shares
      s.queued -= r.shares
      r.status = 3
      break
    }
    case 'Start unbonding': {
      let needed = price(s, 'withdraw', next!.shares) - totals(s).cash + s.buffer
      const drift = (r: Allocation) => r.assets - target(s, r)
      for (const r of [...s.rows].sort((a, b) => Number(drift(b) - drift(a)))) {
        if (!needed || !r.assets) continue
        r.pending = min(needed, r.assets)
        r.unlock = s.height + 360
        needed -= r.pending
      }
      break
    }
    case 'Advance 360 blocks':
      s.height += 359 // The enclosing action advances the first block.
      for (const r of s.rows) {
        // A native unbond that would leave a sub-minimum balance exits the full bond.
        const full = r.pending > 0n && r.assets - r.pending < 10_000n * ONE
        r.liquid = full ? r.assets : r.pending
        if (r.assets > r.liquid) r.assets += 50n * ONE
        delete r.unlock
      }
      break
    case 'Return to vault':
      for (const r of s.rows) {
        s.cash += r.liquid
        r.assets -= r.liquid
        r.pending -= min(r.pending, r.liquid)
        r.liquid = 0n
      }
      break
    default: throw new Error('No withdrawals to settle.')
  }
}

// Only demo mode calls this reducer. Live mode always reloads public mappings.
export function act(previous: State, a: DemoAction): State {
  const s = structuredClone(previous)
  if (a.type !== 'cancel_withdraw' && a.type !== 'claim_withdraw' && (s.paused || age(s) > s.ageLimit))
    throw new Error('Pricing unavailable.')
  if ('amount' in a && (a.amount <= 0n || a.amount > MAX)) throw new Error('Invalid amount.')
  if ('output' in a && (a.output < 0n || a.output > MAX)) throw new Error('Invalid output.')
  s.height++
  switch (a.type) {
    case 'deposit':
      if (a.amount < ONE || a.amount > s.balance || !a.output || a.output !== price(s, 'deposit', a.amount))
        throw new Error('Check the deposit amount and quote.')
      s.balance -= a.amount
      s.cash += a.amount
      s.shares += a.output
      s.supply += a.output
      break
    case 'withdraw_immediate':
      if (a.amount > s.shares || s.head !== EMPTY || !a.output || a.output !== price(s, 'withdraw', a.amount) || a.output > totals(s).free)
        throw new Error('An immediate withdrawal is unavailable.')
      s.shares -= a.amount
      s.supply -= a.amount
      s.balance += a.output
      s.cash -= a.output
      break
    case 'request_withdraw':
      if (a.amount > s.shares || a.id === EMPTY || s.requests.some(r => r.id === a.id))
        throw new Error('Check your shares and request ID.')
      s.shares -= a.amount
      s.queued += a.amount
      s.requests.push({ id: a.id, shares: a.amount, minimum: a.output, assets: 0n, status: 1 })
      break
    case 'advance': settle(s); break
    case 'approve_public': throw new Error('Demo approvals are simulated with withdrawals.')
    default: {
      const r = s.requests.find(r => r.id === a.id)
      if (!r) throw new Error('Unknown request.')
      if (a.type === 'claim_withdraw' && r.status === 3 && r.assets === a.amount) {
        s.balance += r.assets
        s.reserved -= r.assets
        s.cash -= r.assets
        r.status = 4
      } else if (a.type === 'cancel_withdraw' && r.shares === a.amount && (r.status === 1 || r.status === 2)) {
        s.shares += r.shares
        s.queued -= r.shares
        r.status = 5
      } else if (a.type === 'requeue_withdraw' && r.status === 2) {
        r.minimum = a.output
        r.status = 1
        s.requests.splice(s.requests.indexOf(r), 1)
        s.requests.push(r)
      } else throw new Error('Request is no longer eligible.')
    }
  }
  s.head = s.requests.find(r => r.status === 1)?.id ?? EMPTY
  s.evaluated = s.height
  s.snapshot++
  for (const r of s.rows) r.height = s.height
  return s
}
