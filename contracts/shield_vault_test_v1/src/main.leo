import credits.aleo;
import shield_shares_test_v1.aleo;
import shield_stake_a_test_v1.aleo;
import shield_stake_b_test_v1.aleo;

// All amounts are microcredits or shares with six decimal places.
const VAULT: address = shield_vault_test_v1.aleo;
const A: address = shield_stake_a_test_v1.aleo;
const B: address = shield_stake_b_test_v1.aleo;
const UNIT: u128 = 1_000_000u128;
const BUFFER: u128 = 2_000_000_000u128;
const CAP: u128 = 60_000_000_000u128;
const MIN_BOND: u128 = 10_000_000_000u128;
const MAX_NATIVE: u128 = 18_446_744_073_709_551_615u128;

const QUEUED: u8 = 1u8;
const DEFERRED: u8 = 2u8;
const FUNDED: u8 = 3u8;
const PAID: u8 = 4u8;
const CANCELLED: u8 = 5u8;

struct Holdings {
    a: vault_types::StrategyState,
    b: vault_types::StrategyState,
    cash: u128,
    supply: u128,
    nav: u128,
    free: u128,
    reserved: u128,
}

program shield_vault_test_v1.aleo: vault_types::IVault {
    // The imported programs are immutable. Each dynamic call first asserts a
    // compiled-in strategy ID. Finalizers deliberately reconcile the actual
    // post-call balances before publishing a price, even when Leo warns that
    // those reads and writes follow an interaction. Do not admit callbacks.
    @noupgrade
    constructor() {}

    mapping vault_state: bool => vault_types::VaultState;
    mapping allocation_rows: bool => [vault_types::StrategyAllocation; 4u32];
    mapping validators: identifier => address;
    mapping retired: identifier => bool;
    mapping withdrawals: field => vault_types::Withdrawal;
    mapping latest_request: address => field;
    mapping queue_head: bool => field;
    mapping queue_tail: bool => field;
    mapping next_request: field => field;
    mapping prev_request: field => field;
    // A transient quote readable only during settlement. The pinned share program
    // consumes it in the same atomic finalization and checks the signer's bound.
    mapping settlement_shares: bool => u128;

    view fn get_vault_state() -> vault_types::VaultState {
        return vault_state.get(true);
    }

    view fn get_strategy_breakdown() -> vault_types::StrategyBreakdown {
        return vault_types::StrategyBreakdown {
            vault: vault_state.get(true),
            allocations: allocation_rows.get(true),
            evaluated_height: std::ctx::block_height(),
        };
    }

    // The owner permanently locks 1 ALEO plus any donated pre-launch assets.
    // The share count is checked after all four external calls have settled.
    fn initialize(public validator_a: address, public validator_b: address, public seed_shares: u128) -> Final {
        let caller = std::ctx::caller();
        assert_neq(validator_a, validator_b);
        let first = shield_stake_a_test_v1.aleo::initialize(validator_a);
        let second = shield_stake_b_test_v1.aleo::initialize(validator_b);
        let seed = credits.aleo::transfer_public_as_signer(VAULT, 1_000_000u64);
        let lock = shield_shares_test_v1.aleo::mint_public(VAULT, seed_shares);
        return final {
            assert_eq(caller, std::ctx::program_owner());
            assert(!vault_state.contains(true));
            validators.set('shield_stake_a_test_v1', validator_a);
            validators.set('shield_stake_b_test_v1', validator_b);
            queue_head.set(true, 0field);
            queue_tail.set(true, 0field);
            first.run();
            second.run();
            seed.run();
            lock.run();
            let h = holdings(0u128);
            assert_eq(h.nav, seed_shares);
            assert_eq(h.supply, seed_shares);
            publish(h, 1u64, 0u128, false);
        };
    }

    fn refresh() -> Final {
        return final {
            let old = vault_state.get(true);
            publish(holdings(old.reserved_payouts), old.snapshot_id + 1u64, old.queued_shares, old.pricing_paused);
        };
    }

    // Pausing must remain possible when a strategy cannot report. Unpausing
    // requires a full reconciliation. Neither operation can change a target.
    fn set_paused(public paused: bool) -> Final {
        let caller = std::ctx::caller();
        return final {
            assert_eq(caller, std::ctx::program_owner());
            let old = vault_state.get(true);
            assert_neq(old.pricing_paused, paused);
            old.pricing_paused = paused;
            old.snapshot_id += 1u64;
            if paused {
                vault_state.set(true, old);
            } else {
                publish(holdings(old.reserved_payouts), old.snapshot_id, old.queued_shares, false);
            }
        };
    }

    fn deposit(public assets: u128, public shares_out: u128) -> Final {
        let user = direct_user();
        assert(assets >= UNIT && assets <= MAX_NATIVE && shares_out > 0u128);
        let payment = credits.aleo::transfer_public_as_signer(VAULT, assets as u64);
        let issue = shield_shares_test_v1.aleo::mint_public(user, shares_out);
        return final {
            let old = active_snapshot();
            let h = holdings(old.reserved_payouts);
            assert_eq(shares_out, vault_types::deposit_shares(assets, h.nav, h.supply));
            payment.run();
            issue.run();
            publish(holdings(h.reserved), old.snapshot_id + 1u64, old.queued_shares, false);
        };
    }

    fn withdraw_immediate(public shares: u128, public assets_out: u128) -> Final {
        let user = direct_user();
        assert(assets_out > 0u128 && assets_out <= MAX_NATIVE);
        let burn = shield_shares_test_v1.aleo::burn_public(user, shares);
        let pay = credits.aleo::transfer_public(user, assets_out as u64);
        return final {
            let old = active_snapshot();
            assert_eq(queue_head.get(true), 0field);
            let h = holdings(old.reserved_payouts);
            assert_eq(assets_out, vault_types::redemption(shares, h.nav, h.supply));
            assert(assets_out <= h.free);
            burn.run();
            pay.run();
            publish(holdings(h.reserved), old.snapshot_id + 1u64, old.queued_shares, false);
        };
    }

    // Staking rewards can move NAV while a proof is being generated. The input
    // fixes the cash transfer, and the share token settles at the live price.
    fn deposit_min(public assets: u128, public min_shares: u128) -> Final {
        let user = direct_user();
        assert(assets >= UNIT && assets <= MAX_NATIVE && min_shares > 0u128);
        let payment = credits.aleo::transfer_public_as_signer(VAULT, assets as u64);
        let issue = shield_shares_test_v1.aleo::mint_priced(user, min_shares);
        return final {
            let old = active_snapshot();
            let h = holdings(old.reserved_payouts);
            let shares = vault_types::deposit_shares(assets, h.nav, h.supply);
            assert(shares >= min_shares);
            settlement_shares.set(true, shares);
            payment.run();
            issue.run();
            settlement_shares.remove(true);
            let after = holdings(h.reserved);
            assert_eq(after.supply, h.supply + shares);
            publish(after, old.snapshot_id + 1u64, old.queued_shares, false);
        };
    }

    fn withdraw_at_most(public max_shares: u128, public assets_out: u128) -> Final {
        let user = direct_user();
        assert(assets_out > 0u128 && assets_out <= MAX_NATIVE);
        let burn = shield_shares_test_v1.aleo::burn_priced(user, max_shares);
        let pay = credits.aleo::transfer_public(user, assets_out as u64);
        return final {
            let old = active_snapshot();
            assert_eq(queue_head.get(true), 0field);
            let h = holdings(old.reserved_payouts);
            assert(assets_out <= h.free);
            let shares = vault_types::shares_for_assets(assets_out, h.nav, h.supply);
            assert(shares > 0u128 && shares <= max_shares);
            settlement_shares.set(true, shares);
            burn.run();
            pay.run();
            settlement_shares.remove(true);
            let after = holdings(h.reserved);
            assert_eq(after.supply, h.supply - shares);
            publish(after, old.snapshot_id + 1u64, old.queued_shares, false);
        };
    }

    fn request_withdraw(public shares: u128, public min_assets: u128, public request_id: field) -> Final {
        let user = direct_user();
        assert(shares > 0u128 && min_assets <= MAX_NATIVE);
        assert_neq(request_id, 0field);
        let escrow = shield_shares_test_v1.aleo::transfer_from_public(user, VAULT, shares);
        return final {
            let old = active_snapshot();
            assert(!withdrawals.contains(request_id));
            let request = vault_types::Withdrawal {
                depositor: user, shares: shares, min_assets: min_assets, assets: 0u128, status: QUEUED,
                previous_id: latest_request.get_or_use(user, 0field),
            };
            withdrawals.set(request_id, request);
            latest_request.set(user, request_id);
            enqueue(request_id);
            publish(holdings(old.reserved_payouts), old.snapshot_id + 1u64, old.queued_shares + shares, false);
            escrow.run();
        };
    }

    // Cancelling an escrow only moves shares, so retain the valuation heights.
    fn cancel_withdraw(public request_id: field, public shares: u128) -> Final {
        let user = direct_user();
        let release = shield_shares_test_v1.aleo::transfer_public(user, shares);
        return final {
            let req = withdrawals.get(request_id);
            assert_eq(req.depositor, user);
            assert_eq(req.shares, shares);
            assert(req.status == QUEUED || req.status == DEFERRED);
            if req.status == QUEUED { unlink(request_id); }
            req.status = CANCELLED;
            withdrawals.set(request_id, req);
            let old = vault_state.get(true);
            old.queued_shares -= shares;
            old.snapshot_id += 1u64;
            vault_state.set(true, old);
            release.run();
        };
    }

    fn defer_withdraw(public request_id: field) -> Final {
        return final {
            let old = active_snapshot();
            let req = head_request(request_id);
            let h = holdings(old.reserved_payouts);
            let assets = vault_types::redemption(req.shares, h.nav, h.supply);
            assert(assets == 0u128 || assets < req.min_assets || assets > MAX_NATIVE);
            unlink(request_id);
            req.status = DEFERRED;
            withdrawals.set(request_id, req);
            publish(h, old.snapshot_id + 1u64, old.queued_shares, false);
        };
    }

    fn requeue_withdraw(public request_id: field, public min_assets: u128) -> Final {
        let user = direct_user();
        assert(min_assets <= MAX_NATIVE);
        return final {
            let old = active_snapshot();
            let req = withdrawals.get(request_id);
            assert_eq(req.depositor, user);
            assert_eq(req.status, DEFERRED);
            req.min_assets = min_assets;
            req.status = QUEUED;
            withdrawals.set(request_id, req);
            enqueue(request_id);
            publish(holdings(old.reserved_payouts), old.snapshot_id + 1u64, old.queued_shares, false);
        };
    }

    // Only the head may be funded. The exact payout is computed here, while
    // the shares are still outstanding. No keeper supplies a payout address.
    fn fund_withdrawal(public request_id: field, public shares: u128) -> Final {
        let burn = shield_shares_test_v1.aleo::burn_public(VAULT, shares);
        return final {
            let old = active_snapshot();
            let req = head_request(request_id);
            assert_eq(req.shares, shares);
            let h = holdings(old.reserved_payouts);
            let payout = eligible_payout(req, h);
            assert(payout <= h.cash - h.reserved);
            unlink(request_id);
            req.status = FUNDED;
            req.assets = payout;
            withdrawals.set(request_id, req);
            burn.run();
            publish(holdings(h.reserved + payout), old.snapshot_id + 1u64, old.queued_shares - shares, false);
        };
    }

    // A funded payout is independent of subsequent valuation or a pause.
    fn claim_withdraw(public request_id: field, public assets: u128) -> Final {
        let user = direct_user();
        assert(assets > 0u128 && assets <= MAX_NATIVE);
        let pay = credits.aleo::transfer_public(user, assets as u64);
        return final {
            let req = withdrawals.get(request_id);
            assert_eq(req.depositor, user);
            assert_eq(req.status, FUNDED);
            assert_eq(req.assets, assets);
            req.status = PAID;
            withdrawals.set(request_id, req);
            let old = vault_state.get(true);
            old.vault_cash -= assets;
            old.reserved_payouts -= assets;
            old.snapshot_id += 1u64;
            vault_state.set(true, old);
            pay.run();
        };
    }

    // Keepers can only fill the largest eligible deficit. The program IDs are
    // pinned before dispatch, and no keeper-provided address receives cash.
    fn allocate(public strategy: identifier, public destination: address, public assets: u128) -> Final {
        let first = is_first(strategy);
        assert(assets >= UNIT && assets <= CAP);
        let payment = credits.aleo::transfer_public(first ? A : B, assets as u64);
        let bond = vault_types::IStrategy@(strategy)::deposit(assets, destination);
        return final {
            let old = active_snapshot();
            assert_eq(queue_head.get(true), 0field);
            assert_eq(validators.get(strategy), destination);
            let h = holdings(old.reserved_payouts);
            let target = available(h.nav, BUFFER) / 2u128;
            let a = room('shield_stake_a_test_v1', h.a, shield_stake_a_test_v1.aleo::get_staking_details(), target, h.free);
            let b = room('shield_stake_b_test_v1', h.b, shield_stake_b_test_v1.aleo::get_staking_details(), target, h.free);
            let chosen = first ? a : b;
            assert(chosen >= (first ? b : a));
            assert(assets <= chosen && assets <= h.free);
            payment.run();
            bond.run();
            publish(holdings(h.reserved), old.snapshot_id + 1u64, old.queued_shares, false);
        };
    }

    fn start_unbond(public strategy: identifier, public request_id: field, public assets: u128) -> Final {
        let first = is_first(strategy);
        let release = vault_types::IStrategy@(strategy)::withdraw(assets);
        return final {
            let old = active_snapshot();
            let req = head_request(request_id);
            let h = holdings(old.reserved_payouts);
            let payout = eligible_payout(req, h);
            let a = shield_stake_a_test_v1.aleo::get_staking_details();
            let b = shield_stake_b_test_v1.aleo::get_staking_details();
            // A pending return already overlaps cash and native unbonding. Count
            // all recoverable cash and forced exits once, even after a third-party claim.
            let incoming = h.a.liquid_assets + a.unbonding + h.b.liquid_assets + b.unbonding;
            let covered = h.cash - h.reserved + incoming;
            assert(payout > covered);
            let target = available(h.nav, BUFFER) / 2u128;
            let score_a = exit_priority('shield_stake_a_test_v1', h.a, a, target);
            let score_b = exit_priority('shield_stake_b_test_v1', h.b, b, target);
            let score = first ? score_a : score_b;
            assert(score > 0u128 && score >= (first ? score_b : score_a));
            let bonded = first ? a.bonded : b.bonded;
            assert(vault_types::valid_unbond(assets, payout - covered, bonded));
            release.run();
            publish(holdings(h.reserved), old.snapshot_id + 1u64, old.queued_shares, false);
        };
    }

    // Native claim is permissionless. The subsequent transfer also works for
    // validator-forced exits or the surplus from a below-minimum residual bond.
    fn collect(public strategy: identifier, public assets: u128) -> Final {
        is_first(strategy);
        let payment = vault_types::IStrategy@(strategy)::claim_withdraw(assets);
        return final {
            let old = vault_state.get(true);
            payment.run();
            publish(holdings(old.reserved_payouts), old.snapshot_id + 1u64, old.queued_shares, old.pricing_paused);
        };
    }

    // One-way retirement stops new bonds without allowing a new destination.
    // Once any prior unbond settles, anyone can request the remaining balance.
    fn retire(public strategy: identifier) -> Final {
        is_first(strategy);
        let caller = std::ctx::caller();
        return final {
            assert_eq(caller, std::ctx::program_owner());
            let old = vault_state.get(true);
            assert(!retired.get_or_use(strategy, false));
            retired.set(strategy, true);
            publish(holdings(old.reserved_payouts), old.snapshot_id + 1u64, old.queued_shares, old.pricing_paused);
        };
    }

    fn exit_retired(public strategy: identifier, public assets: u128) -> Final {
        let first = is_first(strategy);
        let release = vault_types::IStrategy@(strategy)::withdraw(assets);
        return final {
            let old = vault_state.get(true);
            assert(retired.get(strategy));
            let a = shield_stake_a_test_v1.aleo::get_staking_details();
            let b = shield_stake_b_test_v1.aleo::get_staking_details();
            let bonded = first ? a.bonded : b.bonded;
            // Rewards can accrue while a proof is in flight. A sub-minimum
            // residual still releases the entire bond in credits.aleo.
            assert(assets > 0u128 && assets <= bonded);
            assert(bonded - assets < MIN_BOND);
            release.run();
            publish(holdings(old.reserved_payouts), old.snapshot_id + 1u64, old.queued_shares, old.pricing_paused);
        };
    }
}

