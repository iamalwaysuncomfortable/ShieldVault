import vault_reader.aleo;

program test_reader.aleo {
    @noupgrade
    constructor() {}

    @test
    @should_fail
    fn no_uninitialized_price() -> Final {
        return final {
            let assets = vault_reader.aleo::allocation_assets('stake_a');
            assert_eq(assets, 0u128);
        };
    }

    @test
    @should_fail
    fn reject_untrusted_vault() -> Final {
        let check = vault_reader.aleo::check_snapshot('test_reader', 1u64);
        return final { check.run(); };
    }
}
