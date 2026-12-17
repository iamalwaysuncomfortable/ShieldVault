import shield_vault_test_v2.aleo;

// Optional consumer example. The vault has no dependency on this program.
program vault_reader_test_v2.aleo {
    @noupgrade
    constructor() {}

    // Leo views cannot nest. A read-only consumer can use both public mappings
    // in one evaluation. Slot order is not an identity.
    view fn allocation_assets(instance: identifier) -> u128 {
        let state = shield_vault_test_v2.aleo::vault_state.get(true);
        let rows = shield_vault_test_v2.aleo::allocation_rows.get(true);
        let found = false;
        let assets = 0u128;
        for i: u32 in 0u32..4u32 {
            let matches = i < (state.strategy_count as u32) && rows[i].metadata.program_name == instance;
            assets = matches ? rows[i].allocated_assets : assets;
            found = found || matches;
        }
        assert(found);
        return assets;
    }

    // A transaction can call the imported view directly. A router can also
    // read the same snapshot via the shared interface and a checked program ID.
    fn check_snapshot(public id: identifier, public expected: u64) -> Final {
        return final {
            assert_eq(id, 'shield_vault_test_v2');
            let report = shield_vault_test_v2.aleo::get_strategy_breakdown();
            let state = vault_types::IVault@(id)::vault_state.get(true);
            let rows = vault_types::IVault@(id)::allocation_rows.get(true);
            assert_eq(report.vault.snapshot_id, expected);
            assert_eq(state.snapshot_id, expected);
            assert(!state.pricing_paused);
            assert_eq(state.asset_id, 0field);
            assert_eq(state.share_program, 'shield_shares_test_v2');
            assert(state.strategy_count <= 4u8);
            let height = std::ctx::block_height();
            assert(height - state.snapshot_height <= 5u32);
            let total = 0u128;
            for i: u32 in 0u32..4u32 {
                let used = i < (state.strategy_count as u32);
                let row = rows[i];
                if used {
                    assert(height - row.valuation_height <= 5u32);
                    assert_eq(row.metadata.program_name, report.allocations[i].metadata.program_name);
                    assert_eq(row.allocated_assets, report.allocations[i].allocated_assets);
                }
                total += used ? row.allocated_assets : 0u128;
            }
            assert_eq(total, state.total_allocated);
            assert_eq(total + state.vault_cash - state.reserved_payouts, state.net_assets);
        };
    }
}