fn direct_user() -> address {
    let caller = std::ctx::caller();
    assert_eq(caller, std::ctx::signer());
    return caller;
}

fn is_first(strategy: identifier) -> bool {
    assert(strategy == 'shield_stake_a_test_v1' || strategy == 'shield_stake_b_test_v1');
    return strategy == 'shield_stake_a_test_v1';
}

fn available(balance: u128, protected: u128) -> u128 {
    return balance - (balance < protected ? balance : protected);
}

fn eligible_payout(req: vault_types::Withdrawal, h: Holdings) -> u128 {
    let payout = vault_types::redemption(req.shares, h.nav, h.supply);
    assert(payout > 0u128 && payout >= req.min_assets && payout <= MAX_NATIVE);
    return payout;
}

final fn active_snapshot() -> vault_types::VaultState {
    let old = vault_state.get(true);
    assert(!old.pricing_paused);
    return old;
}

final fn holdings(reserved: u128) -> Holdings {
    let a = shield_stake_a_test_v1.aleo::get_live_state();
    let b = shield_stake_b_test_v1.aleo::get_live_state();
    let height = std::ctx::block_height();
    assert_eq(a.valuation_height, height);
    assert_eq(b.valuation_height, height);
    let cash = credits.aleo::account.get_or_use(VAULT, 0u64) as u128;
    let supply = shield_shares_test_v1.aleo::total_supply.get(true);
    let unreserved = cash - reserved;
    let nav = unreserved + a.total_assets + b.total_assets;
    assert(supply > 0u128 && supply <= MAX_NATIVE && nav > 0u128);
    return Holdings { a, b, cash, supply, nav, free: vault_types::free_cash(cash, reserved, BUFFER), reserved };
}

