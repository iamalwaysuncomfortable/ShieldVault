import type { TransactionOptions } from '@provablehq/aleo-types'
import { bps, EMPTY, SHARES, target, totals, VAULT, type Action, type Allocation, type State, type Withdrawal } from './model'

export const VAULT_ADDRESS = 'aleo1epp9jxvg4cacshlsdma8jcmsx3rv3v4a4h5pv7h8087tuvjhwu9sew8lx2'
export const STRATEGIES: Record<string, string> = {
  'shield_stake_a_test_v1.aleo': 'aleo1ud9g53w093mzv446kwdn93l72qjg2pvmnckddyg4gkvsv3c8h58q67akx3',
  'shield_stake_b_test_v1.aleo': 'aleo1nk9qhsaaygwusa0grfxwtfrd7tlwqyxdlfad62ch8wyynvf7rgxqdk2gdl',
}
export interface Config {
  api: string
  network: 'testnet' | 'mainnet'
  ageLimit: number
}
export function configuration(env: ImportMetaEnv): Config | undefined {
  const network = env.VITE_ALEO_NETWORK
  if (!network || network === 'demo') return
  if (network !== 'testnet' && network !== 'mainnet') throw new Error('Unknown Aleo network.')
  const base = new URL(env.VITE_ALEO_API || 'https://edge.provable.com/api/v2')
  if (base.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(base.hostname))
    throw new Error('Use HTTPS for the public API.')
  const ageLimit = Number(env.VITE_MAX_AGE_BLOCKS ?? 5)
  if (!Number.isSafeInteger(ageLimit) || ageLimit < 0) throw new Error('Invalid snapshot age limit.')
  return { network, ageLimit, api: base.href.replace(/\/$/, '') + '/' + network }
}

function check(condition: unknown, message = 'Invalid vault data.'): asserts condition {
  if (!condition) throw new Error(message)
}

// Parse only the public Leo plaintext subset returned by the mappings. Keep
// numerals as strings until the ABI type, width and application bounds are known.
type Plain = string | Plain[] | Fields
interface Fields { [key: string]: Plain }
export function decode(raw: string): Plain {
  const token = /\s*([\[\]{},:]|'[A-Za-z]\w*'|\w+)/y
  let offset = 0
  function eat() {
    token.lastIndex = offset
    const m = token.exec(raw)
    check(m, 'Invalid Leo plaintext.')
    offset = token.lastIndex
    return m[1]
  }
  function value(word: string, depth: number): Plain {
    check(depth < 8)
    if (word === '[' || word === '{') {
      const items: Plain[] = []
      const fields: Fields = Object.create(null)
      const end = word === '[' ? ']' : '}'
      let first = eat()
      while (first !== end) {
        if (word === '[') items.push(value(first, depth + 1))
        else {
          check(/^[a-z_]\w*$/i.test(first) && !(first in fields) && eat() === ':')
          fields[first] = value(eat(), depth + 1)
        }
        const after = eat()
        if (after === end) break
        check(after === ',')
        first = eat()
      }
      return word === '[' ? items : fields
    }
    check(/^(?:\w+|'[A-Za-z]\w*')$/.test(word))
    return word
  }
  const out = value(eat(), 0)
  check(!raw.slice(offset).trim())
  return out
}

function fields(x: Plain): Fields {
  check(x && typeof x === 'object' && !Array.isArray(x))
  return x
}
function literal(x: Plain, pattern: RegExp): string {
  check(typeof x === 'string' && pattern.test(x))
  return x
}
const address = (x: Plain) => literal(x, /^aleo1[a-z0-9]{58}$/)
const field = (x: Plain) => literal(x, /^\d{1,77}field$/)
const identifier = (x: Plain) => literal(x, /^'[A-Za-z]\w{0,30}'$/).slice(1, -1)
function uint(x: Plain, width = 128) {
  const suffix = 'u' + width
  const n = BigInt(literal(x, new RegExp('^\\d{1,39}' + suffix + '$')).slice(0, -suffix.length))
  check(n < (1n << BigInt(width)))
  return n
}
const small = (x: Plain, width = 32) => Number(uint(x, width))
function row(x: Plain): Allocation {
  const f = fields(x)
  const m = fields(f.metadata)
  const program = identifier(m.program_name) + '.aleo'
  const programAddress = address(m.program_address)
  check(STRATEGIES[program] === programAddress, 'Unexpected strategy identity.')
  const status = small(f.status, 8)
  check([1, 2, 3].includes(status))
  return {
    program, address: programAddress, status, kind: identifier(m.kind), version: small(m.version, 16),
    protocol: identifier(m.protocol) + '.aleo', destination: address(m.destination),
    market: field(m.market_id), hash: field(m.metadata_hash), assets: uint(f.allocated_assets),
    weight: uint(f.target_weight_bps, 16), cap: uint(f.cap_assets), liquid: uint(f.liquid_assets),
    pending: uint(f.pending_withdrawal), height: small(f.valuation_height),
  }
}

