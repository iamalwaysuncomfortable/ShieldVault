import credits.aleo;

// The strategy never pays the signer.
const VAULT: address = shield_vault_test_v2.aleo;
const INITIAL_BOND: u128 = 10_000_000_000u128;
const MIN_TOP_UP: u128 = 1_000_000u128;

program shield_stake_a_test_v2.aleo : vault_types::IStrategy {
    mapping configured_validator: bool => address;
    mapping state: bool => vault_types::StrategyState;

    @noupgrade
    constructor() {}

    // The vault address disables this slot. The withdrawal address always
    // remains the delegator itself, even when the validator changes.
    fn configure(public validator: address) -> Final {
        assert_eq(std::ctx::caller(), VAULT);
        let staker = std::ctx::addr();
        assert_neq(validator, staker);
        return final {
            assert(!credits.aleo::bonded.contains(staker));
            assert(!credits.aleo::unbonding.contains(staker));
            assert_eq(get_strategy_state().pending_withdrawal, 0u128);
            if validator == VAULT {
                configured_validator.remove(true);
            } else {
                let member = credits.aleo::committee.get(validator);
                assert(member.is_open && member.commission < 100u8);
                assert(!credits.aleo::unbonding.contains(validator));
                configured_validator.set(true, validator);
            }
            // Anyone can send cash here. Keep it in NAV and collectable even
            // while disabled, so a dust transfer cannot block reconfiguration.
            publish(0u128);
        };
    }

    // The native transition needs its validator before mappings can be read.
    // A stale transaction must fail if the vault has changed the destination.
    fn deposit(public assets: u128, public destination: address) -> Final {
        assert_eq(std::ctx::caller(), VAULT);
        assert(assets >= MIN_TOP_UP);
        let bond = credits.aleo::bond_public(destination, std::ctx::addr(), native_amount(assets));
        return final {
            let details = get_staking_details();
            assert_eq(destination, configured_validator.get(true));
            assert(details.in_committee && details.commission < 100u8);
            assert(details.bonded > 0u128 || (details.is_open && assets >= INITIAL_BOND));
            assert_eq(details.unbonding, 0u128);
            assert_eq(state.get(true).pending_withdrawal, 0u128);
            bond.run();
            publish(0u128);
        };
    }

    fn withdraw(public assets: u128) -> Final {
        assert_eq(std::ctx::caller(), VAULT);
        let unbond = credits.aleo::unbond_public(std::ctx::addr(), native_amount(assets));
        return final {
            // A second native unbond would restart the entire release timer, including
            // any stake the validator has already forced out.
            let details = get_staking_details();
            assert_eq(state.get(true).pending_withdrawal, 0u128);
            assert_eq(details.unbonding, 0u128);
            assert(assets <= details.bonded);
            unbond.run();
            // If the residual bond is below the minimum the entire bond is released.
            // Only the vault's actual request is owed, never that additional surplus.
            publish(assets);
        };
    }

    // Anyone can first call credits.aleo/claim_unbond_public(strategy) at maturity.
    // This path also sweeps cash received without a request, e.g. a forced exit.
    fn claim_withdraw(public assets: u128) -> Final {
        assert_eq(std::ctx::caller(), VAULT);
        let payment = credits.aleo::transfer_public(VAULT, native_amount(assets));
        return final {
            let pending = get_strategy_state().pending_withdrawal;
            let applied = assets < pending ? assets : pending;
            payment.run();
            publish(pending - applied);
        };
    }

    fn update_valuation() -> Final {
        return final { publish(get_strategy_state().pending_withdrawal); };
    }

    view fn get_strategy_state() -> vault_types::StrategyState {
        return state.get_or_use(true, empty_state());
    }

    // Read each native holding once. A third-party claim moves unbonding into
    // cash and can remove withdraw[staker] if the entire bond was released.
    view fn get_live_state() -> vault_types::StrategyState {
        let staker = std::ctx::addr();
        let validator = configured_validator.get_or_use(true, VAULT);
        let cash = credits.aleo::account.get_or_use(staker, 0u64) as u128;
        let bond = credits.aleo::bonded.get_or_use(staker, credits.aleo::bond_state {
            validator, microcredits: 0u64,
        });
        let release = credits.aleo::unbonding.get_or_use(staker, credits.aleo::unbond_state {
            microcredits: 0u64, height: 0u32,
        });
        assert_eq(bond.validator, validator);
        if bond.microcredits > 0u64 || release.microcredits > 0u64 {
            // Views eagerly evaluate both branches. A distinct sentinel keeps an
            // absent withdrawal entry safe only when no native stake remains.
            assert_eq(credits.aleo::withdraw.get_or_use(staker, VAULT), staker);
        }
        let prior = state.get_or_use(true, empty_state());
        return vault_types::StrategyState {
            total_assets: cash + (bond.microcredits as u128) + (release.microcredits as u128),
            liquid_assets: cash,
            pending_withdrawal: prior.pending_withdrawal,
            valuation_height: std::ctx::block_height(),
        };
    }

    view fn get_staking_details() -> vault_types::StakingDetails {
        let staker = std::ctx::addr();
        let validator = configured_validator.get_or_use(true, VAULT);
        let bond = credits.aleo::bonded.get_or_use(staker, credits.aleo::bond_state {
            validator, microcredits: 0u64,
        });
        let release = credits.aleo::unbonding.get_or_use(staker, credits.aleo::unbond_state {
            microcredits: 0u64, height: 0u32,
        });
        let committee = credits.aleo::committee.get_or_use(validator, credits.aleo::committee_state {
            is_open: false, commission: 0u8,
        });
        assert_eq(bond.validator, validator);
        return vault_types::StakingDetails {
            validator,
            commission: committee.commission,
            bonded: bond.microcredits as u128,
            unbonding: release.microcredits as u128,
            unlock_height: release.height,
            in_committee: credits.aleo::committee.contains(validator),
            is_open: committee.is_open,
        };
    }
}

fn empty_state() -> vault_types::StrategyState {
    return vault_types::StrategyState {
        total_assets: 0u128, liquid_assets: 0u128, pending_withdrawal: 0u128, valuation_height: 0u32,
    };
}

fn native_amount(assets: u128) -> u64 {
    assert(assets > 0u128 && assets <= 18_446_744_073_709_551_615u128);
    return assets as u64;
}

// Publish after the fixed credits.aleo futures so the snapshot reflects actual
// settlement, including any cash already present. Those native finalizers cannot
// call back into this program. A failed reconciliation reverts the entire action.
final fn publish(pending: u128) {
    let live = get_live_state();
    assert(pending <= live.total_assets);
    state.set(true, vault_types::StrategyState {
        total_assets: live.total_assets,
        liquid_assets: live.liquid_assets,
        pending_withdrawal: pending,
        valuation_height: live.valuation_height,
    });
}