final fn room(id: identifier, s: vault_types::StrategyState, d: vault_types::StakingDetails, target: u128, free: u128) -> u128 {
    let limit = target < CAP ? target : CAP;
    let deficit = available(limit, s.total_assets);
    let minimum = d.bonded == 0u128 ? MIN_BOND : UNIT;
    let eligible = !retired.get_or_use(id, false) && d.in_committee && d.commission < 100u8
        && !credits.aleo::unbonding.contains(d.validator)
        && (d.bonded > 0u128 || d.is_open) && d.unbonding == 0u128 && s.pending_withdrawal == 0u128
        && deficit >= minimum && free >= minimum;
    return eligible ? deficit : 0u128;
}

final fn exit_priority(id: identifier, s: vault_types::StrategyState, d: vault_types::StakingDetails, target: u128) -> u128 {
    let wanted = retired.get_or_use(id, false) ? 0u128 : target;
    let eligible = d.unbonding == 0u128 && s.pending_withdrawal == 0u128 && d.bonded > 0u128;
    return eligible ? available(s.total_assets, wanted) + 1u128 : 0u128;
}

final fn allocation(id: identifier, addr: address, s: vault_types::StrategyState, nav: u128) -> vault_types::StrategyAllocation {
    let retiring = retired.get_or_use(id, false);
    let metadata = vault_types::StrategyMetadata {
        program_name: id, program_address: addr, kind: 'staking', version: 1u16,
        protocol: 'credits', destination: validators.get(id), market_id: 0field, metadata_hash: 0field,
    };
    return vault_types::StrategyAllocation {
        metadata, status: retiring ? 3u8 : 1u8, allocated_assets: s.total_assets,
        allocation_bps: (s.total_assets * 10_000u128 / nav) as u16,
        target_weight_bps: retiring ? 0u16 : 5000u16,
        target_assets: retiring ? 0u128 : available(nav, BUFFER) / 2u128,
        cap_assets: CAP, liquid_assets: s.liquid_assets,
        pending_withdrawal: s.pending_withdrawal, valuation_height: s.valuation_height,
    };
}

