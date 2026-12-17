import vault_reader_test_v2.aleo;

program test_reader.aleo {
    @noupgrade
    constructor() {}

    @test
    @should_fail
    fn no_uninitialized_price() -> Final {
        return final {
            let assets = vault_reader_test_v2.aleo::allocation_assets('shield_stake_a_test_v2');
            assert_eq(assets, 0u128);
        };
    }

    @test
    @should_fail
    fn reject_untrusted_vault() -> Final {
        let check = vault_reader_test_v2.aleo::check_snapshot('test_reader', 1u64);
        return final { check.run(); };
    }
}
