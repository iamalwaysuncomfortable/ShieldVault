// Test-only caller with the vault's program ID. The production token has no test
// hooks. The second test program models a holder who can approve this caller.
import shield_shares_test_v1.aleo;

interface Holder {
    fn allow_vault(public amount: u128) -> Final;
    fn try_mint() -> Final;
    fn try_burn() -> Final;
}

program shield_vault_test_v1.aleo {
    mapping settlement_shares: bool => u128;

    @noupgrade
    constructor() {}

    @test
    fn priced_settlement() -> Final {
        let issue = shield_shares_test_v1.aleo::mint_priced(share_holder.aleo, 90u128);
        let approve = Holder@('share_holder')::allow_vault(80u128);
        let redeem = shield_shares_test_v1.aleo::burn_priced(share_holder.aleo, 75u128);
        return final {
            settlement_shares.set(true, 100u128);
            issue.run();
            settlement_shares.remove(true);
            assert_eq(shield_shares_test_v1.aleo::get_total_supply(), 100u128);
            approve.run();
            settlement_shares.set(true, 65u128);
            redeem.run();
            settlement_shares.remove(true);
            assert_eq(shield_shares_test_v1.aleo::get_balance(share_holder.aleo), 35u128);
            assert_eq(shield_shares_test_v1.aleo::get_total_supply(), 35u128);
            assert_eq(shield_shares_test_v1.aleo::get_allowance(share_holder.aleo, shield_vault_test_v1.aleo), 15u128);
            assert(!settlement_shares.contains(true));
        };
    }

    @test
    @should_fail
    fn priced_mint_below_minimum() -> Final {
        let issue = shield_shares_test_v1.aleo::mint_priced(share_holder.aleo, 90u128);
        return final { settlement_shares.set(true, 89u128); issue.run(); };
    }

    @test
    @should_fail
    fn priced_mint_zero_minimum() -> Final {
        let issue = shield_shares_test_v1.aleo::mint_priced(share_holder.aleo, 0u128);
        return final { settlement_shares.set(true, 100u128); issue.run(); };
    }

    @test
    @should_fail
    fn priced_mint_cap() -> Final {
        let issue = shield_shares_test_v1.aleo::mint_priced(share_holder.aleo, 1u128);
        return final { settlement_shares.set(true, 18_446_744_073_709_551_616u128); issue.run(); };
    }

    @test
    @should_fail
    fn priced_mint_missing_quote() -> Final {
        let issue = shield_shares_test_v1.aleo::mint_priced(share_holder.aleo, 1u128);
        return final { issue.run(); };
    }

    @test
    @should_fail
    fn priced_burn_above_maximum() -> Final {
        let issue = shield_shares_test_v1.aleo::mint_public(share_holder.aleo, 100u128);
        let approve = Holder@('share_holder')::allow_vault(100u128);
        let redeem = shield_shares_test_v1.aleo::burn_priced(share_holder.aleo, 75u128);
        return final { issue.run(); approve.run(); settlement_shares.set(true, 76u128); redeem.run(); };
    }

    @test
    @should_fail
    fn priced_burn_exceeds_approval() -> Final {
        let issue = shield_shares_test_v1.aleo::mint_public(share_holder.aleo, 100u128);
        let approve = Holder@('share_holder')::allow_vault(50u128);
        let redeem = shield_shares_test_v1.aleo::burn_priced(share_holder.aleo, 75u128);
        return final { issue.run(); approve.run(); settlement_shares.set(true, 51u128); redeem.run(); };
    }

    @test
    @should_fail
    fn priced_burn_zero() -> Final {
        let issue = shield_shares_test_v1.aleo::mint_public(share_holder.aleo, 100u128);
        let approve = Holder@('share_holder')::allow_vault(50u128);
        let redeem = shield_shares_test_v1.aleo::burn_priced(share_holder.aleo, 50u128);
        return final { issue.run(); approve.run(); settlement_shares.set(true, 0u128); redeem.run(); };
    }

    @test
    @should_fail
    fn priced_burn_cannot_use_escrow() -> Final {
        let issue = shield_shares_test_v1.aleo::mint_public(shield_vault_test_v1.aleo, 100u128);
        let redeem = shield_shares_test_v1.aleo::burn_priced(shield_vault_test_v1.aleo, 1u128);
        return final { issue.run(); settlement_shares.set(true, 1u128); redeem.run(); };
    }

    @test
    @should_fail
    fn outsider_priced_mint() -> Final {
        let issue = Holder@('share_holder')::try_mint();
        return final { settlement_shares.set(true, 1u128); issue.run(); };
    }

    @test
    @should_fail
    fn outsider_priced_burn() -> Final {
        let issue = shield_shares_test_v1.aleo::mint_public(share_holder.aleo, 100u128);
        let approve = Holder@('share_holder')::allow_vault(50u128);
        let redeem = Holder@('share_holder')::try_burn();
        return final { issue.run(); approve.run(); settlement_shares.set(true, 1u128); redeem.run(); };
    }

    @test
    fn test_deposit_and_redeem() -> Final {
        assert_eq(std::ctx::addr(), shield_vault_test_v1.aleo);
        let mint = shield_shares_test_v1.aleo::mint_public(share_holder.aleo, 120u128);
        let approve = Holder@('share_holder')::allow_vault(90u128);
        let redeem = shield_shares_test_v1.aleo::burn_public(share_holder.aleo, 50u128);
        return final {
            mint.run();
            approve.run();
            redeem.run();
            assert_eq(shield_shares_test_v1.aleo::get_allowance(share_holder.aleo, shield_vault_test_v1.aleo), 40u128);
            assert_eq(shield_shares_test_v1.aleo::get_balance(share_holder.aleo), 70u128);
            assert_eq(shield_shares_test_v1.aleo::total_supply.get(true), 70u128);
        };
    }

    @test
    fn test_escrow_return_and_burn() -> Final {
        let seed = shield_shares_test_v1.aleo::mint_public(shield_vault_test_v1.aleo, 5u128);
        let mint = shield_shares_test_v1.aleo::mint_public(share_holder.aleo, 100u128);
        let approve = Holder@('share_holder')::allow_vault(100u128);
        let escrow = shield_shares_test_v1.aleo::transfer_from_public(share_holder.aleo, shield_vault_test_v1.aleo, 100u128);
        let cancel = shield_shares_test_v1.aleo::transfer_public(share_holder.aleo, 20u128);
        let fund = shield_shares_test_v1.aleo::burn_public(shield_vault_test_v1.aleo, 80u128);
        return final {
            seed.run();
            mint.run();
            approve.run();
            escrow.run();
            assert_eq(shield_shares_test_v1.aleo::get_balance(shield_vault_test_v1.aleo), 105u128);
            assert_eq(shield_shares_test_v1.aleo::get_balance(share_holder.aleo), 0u128);
            assert_eq(shield_shares_test_v1.aleo::get_allowance(share_holder.aleo, shield_vault_test_v1.aleo), 0u128);
            assert_eq(shield_shares_test_v1.aleo::get_total_supply(), 105u128);
            cancel.run();
            fund.run();
            assert_eq(shield_shares_test_v1.aleo::get_balance(shield_vault_test_v1.aleo), 5u128);
            assert_eq(shield_shares_test_v1.aleo::get_balance(share_holder.aleo), 20u128);
            assert_eq(shield_shares_test_v1.aleo::get_total_supply(), 25u128);
        };
    }

    @test
    @should_fail
    fn test_over_burn_allowance() -> Final {
        let mint = shield_shares_test_v1.aleo::mint_public(share_holder.aleo, 120u128);
        let approve = Holder@('share_holder')::allow_vault(90u128);
        let redeem = shield_shares_test_v1.aleo::burn_public(share_holder.aleo, 91u128);
        return final {
            mint.run();
            approve.run();
            redeem.run();
        };
    }

    @test
    @should_fail
    fn test_allowance_cannot_be_reused() -> Final {
        let mint = shield_shares_test_v1.aleo::mint_public(share_holder.aleo, 10u128);
        let approve = Holder@('share_holder')::allow_vault(5u128);
        let escrow = shield_shares_test_v1.aleo::transfer_from_public(share_holder.aleo, shield_vault_test_v1.aleo, 5u128);
        let spend = shield_shares_test_v1.aleo::transfer_from_public(share_holder.aleo, shield_vault_test_v1.aleo, 1u128);
        return final {
            mint.run();
            approve.run();
            escrow.run();
            spend.run();
        };
    }

    @test
    @should_fail
    fn test_supply_cap() -> Final {
        let mint = shield_shares_test_v1.aleo::mint_public(shield_vault_test_v1.aleo, 18_446_744_073_709_551_615u128);
        let overflow = shield_shares_test_v1.aleo::mint_public(share_holder.aleo, 1u128);
        return final {
            mint.run();
            overflow.run();
        };
    }

    @test
    fn test_max_supply() -> Final {
        let mint = shield_shares_test_v1.aleo::mint_public(shield_vault_test_v1.aleo, 18_446_744_073_709_551_615u128);
        return final {
            mint.run();
            assert_eq(shield_shares_test_v1.aleo::get_total_supply(), 18_446_744_073_709_551_615u128);
        };
    }

    @test
    @should_fail
    fn test_zero_mint() -> Final {
        let mint = shield_shares_test_v1.aleo::mint_public(shield_vault_test_v1.aleo, 0u128);
        return final { mint.run(); };
    }

    fn issue_to_holder() -> Final {
        let mint = shield_shares_test_v1.aleo::mint_public(share_holder.aleo, 10u128);
        return final {
            mint.run();
        };
    }
}