final fn publish(h: Holdings, seq: u64, queued: u128, paused: bool) {
    let summary = vault_types::VaultState {
        snapshot_id: seq, snapshot_height: std::ctx::block_height(),
        asset_id: 0field, share_program: 'shield_shares_test_v1', share_supply: h.supply,
        net_assets: h.nav, total_allocated: h.a.total_assets + h.b.total_assets,
        vault_cash: h.cash, reserved_payouts: h.reserved, operating_buffer: BUFFER,
        free_cash: h.free, queued_shares: queued, strategy_count: 2u8, pricing_paused: paused,
    };
    let a = allocation('shield_stake_a_test_v1', A, h.a, h.nav);
    let b = allocation('shield_stake_b_test_v1', B, h.b, h.nav);
    let empty = vault_types::StrategyAllocation {
        metadata: vault_types::StrategyMetadata {
            program_name: 'empty', program_address: VAULT, kind: 'empty', version: 0u16,
            protocol: 'empty', destination: VAULT, market_id: 0field, metadata_hash: 0field,
        },
        status: 0u8, allocated_assets: 0u128, allocation_bps: 0u16, target_weight_bps: 0u16,
        target_assets: 0u128, cap_assets: 0u128, liquid_assets: 0u128,
        pending_withdrawal: 0u128, valuation_height: 0u32,
    };
    vault_state.set(true, summary);
    allocation_rows.set(true, [a, b, empty, empty]);
}

final fn head_request(id: field) -> vault_types::Withdrawal {
    assert_eq(queue_head.get(true), id);
    let req = withdrawals.get(id);
    assert_eq(req.status, QUEUED);
    return req;
}

// A doubly-linked FIFO lets a cancellation or deferral remove one item in
// constant time. ID zero denotes either end and is never a valid request.
final fn enqueue(id: field) {
    let tail = queue_tail.get(true);
    if tail == 0field {
        queue_head.set(true, id);
    } else {
        next_request.set(tail, id);
    }
    prev_request.set(id, tail);
    next_request.set(id, 0field);
    queue_tail.set(true, id);
}

final fn unlink(id: field) {
    let prev = prev_request.get(id);
    let next = next_request.get(id);
    if prev == 0field {
        queue_head.set(true, next);
    } else {
        next_request.set(prev, next);
    }
    if next == 0field {
        queue_tail.set(true, prev);
    } else {
        prev_request.set(next, prev);
    }
    prev_request.remove(id);
    next_request.remove(id);
}
