import { STRATEGIES, VAULT_ADDRESS } from '../src/network'

export const account = 'aleo1' + 'r'.repeat(58)
export const vault = `{snapshot_id: 132u64, snapshot_height: 54000u32, asset_id: 0field,
  share_program: 'shield_shares_test_v1', share_supply: 100000000000u128, net_assets: 100000000000u128,
  total_allocated: 90000000000u128, vault_cash: 10000000000u128, reserved_payouts: 0u128,
  operating_buffer: 2000000000u128, free_cash: 8000000000u128, queued_shares: 0u128,
  strategy_count: 2u8, pricing_paused: false}`
export function rows() {
  const active = Object.entries(STRATEGIES).map(([name, address], i) => `{
    metadata: { program_name: '${name.split('.')[0]}', program_address: ${address}, kind: 'staking',
      version: 1u16, protocol: 'credits', destination: ${account}, market_id: 0field, metadata_hash: 0field },
    status: 1u8, allocated_assets: ${i ? 40 : 50}000000000u128, allocation_bps: ${i ? 4000 : 5000}u16,
    target_weight_bps: 5000u16, target_assets: 49000000000u128, cap_assets: 60000000000u128,
    liquid_assets: 0u128, pending_withdrawal: 0u128, valuation_height: 53999u32 }`)
  return '[' + active.join(',') + ',{status: 0u8},{status: 0u8}]'
}
export function rpc(overrides: Record<string,string> = {}) {
  return async (url: string) => {
    const name = url.split('/').at(-2)!
    if (name === 'height' && !url.endsWith('/block/height/latest')) return new Response(null, { status: 404 })
    const key = decodeURIComponent(url.split('/').at(-1)!)
    const answers: Record<string, string | number> = {
      vault_state: vault, allocation_rows: rows(), height: 54001, latest_request: '8field',
      account: '18446744073709551615u64', balances: '500u128',
      withdrawals: `{depositor: ${account}, shares: 800u128, min_assets: 799u128, assets: 801u128, status: 3u8, previous_id: 0field}`,
      ...overrides,
    }
    if (name === 'allowances' && key === `{ account: ${account}, spender: ${VAULT_ADDRESS} }`) answers[name] = overrides.allowances ?? '303u128'
    return Response.json(answers[name] ?? null)
  }
}
export const config = { api: 'https://test.invalid/v2/testnet', ageLimit: 5, network: 'testnet' } as const
