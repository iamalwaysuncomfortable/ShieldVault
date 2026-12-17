import shield_stake_a_test_v2.aleo;

program outsider.aleo {
    @noupgrade
    constructor() {}

    @test
    @should_fail
    fn only_vault_can_configure() -> Final {
        let init = shield_stake_a_test_v2.aleo::configure(aleo1rhgdu77hgyqd3xjj8ucu3jj9r2krwz6mnzyd80gncr5fxcwlh5rsvzp9px);
        return final { init.run(); };
    }

    @test
    @should_fail
    fn only_vault_can_disable() -> Final {
        let disable = shield_stake_a_test_v2.aleo::configure(shield_vault_test_v2.aleo);
        return final { disable.run(); };
    }
}