type Read = (program: string, mapping: string, key: string, missing?: string) => Promise<Plain>
async function history(read: Read, account: string) {
  const requests: Withdrawal[] = []
  const seen = new Set<string>()
  let id = field(await read(VAULT, 'latest_request', account, EMPTY))
  while (id !== EMPTY) {
    check(!seen.has(id), 'Invalid request history.')
    seen.add(id)
    const f = fields(await read(VAULT, 'withdrawals', id))
    const status = small(f.status, 8)
    check(address(f.depositor) === account && status >= 1 && status <= 5)
    requests.push({ id, status: status as Withdrawal['status'], shares: uint(f.shares), minimum: uint(f.min_assets), assets: uint(f.assets) })
    id = field(f.previous_id)
  }
  return requests
}

export async function fetchState(config: Config, account?: string, get: (url: string) => Promise<Response> =
  url => fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(15_000) })): Promise<State> {
  async function json(path: string) {
    const response = await get(config.api + '/' + path)
    check(response.ok, 'Aleo read failed (' + response.status + ').')
    return response.json()
  }
  const read: Read = async (program, mapping, key, missing) => {
    const raw = await json('program/' + program + '/mapping/' + mapping + '/' + encodeURIComponent(key))
    if (raw === null && missing) return missing
    check(typeof raw === 'string', 'Missing ' + mapping + ' report.')
    return decode(raw)
  }
  if (account) address(account)
  const [balance, shares, allowance, requests] = account ? await Promise.all([
    read('credits.aleo', 'account', account, '0u64'),
    read(SHARES, 'balances', account, '0u128'),
    read(SHARES, 'allowances', '{ account: ' + account + ', spender: ' + VAULT_ADDRESS + ' }', '0u128'),
    history(read, account),
  ]) : ['0u64', '0u128', '0u128', [] as Withdrawal[]] as const
  const vault = async () => fields(await read(VAULT, 'vault_state', 'true'))
  const before = await vault()
  const [raw, head] = await Promise.all([
    read(VAULT, 'allocation_rows', 'true'), read(VAULT, 'queue_head', 'true', EMPTY),
  ])
  const v = await vault()
  check(before.snapshot_id === v.snapshot_id, 'Snapshot changed during the read. Refresh to try again.')
  check(field(v.asset_id) === EMPTY && identifier(v.share_program) + '.aleo' === SHARES, 'Unexpected vault asset or shares.')
  const n = small(v.strategy_count, 8)
  check(Array.isArray(raw) && raw.length === 4 && n === Object.keys(STRATEGIES).length)
  const rows = raw.slice(0, n).map(row)
  check(new Set(rows.map(r => r.program)).size === n)
  const evaluated = Number(await json('block/height/latest'))
  const s: State = {
    snapshot: uint(v.snapshot_id, 64), height: small(v.snapshot_height), evaluated, ageLimit: config.ageLimit,
    paused: literal(v.pricing_paused, /^(true|false)$/) === 'true', supply: uint(v.share_supply),
    cash: uint(v.vault_cash), reserved: uint(v.reserved_payouts), buffer: uint(v.operating_buffer),
    queued: uint(v.queued_shares), head: field(head), rows, requests, balance: uint(balance, 64),
    shares: uint(shares), allowance: uint(allowance),
  }
  const t = totals(s)
  check(Number.isSafeInteger(evaluated) && evaluated >= s.height && s.cash >= s.reserved)
  check(t.nav === uint(v.net_assets) && t.free === uint(v.free_cash) && t.allocated === uint(v.total_allocated))
  check(rows.reduce((sum, r) => sum + r.weight, 0n) <= 10_000n)
  rows.forEach((r, i) => {
    const f = fields(raw[i])
    check(r.liquid <= r.assets && r.pending <= r.assets && r.height <= s.height)
    check(target(s, r) === uint(f.target_assets) && bps(r.assets, t.nav) === uint(f.allocation_bps, 16))
  })
  return s
}

// Round up to keep the maximum loss at one basis point, even on tiny quotes.
export const minimumShares = (quote: bigint) => quote - quote / 10_000n

export type LiveAction = Action | { type: 'refresh' }
export function transaction(a: LiveAction): TransactionOptions {
  const u = (n: bigint) => n + 'u128'
  let inputs: string[]
  switch (a.type) {
    case 'deposit': inputs = [u(a.amount), u(minimumShares(a.output))]; break
    case 'withdraw_immediate': inputs = [u(a.amount), u(a.output)]; break
    case 'request_withdraw': inputs = [u(a.amount), u(a.output), a.id]; break
    case 'requeue_withdraw': inputs = [a.id, u(a.output)]; break
    case 'claim_withdraw': case 'cancel_withdraw': inputs = [a.id, u(a.amount)]; break
    case 'approve_public': inputs = [VAULT_ADDRESS, u(a.amount)]; break
    case 'refresh': inputs = []; break
  }
  const method = a.type === 'deposit' ? 'deposit_min' : a.type === 'withdraw_immediate' ? 'withdraw_at_most' : a.type
  return { program: a.type === 'approve_public' ? SHARES : VAULT, function: method, inputs, privateFee: false }
}
