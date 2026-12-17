/// <reference types="node" />
// Pass a complete API base including network. Print a proposal only.
// Example: npm run keeper -- http://127.0.0.1:3030/testnet
import { EMPTY, VAULT } from '../src/model'
import { decode, fetchState, VAULT_ADDRESS } from '../src/network'
import { planAction, type Stake } from '../src/keeper'

const api = (process.argv[2] ?? '').replace(/\/$/, '')
if (!api) throw Error('Provide an Aleo API URL ending in /testnet or /mainnet.')
const url = new URL(api)
if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname)))
  throw Error('Only HTTPS or local loopback APIs are supported.')
const network = url.pathname.split('/').at(-1)
if (network !== 'testnet' && network !== 'mainnet') throw Error('Expected /testnet or /mainnet.')
const config = { api, network, ageLimit: 5 } as const
const s = await fetchState(config)
async function read(path: string, post = false) {
  const res = await fetch(api + '/program/' + path, { redirect: 'error', signal: AbortSignal.timeout(15000),
    ...(post ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '[]' } : {}) })
  if (!res.ok) throw Error('Could not read ' + path)
  const data = await res.json()
  return post ? data[0] : data
}
function struct(value: unknown) {
  const x = decode(String(value))
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw Error('Expected an Aleo struct.')
  return x
}
function uint(value: unknown, type = 'u128') {
  const raw = String(value)
  if (!new RegExp('^[0-9]{1,39}' + type + '$').test(raw)) throw Error('Invalid amount in public state.')
  return BigInt(raw.slice(0, -type.length))
}
const stakes = await Promise.all(s.rows.map(async (r): Promise<Stake> => {
  const [details, live, validatorExit] = await Promise.all([
    read(r.program + '/view/get_staking_details', true), read(r.program + '/view/get_live_state', true),
    read('credits.aleo/mapping/unbonding/' + r.destination),
  ])
  const d = struct(details), v = struct(live)
  const bonded = uint(d.bonded), unbonding = uint(d.unbonding), liquid = uint(v.liquid_assets)
  if (d.validator !== r.destination || bonded + unbonding + liquid !== uint(v.total_assets))
    throw Error('Holdings changed. Query a fresh block.')
  return { ...r, bonded, unbonding, liquid, assets: uint(v.total_assets), pending: uint(v.pending_withdrawal),
    unlock: Number(uint(d.unlock_height, 'u32')), open: d.is_open === 'true',
    eligible: d.in_committee === 'true' && uint(d.commission, 'u8') < 100n && validatorExit === null }
}))
s.cash = uint(await read('credits.aleo/mapping/account/' + VAULT_ADDRESS) ?? '0u64', 'u64')
if (s.head !== EMPTY) {
  const req = struct(await read(VAULT + '/mapping/withdrawals/' + s.head))
  if (req.status !== '1u8') throw Error('Head is no longer queued.')
  s.requests = [{ id: s.head, shares: uint(req.shares), minimum: uint(req.min_assets), status: 1, assets: 0n }]
}
const end = struct(await read(VAULT + '/mapping/vault_state/true'))
if (uint(end.snapshot_id, 'u64') !== s.snapshot) throw Error('Snapshot changed during the read. Retry.')
console.log(JSON.stringify({ snapshot: s.snapshot.toString(), height: s.evaluated, proposal: planAction(s, stakes) }, null, 2))
