import credits.aleo;
import shield_shares_test_v2.aleo;
import shield_stake_a_test_v2.aleo;
import shield_stake_b_test_v2.aleo;
import shield_stake_c_test_v2.aleo;
import shield_stake_d_test_v2.aleo;

// All amounts are microcredits or shares with six decimal places.
const VAULT: address = shield_vault_test_v2.aleo;
const A: address = shield_stake_a_test_v2.aleo;
const B: address = shield_stake_b_test_v2.aleo;
const C: address = shield_stake_c_test_v2.aleo;
const D: address = shield_stake_d_test_v2.aleo;
const IDS: [identifier; 4u32] = ['shield_stake_a_test_v2', 'shield_stake_b_test_v2',
    'shield_stake_c_test_v2', 'shield_stake_d_test_v2'];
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

// Staking-specific control stays separate from the public IStrategy interface.
interface Delegator {
    fn configure(public validator: address) -> Final;
}

struct Slot {
    id: field,
    validator: address,
    moving: bool,
    position: vault_types::StrategyState,
}

struct Holdings {
    slots: [Slot; 4u32],
    count: u8,
    unassigned: u128,
    cash: u128,
    supply: u128,
    nav: u128,
    free: u128,
    reserved: u128,
}

program shield_vault_test_v2.aleo: vault_types::IVault {
    // The imported programs are immutable. Each dynamic call first asserts a
    // compiled-in strategy ID. Finalizers deliberately reconcile the actual
    // post-call balances before publishing a price, even when Leo warns that
    // those reads and writes follow an interaction. Do not admit callbacks.
    @noupgrade
    constructor() {}

    mapping vault_state: bool => vault_types::VaultState;
    mapping allocation_rows: bool => [vault_types::StrategyAllocation; 4u32];
    mapping validators: identifier => address;
    mapping moving: identifier => bool;
    // Liquid donations at unused addresses are included in NAV and vault_cash
    // but must be swept before they are spendable by the vault.
    mapping unassigned_cash: bool => u128;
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

    // Pure formatting helper, not a source of trusted holdings. The public
    // get_strategy_breakdown view reads the snapshot that publish stored.
    // Compact slots by ID order before constructing metadata. Aleo conditionals
    // can select fields but cannot select identifier literals directly.
    view fn format_allocations(slots: [Slot; 4u32], nav: u128, count: u8) -> [vault_types::StrategyAllocation; 4u32] {
        let compact = [slots[0u32]; 4u32];
        let next = 0u32;
        for i: u32 in 0u32..4u32 {
            let used = slots[i].validator != VAULT;
            for j: u32 in 0u32..4u32 {
                compact[j] = used && next == j ? slots[i] : compact[j];
            }
            next += used ? 1u32 : 0u32;
        }
        assert_eq(next, count as u32);
        let target = available(nav, BUFFER) / (count as u128);
        let weight = 10_000u16 / (count as u16);
        let first = weight + (count == 3u8 ? 1u16 : 0u16);
        return [
            allocation(compact[0u32], true, nav, target, first),
            allocation(compact[1u32], count > 1u8, nav, target, weight),
            allocation(compact[2u32], count > 2u8, nav, target, weight),
            allocation(compact[3u32], count > 3u8, nav, target, weight),
        ];
    }

    // Start with exactly one validator. Additional slots can be enabled later.
    // The owner permanently locks 1 ALEO plus any pre-launch donations.
    fn initialize(public validator: address, public seed_shares: u128) -> Final {
        let caller = std::ctx::caller();
        assert_neq(validator, VAULT);
        let first = shield_stake_a_test_v2.aleo::configure(validator);
        let seed = credits.aleo::transfer_public_as_signer(VAULT, 1_000_000u64);
        let lock = shield_shares_test_v2.aleo::mint_public(VAULT, seed_shares);
        return final {
            assert_eq(caller, std::ctx::program_owner());
            assert(!vault_state.contains(true));
            validators.set(IDS[0u32], validator);
            queue_head.set(true, 0field);
            queue_tail.set(true, 0field);
            first.run();
            seed.run();
            lock.run();
            let h = holdings(0u128);
            assert_eq(h.nav, seed_shares);
            assert_eq(h.supply, seed_shares);
            publish(h, 1u64, 0u128, false);
        };
    }

    // The delegator independently enforces an empty bond, no release in flight
    // and no outstanding return to the vault before changing its destination.
    fn set_validator(public strategy: identifier, public validator: address) -> Final {
        slot_address(strategy);
        assert_neq(validator, VAULT);
        let caller = std::ctx::caller();
        let configure = Delegator@(strategy)::configure(validator);
        return final {
            assert_eq(caller, std::ctx::program_owner());
            let old = vault_state.get(true);
            for i: u32 in 0u32..4u32 {
                let other = validators.get_or_use(IDS[i], VAULT);
                assert(IDS[i] == strategy || other != validator);
            }
            configure.run();
            validators.set(strategy, validator);
            moving.set(strategy, false);
            publish(holdings(old.reserved_payouts), old.snapshot_id + 1u64, old.queued_shares, old.pricing_paused);
        };
    }

    fn remove_validator(public strategy: identifier) -> Final {
        slot_address(strategy);
        let caller = std::ctx::caller();
        let disable = Delegator@(strategy)::configure(VAULT);
        return final {
            assert_eq(caller, std::ctx::program_owner());
            let old = vault_state.get(true);
            assert(old.strategy_count > 1u8 && validators.contains(strategy));
            disable.run();
            validators.remove(strategy);
            moving.set(strategy, false);
            publish(holdings(old.reserved_payouts), old.snapshot_id + 1u64, old.queued_shares, old.pricing_paused);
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
        let issue = shield_shares_test_v2.aleo::mint_public(user, shares_out);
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
        let burn = shield_shares_test_v2.aleo::burn_public(user, shares);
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
        let issue = shield_shares_test_v2.aleo::mint_priced(user, min_shares);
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
        let burn = shield_shares_test_v2.aleo::burn_priced(user, max_shares);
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
        let escrow = shield_shares_test_v2.aleo::transfer_from_public(user, VAULT, shares);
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
        let release = shield_shares_test_v2.aleo::transfer_public(user, shares);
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
        let burn = shield_shares_test_v2.aleo::burn_public(VAULT, shares);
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
        let recipient = slot_address(strategy);
        assert(assets >= UNIT && assets <= CAP);
        let payment = credits.aleo::transfer_public(recipient, assets as u64);
        let bond = vault_types::IStrategy@(strategy)::deposit(assets, destination);
        return final {
            let old = active_snapshot();
            assert_eq(queue_head.get(true), 0field);
            assert_eq(validators.get(strategy), destination);
            let h = holdings(old.reserved_payouts);
            let target = available(h.nav, BUFFER) / (h.count as u128);
            let details = staking_details();
            let selected = 0u128;
            let largest = 0u128;
            for i: u32 in 0u32..4u32 {
                let slot = h.slots[i];
                let capacity = room(slot, details[i], target, h.free);
                selected = slot.id == (strategy as field) ? capacity : selected;
                largest = capacity > largest ? capacity : largest;
            }
            assert(assets <= selected && selected == largest && assets <= h.free);
            payment.run();
            bond.run();
            publish(holdings(h.reserved), old.snapshot_id + 1u64, old.queued_shares, false);
        };
    }

    fn start_unbond(public strategy: identifier, public request_id: field, public assets: u128) -> Final {
        slot_address(strategy);
        let release = vault_types::IStrategy@(strategy)::withdraw(assets);
        return final {
            let old = active_snapshot();
            let req = head_request(request_id);
            let h = holdings(old.reserved_payouts);
            let payout = eligible_payout(req, h);
            let details = staking_details();
            let target = available(h.nav, BUFFER) / (h.count as u128);
            // Recoverable cash includes native releases, even after an external
            // claim. Pending returns already overlap these balances.
            let covered = h.cash - h.reserved;
            let selected = 0u128;
            let largest = 0u128;
            let bonded = 0u128;
            for i: u32 in 0u32..4u32 {
                let slot = h.slots[i];
                let d = details[i];
                covered += slot.position.liquid_assets + d.unbonding;
                let priority = exit_priority(slot, d, target);
                selected = slot.id == (strategy as field) ? priority : selected;
                largest = priority > largest ? priority : largest;
                bonded = slot.id == (strategy as field) ? d.bonded : bonded;
            }
            assert(payout > covered && selected > 0u128 && selected == largest);
            assert(vault_types::valid_unbond(assets, payout - covered, bonded));
            release.run();
            publish(holdings(h.reserved), old.snapshot_id + 1u64, old.queued_shares, false);
        };
    }

    // Native claim is permissionless. The subsequent transfer also works for
    // validator-forced exits or the surplus from a below-minimum residual bond.
    fn collect(public strategy: identifier, public assets: u128) -> Final {
        slot_address(strategy);
        let payment = vault_types::IStrategy@(strategy)::claim_withdraw(assets);
        return final {
            let old = vault_state.get(true);
            payment.run();
            publish(holdings(old.reserved_payouts), old.snapshot_id + 1u64, old.queued_shares, old.pricing_paused);
        };
    }

    // Owner-initiated full exit, independent of the depositor queue. A stale
    // quote is acceptable only when the residual forces a full native exit.
    // The slot keeps its share of capacity until replaced or explicitly removed.
    fn unstake(public strategy: identifier, public assets: u128) -> Final {
        let staker = slot_address(strategy);
        let caller = std::ctx::caller();
        let release = vault_types::IStrategy@(strategy)::withdraw(assets);
        return final {
            assert_eq(caller, std::ctx::program_owner());
            let old = vault_state.get(true);
            let bond = credits.aleo::bonded.get(staker);
            assert_eq(validators.get(strategy), bond.validator);
            let bonded = bond.microcredits as u128;
            assert(assets > 0u128 && assets <= bonded);
            assert(bonded - assets < MIN_BOND);
            moving.set(strategy, true);
            release.run();
            assert(!credits.aleo::bonded.contains(staker));
            publish(holdings(old.reserved_payouts), old.snapshot_id + 1u64, old.queued_shares, old.pricing_paused);
        };
    }
}

fn direct_user() -> address {
    let caller = std::ctx::caller();
    assert_eq(caller, std::ctx::signer());
    return caller;
}

fn slot_address(strategy: identifier) -> address {
    assert(strategy == IDS[0u32] || strategy == IDS[1u32] || strategy == IDS[2u32] || strategy == IDS[3u32]);
    return strategy == IDS[0u32] ? A : (strategy == IDS[1u32] ? B : (strategy == IDS[2u32] ? C : D));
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

final fn slot_at(id: identifier, position: vault_types::StrategyState) -> Slot {
    let validator = validators.get_or_use(id, VAULT);
    return Slot { id: id as field, validator, moving: moving.get_or_use(id, false), position };
}

final fn holdings(reserved: u128) -> Holdings {
    let slots = [
        slot_at(IDS[0u32], shield_stake_a_test_v2.aleo::get_live_state()),
        slot_at(IDS[1u32], shield_stake_b_test_v2.aleo::get_live_state()),
        slot_at(IDS[2u32], shield_stake_c_test_v2.aleo::get_live_state()),
        slot_at(IDS[3u32], shield_stake_d_test_v2.aleo::get_live_state()),
    ];
    let cash = credits.aleo::account.get_or_use(VAULT, 0u64) as u128;
    let supply = shield_shares_test_v2.aleo::total_supply.get(true);
    let nav = cash - reserved;
    let count = 0u8;
    let unassigned = 0u128;
    let height = std::ctx::block_height();
    for i: u32 in 0u32..4u32 {
        let slot = slots[i];
        assert_eq(slot.position.valuation_height, height);
        let used = slot.validator != VAULT;
        count += used ? 1u8 : 0u8;
        unassigned += used ? 0u128 : slot.position.total_assets;
        nav += slot.position.total_assets;
    }
    assert(count > 0u8 && supply > 0u128 && supply <= MAX_NATIVE && nav > 0u128);
    return Holdings { slots, count, unassigned, cash, supply, nav, free: vault_types::free_cash(cash, reserved, BUFFER), reserved };
}

final fn staking_details() -> [vault_types::StakingDetails; 4u32] {
    return [
        shield_stake_a_test_v2.aleo::get_staking_details(),
        shield_stake_b_test_v2.aleo::get_staking_details(),
        shield_stake_c_test_v2.aleo::get_staking_details(),
        shield_stake_d_test_v2.aleo::get_staking_details(),
    ];
}

final fn room(slot: Slot, d: vault_types::StakingDetails, target: u128, free: u128) -> u128 {
    assert_eq(slot.validator, d.validator);
    let limit = target < CAP ? target : CAP;
    let deficit = available(limit, slot.position.total_assets);
    let minimum = d.bonded == 0u128 ? MIN_BOND : UNIT;
    let eligible = slot.validator != VAULT && !slot.moving && d.in_committee && d.commission < 100u8
        && !credits.aleo::unbonding.contains(d.validator)
        && (d.bonded > 0u128 || d.is_open) && d.unbonding == 0u128 && slot.position.pending_withdrawal == 0u128
        && deficit >= minimum && free >= minimum;
    return eligible ? deficit : 0u128;
}

fn exit_priority(slot: Slot, d: vault_types::StakingDetails, target: u128) -> u128 {
    let eligible = d.unbonding == 0u128 && slot.position.pending_withdrawal == 0u128 && d.bonded > 0u128;
    return eligible ? available(slot.position.total_assets, target) + 1u128 : 0u128;
}

final fn publish(h: Holdings, seq: u64, queued: u128, paused: bool) {
    let cash = h.cash + h.unassigned;
    let summary = vault_types::VaultState {
        snapshot_id: seq, snapshot_height: std::ctx::block_height(),
        asset_id: 0field, share_program: 'shield_shares_test_v2', share_supply: h.supply,
        net_assets: h.nav, total_allocated: h.nav - (cash - h.reserved),
        vault_cash: cash, reserved_payouts: h.reserved, operating_buffer: BUFFER,
        free_cash: h.free, queued_shares: queued, strategy_count: h.count, pricing_paused: paused,
    };
    let rows = format_allocations(h.slots, h.nav, h.count);
    unassigned_cash.set(true, h.unassigned);
    vault_state.set(true, summary);
    allocation_rows.set(true, rows);
}

fn allocation(slot: Slot, used: bool, nav: u128, target: u128, weight: u16) -> vault_types::StrategyAllocation {
    let s = slot.position;
    let addr = slot_address(slot.id as identifier);
    let name = used ? slot.id : ('empty' as field);
    let kind = used ? ('staking' as field) : ('empty' as field);
    let metadata = vault_types::StrategyMetadata {
        program_name: name as identifier, program_address: used ? addr : VAULT,
        kind: kind as identifier, version: used ? 2u16 : 0u16, protocol: 'credits',
        destination: used ? slot.validator : VAULT, market_id: 0field, metadata_hash: 0field,
    };
    let assets = used ? s.total_assets : 0u128;
    let active = used && !slot.moving;
    return vault_types::StrategyAllocation {
        metadata, status: used ? (slot.moving ? 3u8 : 1u8) : 0u8, allocated_assets: assets,
        allocation_bps: (assets * 10_000u128 / nav) as u16,
        target_weight_bps: active ? weight : 0u16, target_assets: active ? target : 0u128,
        cap_assets: used ? CAP : 0u128, liquid_assets: used ? s.liquid_assets : 0u128,
        pending_withdrawal: used ? s.pending_withdrawal : 0u128, valuation_height: used ? s.valuation_height : 0u32,
    };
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
