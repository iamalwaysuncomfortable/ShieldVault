import arc20_eth.aleo;

const PRINCIPAL: u128 = 5_000_000_000_000u128;
const STEAKHOUSE: field = 1090038148714597956994399509433463985120592595171field;
const GAUNTLET: field = 388141017863767058807343674443113880341975110362field;
const KPK: field = 535205867118475593499509795334367194648352880421field;

const AUTHORIZED: u8 = 1u8;
const DEPOSITED: u8 = 2u8;
const INVESTED: u8 = 3u8;
const BURNED: u8 = 4u8;
const SETTLED: u8 = 5u8;

program shieldvault_eth_v1.aleo {
    @noupgrade
    constructor() {}

    record SvEth {
        owner: address,
        vault: field,
        amount: u128,
    }

    record Request {
        owner: address,
        recipient: address,
        vault: field,
        amount: u128,
        withdrawal: bool,
    }

    mapping stage: bool => u8;
    mapping authorization: bool => field;
    mapping supply: bool => u128;
    mapping requested: field => bool;
    mapping processed: field => bool;

    fn authorize(public commitment: field) -> Final {
        let caller = std::ctx::caller();
        assert_eq(caller, std::ctx::signer());
        assert_neq(commitment, 0field);
        return final {
            assert_eq(caller, std::ctx::program_owner());
            let previous = stage.get_or_use(true, 0u8);
            assert(previous == 0u8 || previous == SETTLED);
            assert_eq(supply.get_or_use(true, 0u128), 0u128);
            assert(!requested.contains(commitment));
            authorization.set(true, commitment);
            supply.set(true, 0u128);
            stage.set(true, AUTHORIZED);
        };
    }

    fn deposit(asset: arc20_eth.aleo::Token, public operator: address, id: [u128; 2], vault: field) -> (Request, Final) {
        assert_eq(asset.owner, std::ctx::signer());
        assert_eq(std::ctx::caller(), std::ctx::signer());
        assert(vault == STEAKHOUSE || vault == GAUNTLET || vault == KPK);
        assert(id[0u32] != 0u128 || id[1u32] != 0u128);
        let key = BHP256::hash_to_field(id);
        let request = Request { owner: operator, recipient: asset.owner, vault, amount: PRINCIPAL, withdrawal: false };
        arc20_eth.aleo::transfer_private(asset, operator, PRINCIPAL);
        return (request, final {
            assert_eq(operator, std::ctx::program_owner());
            assert_eq(stage.get(true), AUTHORIZED);
            assert_eq(authorization.get(true), key);
            assert(!requested.contains(key));
            requested.set(key, true);
            stage.set(true, DEPOSITED);
        });
    }

    fn mint(request: Request, shares: u128, evidence: [u128; 2]) -> (SvEth, Final) {
        assert_eq(request.owner, std::ctx::signer());
        assert_eq(std::ctx::caller(), std::ctx::signer());
        assert(!request.withdrawal);
        assert_eq(request.amount, PRINCIPAL);
        assert(shares > 0u128);
        assert(evidence[0u32] != 0u128 || evidence[1u32] != 0u128);
        let key = BHP256::hash_to_field(evidence);
        return (SvEth { owner: request.recipient, vault: request.vault, amount: shares }, final {
            assert_eq(stage.get(true), DEPOSITED);
            assert_eq(supply.get(true), 0u128);
            assert(!processed.contains(key));
            processed.set(key, true);
            supply.set(true, shares);
            stage.set(true, INVESTED);
        });
    }

    fn transfer(receipt: SvEth, recipient: address) -> SvEth {
        assert_eq(receipt.owner, std::ctx::signer());
        assert_eq(std::ctx::caller(), std::ctx::signer());
        return SvEth { owner: recipient, vault: receipt.vault, amount: receipt.amount };
    }

    fn burn(receipt: SvEth, public operator: address, id: [u128; 2], vault: field) -> (Request, Final) {
        assert_eq(receipt.owner, std::ctx::signer());
        assert_eq(std::ctx::caller(), std::ctx::signer());
        assert_eq(receipt.vault, vault);
        assert(id[0u32] != 0u128 || id[1u32] != 0u128);
        let key = BHP256::hash_to_field(id);
        let shares = receipt.amount;
        let request = Request { owner: operator, recipient: receipt.owner, vault, amount: shares, withdrawal: true };
        return (request, final {
            assert_eq(operator, std::ctx::program_owner());
            assert_eq(stage.get(true), INVESTED);
            assert_eq(supply.get(true), shares);
            assert(!requested.contains(key));
            requested.set(key, true);
            supply.set(true, 0u128);
            stage.set(true, BURNED);
        });
    }

    fn settle(request: Request, asset: arc20_eth.aleo::Token, amount: u128, evidence: [u128; 2]) -> Final {
        assert_eq(request.owner, std::ctx::signer());
        assert_eq(std::ctx::caller(), std::ctx::signer());
        assert_eq(asset.owner, request.owner);
        assert(request.withdrawal);
        assert_eq(asset.amount, amount);
        assert(amount > 0u128);
        assert(evidence[0u32] != 0u128 || evidence[1u32] != 0u128);
        let key = BHP256::hash_to_field(evidence);
        arc20_eth.aleo::transfer_private(asset, request.recipient, amount);
        return final {
            assert_eq(stage.get(true), BURNED);
            assert_eq(supply.get(true), 0u128);
            assert(!processed.contains(key));
            processed.set(key, true);
            stage.set(true, SETTLED);
        };
    }
}
