import stake_a.aleo;

program outsider.aleo {
    @noupgrade
    constructor() {}

    @test
    @should_fail
    fn only_vault_can_initialize() -> Final {
        let init = stake_a.aleo::initialize(aleo1rhgdu77hgyqd3xjj8ucu3jj9r2krwz6mnzyd80gncr5fxcwlh5rsvzp9px);
        return final { init.run(); };
    }
}
