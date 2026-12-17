// A test caller with the pinned vault ID, deployed only on Leo's in-memory ledger.
// Use real credits.aleo balances, committee entries and native futures throughout.
import credits.aleo;
import shield_stake_a_test_v2.aleo;

const STRATEGY: address = shield_stake_a_test_v2.aleo;
const VALIDATOR: address = aleo1rhgdu77hgyqd3xjj8ucu3jj9r2krwz6mnzyd80gncr5fxcwlh5rsvzp9px;
const OTHER: address = aleo1s3ws5tra87fjycnjrwsjcrnw2qxr8jfqqdugnf0xzqqw29q9m5pqem2u4t;

program shield_vault_test_v2.aleo {
    @noupgrade
    constructor() {}

    @test
    fn full_exit_tracks_request() -> Final {
        let init = shield_stake_a_test_v2.aleo::configure(VALIDATOR);
        let fund = credits.aleo::transfer_public_as_signer(STRATEGY, 12_000_000_000u64);
        let bond = shield_stake_a_test_v2.aleo::deposit(12_000_000_000u128, VALIDATOR);
        let unbond = shield_stake_a_test_v2.aleo::withdraw(3_000_000_000u128);
        let refresh = shield_stake_a_test_v2.aleo::update_valuation();
        let signer = std::ctx::signer();
        return final {
            assert_eq(std::ctx::program_owner(), signer);
            init.run();
            fund.run();
            bond.run();
            assert_eq(credits.aleo::withdraw.get(STRATEGY), STRATEGY);
            assert_eq(credits.aleo::bonded.get(STRATEGY).validator, VALIDATOR);
            unbond.run();
            refresh.run();
            let report = shield_stake_a_test_v2.aleo::get_strategy_state();
            let details = shield_stake_a_test_v2.aleo::get_staking_details();
            assert_eq(report.total_assets, 12_000_000_000u128);
            assert_eq(report.liquid_assets, 0u128);
            assert_eq(report.pending_withdrawal, 3_000_000_000u128);
            assert_eq(report.valuation_height, std::ctx::block_height());
            assert_eq(details.validator, VALIDATOR);
            assert_eq(details.bonded, 0u128);
            assert_eq(details.unbonding, 12_000_000_000u128);
            assert_eq(details.unlock_height, std::ctx::block_height() + 360u32);
            assert(details.in_committee && details.is_open);
            assert_eq(details.commission, 21u8);
        };
    }

    @test
    fn top_up_partial_exit_and_payment() -> Final {
        let init = shield_stake_a_test_v2.aleo::configure(VALIDATOR);
        let fund = credits.aleo::transfer_public_as_signer(STRATEGY, 12_001_000_000u64);
        let bond = shield_stake_a_test_v2.aleo::deposit(12_000_000_000u128, VALIDATOR);
        let top_up = shield_stake_a_test_v2.aleo::deposit(1_000_000u128, VALIDATOR);
        let unbond = shield_stake_a_test_v2.aleo::withdraw(2_001_000_000u128);
        // Cash received while waiting can pay down the same pending return.
        let cash = credits.aleo::transfer_public_as_signer(STRATEGY, 800_000_000u64);
        let pay = shield_stake_a_test_v2.aleo::claim_withdraw(800_000_000u128);
        let vault = std::ctx::addr();
        return final {
            init.run();
            fund.run();
            bond.run();
            top_up.run();
            unbond.run();
            cash.run();
            let old = shield_stake_a_test_v2.aleo::get_strategy_state();
            let live = shield_stake_a_test_v2.aleo::get_live_state();
            assert_eq(old.liquid_assets, 0u128);
            assert_eq(live.liquid_assets, 800_000_000u128);
            assert_eq(live.total_assets, 12_801_000_000u128);
            let before = credits.aleo::account.get_or_use(vault, 0u64);
            pay.run();
            assert_eq(credits.aleo::account.get(vault), before + 800_000_000u64);
            let report = shield_stake_a_test_v2.aleo::state.get(true);
            let details = shield_stake_a_test_v2.aleo::get_staking_details();
            assert_eq(report.pending_withdrawal, 1_201_000_000u128);
            assert_eq(report.total_assets, 12_001_000_000u128);
            assert_eq(report.liquid_assets, 0u128);
            assert_eq(details.bonded, 10_000_000_000u128);
            assert_eq(details.unbonding, 2_001_000_000u128);
        };
    }

    @test
    fn prefunded_cash_sweep() -> Final {
        let fund = credits.aleo::transfer_public_as_signer(STRATEGY, 7u64);
        let init = shield_stake_a_test_v2.aleo::configure(VALIDATOR);
        let sweep = shield_stake_a_test_v2.aleo::claim_withdraw(7u128);
        let vault = std::ctx::addr();
        return final {
            fund.run();
            init.run();
            assert_eq(shield_stake_a_test_v2.aleo::get_strategy_state().total_assets, 7u128);
            sweep.run();
            assert_eq(credits.aleo::account.get(vault), 7u64);
            assert_eq(shield_stake_a_test_v2.aleo::get_strategy_state().total_assets, 0u128);
            assert_eq(shield_stake_a_test_v2.aleo::get_strategy_state().pending_withdrawal, 0u128);
        };
    }

    @test
    @should_fail
    fn no_switch_while_bonded() -> Final {
        let init = shield_stake_a_test_v2.aleo::configure(VALIDATOR);
        let fund = credits.aleo::transfer_public_as_signer(STRATEGY, 10_000_000_000u64);
        let bond = shield_stake_a_test_v2.aleo::deposit(10_000_000_000u128, VALIDATOR);
        let change = shield_stake_a_test_v2.aleo::configure(OTHER);
        return final { init.run(); fund.run(); bond.run(); change.run(); };
    }

    @test
    @should_fail
    fn cannot_substitute_validator() -> Final {
        let init = shield_stake_a_test_v2.aleo::configure(VALIDATOR);
        let fund = credits.aleo::transfer_public_as_signer(STRATEGY, 10_000_000_000u64);
        let bond = shield_stake_a_test_v2.aleo::deposit(10_000_000_000u128, OTHER);
        return final { init.run(); fund.run(); bond.run(); };
    }

    @test
    @should_fail
    fn no_inactive_validator_at_setup() -> Final {
        let init = shield_stake_a_test_v2.aleo::configure(credits.aleo);
        return final { init.run(); };
    }

    @test
    @should_fail
    fn cannot_spend_unbonding() -> Final {
        let init = shield_stake_a_test_v2.aleo::configure(VALIDATOR);
        let fund = credits.aleo::transfer_public_as_signer(STRATEGY, 10_000_000_000u64);
        let bond = shield_stake_a_test_v2.aleo::deposit(10_000_000_000u128, VALIDATOR);
        let unbond = shield_stake_a_test_v2.aleo::withdraw(1_000_000u128);
        let pay = shield_stake_a_test_v2.aleo::claim_withdraw(1_000_000u128);
        return final { init.run(); fund.run(); bond.run(); unbond.run(); pay.run(); };
    }

    @test
    @should_fail
    fn no_subcredit_top_up() -> Final {
        let init = shield_stake_a_test_v2.aleo::configure(VALIDATOR);
        let fund = credits.aleo::transfer_public_as_signer(STRATEGY, 10_000_999_999u64);
        let bond = shield_stake_a_test_v2.aleo::deposit(10_000_000_000u128, VALIDATOR);
        let dust = shield_stake_a_test_v2.aleo::deposit(999_999u128, VALIDATOR);
        return final { init.run(); fund.run(); bond.run(); dust.run(); };
    }

    @test
    @should_fail
    fn cannot_reset_unlock_height() -> Final {
        let init = shield_stake_a_test_v2.aleo::configure(VALIDATOR);
        let fund = credits.aleo::transfer_public_as_signer(STRATEGY, 20_000_000_000u64);
        let bond = shield_stake_a_test_v2.aleo::deposit(20_000_000_000u128, VALIDATOR);
        let first = shield_stake_a_test_v2.aleo::withdraw(1_000_000_000u128);
        // Even after paying in full from other cash, the native unbond is outstanding.
        let cash = credits.aleo::transfer_public_as_signer(STRATEGY, 1_000_000_000u64);
        let pay = shield_stake_a_test_v2.aleo::claim_withdraw(1_000_000_000u128);
        let second = shield_stake_a_test_v2.aleo::withdraw(1_000_000_000u128);
        return final {
            init.run();
            fund.run();
            bond.run();
            first.run();
            cash.run();
            pay.run();
            second.run();
        };
    }

    @test
    @should_fail
    fn below_native_minimum() -> Final {
        let init = shield_stake_a_test_v2.aleo::configure(VALIDATOR);
        let fund = credits.aleo::transfer_public_as_signer(STRATEGY, 9_999_999_999u64);
        let bond = shield_stake_a_test_v2.aleo::deposit(9_999_999_999u128, VALIDATOR);
        return final { init.run(); fund.run(); bond.run(); };
    }

    @test
    @should_fail
    fn cannot_truncate_payment_to_u64() -> Final {
        let fund = credits.aleo::transfer_public_as_signer(STRATEGY, 1u64);
        let init = shield_stake_a_test_v2.aleo::configure(VALIDATOR);
        let sweep = shield_stake_a_test_v2.aleo::claim_withdraw(18_446_744_073_709_551_617u128);
        return final { fund.run(); init.run(); sweep.run(); };
    }

    @test
    fn disabled_views_and_cash_sweep() -> Final {
        let cash = credits.aleo::transfer_public_as_signer(STRATEGY, 7u64);
        let collect = shield_stake_a_test_v2.aleo::claim_withdraw(7u128);
        let vault = std::ctx::addr();
        return final {
            cash.run();
            let idle = shield_stake_a_test_v2.aleo::get_staking_details();
            assert_eq(idle.validator, vault);
            assert(!idle.is_open && !idle.in_committee);
            assert_eq(idle.bonded + idle.unbonding, 0u128);
            assert_eq(shield_stake_a_test_v2.aleo::get_strategy_state().total_assets, 0u128);
            assert_eq(shield_stake_a_test_v2.aleo::get_live_state().total_assets, 7u128);
            collect.run();
            assert_eq(credits.aleo::account.get(vault), 7u64);
            assert_eq(shield_stake_a_test_v2.aleo::get_live_state().total_assets, 0u128);
        };
    }

    @test
    fn disable_unused_slot() -> Final {
        let vault = std::ctx::addr();
        let disable = shield_stake_a_test_v2.aleo::configure(vault);
        return final {
            disable.run();
            assert(!shield_stake_a_test_v2.aleo::configured_validator.contains(true));
            assert_eq(shield_stake_a_test_v2.aleo::get_staking_details().validator, vault);
        };
    }

    @test
    fn switch_disable_and_reuse() -> Final {
        let vault = std::ctx::addr();
        let init = shield_stake_a_test_v2.aleo::configure(VALIDATOR);
        let dust = credits.aleo::transfer_public_as_signer(STRATEGY, 9u64);
        let change = shield_stake_a_test_v2.aleo::configure(OTHER);
        let disable = shield_stake_a_test_v2.aleo::configure(vault);
        let reuse = shield_stake_a_test_v2.aleo::configure(VALIDATOR);
        return final {
            init.run();
            dust.run();
            change.run();
            assert_eq(shield_stake_a_test_v2.aleo::get_staking_details().validator, OTHER);
            disable.run();
            assert(!shield_stake_a_test_v2.aleo::configured_validator.contains(true));
            assert_eq(shield_stake_a_test_v2.aleo::get_staking_details().validator, vault);
            assert_eq(shield_stake_a_test_v2.aleo::get_live_state().liquid_assets, 9u128);
            reuse.run();
            assert_eq(shield_stake_a_test_v2.aleo::configured_validator.get(true), VALIDATOR);
            assert_eq(shield_stake_a_test_v2.aleo::get_strategy_state().total_assets, 9u128);
        };
    }

    @test
    @should_fail
    fn cannot_deposit_when_disabled() -> Final {
        let init = shield_stake_a_test_v2.aleo::configure(VALIDATOR);
        let disable = shield_stake_a_test_v2.aleo::configure(std::ctx::addr());
        let fund = credits.aleo::transfer_public_as_signer(STRATEGY, 10_000_000_000u64);
        let bond = shield_stake_a_test_v2.aleo::deposit(10_000_000_000u128, VALIDATOR);
        return final { init.run(); disable.run(); fund.run(); bond.run(); };
    }

    @test
    @should_fail
    fn no_disable_during_release() -> Final {
        let init = shield_stake_a_test_v2.aleo::configure(VALIDATOR);
        let fund = credits.aleo::transfer_public_as_signer(STRATEGY, 10_001_000_000u64);
        let bond = shield_stake_a_test_v2.aleo::deposit(10_000_000_000u128, VALIDATOR);
        let unbond = shield_stake_a_test_v2.aleo::withdraw(1_000_000u128);
        let pay = shield_stake_a_test_v2.aleo::claim_withdraw(1_000_000u128);
        let disable = shield_stake_a_test_v2.aleo::configure(std::ctx::addr());
        return final {
            init.run();
            fund.run();
            bond.run();
            unbond.run();
            pay.run();
            disable.run();
        };
    }
}
