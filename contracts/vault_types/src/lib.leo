// Amounts use six decimal places. A percentage is expressed in basis points.
// Array length is part of the ABI. Consumers must ignore slots after strategy_count.

export struct VaultState {
    snapshot_id: u64,
    snapshot_height: u32,
    asset_id: field,
    share_program: identifier,
    share_supply: u128,
    net_assets: u128,
    total_allocated: u128,
    vault_cash: u128,
    reserved_payouts: u128,
    operating_buffer: u128,
    free_cash: u128,
    queued_shares: u128,
    strategy_count: u8,
    pricing_paused: bool,
}

export struct StrategyMetadata {
    program_name: identifier,
    program_address: address,
    kind: identifier,
    version: u16,
    protocol: identifier,
    destination: address,
    market_id: field,
    metadata_hash: field,
}

export struct StrategyAllocation {
    metadata: StrategyMetadata,
    status: u8,
    allocated_assets: u128,
    allocation_bps: u16,
    target_weight_bps: u16,
    target_assets: u128,
    cap_assets: u128,
    liquid_assets: u128,
    pending_withdrawal: u128,
    valuation_height: u32,
}

export struct StrategyBreakdown {
    vault: VaultState,
    allocations: [StrategyAllocation; 4u32],
    evaluated_height: u32,
}

// Status codes: 1 queued, 2 deferred, 3 funded, 4 paid, 5 cancelled.
// previous_id points to this owner's previous request, independent of FIFO order.
export struct Withdrawal {
    depositor: address,
    shares: u128,
    min_assets: u128,
    assets: u128,
    status: u8,
    previous_id: field,
}

export struct StakingDetails {
    validator: address,
    commission: u8,
    bonded: u128,
    unbonding: u128,
    unlock_height: u32,
    in_committee: bool,
    is_open: bool,
}

export interface IStrategy {
    fn deposit(public assets: u128, public destination: address) -> Final;
    fn withdraw(public assets: u128) -> Final;
    fn claim_withdraw(public assets: u128) -> Final;
    fn update_valuation() -> Final;

    view fn get_live_state() -> StrategyState;
    view fn get_strategy_state() -> StrategyState;

    mapping state: bool => StrategyState;
}

export struct StrategyState {
    total_assets: u128,
    liquid_assets: u128,
    pending_withdrawal: u128,
    valuation_height: u32,
}

export interface IVault {
    fn deposit(public assets: u128, public shares_out: u128) -> Final;
    fn deposit_min(public assets: u128, public min_shares: u128) -> Final;
    fn withdraw_immediate(public shares: u128, public assets_out: u128) -> Final;
    fn withdraw_at_most(public max_shares: u128, public assets_out: u128) -> Final;
    fn request_withdraw(public shares: u128, public min_assets: u128,
                        public request_id: field) -> Final;
    fn cancel_withdraw(public request_id: field, public shares: u128) -> Final;
    fn claim_withdraw(public request_id: field, public assets: u128) -> Final;

    view fn get_vault_state() -> VaultState;
    view fn get_strategy_breakdown() -> StrategyBreakdown;

    mapping vault_state: bool => VaultState;
    mapping allocation_rows: bool => [StrategyAllocation; 4u32];
    mapping withdrawals: field => Withdrawal;
}

// The share supply and native transfer amounts are bounded by u64. Holdings
// can span several native accounts, so split NAV before multiplying. Only
// the remainder term is rounded and its product always fits in u128.
export fn redemption(shares: u128, nav: u128, supply: u128) -> u128 {
    assert(shares > 0u128 && shares <= supply && supply <= 18_446_744_073_709_551_615u128);
    return (nav / supply) * shares + (nav % supply) * shares / supply;
}

export fn deposit_shares(assets: u128, nav: u128, supply: u128) -> u128 {
    assert(assets <= 18_446_744_073_709_551_615u128 && supply <= 18_446_744_073_709_551_615u128);
    return assets * supply / nav;
}

// Exact asset redemptions round the share cost up to protect remaining holders.
export fn shares_for_assets(assets: u128, nav: u128, supply: u128) -> u128 {
    assert(assets <= 18_446_744_073_709_551_615u128 && supply <= 18_446_744_073_709_551_615u128);
    let product = assets * supply;
    return product / nav + (product % nav == 0u128 ? 0u128 : 1u128);
}

export fn free_cash(cash: u128, reserved: u128, buffer: u128) -> u128 {
    let balance = cash - reserved;
    return balance - (balance < buffer ? balance : buffer);
}

// Accept a slightly older quote while still covering the entire shortfall.
// A residual below the native 10,000 ALEO minimum releases the whole bond.
// Never ask for more than the shortfall plus the fixed 2,000 ALEO buffer.
export fn valid_unbond(assets: u128, shortfall: u128, bonded: u128) -> bool {
    let residual = bonded - (assets < bonded ? assets : bonded);
    return assets > 0u128 && assets <= bonded && shortfall > 0u128
        && assets <= shortfall + 2_000_000_000u128
        && (assets >= shortfall || residual < 10_000_000_000u128);
}
