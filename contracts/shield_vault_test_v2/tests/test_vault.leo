import shield_vault_test_v2.aleo;

// These are two distinct open committee members on Leo's built-in test ledger.
const A: address = aleo1rhgdu77hgyqd3xjj8ucu3jj9r2krwz6mnzyd80gncr5fxcwlh5rsvzp9px;
const B: address = aleo1s3ws5tra87fjycnjrwsjcrnw2qxr8jfqqdugnf0xzqqw29q9m5pqem2u4t;

program test_vault.aleo {
    @noupgrade
    constructor() {}

    // The test program is an intermediary, even when the signer is the deployer.
    // Direct signer transactions run on a fresh ledger in scripts/local-ledger.mjs.
    @test
    @should_fail
    fn indirect_initialization() -> Final {
        let setup = shield_vault_test_v2.aleo::initialize(A, 1000000u128);
        return final { setup.run(); };
    }

    @test
    @should_fail
    fn indirect_deposit() -> Final {
        let deposit = shield_vault_test_v2.aleo::deposit(1000000u128, 1000000u128);
        return final { deposit.run(); };
    }

    @test
    @should_fail
    fn unknown_strategy() -> Final {
        let allocate = shield_vault_test_v2.aleo::allocate('test_vault', A, 10000000000u128);
        return final { allocate.run(); };
    }

    @test
    @should_fail
    fn indirect_reconfiguration() -> Final {
        let change = shield_vault_test_v2.aleo::set_validator('shield_stake_a_test_v2', B);
        return final { change.run(); };
    }

    @test
    @should_fail
    fn untrusted_config_program() -> Final {
        let change = shield_vault_test_v2.aleo::set_validator('test_vault', B);
        return final { change.run(); };
    }

    @test
    @should_fail
    fn indirect_removal() -> Final {
        let change = shield_vault_test_v2.aleo::remove_validator('shield_stake_a_test_v2');
        return final { change.run(); };
    }

    @test
    @should_fail
    fn indirect_exit() -> Final {
        let change = shield_vault_test_v2.aleo::unstake('shield_stake_a_test_v2', 10000000000u128);
        return final { change.run(); };
    }

    @test
    fn escrow_earns_until_burn() {
        let payout = vault_types::redemption(18_000_000_000u128, 100_100_000_000u128, 100_000_000_000u128);
        assert_eq(payout, 18_018_000_000u128);
        assert_eq(vault_types::redemption(1_000_000u128, 82_082_000_000u128, 82_000_000_000u128), 1_001_000u128);
    }

    @test
    fn floor_once() {
        assert_eq(vault_types::redemption(3u128, 14u128, 5u128), 8u128);
        assert_eq(vault_types::redemption(1u128, 3u128, 4u128), 0u128);
        assert_eq(vault_types::deposit_shares(8u128, 14u128, 5u128), 2u128);
    }

    @test
    fn exact_assets_round_up() {
        // Burning two shares for eight assets at 14/5 would undercharge.
        assert_eq(vault_types::shares_for_assets(8u128, 14u128, 5u128), 3u128);
        assert_eq(vault_types::shares_for_assets(14u128, 14u128, 5u128), 5u128);
        // A higher NAV lets the same payout burn fewer shares.
        assert_eq(vault_types::shares_for_assets(8u128, 20u128, 5u128), 2u128);
    }

    @test
    fn product_exceeds_u128() {
        // Multiplying these inputs before dividing would overflow.
        let amount = vault_types::redemption(18_446_744_073_709_551_614u128,
            36_893_488_147_419_103_230u128, 18_446_744_073_709_551_615u128);
        assert_eq(amount, 36_893_488_147_419_103_228u128);
    }

    @test
    fn buffer_and_reserves() {
        assert_eq(vault_types::free_cash(20_000u128, 18_018u128, 2_000u128), 0u128);
        assert_eq(vault_types::free_cash(10_000u128, 0u128, 2_000u128), 8_000u128);
    }

    @test
    @should_fail
    fn reserves_exceed_cash() -> Final {
        return final {
            let cash = std::ctx::block_height() as u128;
            let amt = vault_types::free_cash(cash, cash + 1u128, 2u128);
            assert_eq(amt, 0u128);
        };
    }

    @test
    fn unbond_price_drift() {
        // The payout rose by a few microcredits between planning and inclusion.
        assert(vault_types::valid_unbond(3_000_000_000u128, 1_000_000_006u128, 10_000_000_000u128));
        assert(!vault_types::valid_unbond(1u128, 1_000_000_006u128, 40_000_000_000u128));
        assert(!vault_types::valid_unbond(3_000_000_007u128, 1_000_000_006u128, 40_000_000_000u128));
        // When the whole position is needed, a dust residual forces a full native exit.
        assert(vault_types::valid_unbond(12_000_000_000u128, 18_000_000_000u128, 12_000_000_010u128));
        assert(!vault_types::valid_unbond(0u128, 1u128, 10_000_000_000u128));
    }
}
