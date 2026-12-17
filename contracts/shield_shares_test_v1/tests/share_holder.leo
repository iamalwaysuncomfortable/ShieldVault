import shield_shares_test_v1.aleo;

interface TestVault {
    fn issue_to_holder() -> Final;
}

program share_holder.aleo {
    @noupgrade
    constructor() {}

    fn try_mint() -> Final {
        let issue = shield_shares_test_v1.aleo::mint_priced(share_holder.aleo, 1u128);
        return final { issue.run(); };
    }

    fn try_burn() -> Final {
        let redeem = shield_shares_test_v1.aleo::burn_priced(share_holder.aleo, 1u128);
        return final { redeem.run(); };
    }

    fn allow_vault(public amount: u128) -> Final {
        let approve = shield_shares_test_v1.aleo::approve_public(shield_vault_test_v1.aleo, amount);
        return final { approve.run(); };
    }

    @test
    fn test_approvals() -> Final {
        let first = shield_shares_test_v1.aleo::approve_public(shield_vault_test_v1.aleo, 12u128);
        let second = shield_shares_test_v1.aleo::approve_public(shield_vault_test_v1.aleo, 4u128);
        let revoke = shield_shares_test_v1.aleo::unapprove_public(shield_vault_test_v1.aleo, 9u128);
        return final {
            first.run();
            second.run();
            revoke.run();
            assert_eq(shield_shares_test_v1.aleo::get_allowance(share_holder.aleo, shield_vault_test_v1.aleo), 7u128);
            assert_eq(shield_shares_test_v1.aleo::get_allowance(share_holder.aleo, someone_else.aleo), 0u128);
            assert_eq(shield_shares_test_v1.aleo::get_total_supply(), 0u128);
        };
    }

    @test
    fn test_transfers() -> Final {
        assert_eq(shield_shares_test_v1.aleo::decimals(), 6u8);
        assert_eq(shield_shares_test_v1.aleo::symbol(), 'shALEO');
        let mint = TestVault@('shield_vault_test_v1')::issue_to_holder();
        let transfer = shield_shares_test_v1.aleo::transfer_public(someone_else.aleo, 4u128);
        let to_self = shield_shares_test_v1.aleo::transfer_public(share_holder.aleo, 6u128);
        return final {
            mint.run();
            transfer.run();
            to_self.run();
            assert_eq(shield_shares_test_v1.aleo::get_balance(share_holder.aleo), 6u128);
            assert_eq(shield_shares_test_v1.aleo::get_balance(someone_else.aleo), 4u128);
            assert_eq(shield_shares_test_v1.aleo::get_total_supply(), 10u128);
        };
    }

    @test
    @should_fail
    fn test_overdraft() -> Final {
        let mint = TestVault@('shield_vault_test_v1')::issue_to_holder();
        let send = shield_shares_test_v1.aleo::transfer_public(someone_else.aleo, 11u128);
        return final {
            mint.run();
            send.run();
        };
    }

    @test
    @should_fail
    fn test_non_vault_mint() -> Final {
        let mint = shield_shares_test_v1.aleo::mint_public(share_holder.aleo, 10u128);
        return final { mint.run(); };
    }

    @test
    @should_fail
    fn test_non_vault_burn() -> Final {
        let mint = TestVault@('shield_vault_test_v1')::issue_to_holder();
        let approve = shield_shares_test_v1.aleo::approve_public(shield_vault_test_v1.aleo, 10u128);
        let burn = shield_shares_test_v1.aleo::burn_public(share_holder.aleo, 10u128);
        return final {
            mint.run();
            approve.run();
            burn.run();
        };
    }

    @test
    @should_fail
    fn test_untracked_escrow() -> Final {
        let mint = TestVault@('shield_vault_test_v1')::issue_to_holder();
        let send = shield_shares_test_v1.aleo::transfer_public(shield_vault_test_v1.aleo, 1u128);
        return final {
            mint.run();
            send.run();
        };
    }

    @test
    @should_fail
    fn test_untracked_delegated_escrow() -> Final {
        let mint = TestVault@('shield_vault_test_v1')::issue_to_holder();
        let approve = shield_shares_test_v1.aleo::approve_public(share_holder.aleo, 10u128);
        let send = shield_shares_test_v1.aleo::transfer_from_public(share_holder.aleo, shield_vault_test_v1.aleo, 1u128);
        return final {
            mint.run();
            approve.run();
            send.run();
        };
    }
}
