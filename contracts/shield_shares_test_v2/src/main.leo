// Public transfer and approval subset of the ARC-22 draft. This immutable
// share token has no private records, freeze list, admin or recovery key.
const VAULT: address = shield_vault_test_v2.aleo;
const MAX_SUPPLY: u128 = 18_446_744_073_709_551_615u128;

// Read only the temporary settlement amount from the pinned vault. A dynamic
// mapping read avoids an import cycle between the vault and its share token.
interface Settlement {
    mapping settlement_shares: bool => u128;
}

export struct TokenAllowance {
    account: address,
    spender: address,
}

program shield_shares_test_v2.aleo {
    mapping balances: address => u128;
    mapping allowances: TokenAllowance => u128;
    mapping total_supply: bool => u128;

    @noupgrade
    constructor() {}

    fn decimals() -> u8 { return 6u8; }
    fn symbol() -> identifier { return 'shALEO'; }

    view fn get_total_supply() -> u128 {
        return total_supply.get_or_use(true, 0u128);
    }

    view fn get_balance(owner: address) -> u128 {
        return balances.get_or_use(owner, 0u128);
    }

    view fn get_allowance(owner: address, spender: address) -> u128 {
        return allowances.get_or_use(TokenAllowance { account: owner, spender }, 0u128);
    }

    fn mint_public(public recipient: address, public amount: u128) -> Final {
        assert_eq(std::ctx::caller(), VAULT);
        assert(amount > 0u128);
        return final { mint_shares(recipient, amount); };
    }

    fn burn_public(public owner: address, public amount: u128) -> Final {
        assert_eq(std::ctx::caller(), VAULT);
        assert(amount > 0u128);
        return final {
            // Immediate withdrawal consumes an approval. For a funded request
            // the vault already spent that approval when it took custody.
            if owner != VAULT {
                spend_allowance(owner, VAULT, amount);
            }
            burn_shares(owner, amount);
        };
    }

    fn mint_priced(public recipient: address, public min_shares: u128) -> Final {
        assert_eq(std::ctx::caller(), VAULT);
        assert(min_shares > 0u128);
        return final {
            let amount = Settlement@('shield_vault_test_v2')::settlement_shares.get(true);
            assert(amount >= min_shares);
            mint_shares(recipient, amount);
        };
    }

    fn burn_priced(public holder: address, public max_shares: u128) -> Final {
        assert_eq(std::ctx::caller(), VAULT);
        assert_neq(holder, VAULT);
        return final {
            let amount = Settlement@('shield_vault_test_v2')::settlement_shares.get(true);
            assert(amount > 0u128 && amount <= max_shares);
            spend_allowance(holder, VAULT, amount);
            burn_shares(holder, amount);
        };
    }

    // Approvals are deltas. Authority always belongs to the immediate caller.
    fn approve_public(public spender: address, public amount: u128) -> Final {
        let key = TokenAllowance { account: std::ctx::caller(), spender };
        return final {
            allowances.set(key, allowances.get_or_use(key, 0u128) + amount);
        };
    }

    fn unapprove_public(public spender: address, public amount: u128) -> Final {
        let owner = std::ctx::caller();
        return final { spend_allowance(owner, spender, amount); };
    }

    fn transfer_public(public recipient: address, public amount: u128) -> Final {
        let owner = std::ctx::caller();
        assert_neq(recipient, VAULT);
        return final { move_shares(owner, recipient, amount); };
    }

    fn transfer_from_public(
        public owner: address,
        public recipient: address,
        public amount: u128,
    ) -> Final {
        let spender = std::ctx::caller();
        // Only a vault withdrawal can create an escrow balance. There is no
        // recovery authority for shares sent directly to the vault.
        assert(recipient != VAULT || spender == VAULT);
        return final {
            spend_allowance(owner, spender, amount);
            move_shares(owner, recipient, amount);
        };
    }
}

final fn mint_shares(recipient: address, amount: u128) {
    let supply = total_supply.get_or_use(true, 0u128) + amount;
    assert(supply <= MAX_SUPPLY);
    total_supply.set(true, supply);
    balances.set(recipient, balances.get_or_use(recipient, 0u128) + amount);
}

final fn burn_shares(owner: address, amount: u128) {
    balances.set(owner, balances.get(owner) - amount);
    total_supply.set(true, total_supply.get(true) - amount);
}

// Checked subtraction rejects missing or insufficient approvals and balances.
final fn spend_allowance(owner: address, spender: address, amount: u128) {
    let key = TokenAllowance { account: owner, spender };
    allowances.set(key, allowances.get(key) - amount);
}

final fn move_shares(owner: address, recipient: address, amount: u128) {
    assert(amount > 0u128);
    assert_neq(recipient, shield_shares_test_v2.aleo);
    balances.set(owner, balances.get(owner) - amount);
    // Read after the debit so a self-transfer preserves the balance.
    balances.set(recipient, balances.get_or_use(recipient, 0u128) + amount);
}
